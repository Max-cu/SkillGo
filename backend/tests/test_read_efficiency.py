"""Compare batched HTTP reads with ordinary ORM serialization of the same rows."""

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

from sqlalchemy import event, select

from app import runtime_profile
from app.database import SessionLocal, engine
from app.models import (
    AgentConversation, AgentMessage, Favorite, JobEvent, JobStatus, Skill, SkillVersion,
    VersionStatus, Visibility, WorkflowJob, WorkflowJobMemory, WorkflowJobSkill,
)
from app.schemas import AgentConversationDetail, SkillDetail, VersionRead, WorkflowJobRead
from app.services import skill_read


@contextmanager
def query_budget(limit):
    statements = []

    def record(_conn, _cursor, sql, *_args):
        if sql.lstrip().upper().startswith("SELECT"):
            statements.append(sql)

    event.listen(engine, "before_cursor_execute", record)
    try:
        yield
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert len(statements) <= limit, f"{len(statements)} SELECTs for a budget of {limit}"


def seed(db, owner):
    conversation = AgentConversation(user_id=owner, title="Read comparison")
    db.add(conversation)
    db.flush()
    clock = datetime(2026, 1, 1, tzinfo=timezone.utc)
    for i in range(12):
        skill = Skill(slug=f"example-{i}", name=f"Example {i}", summary="Demo",
                      owner_id=owner, visibility=Visibility.PUBLIC, updated_at=clock + timedelta(days=i))
        db.add(skill)
        db.flush()
        db.add(Favorite(user_id=owner, skill_id=skill.id))
        for j in range(3):
            version = SkillVersion(
                skill=skill, version=f"1.{j}", created_by_id=owner, package_sha256="0" * 64,
                status=VersionStatus.PUBLISHED if j < 2 else VersionStatus.SUBMITTED,
                package_path="test", manifest={}, skill_md="Summarize the input.",
                created_at=clock + timedelta(seconds=j),
            )
            db.add(version)
            db.flush()
        timestamp = clock + timedelta(minutes=i)
        job = WorkflowJob(user_id=owner, skill_id=skill.id, skill_version_id=version.id,
                          instruction=f"Request {i}", execution_mode="sandbox_required",
                          status=JobStatus.SUCCEEDED, created_at=timestamp)
        db.add(job)
        db.flush()
        if i % 2:  # Include old jobs without a separate binding or memory row.
            db.add(WorkflowJobSkill(job_id=job.id, skill_id=skill.id, skill_version_id=version.id, position=1))
            db.add(WorkflowJobMemory(job_id=job.id, data={"plan": {"step": i}}))
        db.add(AgentMessage(user_id=owner, conversation_id=conversation.id, role="assistant",
                            kind="workflow", job_id=job.id, created_at=timestamp))
        for seq in (2, 1):
            db.add(JobEvent(job_id=job.id, sequence=seq, event_type="tool", status="succeeded",
                            title="Read", detail="", data={"operation": seq}))
    db.commit()
    return conversation.id


def test_batched_reads_preserve_full_payloads(client, user_headers, monkeypatch):
    def get(path):
        response = client.get("/api/v1/" + path, headers=user_headers)
        assert response.status_code == 200
        return response.json()

    owner = get("auth/me")["id"]
    with SessionLocal() as db:
        conversation_id = seed(db, owner)

    with SessionLocal() as db:
        skills = db.scalars(select(Skill).where(Skill.owner_id == owner).order_by(Skill.updated_at.desc())).all()
        catalog = [skill_read(item).model_dump(mode="json") for item in skills]
        top = skills[0]
        version_fields = [{key: getattr(version, key) for key in VersionRead.model_fields}
                          for version in top.versions]
        detail = SkillDetail(**skill_read(top).model_dump(), versions=version_fields).model_dump(mode="json")
        jobs = db.scalars(select(WorkflowJob).where(WorkflowJob.user_id == owner)
                          .order_by(WorkflowJob.created_at.desc())).all()
        history = [WorkflowJobRead.model_validate(job).model_dump(mode="json") for job in jobs]
        conversation = AgentConversationDetail.model_validate(
            db.get(AgentConversation, conversation_id)
        ).model_dump(mode="json")

    calls = 0
    detect = runtime_profile.detect_runtime_profile

    def counted(*args, **kwargs):
        nonlocal calls
        calls += 1
        return detect(*args, **kwargs)

    monkeypatch.setattr(runtime_profile, "detect_runtime_profile", counted)
    with query_budget(4):
        assert get("community/skills") == catalog
    with query_budget(5):
        assert get("skills/mine") == catalog
    assert calls == 0
    with query_budget(5):
        assert get("skills/" + detail["id"]) == detail
    assert calls == len(detail["versions"])
    public = get("community/skills/" + detail["slug"])
    assert public["versions"] == detail["versions"][:2]
    with query_budget(8):
        assert get("jobs") == history
    with query_budget(11):
        assert get("agent/conversations/" + conversation_id) == conversation
