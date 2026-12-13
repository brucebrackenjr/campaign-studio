"""Source assets have readable, stable names without weakening owned-file access."""

import asyncio
import base64
import hashlib
import io
import re
import sqlite3
import threading
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import PurePosixPath
from urllib.parse import quote

import httpx
import pytest
from campaign_fixtures import authored_edit
from PIL import Image

from campaign_studio.bundled import install_campaigns
from campaign_studio.cleanup import Cleanup
from campaign_studio.intake import Intake
from campaign_studio.projects import valid_upload_name
from campaign_studio.provider import OpenAIImages
from campaign_studio.runner import Runner
from campaign_studio.storage import asset_component
from campaign_studio.workspace import ActionError

pytest_plugins = ["test_web_workflow"]


def image_bytes():
    stream = io.BytesIO()
    Image.new("RGB", (20, 20), "darkgreen").save(stream, format="PNG")
    return stream.getvalue()


def test_upload_labels_are_readable_unique_owned_and_served(ui):
    client, workspace = ui
    campaign, _ = Intake(workspace.storage).new()
    payload = image_bytes()
    refs = []
    for label, role in [
        ("Leaflight lantern", "product"),
        ("Leaflight lantern", "product"),
        ("Copperleaf wind sculpture", "product"),
        ("Bridle & Bough logo", "logo"),
        ("../雪のランタン\\extra:<script>#%", "product"),
    ]:
        response = client.post(
            "/api/uploads",
            content=payload,
            headers={
                "content-type": "image/png",
                "X-Campaign-Id": campaign,
                "X-Image-Role": role,
                "X-Asset-Name": quote(label, safe=""),
            },
        )
        assert response.status_code == 200, response.text
        upload = response.json()
        ref = upload["reference"]
        name = PurePosixPath(ref).name
        assert name.startswith(asset_component(label, "Image") + "-")
        assert re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{32}\.png", name)
        assert valid_upload_name(name)
        assert workspace.storage.project(campaign).upload_name(ref) == name
        assert client.get(upload["url"]).content == payload
        assert workspace.storage.path(ref).read_bytes() == payload
        assert ref not in refs
        refs.append(ref)
    with workspace.storage.connect() as db:
        assert db.execute("SELECT count(*) FROM uploads").fetchone()[0] == 5
        assert all(
            db.execute("SELECT campaign_id FROM file_owners WHERE reference=?", (ref,)).fetchone()[
                0
            ]
            == campaign
            for ref in refs
        )
    folder = workspace.storage.path(workspace.storage.project(campaign).ref("Assets"))
    assert {p.name for p in folder.iterdir()} == {"Brand", "Products"}
    assert len(list(folder.rglob("*.png"))) == 5


def test_legacy_upload_names_remain_readable_without_uncontrolled_paths(ui):
    client, workspace = ui
    campaign, _ = Intake(workspace.storage).new()
    project = workspace.storage.project(campaign)
    name = "a" * 32 + ".png"
    ref = project.ref("Assets/Products/" + name)
    payload = image_bytes()
    project.write(ref, payload)
    with workspace.storage.connect() as db:
        db.execute("INSERT INTO uploads(name,reference) VALUES (?,?)", (name, ref))
    assert project.upload_name(ref) == name
    assert client.get("/uploads/" + name).content == payload
    for unsafe in ["../" + name, "../Lantern-" + name, "NUL-" + name, "x/" + name]:
        assert not valid_upload_name(unsafe)
    # A plausible name alone never authorizes a file.
    missing = "Lantern-" + "b" * 32 + ".png"
    assert client.get("/uploads/" + missing).status_code == 404


