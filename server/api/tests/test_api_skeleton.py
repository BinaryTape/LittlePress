from fastapi.testclient import TestClient

from littlepress_api.core.config import Settings
from littlepress_api.core.versioning import load_workflow_version
from littlepress_api.main import create_app


TOKEN = "lp_live_skeleton_000001"
SETTINGS = Settings(
    token=TOKEN
)
client = TestClient(create_app(SETTINGS))
AUTH = {"Authorization": f"Bearer {TOKEN}"}
WORKFLOW_VERSION = load_workflow_version()


def test_health_endpoint_reports_api_service() -> None:
    response = client.get("/health")

    assert response.status_code == 200
    payload = response.json()
    assert payload == {
        "status": "ok",
        "service": "cloud-platform",
        "workflow_version": WORKFLOW_VERSION,
        # No model configured: the offline engine only.
        "model_count": 0,
        "defaults": {"widget": None, "report": None},
    }


def test_no_model_file_exposes_an_empty_model_catalog() -> None:
    response = client.get("/v1/models", headers=AUTH)

    assert response.status_code == 200
    assert response.json() == {
        "models": [],
        "defaults": {"widget": None, "report": None},
    }
