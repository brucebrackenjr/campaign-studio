"""Persistent scene contract: exact layers, one save owner, and bounded visuals."""

import io
from pathlib import Path

from PIL import Image, ImageChops
from test_prohibited_exports import campaign

from campaign_studio.campaign_drafts import read
from campaign_studio.imaging import compose
from campaign_studio.motif import campaign_data


def request_scene(client, ws, cid, **patch):
    data = campaign_data(ws, cid)
    output = data["manifest"]["outputs"][0]
    body = dict(
        revision_id=data["version"],
        product_id=output["product_id"],
        market=output["market"],
        ratio=output["ratio"],
        **patch,
    )
    return body, client.post(f"/api/campaigns/{cid}/scene/preview", json=body)


def test_scene_layers_recompose_exactly_and_save_is_atomic(tmp_path):
    with campaign(tmp_path, products=2) as (client, ws, url):
        cid = url.rsplit("/", 1)[1]
        before = read(ws.storage, cid)
        body, response = request_scene(client, ws, cid)
        assert response.status_code == 200, response.text
        scene = response.json()

        def image(url):
            response = client.get(url)
            assert response.status_code == 200
            return Image.open(io.BytesIO(response.content)).convert("RGBA")

        source = image(scene["source"]["url"])
        result = source.resize((scene["width"], scene["height"]))
        # Use the renderer's exact crop, placement, and glyph-layer contract.
        from campaign_studio.brief import Framing
        from campaign_studio.imaging import composition_base

        result.close()
        result = composition_base(
            source, body["ratio"], framing=Framing.model_validate(scene["framing"])
        )
        logo = image(scene["logo"]["url"]) if scene["logo"] else None
        if logo:
            from campaign_studio.imaging import logo_placement

            art, pos = logo_placement(
                logo, result.size, Framing.model_validate(scene["framing"]).logo_placement
            )
            result.alpha_composite(art, pos)
            art.close()
        for block in scene["text_blocks"].values():
            with image(block["url"]) as layer:
                result.alpha_composite(layer)
        current = ws.preview_composition(cid)
        output = next(o for o in current["plan"].outputs if o.id == scene["target"])
        with compose(
            source,
            logo,
            output.text,
            output.ratio,
            current["plan"].brief.brand.text_color,
            framing=output.framing,
        ) as expected:
            assert ImageChops.difference(result.convert("RGB"), expected).getbbox() is None
        result.close()
        source.close()
        if logo:
            logo.close()
        assert read(ws.storage, cid)["version"] == before["version"]
        patch = {
            **body,
            "framing": {"zoom": 1.2, "logo_placement": {"left": 0.2, "top": 0.2, "width": 0.2}},
            "values": {"message": "A changed headline"},
            "field_scopes": {"message": "product"},
        }
        saved = client.post(f"/api/campaigns/{cid}/scene/save", json=patch)
        assert saved.status_code == 200, saved.text
        after = read(ws.storage, cid)
        product = after["authored"]["brief"]["products"][0]
        assert product["copy_overrides"][body["market"]]["message"] == "A changed headline"
        assert product["framing"][body["market"]][body["ratio"]]["zoom"] == 1.2
        assert (
            after["authored"]["brief"]["products"][1] == before["authored"]["brief"]["products"][1]
        )
        assert (
            client.post(f"/api/campaigns/{cid}/scene/save", json=patch).json()["version"]
            == saved.json()["version"]
        )
        stale = client.post(
            f"/api/campaigns/{cid}/scene/save", json={**patch, "values": {"message": "stale"}}
        )
        assert stale.status_code == 409


