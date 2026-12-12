"""Compare version upload and worker hand-off with scripted model and image boundaries."""
import asyncio
import io
import json
from dataclasses import replace
from types import SimpleNamespace
import zipfile

import pytest

from app import config, environment_capabilities, environment_preparation, sandbox_worker
from app.agent_bootstrap import refresh_environment, restored_memory, task_prefix
from app.database import SessionLocal
from app.model_gateway import ModelResult, OpenAICompatibleGateway, _parse_agent_tool_response
from app.models import JobStatus, PreparedEnvironment, SkillVersion, WorkflowJob
from app.sandbox_runtime import SandboxCommandResult
from test_orchestration import MemorySandbox
from test_workflow_jobs import create_version

IMAGE = "sha256:" + "c" * 64
GUIDE = """---
name: prepared-report
description: Generate the answer using the packaged Python script.
---
Run python3 scripts/report.py exactly once. Deliver /workspace/output/answer.txt.
"""


def package():
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        archive.writestr("SKILL.md", GUIDE)
        archive.writestr("requirements.txt", "six==1.17.0\n")
        archive.writestr("scripts/report.py", "import six\nfrom pathlib import Path\n"
                         "Path('/workspace/output/answer.txt').write_text(six.text_type(42))\n")
    return stream.getvalue()


def inventory():
    return dict(schema_version=1, image_id=IMAGE, python="3.12", architecture="x86_64",
                providers={}, python_imports_verified=True,
                python_distributions={"six": "1.17.0", **{f"library-{n}": "2.1.0" for n in range(200)}})


def attach_receipt(record, spec):
    # This same fixture also runs in the baseline checkout for the offline comparison.
    if hasattr(environment_capabilities, "probe_receipt"):
        record["probe_receipt"] = environment_capabilities.probe_receipt(record, spec)


def prepared_run(client, user_headers, owner_headers, monkeypatch):
    settings = replace(config.settings, sandbox_worker_enabled=True, environment_preparation_enabled=True,
                       environment_base_image=IMAGE, environment_minimal_base_image="")
    monkeypatch.setattr(config, "settings", settings)
    monkeypatch.setattr(environment_preparation, "settings", settings)
    monkeypatch.setattr("app.sandbox_agent_loop.delivery_only_job", lambda job: True)
    monkeypatch.setattr(sandbox_worker, "delivery_only_job", lambda job: True)
    _, uploaded = create_version(client, user_headers, slug="prepared-report", package=package())
    binding = uploaded["environment_preparation"]
    assert binding["status"] == "queued"
    with SessionLocal() as db:
        env = db.get(PreparedEnvironment, binding["digest"])
        assert "six==1.17.0" in env.spec["python_requirements"]
        observed = inventory()
        attach_receipt(observed, env.spec)
        env.status, env.image_id, env.inventory = "ready", IMAGE, observed
        db.commit()
    policy = client.patch(f"/api/v1/admin/skill-versions/{uploaded['id']}/skill-flow",
                          headers=owner_headers, json={"enabled": True})
    assert policy.status_code == 200
    job_id = client.post("/api/v1/jobs", headers=user_headers, data={
        "version_id": uploaded["id"], "instruction": "Please generate the answer."}).json()["id"]
    stats = {"probes": 0, "scans": 0, "calls": [], "events": []}

    class Sandbox(MemorySandbox):
        network_enabled = False
        container = SimpleNamespace(attrs={"Image": IMAGE, "HostConfig": {"ReadonlyRootfs": True}})

        def __init__(self, *args, **kwargs):
            super().__init__()
            assert kwargs["image_id"] == IMAGE
            self.files.clear()

        def __enter__(self):
            return self

        def __exit__(self, *args):
            pass

        def put_files(self, files):
            self.files.update({f"/workspace/{path}": content if isinstance(content, bytes) else content.read_bytes()
                               for path, content in files.items()})

        async def list_files(self, path):
            if path == "/workspace":
                stats["scans"] += 1
            return await super().list_files(path)

        async def command(self, argv, **kwargs):
            assert "pip" not in argv
            if argv[:3] == ["python3", "-I", "-c"]:
                stats["probes"] += 1
                return SandboxCommandResult(0, json.dumps(inventory()), "")
            if argv == ["python3", "scripts/report.py"]:
                stats["calls"].append("scripts/report.py")
                self.files["/workspace/output/answer.txt"] = b"42"
                return SandboxCommandResult(0, "done", "")
            return await super().command(argv, **kwargs)

    class Gateway(OpenAICompatibleGateway):
        def for_model(self, name):
            return self

        async def agent_step(self, *, messages):
            if not stats["calls"]:
                assert GUIDE.strip() in messages[0]["content"]
                assert "six==1.17.0" in messages[0]["content"]
                data = json.loads(messages[1]["content"])
                assert data["runtime_environment"]["prepared_dependencies"]["status"] == "ready"
                stats["inventory_in_prompt"] = "library-199" in messages[1]["content"]
                name = "command"
                args = {"argv": ["python3", "scripts/report.py"], "cwd": data["primary_skill_root"]}
            else:
                name, args = "finish", {"summary": "Done", "artifacts": ["/workspace/output/answer.txt"]}
            call = {"type": "function", "id": name, "function": {"name": name, "arguments": json.dumps(args)}}
            message = {"role": "assistant", "content": None, "tool_calls": [call]}
            calls, assistant = _parse_agent_tool_response(
                {"choices": [{"message": message, "finish_reason": "tool_calls"}]})
            return ModelResult({"action": name, **args}, "fixture", {},
                               assistant_message=assistant, tool_calls=tuple(calls))

    gateway = Gateway(connection=SimpleNamespace(context_tokens=48000, native_tools=True, model_name="fixture"))
    monkeypatch.setattr(sandbox_worker, "DockerSandbox", Sandbox)
    monkeypatch.setattr(sandbox_worker, "get_model_gateway", lambda: gateway)
    lease = sandbox_worker._claim_job("single-skill-test")
    assert lease and lease.job_id == job_id
    docker = SimpleNamespace(images=SimpleNamespace(get=lambda image: SimpleNamespace(id=image)))
    asyncio.run(sandbox_worker.execute_sandbox_job(job_id, docker, lease=lease))
    with SessionLocal() as db:
        job = db.get(WorkflowJob, job_id)
        assert job.status == JobStatus.SUCCEEDED, job.error_message
        assert job.memory.data["prepared_environment_digest"] == binding["digest"]
        assert job.artifacts[0].filename == "answer.txt"
        assert stats["calls"] == ["scripts/report.py"]
        for event in job.events:
            if event.event_type in {"reasoning", "tool"}:
                data = {key: val for key, val in (event.data or {}).items()
                        if key in ("operation", "turn", "tool", "context_budget", "error_code")}
                stats["events"].append({"event_type": event.event_type, "id": str(event.sequence),
                                        "status": event.status, "data": data})
    return stats


