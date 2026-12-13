"""A transient, layered Studio scene. Rendering never publishes editing state."""

import hashlib
import io
import time
from uuid import uuid4

from PIL import Image, ImageColor

from campaign_studio.brief import Framing, Provenance, TextPlacement
from campaign_studio.imaging import (
    composition_base,
    crop_box,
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


def _reset_layout(output, logo_bounds, blocks, background=None, color=None):
    """Avoid the logo and prefer a substantially clearer background for the copy."""
    left, top, right, bottom = logo_bounds

    def overlaps(layout):
        return any(
            x1 < right and x2 > left and y1 < bottom and y2 > top
            for x1, y1, x2, y2 in (block["bounds"] for block in layout)
        )

    framing = output.framing
    if overlaps(blocks):
        other = "bottom" if framing.copy_placement == "top" else "top"
        alternate = framing.model_copy(update={"copy_placement": other})
        layout = text_blocks(output.text, output.ratio, alternate, validate=False)
        if overlaps(layout) or not all(
            0 <= b["bounds"][1] <= b["bounds"][3] <= output.height for b in layout
        ):
            return framing, blocks
        framing, blocks = alternate, layout

    if background is None or framing.copy_placement != "bottom" or not blocks:
        return framing, blocks
    # Score the candidate regions on a small, already cropped grayscale preview.
    # Compare the weakest line using its lower fifth of tonal differences.
    ink = ImageColor.getcolor(color, "L")

    def separation(layout, *, leading_edge=False):
        scores = []
        for block in layout:
            x, y, r, b = block["bounds"]
            if not (0 <= x < r <= output.width and 0 <= y < b <= output.height):
                return 0
            if leading_edge:
                r = min(r, x + 2 * gap)
            sx, sy = background.width / output.width, background.height / output.height
            with background.resize((32, 8), box=(x * sx, y * sy, r * sx, b * sy)) as region:
                values = sorted(abs(pixel - ink) for pixel in region.tobytes())
                scores.append(values[len(values) // 5])
        return min(scores)

    # Even a readable bottom line can run across a detailed subject. Move it
    # only for a clear improvement, with a higher bar for a readable default.
    gap = round(min(output.width, output.height) * 0.05)
    current = separation(blocks)
    gain = 32 if current < 64 else 64
    if current + gain > 255:
        return framing, blocks

    def below_logo(compact):
        cursor = bottom + (gap // 2 if compact else gap)
        offset = cursor - blocks[0]["bounds"][1]
        if offset >= 0:
            return None
        placements = {}
        for block in blocks:
            _, y, _, end = block["bounds"]
            shift = cursor - y if compact else offset
            position = dict(block["placement"])
            position["top"] += shift / output.height
            if not 0 <= position["top"] <= 1 or end + shift > output.height - gap:
                return None
            placements[block["id"]] = TextPlacement(**position)
            cursor = end + shift + gap // 2
        return framing.model_copy(update={"text_placements": placements})

    # Preserve normal spacing when possible. A narrow band of clear sky
    # may only fit both lines with smaller logo and line gaps.
    required = max(80, current + gain)
    for compact in (False, True):
        below = below_logo(compact)
        if below is None:
            continue
        shifted = text_blocks(output.text, output.ratio, below, validate=False)
        if overlaps(shifted):
            continue
        score = separation(shifted)
        # Check the first letters separately. A busy edge can obscure them
        # even if the rest of the line sits on clear sky.
        edge = separation(shifted, leading_edge=True)
        inset = 2 * gap
        if edge + 32 < max(required, score) and all(
            b["bounds"][2] + inset <= output.width - gap for b in shifted
        ):
            aligned = {
                key: pos.model_copy(update={"left": pos.left + inset / output.width})
                for key, pos in below.text_placements.items()
            }
            candidate = framing.model_copy(update={"text_placements": aligned})
            layout = text_blocks(output.text, output.ratio, candidate, validate=False)
            if (
                separation(layout) >= max(score, required)
                and separation(layout, leading_edge=True) >= edge + 32
                and not overlaps(layout)
            ):
                return candidate, layout
        if score >= required:
            return below, shifted
    return framing, blocks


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
        logo = cutout = background = None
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
                    if edit.reset_text_layout:
                        background = base.convert("L")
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
                if background is None:
                    source = load(asset)
                    crop = crop_box(source.size, output.ratio, framing)
                    with source.resize(
                        (output.width // 8, output.height // 8), Image.Resampling.BOX, box=crop
                    ) as small:
                        background = small.convert("L")
                framing, layout = _reset_layout(
                    output, logo_data["bounds"], layout, background, plan.brief.brand.text_color
                )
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
            if background:
                background.close()
            if source:
                source.close()
            if logo:
                logo.close()
            if cutout:
                cutout.close()