def test_scene_description_and_wording_scope_preserve_other_fields(tmp_path):
    with campaign(tmp_path, products=2) as (client, ws, url):
        cid = url.rsplit("/", 1)[1]
        body, _ = request_scene(client, ws, cid)
        saved = client.post(
            f"/api/campaigns/{cid}/scene/save",
            json={
                **body,
                "values": {"cta": "Come explore"},
                "field_scopes": {"cta": "all_products"},
                "description_edit": {
                    "description": "A product beside the window.",
                    "expected_version": 0,
                },
            },
        )
        assert saved.status_code == 200, saved.text
        data = saved.json()
        assert data["value"]["markets"][body["market"]]["copy"]["cta"] == "Come explore"
        assert (
            data["metadata"]["creatives"][
                f"{body['product_id']}/{body['market']}/{body['ratio'].replace(':', 'x')}"
            ]["description"]
            == "A product beside the window."
        )
        broken = {
            **body,
            "revision_id": data["version"],
            "values": {"message": "must not save"},
            "field_scopes": {"message": "product"},
            "description_edit": {"description": "new", "expected_version": 0},
        }
        assert client.post(f"/api/campaigns/{cid}/scene/save", json=broken).status_code == 409
        assert read(ws.storage, cid)["version"] == data["version"]


def test_thumbnails_are_bounded_cached_and_stale_requests_fail(tmp_path):
    with campaign(tmp_path, products=1) as (client, ws, url):
        cid = url.rsplit("/", 1)[1]
        data = campaign_data(ws, cid)
        output = data["manifest"]["outputs"][0]
        marker = f"/api/motif/campaigns/{cid}/preview-version"
        initial = client.get(marker)
        assert initial.json() == {"version": data["composition_version"]}
        assert initial.headers["cache-control"] == "no-store"
        for field, edge in [("thumbnail_url", 160), ("gallery_url", 640)]:
            response = client.get(output[field])
            assert response.status_code == 200, response.text
            with Image.open(io.BytesIO(response.content)) as image:
                assert max(image.size) <= edge
            assert response.headers["cache-control"] == "private, no-cache"
        source = client.get(data["source_thumbnail_urls"][output["product_id"]])
        assert source.status_code == 200
        with Image.open(io.BytesIO(source.content)) as image:
            assert max(image.size) <= 640
        body, _ = request_scene(client, ws, cid)
        client.post(f"/api/campaigns/{cid}/scene/save", json={**body, "framing": {"zoom": 1.1}})
        updated = client.get(marker)
        assert updated.json() != initial.json()
        assert updated.json() == {"version": campaign_data(ws, cid)["composition_version"]}
        stale = client.get(output["gallery_url"])
        assert stale.status_code == 409
        assert stale.headers["cache-control"] == "no-store"
        assert client.get(f"/api/motif/campaigns/{cid}").headers["cache-control"] == "no-store"


def test_same_path_source_replacement_invalidates_visuals_and_rejects_old_scene_source(tmp_path):
    with campaign(tmp_path, products=1) as (client, ws, url):
        cid = url.rsplit("/", 1)[1]
        before = client.get(url).json()
        output = before["manifest"]["outputs"][0]
        _, packet = request_scene(client, ws, cid)
        old_source = packet.json()["source"]
        initial = client.get(output["gallery_url"])
        assert initial.status_code == 200
        source = ws.preview_composition(cid)["sources"][output["product_id"]]
        target = ws.storage.path(source.reference)
        with Image.new("RGB", (source.width, source.height), (200, 100, 50)) as image:
            image.save(target, format="PNG")
        after = client.get(url).json()
        assert after["version"] == before["version"]
        assert after["visual_sources"] != before["visual_sources"]
        latest = client.get(after["manifest"]["outputs"][0]["gallery_url"])
        assert latest.status_code == 200
        assert latest.headers["cache-control"] == "private, no-cache"
        assert latest.content != initial.content
        _, fresh_packet = request_scene(client, ws, cid)
        fresh_source = fresh_packet.json()["source"]
        assert fresh_source["key"] != old_source["key"]
        assert fresh_source["url"] != old_source["url"]
        assert client.get(fresh_source["url"]).status_code == 200
        # A late fetch cannot cache new bytes under the old packet's verified SHA.
        refused = client.get(old_source["url"])
        assert refused.status_code == 409
        assert refused.headers["cache-control"] == "no-store"