def test_prepared_skill_runs_its_script_without_reprobing(client, user_headers, owner_headers, monkeypatch):
    result = prepared_run(client, user_headers, owner_headers, monkeypatch)
    assert result["probes"] == result["scans"] == 0
    assert not result["inventory_in_prompt"]


def test_legacy_version_analyzes_original_zip_only_once(client, user_headers, monkeypatch):
    prep = environment_preparation
    monkeypatch.setattr(prep, "settings", replace(prep.settings, environment_preparation_enabled=False))
    original = package()
    _, version = create_version(client, user_headers, slug="legacy-report", package=original)
    monkeypatch.setattr(prep, "settings", replace(prep.settings, environment_preparation_enabled=True,
                                                  environment_base_image=IMAGE, environment_minimal_base_image=""))
    with SessionLocal() as db:
        skill = db.get(SkillVersion, version["id"])
        assert not skill.environment_binding
        from fastapi import HTTPException
        with pytest.raises(HTTPException, match="Skill"):
            prep.prepare_job_environment(db, [skill], read_package=lambda path: b"changed")
        env = prep.prepare_job_environment(db, [skill], read_package=lambda path: original)
        assert "six==1.17.0" in env.spec["python_requirements"]
        assert prep.prepare_job_environment(db, [skill], read_package=lambda path: pytest.fail("second read")) is env


def test_resume_uses_current_environment_but_preserves_original_instructions_and_history():
    old = {"environment": {"python": "old"}, "answers": ["answer"], "model_budget": {"tokens": 10}}
    current = {"environment": {"python": "current"}, "model_budget": {"tokens": 20}}
    job = SimpleNamespace(memory=SimpleNamespace(data=old), instruction="user text", input_files=[])
    contexts = [dict(root="/workspace/skill", name="test", version="1", skill_md=GUIDE, runtime_requirements={})]
    messages = task_prefix(job, contexts, [], delivery_only=True)
    messages.append({"role": "assistant", "content": "keep this"})
    job.memory.data = restored_memory(current, old)
    refresh_environment(messages, job, contexts, contracts=[{"workflows": {}}], delivery_only=True)
    assert messages[0]["content"].endswith(GUIDE)
    request = json.loads(messages[1]["content"])
    assert request["runtime_environment"] == current["environment"]
    assert request["job_instruction"] == "user text" and request["clarifications"] == ["answer"]
    assert messages[2]["content"] == "keep this"
    assert old["environment"]["python"] == "old" and job.memory.data["model_budget"] == {"tokens": 20}
    legacy = [{"role": "system", "content": "rules"}, {"role": "user", "content": "user text"}]
    refresh_environment(legacy, job, contexts, contracts=[], delivery_only=True)
    assert legacy[1]["content"] == "user text"


@pytest.mark.parametrize("change", ["stale", "mutable", "different_image", "old", "changed", "unknown",
                                    "revoked", "missing_import", "extra_mount", "multiple"])
def test_unverified_inventory_requires_live_probe(change):
    spec = environment_preparation.environment_spec([], IMAGE, python_imports=["six"])
    env = SimpleNamespace(spec=spec, image_id=IMAGE, inventory=inventory(), status="ready")
    attach_receipt(env.inventory, spec)
    attrs = {"Image": IMAGE, "HostConfig": {"ReadonlyRootfs": True}}
    sandbox = SimpleNamespace(container=SimpleNamespace(attrs=attrs), network_enabled=False)
    contexts = [{"runtime_requirements": {}}]
    reuse = environment_capabilities.reuse_image_probe
    result = reuse(sandbox, contexts, env)
    assert result and result["probe_source"] == "prepared_image" and result["network_enabled"] is False
    assert "network_enabled" not in env.inventory
    if change == "stale":
        env.spec["probe_digest"] = "old"
        attach_receipt(env.inventory, spec)
    elif change == "mutable":
        attrs["HostConfig"]["ReadonlyRootfs"] = False
    elif change == "different_image":
        attrs["Image"] = "other"
    elif change == "old":
        env.inventory.pop("probe_receipt")
    elif change == "changed":
        env.inventory["python_distributions"]["six"] = "0.0"
    elif change == "unknown":
        contexts[0]["runtime_requirements"]["declared_capabilities"] = ["unknown"]
    elif change == "revoked":
        env.status = "revoked"
    elif change == "missing_import":
        env.inventory["python_imports_verified"] = False
    elif change == "extra_mount":
        attrs["Mounts"] = [{"Destination": "/opt"}]
    elif change == "multiple":
        contexts.append({})
    assert reuse(sandbox, contexts, env) is None