def test_real_bundled_assets_use_names_and_autosaves_do_not_rename_or_copy(ui):
    client, workspace = ui
    receipt = asyncio.run(install_campaigns(workspace))
    assert receipt["state"] == "complete"
    intake = Intake(workspace.storage)
    refs = []
    supplied_campaign = None
    for entry in receipt["campaigns"]:
        campaign = entry["id"]
        brief = intake.read(campaign)["value"]
        expected = [brief["brand"]["name"] + " logo"]
        expected.extend(p["name"] for p in brief["products"] if p["source"]["role"] != "concept")
        if len(brief["products"]) == 5:
            supplied_campaign = campaign
        # A paid-source plan can use its frozen Inputs copies. Check the user-visible
        # original Assets names, and independently verify the current source references.
        current_refs = [brief["brand"]["logo_path"]] + [
            p["source"]["path"] for p in brief["products"] if p["source"]["role"] != "concept"
        ]
        assert all(workspace.storage.path(ref).is_file() for ref in current_refs)
        for ref, label in zip(current_refs, expected, strict=True):
            assert PurePosixPath(ref).name.startswith(asset_component(label, "Image") + "-")
        current = client.get(f"/api/motif/campaigns/{campaign}")
        assert current.status_code == 200, current.text
        assert len(current.json()["manifest"]["outputs"]) == len(brief["products"]) * 6
        with workspace.storage.connect() as db:
            uploaded = [
                row[0]
                for row in db.execute(
                    "SELECT u.reference FROM uploads u JOIN file_owners f "
                    "ON f.reference=u.reference WHERE f.campaign_id=?",
                    (campaign,),
                )
            ]
        assert len(uploaded) == len(expected)
        for label in expected:
            ref = next(
                ref
                for ref in uploaded
                if PurePosixPath(ref).name.startswith(asset_component(label, "Image") + "-")
            )
            name = PurePosixPath(ref).name
            assert valid_upload_name(name)
            assert intake.uploaded_path(name) == workspace.storage.path(ref)
            assert client.get("/uploads/" + quote(name, safe="")).status_code == 200
            refs.append(ref)
    assert len(refs) == 9  # Five Autumn photos, two Winter photos, and their two logos.
    before = {
        ref: hashlib.sha256(workspace.storage.path(ref).read_bytes()).hexdigest() for ref in refs
    }
    campaign = supplied_campaign
    assert campaign is not None
    for index in range(5):
        edit = authored_edit(client, campaign)
        edit["authored"]["brief"]["audience"] = f"Named-image autosave check {index}"
        response = client.post(f"/api/motif/campaigns/{campaign}/authored", json=edit)
        assert response.status_code == 200, response.text
    assert before == {
        ref: hashlib.sha256(workspace.storage.path(ref).read_bytes()).hexdigest() for ref in refs
    }
    with workspace.storage.connect() as db:
        assert {row[0] for row in db.execute("SELECT reference FROM uploads")} == set(refs)
        assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert not list(workspace.storage.root.glob("Campaigns/*/Outputs"))
    assert not list(workspace.storage.root.glob("Campaigns/*/Exports"))


def test_asset_stems_remove_spaces_symbols_and_keep_collision_suffixes():
    assert asset_component("Bridle & Bough logo") == "bridle-bough-logo"
    assert asset_component("Leaflight   lantern") == "leaflight-lantern"
    assert asset_component("Café / bowl (large)") == "cafe-bowl-large"
    assert asset_component("..", "Product image") == "product-image"
    assert asset_component("CON") == "image-con"
    assert valid_upload_name("Earlier Brand & Logo-" + "c" * 32 + ".png")


def test_long_matching_product_labels_keep_their_frozen_input_identity(ui):
    from campaign_studio.planning import make_plan
    from campaign_studio.sample import write_sample

    _, workspace = ui
    _, brief = write_sample(workspace.storage)
    for product in brief.products:
        product.name = "A" * 80
    plan = make_plan(brief, workspace.storage)
    run_id = workspace.state.create(plan, 0)
    frozen = workspace.state.plan(run_id, current=False)
    names = [
        PurePosixPath(asset.reference).name
        for key, asset in frozen.assets.items()
        if key.startswith("products/")
    ]
    assert len(names) == len(brief.products) == len(set(names))
    assert all(re.fullmatch(r"a{80}-[a-f0-9]{12}\.png", name) for name in names)
    assert all(
        workspace.storage.path(asset.reference).is_file() for asset in frozen.assets.values()
    )


