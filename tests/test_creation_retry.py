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
