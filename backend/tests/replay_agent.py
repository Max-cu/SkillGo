"""Explicitly run with pytest in a disposable checkout. Only synthetic data is exported."""
import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.database import SessionLocal
from app.model_gateway import ModelResult, OpenAICompatibleGateway, _parse_agent_tool_response
from app.models import WorkflowJob
from app.sandbox_agent_loop import _run_agent_loop
from app.sandbox_runtime import SandboxCommandResult, SandboxRuntimeError
from test_orchestration import MemorySandbox
from test_single_skill_runtime import prepared_run
from test_workflow_jobs import create_version, sandbox_skill_zip


class EndOfScript(Exception):
    pass


def test_prepared_recording(client, user_headers, owner_headers, monkeypatch):
    sample = prepared_run(client, user_headers, owner_headers, monkeypatch)
    Path("prepared-48000.json").write_text(json.dumps(sample, ensure_ascii=False), encoding="utf-8")


def scripted_calls(turn, *actions):
    message = {"role": "assistant", "content": None, "tool_calls": [
        {"type": "function", "id": f"t{turn}_{i}", "function": {
            "name": action["action"], "arguments": json.dumps({k: v for k, v in action.items() if k != "action"})
        }} for i, action in enumerate(actions)]}
    calls, assistant = _parse_agent_tool_response(
        {"choices": [{"message": message, "finish_reason": "tool_calls"}]})
    return ModelResult(actions[0], "fixture", {}, assistant_message=assistant, tool_calls=tuple(calls))


@pytest.mark.parametrize("scenario,budget", [
    ("recall", 22000), ("recall", 30000), ("recall", 48000), ("failed", 30000), ("invalid", 30000),
])
def test_capture_replay(client, user_headers, scenario, budget):
    _, version = create_version(client, user_headers, slug="worker-replay", package=sandbox_skill_zip())
    request = client.post("/api/v1/jobs", headers=user_headers,
                          data={"version_id": version["id"], "instruction": "prepare report"}).json()
    log = "".join(f"row {n:04}   account={70000+n}   balance={n*5:05}   reconcile=OK\n" for n in range(840))
    marker = "row 0420"
    log = log.replace("row 0420   account=70420   balance=02100   reconcile=OK",
                      "row 0420   account=70420   balance=02100   reconcile=REVIEW")
    sample = {"bytes": len(log.encode()) if scenario == "recall" else 0, "error": "", "excerpt": "", "replies": []}

    class Sandbox(MemorySandbox):
        async def command(self, argv, **kwargs):
            self.calls.append(argv)
            if scenario == "failed" and argv == ["prepare"]:
                return SandboxCommandResult(1, "", "Required column missing")
            return SandboxCommandResult(0, log if scenario == "recall" else "ok", "")

    class Gateway(OpenAICompatibleGateway):
        turn = 0

        def __init__(self):
            super().__init__(connection=SimpleNamespace(context_tokens=budget, native_tools=True, model_name="fixture"))

        async def agent_step(self, *, messages):
            self.turn += 1
            if self.turn == 1:
                actions = [{"action": "command", "argv": ["prepare"]}]
                if scenario != "recall":
                    actions.append({"action": "command", "argv": [] if scenario == "invalid" else ["export"]})
                return scripted_calls(self.turn, *actions)
            replies = [json.loads(m["content"])["payload"] for m in messages if m["role"] == "tool"]
            payload = replies[-1]
            sample["replies"] = [{k: row[k] for k in ("ok", "exit_code", "skipped", "error_code",
                                  "context_excerpt", "historical", "source_operation") if k in row} for row in replies]
            if self.turn == 2 and scenario == "recall":
                if payload.get("context_excerpt"):
                    return scripted_calls(self.turn, {"action": "recall_result", "operation": 1,
                                          "offset": json.dumps(log).index(marker) - 60, "limit": 320})
                assert "reconcile=REVIEW" in payload["stdout"]
            if self.turn == 3:
                assert payload["historical"] and "reconcile=REVIEW" in payload["content"]
                sample["excerpt"] = payload["content"]
            raise EndOfScript

    sandbox = Sandbox()
    with SessionLocal() as db:
        job = db.get(WorkflowJob, request["id"])
        job.follow_skill_flow = True
        try:
            asyncio.run(_run_agent_loop(db, job, sandbox, gateway=Gateway(), job_cancelled=lambda: False,
                skill_contexts=[{"name": "Test", "version": "1", "root": "/workspace/skill",
                                 "skill_md": "Check output", "runtime_requirements": {}}]))
        except EndOfScript:
            pass
        except SandboxRuntimeError as exc:
            if exc.code != "AGENT_CONTEXT_LIMIT":
                raise
            sample["error"] = exc.code
        sample["calls"] = [argv[0] for argv in sandbox.calls]
        sample["events"] = []
        for event in job.events:
            if event.event_type not in {"reasoning", "tool"}:
                continue
            data = {key: val for key, val in (event.data or {}).items()
                    if key in ("operation", "turn", "tool", "skipped", "context_budget", "error_code")}
            sample["events"].append({"event_type": event.event_type, "id": str(event.sequence),
                                     "status": event.status, "data": data})
    Path(f"{scenario}-{budget}.json").write_text(json.dumps(sample, ensure_ascii=False), encoding="utf-8")
