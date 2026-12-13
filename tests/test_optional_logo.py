"""Optional logos preserve editing, source reuse, and strict current delivery checks."""

import asyncio
import io
import json
from uuid import uuid4
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from test_prohibited_exports import export_urls, save

from campaign_studio.app import create_app
from campaign_studio.brief import Brand, Brief
from campaign_studio.campaign_drafts import write
from campaign_studio.config import Settings
from campaign_studio.planning import make_plan
from campaign_studio.sample import write_sample


@pytest.fixture
def unbranded(tmp_path):
    app = create_app(
        Settings(data_dir=tmp_path / "data"),
        key_available=lambda: False,
        provider_factory=lambda: pytest.fail("Logo changes must stay local"),
    )
    with TestClient(app, base_url="http://127.0.0.1") as client:
        client.headers["X-Campaign-Token"] = app.state.csrf
        ws = app.state.workspace
        _, original = write_sample(ws.storage, 2, True)
        value = original.model_dump(mode="json")
        value["products"] = value["products"][:1]
        value["brand"].pop("logo_path")
        value["brand"].pop("logo_provenance")
        write(
            ws.storage,
            original.campaign_id,
            {"authored": {"brief": value}, "version": uuid4().hex, "composition_schema": 1},
        )
        yield client, ws, f"/api/motif/campaigns/{original.campaign_id}", original


def exported(client, current):
    paths = export_urls(current)
    result = client.post(paths["zip"], json=paths["body"])
    assert result.status_code == 200, result.text
    with ZipFile(io.BytesIO(result.content)) as archive:
        name = next(n for n in archive.namelist() if n.endswith("manifest.json"))
        prefix = name.removesuffix("manifest.json")
        return json.loads(archive.read(name)), archive.read(prefix + "index.html").decode()


def test_legacy_logo_requirement_is_accepted_but_no_longer_published():
    value = {
        "id": "brand",
        "name": "Brand",
        "logo_path": "old/logo.png",
        "logo_provenance": {"label": "Supplied", "rights": "Owned", "synthetic": False},
        "palette": ["#FFFFFF"],
        "text_color": "#FFFFFF",
    }
    assert Brand.model_validate(value).model_dump() == value
    assert Brand.model_validate(value | {"require_logo": False}).model_dump() == value
    assert Brand.model_validate(value | {"require_logo": True}).model_dump() == value
    for bad in (None, 1, "false"):
        with pytest.raises(ValidationError):
            Brand.model_validate(value | {"require_logo": bad})


def test_unbranded_autosaved_edit_preview_and_report(unbranded):
    client, ws, url, _ = unbranded
    current = client.get(url).json()
    manifest = current["manifest"]
    cid = current["value"]["campaign_id"]
    warning = [f for f in manifest["findings"] if f["rule"] == "logo_presence"]
    assert len(warning) == 1 and warning[0]["severity"] == "warning"
    assert all(current["editable_products"].values())
    edit = {
        "revision_id": current["version"],
        "product_id": "product-1",
        "market": "en-US",
        "ratio": "1:1",
    }
    logo = client.post(f"/api/campaigns/{cid}/logo/preview", json=edit)
    assert logo.status_code == 200, logo.text
    assert logo.json()["logo_asset"] is None
    text = edit | {
        "values": {"message": "Fresh wording.", "cta": "See more."},
        "field_scopes": {"message": "product", "cta": "product"},
    }
    saved = client.post(f"/api/campaigns/{cid}/text/save", json=text)
    assert saved.status_code == 200, saved.text
    frame = edit | {"revision_id": saved.json()["version"], "framing": {"zoom": 1.1}}
    saved = client.post(f"/api/campaigns/{cid}/framing/save", json=frame)
    assert saved.status_code == 200, saved.text
    current = client.get(url).json()
    assert client.get(current["manifest"]["outputs"][0]["url"]).status_code == 200
    result, html = exported(client, current)
    assert "These images have no logo." in html and "<h3>Logo origin</h3>" not in html
    assert all(o["copy"]["message"] == "Fresh wording." for o in result["outputs"])
    assert not any(f["rule"] == "logo_pixels" for f in result["findings"])
    assert not list(ws.storage.root.rglob("Outputs"))
    with ws.storage.connect() as db:
        assert db.execute("SELECT COUNT(*) FROM attempts").fetchone()[0] == 0


