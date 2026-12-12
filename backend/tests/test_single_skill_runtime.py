"""Invariants for prepared images, checkpoints and older Skill packages."""
import json
from dataclasses import replace
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app import environment_capabilities, environment_preparation
from app.agent_bootstrap import refresh_environment, restored_memory, task_prefix
from app.database import SessionLocal
from app.models import SkillVersion
from single_skill_fixture import GUIDE, IMAGE, attach_receipt, inventory, package, prepared_run
from test_workflow_jobs import create_version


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