def test_same_path_font_replacement_changes_visual_identity_and_pixels(tmp_path, monkeypatch):
    from campaign_studio import imaging

    original_font_path = imaging.font_path
    temporary_font = tmp_path / "font.ttf"
    temporary_font.write_bytes(Path(original_font_path()).read_bytes())
    monkeypatch.setattr(
        imaging,
        "font_path",
        lambda font_id="noto_sans": (
            str(temporary_font) if font_id == "noto_sans" else original_font_path(font_id)
        ),
    )
    with campaign(tmp_path, products=1) as (client, ws, url):
        before = client.get(url).json()
        visual_url = before["manifest"]["outputs"][0]["gallery_url"]
        initial = client.get(visual_url)
        assert initial.status_code == 200
        temporary_font.write_bytes(Path(original_font_path("barlow_condensed")).read_bytes())
        after = client.get(url).json()
        assert after["version"] == before["version"]
        assert after["visual_fonts"] != before["visual_fonts"]
        latest = client.get(visual_url)
        assert latest.status_code == 200
        assert latest.headers["cache-control"] == "private, no-cache"
        assert latest.content != initial.content


def test_reset_preview_uses_the_clear_anchor_only_on_request(tmp_path):
    with campaign(tmp_path) as (client, ws, url):
        cid = url.rsplit("/", 1)[1]
        before = read(ws.storage, cid)
        for anchor, y, expected in (
            ("top", 0.04, "bottom"),
            ("bottom", 0.71, "top"),
            ("top", 0.49, "top"),
            ("bottom", 0.49, "bottom"),
        ):
            frame = {
                "copy_placement": anchor,
                "logo_placement": {"left": 0.05, "top": y, "width": 0.41},
                "text_placements": {},
                "zoom": 1.2,
            }
            body, response = request_scene(client, ws, cid, framing=frame)
            assert response.json()["framing"]["copy_placement"] == anchor
            reset = client.post(
                f"/api/campaigns/{cid}/scene/preview", json={**body, "reset_text_layout": True}
            )
            assert reset.status_code == 200, reset.text
            scene = reset.json()
            assert scene["framing"] == {**response.json()["framing"], "copy_placement": expected}
            _, top, _, bottom = scene["logo"]["bounds"]
            for block in scene["text_blocks"].values():
                assert block["bounds"][3] <= top or block["bounds"][1] >= bottom
                assert block["placement"]["font_id"] == "noto_sans"
                assert block["placement"]["color"] is None
            _, replay = request_scene(client, ws, cid, framing=scene["framing"])
            assert {k: v["bounds"] for k, v in replay.json()["text_blocks"].items()} == {
                k: v["bounds"] for k, v in scene["text_blocks"].items()
            }
        assert read(ws.storage, cid) == before


def test_reset_uses_cta_bounds_and_keeps_anchor_when_neither_corner_clears():
    from types import SimpleNamespace

    from campaign_studio.brief import Copy, Framing
    from campaign_studio.imaging import text_blocks
    from campaign_studio.scene import _reset_layout

    text = Copy(message="Hello", cta="Explore the entire collection")
    output = SimpleNamespace(text=text, ratio="1:1", height=1080, framing=Framing())
    layout = text_blocks(text, output.ratio, output.framing)
    cta = layout[1]["bounds"]
    assert cta[1] > layout[0]["bounds"][3]
    lower, shifted = _reset_layout(output, cta, layout)
    assert lower.copy_placement == "bottom"
    assert shifted[0]["bounds"][1] > cta[3]
    assert _reset_layout(output, [0, 0, 1080, 1080], layout) == (output.framing, layout)
    assert _reset_layout(output, [0, 0, 1, 1], layout) == (output.framing, layout)


def test_reset_moves_low_contrast_copy_below_logo_only_if_the_whole_block_fits():
    from types import SimpleNamespace

    from campaign_studio.brief import Copy, Framing
    from campaign_studio.imaging import text_blocks
    from campaign_studio.scene import _reset_layout

    output = SimpleNamespace(
        text=Copy(message="Winter", cta="Explore"),
        ratio="1:1",
        width=1080,
        height=1080,
        framing=Framing(),
    )
    blocks = text_blocks(output.text, output.ratio, output.framing)
    logo = [65, 32, 378, 241]
    with Image.new("L", (1080, 1080), 32) as photo:
        photo.paste(235, (0, 240, 1080, 520))
        frame, moved = _reset_layout(output, logo, blocks, photo, "#202020")
        assert 241 < moved[0]["bounds"][1] < moved[1]["bounds"][3] < 520
        assert frame.text_placements.keys() == {"message", "cta"}
        replay = text_blocks(output.text, output.ratio, frame)
        assert [b["bounds"] for b in replay] == [b["bounds"] for b in moved]
        assert not _reset_layout(output, logo, blocks, photo, "#FFFFFF")[0].text_placements
        assert not _reset_layout(output, [65, 32, 378, 1024], blocks, photo, "#202020")[
            0
        ].text_placements