def test_legacy_required_logo_stays_optional_and_new_artwork_updates_export(unbranded):
    client, ws, url, original = unbranded
    before = client.get(url).json()
    old_paths = export_urls(before)
    report = client.post(old_paths["preview"], json=old_paths["body"])
    assert report.status_code == 200
    old_manifest, _ = exported(client, before)
    save(client, url, lambda a: a["brief"]["brand"].update(require_logo=True))
    current = client.get(url).json()
    assert current["logo_issue"] is None
    assert all(current["editable_products"].values())
    for partial in (False, True):
        paths = export_urls(current)
        for kind in ("zip", "preview"):
            response = client.post(paths[kind], json=paths["body"] | {"allow_partial": partial})
            assert response.status_code == 200, response.text
    # Adding optional artwork remains a normal campaign edit.
    assert client.get(url + "/authored").status_code == 200
    save(
        client,
        url,
        lambda a: a["brief"]["brand"].update(
            logo_path=original.brand.logo_path,
            logo_provenance=original.brand.logo_provenance.model_dump(mode="json"),
        ),
    )
    current = client.get(url).json()
    assert current["logo_issue"] is None
    restored, html = exported(client, current)
    assert all(
        a["pixel_sha256"] != b["pixel_sha256"]
        for a, b in zip(restored["outputs"], old_manifest["outputs"], strict=True)
    )
    assert "<h3>Logo origin</h3>" in html
    assert not list(ws.storage.root.rglob("Outputs"))


@pytest.mark.parametrize("required", [False, True])
def test_missing_logo_policy_does_not_mask_invalid_attached_artwork(unbranded, required):
    _, ws, url, original = unbranded
    value = original.model_dump(mode="json")
    value["brand"].update(require_logo=required, logo_path="")
    plan = make_plan(Brief.model_validate(value), ws.storage)
    assert not plan.blocked
    assert next(f for f in plan.findings if f.rule == "logo_presence").severity == "warning"
    value["brand"]["logo_path"] = original.brand.logo_path
    ws.storage.path(original.brand.logo_path).write_bytes(b"broken image")
    plan = make_plan(Brief.model_validate(value), ws.storage)
    assert plan.blocked
    assert any(
        f.rule == "asset" and f.item == "logo" and f.severity == "blocking" for f in plan.findings
    )


def test_removing_and_restoring_logo_reuses_saved_generated_source(tmp_path):
    import httpx
    from test_current_composition import save_campaign
    from test_offline_report import current_payloads
    from test_provider_runner import generated_case

    from campaign_studio.provider import OpenAIImages
    from campaign_studio.workspace import Workspace

    state, runner, run, response = generated_case(tmp_path)
    calls = []
    provider = OpenAIImages(
        "synthetic-test-credential",
        transport=httpx.MockTransport(
            lambda request: calls.append(request) or httpx.Response(200, json=response)
        ),
    )
    asyncio.run(runner.execute(run, provider))
    cid = state.run(run)["campaign_id"]
    ws = Workspace(state)
    original = ws.current_composition(cid)["plan"].brief
    source = state.attempts(run)[0]
    source_bytes = state.storage.path(source["source_ref"]).read_bytes()
    branded = json.loads(current_payloads(state, cid)["manifest.json"])
    save_campaign(ws, cid, lambda b: b["brand"].update(logo_path=""))
    missing = json.loads(current_payloads(state, cid)["manifest.json"])
    assert not any(f["rule"] == "logo_pixels" for f in missing["findings"])
    save_campaign(ws, cid, lambda b: b["brand"].update(logo_path=original.brand.logo_path))
    restored = json.loads(current_payloads(state, cid)["manifest.json"])
    assert [o["pixel_sha256"] for o in restored["outputs"]] == [
        o["pixel_sha256"] for o in branded["outputs"]
    ]
    assert state.storage.path(source["source_ref"]).read_bytes() == source_bytes
    assert len(calls) == len(state.attempts(run)) == 1
    assert not list(state.storage.root.rglob("Outputs"))