@pytest.mark.parametrize("role", ["product", "logo"])
def test_display_names_stay_separate_from_owned_names_and_legacy_rows(ui, role):
    client, workspace = ui
    campaign, _ = Intake(workspace.storage).new()
    name = "Neige 雪 #1.png"
    response = client.post(
        "/api/uploads",
        content=image_bytes(),
        headers={
            "content-type": "image/png",
            "X-Campaign-Id": campaign,
            "X-Image-Role": role,
            "X-Asset-Name": "Lantern",
            "X-Original-Filename": quote("C:\\folder\\\u202e" + name, safe=""),
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data["display_name"] == name
    assert name not in data["reference"]
    with workspace.storage.connect() as db:
        assert (
            db.execute(
                "SELECT display_name FROM uploads WHERE reference=?", (data["reference"],)
            ).fetchone()[0]
            == name
        )
    assert client.get(data["url"]).content == image_bytes()
    assert "display_name" not in Intake(workspace.storage).upload(
        image_bytes(), "image/png", campaign, "product", "Lantern"
    )


def test_original_photo_label_follows_a_planned_copy_and_a_second_plan(ui):
    client, workspace = ui
    receipt = asyncio.run(install_campaigns(workspace))
    intake = Intake(workspace.storage)
    campaign = next(
        entry["id"]
        for entry in receipt["campaigns"]
        if len(intake.read(entry["id"])["value"]["products"]) == 3
    )
    edit = authored_edit(client, campaign)
    product = edit["authored"]["brief"]["products"][0]
    payload = workspace.storage.path(product["source"]["path"]).read_bytes()
    brand = edit["authored"]["brief"]["brand"]
    logo = workspace.storage.path(brand["logo_path"]).read_bytes()
    logo_name = "Ranch 👩‍🚀.png"
    brand["logo_path"] = intake.upload(
        logo, "image/png", campaign, "logo", "Ranch", original_filename=logo_name
    )["reference"]
    name = "Toboggan 2026 #2.png"
    uploaded = intake.upload(
        payload, "image/png", campaign, "product", "Winter", original_filename=name
    )
    product["source"]["path"] = uploaded["reference"]
    url = f"/api/motif/campaigns/{campaign}"
    for i in range(2):
        edit["authored"]["brief"]["audience"] = f"Winter visitors {i}"
        saved = client.post(url + "/authored", json=edit)
        assert saved.status_code == 200, saved.text
        plan = client.post(url + "/plan", json={"version": saved.json()["version"]})
        assert plan.status_code == 200, plan.text
        current = client.get(url).json()
        ref = current["value"]["products"][0]["source"]["path"]
        assert "/Inputs/products/" in ref
        assert current["photo_names"][ref] == name
        logo_ref = current["value"]["brand"]["logo_path"]
        assert current["photo_names"][logo_ref] == logo_name
        assert logo_name not in str(plan.json()["plan"])
        assert logo_name not in str(current["manifest"])
        assert name not in str(plan.json()["plan"])
        assert name not in str(current["manifest"])
        assert name not in str(current["value"])
        edit = authored_edit(client, campaign)


def test_photo_display_name_preserves_joined_emoji_without_direction_controls():
    from campaign_studio.intake import _photo_display_name

    assert _photo_display_name("folder/\u202eCrew 👩‍🚀.png") == "Crew 👩‍🚀.png"
    assert _photo_display_name("a\u200bb\u2066.png") == "ab.png"


def test_simultaneous_estimates_share_one_result_while_first_is_saving(ui, monkeypatch):
    client, workspace = ui
    receipt = asyncio.run(install_campaigns(workspace))
    intake = Intake(workspace.storage)
    cid = next(
        item["id"]
        for item in receipt["campaigns"]
        if len(intake.read(item["id"])["value"]["products"]) == 3
    )
    edit = authored_edit(client, cid)
    edit["authored"]["brief"]["products"][0]["source"]["provenance"]["label"] = "Winter photo"
    saved = client.post(f"/api/motif/campaigns/{cid}/authored", json=edit)
    assert saved.status_code == 200
    version = intake.read(cid)["version"]
    # Both requests read the same version. Let the second reach the write
    # while the first holds the runner lock and has yet to record its result.
    read = workspace.current_composition
    capture = workspace.state.freeze_inputs
    ready = threading.Barrier(2, timeout=10)
    saving = threading.Event()
    release = threading.Event()

    def snapshot(*args, **kwargs):
        result = read(*args, **kwargs)
        if ready.wait():
            assert saving.wait(10)
        return result

    def pause(*args, **kwargs):
        saving.set()
        assert release.wait(10)
        return capture(*args, **kwargs)

    monkeypatch.setattr(workspace, "current_composition", snapshot)
    monkeypatch.setattr(workspace.state, "freeze_inputs", pause)
    with ThreadPoolExecutor(max_workers=2) as pool:
        requests = [pool.submit(intake.prepare, cid, version, workspace) for _ in range(2)]
        try:
            assert saving.wait(10)
            wait(requests, timeout=0.25, return_when=FIRST_COMPLETED)
        finally:
            release.set()
        first, second = [request.result(timeout=10) for request in requests]
    assert first == second
    (run,) = workspace.runs(cid)
    assert not workspace.state.attempts(run["id"])


@pytest.mark.parametrize("phase", ["before_snapshot", "after_snapshot"])
def test_overlapping_estimates_reuse_only_the_same_saved_brief(ui, monkeypatch, phase):
    client, workspace = ui
    receipt = asyncio.run(install_campaigns(workspace))
    intake = Intake(workspace.storage)
    cid = next(
        item["id"]
        for item in receipt["campaigns"]
        if len(intake.read(item["id"])["value"]["products"]) == 3
    )
    endpoint = f"/api/motif/campaigns/{cid}/authored"

    def edit_credit(label):
        edit = authored_edit(client, cid)
        edit["authored"]["brief"]["products"][0]["source"]["provenance"]["label"] = label
        saved = client.post(endpoint, json=edit)
        assert saved.status_code == 200, saved.text
        return intake.read(cid)["version"]

    version = edit_credit("Winter photographer")
    snapshot = workspace.current_composition
    finished = []

    def during_open(*args, **kwargs):
        # The departing tab finishes an estimate while the reloaded page
        # prepares the same inputs. Exercise both sides of its snapshot.
        monkeypatch.setattr(workspace, "current_composition", snapshot)
        if phase == "before_snapshot":
            finished.append(intake.prepare(cid, version, workspace))
        result = snapshot(*args, **kwargs)
        if phase == "after_snapshot":
            finished.append(intake.prepare(cid, version, workspace))
        return result

    monkeypatch.setattr(workspace, "current_composition", during_open)
    result = intake.prepare(cid, version, workspace)
    assert finished == [result]
    (run,) = workspace.runs(cid)
    assert not workspace.state.attempts(run["id"])
    newer = edit_credit("Another photographer")
    with pytest.raises(ActionError) as refusal:
        intake.prepare(cid, version, workspace)
    assert refusal.value.status == 409
    assert intake.read(cid)["version"] == newer


def test_estimates_share_verified_photos_and_commit_with_the_campaign(ui):
    client, workspace = ui
    receipt = asyncio.run(install_campaigns(workspace))
    intake = Intake(workspace.storage)
    cid = next(
        item["id"]
        for item in receipt["campaigns"]
        if len(intake.read(item["id"])["value"]["products"]) == 3
    )
    state = workspace.state
    root = workspace.storage.path(workspace.storage.project(cid).ref("Runs"))
    before = {p: p.read_bytes() for p in root.rglob("*") if p.is_file()}
    assert len(before) == 3
    endpoint = f"/api/motif/campaigns/{cid}"
    original = authored_edit(client, cid)["authored"]["brief"]["products"][0]["source"]
    for mode in ("concept", "photo", "concept", "photo"):
        edit = authored_edit(client, cid)
        product = edit["authored"]["brief"]["products"][0]
        edit["authored"].setdefault("form_drafts", {})["product_images"] = {product["id"]: original}
        product["source"] = (
            original
            if mode == "photo"
            else {
                "role": "concept",
                "imagery_absent": True,
                "description": "A fictional toboggan",
                "provenance": original["provenance"],
            }
        )
        saved = client.post(endpoint + "/authored", json=edit)
        assert saved.status_code == 200, saved.text
        old = workspace.run_for(cid)
        proposed = intake.read(cid)
        if mode == "concept":
            with workspace.storage.connect() as db:
                db.execute(
                    "CREATE TRIGGER fail_estimate BEFORE UPDATE ON campaign_drafts "
                    "BEGIN SELECT RAISE(FAIL,'controlled estimate failure'); END"
                )
            with pytest.raises(sqlite3.IntegrityError, match="controlled estimate failure"):
                intake.prepare(cid, proposed["version"], workspace)
            with workspace.storage.connect() as db:
                db.execute("DROP TRIGGER fail_estimate")
            assert workspace.runs(cid) == [old]
            assert intake.read(cid) == proposed
        result = intake.prepare(cid, proposed["version"], workspace)
        assert result == intake.prepare(cid, proposed["version"], workspace)
        assert len(result.generation_products) == (1 if mode == "photo" else 2)
        (run,) = workspace.runs(cid)
        assert run["id"] != old["id"] and run["state"] == "planned"
        assert not state.attempts(run["id"])
        assert {p: p.read_bytes() for p in root.rglob("*") if p.is_file()} == before
        assert len(list(root.iterdir())) == 1
    # A real production path with a mock transport must still reserve and
    # record the request, save its result, and preserve its receipt.
    state.confirm(run["id"], result.digest)
    requests = []

    def respond(request):
        requests.append(request)
        (attempt,) = state.attempts(run["id"])
        assert attempt["state"] == "dispatching"
        assert workspace.storage.path(attempt["source_ref"]).parent.is_dir()
        master = io.BytesIO()
        Image.new("RGB", (1920, 1920), "darkgreen").save(master, format="PNG")
        payload = master.getvalue()
        return httpx.Response(
            200,
            json={
                "created": 1,
                "data": [{"b64_json": base64.b64encode(payload).decode()}],
                "usage": {"input_tokens": 12, "output_tokens": 34, "total_tokens": 46},
            },
        )

    provider = OpenAIImages("synthetic-test-credential", transport=httpx.MockTransport(respond))
    manifest = asyncio.run(Runner(state).execute(run["id"], provider))
    assert manifest["complete"] and len(requests) == 1
    with workspace.storage.connect() as db:
        state.retire_estimate(db, cid, run["id"])
        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    (attempt,) = state.attempts(run["id"])
    assert attempt["state"] == "decoded"
    assert state.campaign_metrics(cid)["attempted_requests"] == 1
    assert all(p.read_bytes() == data for p, data in before.items())
    cleanup = Cleanup(state)
    preview = cleanup.preview_campaign(cid)
    assert cleanup.delete_campaign(cid, preview["token"])["state"] == "complete"
    assert not root.exists()
