import hashlib
from dataclasses import replace
from datetime import timedelta

import jwt
import pytest

from app import artifact_preview as preview, config
from app.database import SessionLocal
from app.models import Artifact, Endpoint, WorkflowJob, utcnow
from app.storage import storage
from test_workflow_endpoints import deploy_endpoint, publish_sandbox_skill

HTML = b"<h1>Report</h1><script>alert(1)</script>"
ORIGIN = "https://reports.example.org:8443"


@pytest.fixture
def report(client, user_headers, owner_headers, monkeypatch):
    monkeypatch.setattr(config, "settings", replace(config.settings, sandbox_worker_enabled=True))
    _, version = publish_sandbox_skill(client, user_headers, owner_headers, slug="html-preview")
    endpoint = deploy_endpoint(client, user_headers, version, slug="html-preview-api")
    headers = {"X-SkillGo-Key": endpoint["api_key"], "Idempotency-Key": "preview"}
    path = "/api/v1/workflow-endpoints/html-preview-api/jobs"
    job = client.post(path, headers=headers, data={"instruction": "Generate HTML"}).json()["id"]
    with SessionLocal() as db:
        artifact = Artifact(job_id=job, user_id=endpoint["owner_id"], filename="报告.HTML",
                            content_type="text/html", size_bytes=len(HTML), verified=True, kind="result",
                            sha256=hashlib.sha256(HTML).hexdigest(),
                            storage_path=storage.put(f"artifacts/{job}/report.html", HTML))
        db.add(artifact)
        db.flush()
        suffix = f"/{job}/artifacts/{artifact.id}"
        db.commit()
    return path + suffix, headers, "/api/v1/jobs" + suffix, endpoint["id"]


def test_signed_preview_and_download(client, report, user_headers, owner_headers):
    path, headers, personal, _ = report
    assert client.post(path + "/preview-url").status_code in (401, 403, 404)
    assert client.post(personal + "/preview-url", headers=owner_headers).status_code == 404
    link = client.post(path + "/preview-url", headers=headers, json={"embed_origin": ORIGIN})
    assert "no-store" in link.headers["cache-control"]
    url = link.json()["preview_url"]
    ticket = url.split("=")[1]
    assert headers["X-SkillGo-Key"] not in url
    response = client.get(url)
    assert response.content == HTML
    assert response.headers["content-disposition"].startswith("inline;")
    assert response.headers["content-type"] == "text/html; charset=utf-8"
    assert "x-frame-options" not in response.headers
    policy = response.headers["content-security-policy"]
    assert f"frame-ancestors {ORIGIN}; sandbox allow-scripts;" in policy
    assert "script-src 'unsafe-inline'" in policy and "allow-same-origin" not in policy
    assert "connect-src 'none'" in policy and "default-src 'none'" in policy
    assert response.headers["referrer-policy"] == "no-referrer"
    assert client.get(url.split("?")[0], headers={"X-SkillGo-Preview-Ticket": ticket}).content == HTML
    download = client.get(path + "/download", headers=headers)
    assert download.content == HTML and download.headers["content-disposition"].startswith("attachment")
    assert client.get(personal + "/download", headers={"Authorization": "Bearer " + ticket}).status_code == 401
    link = client.post(personal + "/preview-url", headers=user_headers).json()
    assert "frame-ancestors 'self'" in client.get(link["preview_url"]).headers["content-security-policy"]


def test_preview_restrictions(client, report, monkeypatch):
    path, headers, _, endpoint = report
    for bad in ["*", "https://*.org", ORIGIN + "/path", ORIGIN + "; sandbox", "https://host:99999"]:
        assert client.post(path + "/preview-url", headers=headers, json={"embed_origin": bad}).status_code == 422
    monkeypatch.setattr(preview, "settings", replace(config.settings, preview_origins=(ORIGIN,)))
    assert client.post(path + "/preview-url", headers=headers, json={"embed_origin": "https://other.org"}).status_code == 403
    url = client.post(path + "/preview-url", headers=headers, json={"embed_origin": ORIGIN}).json()["preview_url"]
    base, ticket = url.split("=")
    claims = preview.verify(ticket)
    assert claims["exp"] - claims["iat"] == 15 * 86400
    expired = jwt.encode(dict(claims, exp=1), preview._key(), algorithm="HS256")
    for invalid in ("", ticket + "xxx", expired):
        assert client.get(base + "=" + invalid).status_code == 403
    with SessionLocal() as db:
        db.get(Endpoint, endpoint).api_key_hash = "rotated"
        db.commit()
    assert client.get(url).status_code == 403


def test_preview_retention(client, report, user_headers):
    _, _, path, _ = report
    url = client.post(path + "/preview-url", headers=user_headers).json()["preview_url"]
    with SessionLocal() as db:
        artifact = db.get(Artifact, path.split("/")[-1])
        artifact.filename = "report.txt"
        db.commit()
        assert client.post(path + "/preview-url", headers=user_headers).status_code == 415
        artifact.filename = "report.htm"
        artifact.purged_at = utcnow()
        db.commit()
    assert client.get(url).status_code == 410


def test_link_expires_with_job_not_request(client, report, user_headers):
    _, _, path, _ = report
    with SessionLocal() as db:
        job = db.get(WorkflowJob, path.split("/")[-3])
        finished = utcnow() - timedelta(days=12)
        job.finished_at = finished
        db.commit()
        link = client.post(path + "/preview-url", headers=user_headers).json()
        claims = preview.verify(link["preview_url"].split("=")[1])
        assert claims["exp"] == int((finished + timedelta(days=15)).timestamp())
        job.finished_at = utcnow() - timedelta(days=16)
        db.commit()
    assert client.get(link["preview_url"]).status_code == 410
    assert client.post(path + "/preview-url", headers=user_headers).status_code == 410