def test_official_bundled_inputs_install_sources_without_rendering_finished_images(
    tmp_path, monkeypatch
):
    from campaign_studio.bundled import load_campaigns
    from campaign_studio.runner import Runner

    def forbidden(*args, **kwargs):
        pytest.fail("Installing examples must not compose final images or request AI")

    _, definitions = load_campaigns()
    _, original, _, prepared, _ = next(item for item in definitions if item[3])
    assert Brand.model_validate(original["brand"]).model_dump(mode="json") == original["brand"]
    app = create_app(
        Settings(data_dir=tmp_path / "fresh"),
        seed_examples=True,
        key_available=lambda: False,
        provider_factory=forbidden,
    )
    with monkeypatch.context() as patch:
        patch.setattr(Runner, "execute", forbidden)
        patch.setattr("campaign_studio.rendering.compose", forbidden)
        with TestClient(app, base_url="http://127.0.0.1") as client:
            client.headers["X-Campaign-Token"] = app.state.csrf
            campaigns = client.get("/api/motif/workspace").json()["campaigns"]
            assert len(campaigns) == 2
            autumn = next(c for c in campaigns if c["brand"] == "Autumn Winds")
            current = client.get(f"/api/motif/campaigns/{autumn['id']}").json()
            assert current["manifest"]["preview_only"]
            assert len(current["manifest"]["outputs"]) == len(prepared.descriptor["outputs"]) == 30
            assert current["logo_issue"] is None
            assert not any(f["rule"] == "logo_presence" for f in current["manifest"]["findings"])
            assert not list(app.state.workspace.storage.root.rglob("Outputs"))


def test_unfinished_palette_keeps_logo_and_supplied_photo_available(unbranded, monkeypatch):
    from unittest.mock import Mock

    from campaign_studio import preview_cache, web

    monkeypatch.setattr(preview_cache, "preview_cache", preview_cache.PreviewCache())
    decode = Mock(wraps=web.load_image)
    monkeypatch.setattr(web, "load_image", decode)

    client, ws, url, brief = unbranded
    cid = brief.campaign_id
    logo = f"/campaigns/{cid}/logo"
    photo = f"/campaigns/{cid}/sources/product-1/1x1"
    missing = client.get(logo, headers={"Sec-Fetch-Dest": "image"})
    assert missing.status_code == 404
    assert missing.headers["cache-control"] == "no-store"
    assert missing.json() == {"code": "logo", "message": "No logo is selected yet."}
    for headers in [
        {"Sec-Fetch-Dest": "document", "Accept": "text/html,image/webp"},
        {"Accept": "text/html, image/webp, */*"},
    ]:
        document = client.get(logo, headers=headers)
        assert document.status_code == 404 and "Open workbench" in document.text
        assert document.headers["cache-control"] == "no-store"
        assert "No logo is selected yet." in document.text
        assert f'href="/campaigns/{cid}/campaign#brand">Open Campaign' in document.text
    for suffix in ("logo", "sources/product-1/1x1"):
        unknown = client.get(
            f"/campaigns/missing-campaign/{suffix}", headers={"Accept": "image/png"}
        )
        assert unknown.status_code == 404
        assert unknown.json()["code"] == "not_found"
    unknown_photo = client.get(
        f"/campaigns/{cid}/sources/unknown/1x1", headers={"Sec-Fetch-Dest": "image"}
    )
    assert unknown_photo.status_code == 404
    assert unknown_photo.headers["cache-control"] == "no-store"
    assert unknown_photo.json()["code"] == "missing_source"
    page = client.get(f"/campaigns/{cid}/sources/unknown/1x1")
    assert page.status_code == 404 and "Photo unavailable" in page.text
    assert f'href="/campaigns/{cid}/production">Open Production' in page.text
    original = ws.storage.path(brief.brand.logo_path).read_bytes()
    value = brief.model_dump(mode="json")
    value["brand"]["palette"].append("")
    version = uuid4().hex
    write(
        ws.storage, cid, {"authored": {"brief": value}, "version": version, "composition_schema": 1}
    )
    with pytest.raises(ValidationError):
        ws.current_composition(cid)
    assert client.get(logo).content == original
    assert client.get(logo).content == original
    assert decode.call_count == 1
    response = client.get(photo)
    assert response.status_code == 200 and response.headers["content-type"] == "image/png"
    assert client.get(f"/campaigns/{cid}/sources/other/1x1").status_code == 404
    stored = client.get(url + "/authored").json()
    assert stored["version"] == version
    assert stored["authored"]["brief"]["brand"]["palette"][-1] == ""
    path = ws.storage.path(brief.brand.logo_path)
    assert path.read_bytes() == original
    path.write_bytes(b"X" * len(original))
    page = client.get(logo)
    assert page.status_code == 404 and "The selected logo is unavailable." in page.text
    assert f'href="/campaigns/{cid}/campaign#brand">Open Campaign' in page.text