def test_reset_prefers_clear_space_for_copy_over_moderately_readable_detail():
    from types import SimpleNamespace

    from PIL import Image

    from campaign_studio.brief import Copy, Framing
    from campaign_studio.imaging import text_blocks
    from campaign_studio.scene import _reset_layout

    output = SimpleNamespace(
        text=Copy(message="Stay a little longer.", cta="Explore autumn."),
        ratio="9:16",
        width=1080,
        height=1920,
        framing=Framing(copy_placement="bottom"),
    )
    blocks = text_blocks(output.text, output.ratio, output.framing)
    logo = [65, 32, 378, 241]
    with Image.new("L", (135, 240), 128) as photo:
        photo.paste(13, (0, 30, 135, 96))
        frame, moved = _reset_layout(output, logo, blocks, photo, "#FFFFFF")
        assert frame.text_placements
        assert 241 < moved[0]["bounds"][1] < moved[1]["bounds"][3] < 768
        photo.paste(108, (0, 30, 135, 96))
        assert _reset_layout(output, logo, blocks, photo, "#FFFFFF") == (output.framing, blocks)


def test_reset_uses_a_compact_group_if_fence_and_horizon_cut_across_the_words():
    from types import SimpleNamespace

    from campaign_studio.brief import Copy, Framing
    from campaign_studio.imaging import text_blocks
    from campaign_studio.scene import _reset_layout

    for headline in ("Let winter run wild.", "Vive el invierno a lo grande."):
        output = SimpleNamespace(
            text=Copy(message=headline, cta="Explore the collection."),
            ratio="16:9",
            width=1920,
            height=1080,
            framing=Framing(),
        )
        blocks = text_blocks(output.text, output.ratio, output.framing)
        logo = [106, 32, 432, 250]
        with Image.new("L", (240, 135), 112) as photo:
            photo.paste(240, (0, 31, 240, 50))
            frame, moved = _reset_layout(output, logo, blocks, photo, "#312820")
            first, second = [b["bounds"] for b in moved]
            assert logo[3] + 25 <= first[1] < first[3] <= second[1] - 25
            assert second[3] <= 405
            # A dark edge should not obscure the opening letters.
            photo.paste(45, (0, 31, 20, 50))
            _, inset = _reset_layout(output, logo, blocks, photo, "#312820")
            assert all(block["bounds"][0] >= 160 for block in inset)
            assert [b["bounds"] for b in text_blocks(output.text, output.ratio, frame)] == [
                first,
                second,
            ]


def test_studio_reply_cannot_adopt_a_later_writers_version(tmp_path, monkeypatch):
    from campaign_studio.scene import SceneEdit

    with campaign(tmp_path, products=1) as (client, ws, url):
        cid = url.rsplit("/", 1)[1]
        body, _ = request_scene(client, ws, cid)
        patch = {
            **body,
            "values": {"message": "First edit"},
            "field_scopes": {"message": "product"},
        }
        original = ws.save_composition
        versions = []

        def interleave(campaign_id, edit):
            first = original(campaign_id, edit)
            other = SceneEdit.model_validate(
                {**patch, "revision_id": first, "values": {"message": "Second edit"}}
            )
            versions.extend([first, original(campaign_id, other)])
            return first

        monkeypatch.setattr(ws, "save_composition", interleave)
        reply = client.post(f"/api/campaigns/{cid}/scene/save", json=patch)
        assert len(versions) == 2 and versions[0] != versions[1]
        assert read(ws.storage, cid)["version"] == versions[1]
        assert reply.status_code == 409, (
            reply.status_code,
            reply.json().get("version") == versions[1],
        )
        assert reply.json()["code"] == "composition_conflict"
