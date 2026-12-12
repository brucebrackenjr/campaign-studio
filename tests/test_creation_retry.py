"""A retry after a lost creation response reopens one saved workspace entry."""

from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from campaign_studio.app import create_app
from campaign_studio.config import Settings
from campaign_studio.sample import write_sample


@pytest.mark.parametrize("kind", ["campaigns", "import"])
def test_same_intent_survives_server_restart_and_new_intent_creates_again(tmp_path, kind):
    settings = Settings(data_dir=tmp_path / "runtime")
    key = str(uuid4())

    def submit(client, payload, intent):
        response = client.post(
            f"/api/motif/{kind}", json=payload, headers={"X-Creation-Id": intent}
        )
        assert response.status_code == 200, response.text
        return response.json()["campaign_id"]

    for attempt in range(2):
        app = create_app(settings, key_available=lambda: False)
        with TestClient(app, base_url="http://127.0.0.1") as client:
            client.headers["X-Campaign-Token"] = app.state.csrf
            if attempt == 0:
                payload = {"name": "New project"}
                if kind == "import":
                    _, fixture = write_sample(app.state.workspace.storage)
                    payload = fixture.model_dump(mode="json")
                first = submit(client, payload, key)
                version = client.get(f"/api/motif/campaigns/{first}").json()["version"]
            else:
                assert submit(client, payload, key) == first
                assert client.get(f"/api/motif/campaigns/{first}").json()["version"] == version
                assert submit(client, payload, str(uuid4())) != first
                assert submit(client, {**payload, "name": "Changed input"}, key) != first


def test_creation_session_changes_on_restart_but_workspace_identity_stays_local(tmp_path):
    from re import search

    def session(root, previous_token=None):
        app = create_app(Settings(data_dir=root), key_available=lambda: False)
        with TestClient(app, base_url="http://127.0.0.1") as client:
            shell = client.get("/").text
            identity = search(r'name="campaign-workspace" content="([0-9a-f]{64})"', shell)[1]
            assert str(root) not in shell
            assert f'content="{app.state.csrf}"' in shell
            if previous_token:
                result = client.post(
                    "/api/motif/campaigns",
                    json={"name": "Stale session"},
                    headers={"X-Campaign-Token": previous_token, "X-Creation-Id": str(uuid4())},
                )
                assert result.status_code == 403 and result.json()["code"] == "session"
                assert not client.get("/api/motif/workspace").json()["campaigns"]
            return identity, app.state.csrf

    original, token = session(tmp_path / "one")
    assert session(tmp_path / "one", token)[0] == original
    assert session(tmp_path / "two", token)[0] != original


def test_import_explains_unsupported_schema_version_without_echoing_input(tmp_path):
    app = create_app(Settings(data_dir=tmp_path), key_available=lambda: False)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        client.headers["X-Campaign-Token"] = app.state.csrf
        _, brief = write_sample(app.state.workspace.storage)
        payload = brief.model_dump(mode="json")
        payload["schema_version"] = "PRIVATE_UNSUPPORTED"
        result = client.post("/api/motif/import", json=payload)
        assert result.status_code == 422
        assert "PRIVATE_UNSUPPORTED" not in result.text
        (issue,) = result.json()["field_errors"]
        assert issue["path"] == ["schema_version"]
        assert "1" in issue["message"] and "schema_version" in issue["message"]