def test_attachment_previews_require_owned_images_even_in_an_unfinished_draft(unbranded):
    client, ws, _, brief = unbranded
    cid = brief.campaign_id
    _, other = write_sample(ws.storage, 3, True)
    value = brief.model_dump(mode="json")
    value["brand"]["palette"].append("")
    value["brand"]["logo_path"] = other.brand.logo_path
    value["products"][0]["source"]["path"] = other.products[0].source.path
    write(
        ws.storage,
        cid,
        {"authored": {"brief": value}, "version": uuid4().hex, "composition_schema": 1},
    )
    logo = f"/campaigns/{cid}/logo"
    assert client.get(logo).status_code == 404
    missing = client.get(f"/campaigns/{cid}/sources/product-1/1x1")
    assert missing.status_code == 404
    assert f'href="/campaigns/{cid}/production#product-product-1"' in missing.text
    assert brief.products[0].name in missing.text
    value["brand"]["logo_path"] = brief.brand.logo_path
    write(
        ws.storage,
        cid,
        {"authored": {"brief": value}, "version": uuid4().hex, "composition_schema": 1},
    )
    ws.storage.path(brief.brand.logo_path).write_bytes(b"damaged")
    assert client.get(logo).status_code == 404


def test_unfinished_draft_only_previews_its_active_supplied_scene(unbranded):
    client, ws, _, brief = unbranded
    cid = brief.campaign_id
    photo = f"/campaigns/{cid}/sources/product-1/1x1"
    value = brief.model_dump(mode="json")
    value["brand"]["palette"].append("")
    product = value["products"][0]

    def persist():
        version = uuid4().hex
        write(
            ws.storage,
            cid,
            {"authored": {"brief": value}, "version": version, "composition_schema": 1},
        )
        return version

    version = persist()
    assert client.get(photo).status_code == 200
    paths = export_urls({"value": value, "version": version})
    response = client.post(paths["zip"], json=paths["body"])
    assert response.status_code == 422
    value["products"] = []
    value["brand"]["logo_path"] = ""
    persist()
    assert client.get(photo).status_code == 404
    assert client.get(f"/campaigns/{cid}/logo").status_code == 404
    value["products"] = [product]
    for role in ("concept", "prepared_product"):
        product["source"]["role"] = role
        persist()
        assert client.get(photo).status_code == 404
    product["source"]["role"] = "finished_scene"
    persist()
    ws.storage.path(product["source"]["path"]).write_bytes(b"damaged")
    assert client.get(photo).status_code == 404
