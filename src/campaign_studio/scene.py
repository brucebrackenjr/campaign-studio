"""A transient, layered Studio scene. Rendering never publishes editing state."""

import hashlib
import io
import time
from uuid import uuid4

from campaign_studio.brief import Framing, Provenance
from campaign_studio.imaging import (
    composition_base,
    load_image,
    logo_placement,
    save_srgb,
    text_block_overlay,
    text_blocks,
)
from campaign_studio.review import CreativeUpdate
from campaign_studio.workspace import ActionError, TextEdit


class SceneEdit(TextEdit):
    """One version owner for changes made across Studio's tools."""

    framing: Framing | None = None
    replacement: str | None = None
    provenance: Provenance | None = None
    description_edit: CreativeUpdate | None = None


class ScenePreview(SceneEdit):
    # Resolve a reset against the current wording and logo before autosave.
    reset_text_layout: bool = False


def _reset_layout(output, logo_bounds, blocks):
    """Keep the chosen anchor unless only the opposite anchor clears the logo."""
    left, top, right, bottom = logo_bounds

    def overlaps(layout):
        return any(
            x1 < right and x2 > left and y1 < bottom and y2 > top
            for x1, y1, x2, y2 in (block["bounds"] for block in layout)
        )

    if overlaps(blocks):
        other = "bottom" if output.framing.copy_placement == "top" else "top"
        framing = output.framing.model_copy(update={"copy_placement": other})
        alternate = text_blocks(output.text, output.ratio, framing, validate=False)
        if not overlaps(alternate) and all(
            0 <= b["bounds"][1] <= b["bounds"][3] <= output.height for b in alternate
        ):
            return framing, alternate
    return output.framing, blocks


def render_scene(previews, workspace, campaign_id, edit):
    from campaign_studio.compositions import candidate
    from campaign_studio.rendering import blocks_output

    # Source ownership, version checks, and reads share the existing preview boundary.
    with previews.lock, workspace.storage.exclusive_run():
        _, plan, impact = candidate(workspace, campaign_id, edit, preview=True)
        current = workspace.preview_composition(campaign_id, edit.revision_id)
        output = next(o for o in plan.outputs if o.id == edit.output_id)
        product = next(p for p in plan.brief.products if p.id == edit.product_id)
        findings = [f for f in plan.findings if blocks_output(f, output)]
        blocking = [
            f
            for f in findings
            if f.severity == "blocking"
            and f.rule not in {"text_fit", "subject_crop"}
            and not (f.context and f.context.phrase)
        ]
        if blocking:
            raise ActionError("scene_unavailable", blocking[0].evidence, 422)
        asset = current["sources"].get(edit.product_id)
        if asset is None:
            raise ActionError("source", "Prepare this source image in Production.", 404)

        def load(asset):
            reference = workspace.storage.project(campaign_id).require(asset.reference)
            payload = workspace.storage.path(reference).read_bytes()
            if hashlib.sha256(payload).hexdigest() != asset.sha256:
                raise ActionError(
                    "preview_source_changed", "The source changed. Reload this image."
                )
            return load_image(io.BytesIO(payload))[0]

        images = {}
        token = uuid4().hex
        prefix = f"/api/campaigns/{campaign_id}/draft-images/{token}/{output.id}"

        def encode(name, image):
            with io.BytesIO() as buffer:
                save_srgb(image, buffer, compress_level=3)
                images[output.id + "-" + name] = buffer.getvalue()
            return prefix + "-" + name

        source = None
        logo = cutout = None
        try:
            source_url = (
                f"/api/campaigns/{campaign_id}/composition/{edit.revision_id}/sources/{product.id}"
                f"?asset={asset.sha256}"
            )
            source_key = asset.sha256
            if product.source.role == "prepared_product":
                source = load(asset)
                cutout = load(plan.assets[f"products/{product.id}"])
                with composition_base(source, output.ratio, cutout, output.framing) as base:
                    source_url = encode("base", base)
                from campaign_studio.planning import canonical_hash

                source_key = canonical_hash(
                    [
                        asset.sha256,
                        plan.assets[f"products/{product.id}"].sha256,
                        output.ratio,
                        output.framing.model_dump(mode="json"),
                    ]
                )
            logo_data = None
            if "logo" in plan.assets:
                logo = load(plan.assets["logo"])
                placed, position = logo_placement(
                    logo, (output.width, output.height), output.framing.logo_placement
                )
                default, default_position = logo_placement(logo, (output.width, output.height))
                try:
                    logo_data = {
                        "url": encode("logo", logo),
                        "key": plan.assets["logo"].sha256,
                        "size": list(logo.size),
                        "bounds": [
                            *position,
                            position[0] + placed.width,
                            position[1] + placed.height,
                        ],
                        "default_bounds": [
                            *default_position,
                            default_position[0] + default.width,
                            default_position[1] + default.height,
                        ],
                    }
                finally:
                    placed.close()
                    default.close()
            framing = output.framing
            layout = text_blocks(output.text, output.ratio, framing, validate=False)
            if edit.reset_text_layout and logo_data and not framing.text_placements:
                framing, layout = _reset_layout(output, logo_data["bounds"], layout)
                if framing != output.framing:
                    for key in ("render_outputs", "recheck_outputs"):
                        if output.id not in impact[key]:
                            impact[key].append(output.id)
            blocks = {}
            for block in layout:
                with text_block_overlay(
                    block["lines"], (output.width, output.height), plan.brief.brand.text_color
                ) as layer:
                    blocks[block["id"]] = {
                        **{k: v for k, v in block.items() if k not in {"lines", "text"}},
                        "color": block["color"] or plan.brief.brand.text_color,
                        "url": encode("text-" + block["id"], layer),
                    }
            size = sum(map(len, images.values()))
            if size > previews.max_bytes:
                raise ActionError(
                    "scene_size", "This preview is too large. Choose a smaller source image.", 422
                )
            previews.entries[token] = {
                "created": time.monotonic(),
                "campaign": campaign_id,
                "images": images,
                "size": size,
            }
            previews._prune()
            return {
                "revision_id": edit.revision_id,
                "target": output.id,
                "width": output.width,
                "height": output.height,
                "source": {
                    "url": source_url,
                    "size": [asset.width, asset.height],
                    "key": source_key,
                    "prepared": cutout is not None,
                },
                "logo": logo_data,
                "text_blocks": blocks,
                "framing": framing.model_dump(mode="json"),
                "findings": [f.model_dump(mode="json") for f in findings],
                "impact": impact,
            }
        finally:
            if source:
                source.close()
            if logo:
                logo.close()
            if cutout:
                cutout.close()
