from sqlalchemy import event, select

from app.database import SessionLocal, engine
from app.models import JobEvent, JobStatus, WorkflowJob
from test_workflow_jobs import create_version, sandbox_skill_zip


def test_scoped_history_queries_and_incremental_feed(client, user_headers, owner_headers):
    _, version = create_version(client, user_headers, slug="agent-studio", package=sandbox_skill_zip())
    job = client.post("/api/v1/jobs", headers=user_headers,
                      data={"version_id": version["id"], "instruction": "Review 100% 完成度"}).json()
    job_id = job["id"]
    with SessionLocal() as db:
        row = db.get(WorkflowJob, job_id)
        row.status = JobStatus.RUNNING
        last = row.events[-1].sequence
        row.events[-1].status = "succeeded"
        db.add(JobEvent(job_id=job_id, sequence=last+1, event_type="tool", status="running",
                        title="Prepare", detail="large"*3000))
        db.commit()

    queries = []
    def capture(conn, cursor, statement, parameters, context, executemany):
        queries.append(statement.lower())

    event.listen(engine, "before_cursor_execute", capture)
    try:
        result = client.get("/api/v1/jobs/overview", params={"group": "active", "q": "AGENT"},
                            headers=user_headers).json()
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert result["items"][0]["id"] == job_id
    assert result["counts"]["active"] == result["counts"]["all"] == 1
    assert not any("job_events" in sql or "workflow_job_memories" in sql for sql in queries)
    assert "events" not in result["items"][0]
    for query, count in [("100%", 1), ("100_", 0), ("完成度", 1), ("unrelated", 0)]:
        page = client.get("/api/v1/jobs/overview", params={"q": query}, headers=user_headers).json()
        assert page["counts"]["all"] == count
    assert not client.get("/api/v1/jobs/overview?offset=1", headers=user_headers).json()["items"]
    assert not client.get("/api/v1/jobs/overview", headers=owner_headers).json()["items"]
    assert client.get("/api/v1/jobs/overview?limit=500", headers=user_headers).status_code == 422
    path = f"/api/v1/jobs/{job_id}/progress"
    assert client.get(path, headers=owner_headers).status_code == 404
    assert client.get(path + "?after=2&watch=3", headers=user_headers).status_code == 422
    assert client.get(path + "?after=2" + "&watch=1"*33, headers=user_headers).status_code == 422
    update = client.get(path, headers=user_headers, params={"after": last, "watch": last}).json()
    assert [e["sequence"] for e in update["events"]] == [last, last+1]
    assert update["events"][0]["status"] == "succeeded"
    assert "message_content" not in update and "instruction" not in update
    with SessionLocal() as db:
        db.scalar(select(JobEvent).where(JobEvent.job_id == job_id, JobEvent.sequence == last+1)).status = "failed"
        db.commit()
    assert not client.get(path, params={"after": last+1}, headers=user_headers).json()["events"]
    watched = client.get(path, params={"after": last+1, "watch": last+1}, headers=user_headers).json()
    assert watched["events"][0]["status"] == "failed"
    full = client.get("/api/v1/jobs/" + job_id, headers=user_headers).json()
    assert len(full["events"]) == last+1
