"""Replay the actual Worker loop without a live model or Docker daemon."""
import asyncio
from copy import deepcopy
import json
from types import SimpleNamespace

import pytest
from jsonschema import validate

from app.agent_context import estimate_tokens, project_context
from app.agent_policy import AgentExecutionState
from app.database import SessionLocal
from app.durable_checkpoint import bounded_snapshot_state, state_to_json, state_from_json
from app.model_gateway import ModelResult, SANDBOX_AGENT_TOOLS, _parse_agent_tool_response, OpenAICompatibleGateway
from app.models import WorkflowJob
from app.result_memory import MAX_BYTES, MAX_RESULTS, recall_result, compact_exchange
from app.sandbox_agent_loop import _run_agent_loop, _tool_result
from app.sandbox_runtime import SandboxCommandResult
from app.sandbox_tool_registry import validate_agent_action
from test_orchestration import MemorySandbox
from test_workflow_jobs import create_version, sandbox_skill_zip


def native(*actions):
    message = {"role": "assistant", "content": None, "reasoning_content": "private fixture",
               "tool_calls": [{"type": "function", "id": f"op{i}", "function": {
                   "name": action["action"], "arguments": json.dumps({k: v for k, v in action.items() if k != "action"})
               }} for i, action in enumerate(actions)]}
    return {"choices": [{"message": message, "finish_reason": "tool_calls"}]}


def test_duplicate_or_incomplete_turn_never_reaches_dispatch():
    payload = native({"action": "command", "argv": ["first"]}, {"action": "command", "argv": ["second"]})
    calls = payload["choices"][0]["message"]["tool_calls"]
    calls[1]["id"] = calls[0]["id"]
    with pytest.raises(ValueError, match="duplicate"):
        _parse_agent_tool_response(payload)
    calls[1]["id"] = "second"
    payload["choices"][0]["finish_reason"] = "length"
    with pytest.raises(ValueError, match="incomplete"):
        _parse_agent_tool_response(payload)


def test_result_windows_are_task_local_and_survive_checkpoint_without_becoming_verification():
    state = AgentExecutionState(1)
    original = {"stdout": "甲🙂乙\n" * 800, "stderr": "", "exit_code": 0}
    state.record({"action": "command", "argv": ["make"]}, original, operation=1)
    state.record({"action": "write_file", "path": "/workspace/work/x"}, {"ok": True}, operation=2)
    assert "甲" not in state.checkpoint()
    state = state_from_json(json.loads(json.dumps(state_to_json(state))))
    params = {"action": "recall_result", "operation": 1, "limit": 193}
    function = next(t["function"] for t in SANDBOX_AGENT_TOOLS if t["function"]["name"] == "recall_result")
    validate({"operation": 1, "limit": 193}, function["parameters"])
    pieces = []
    while True:
        assert not validate_agent_action(params)
        result = recall_result(state.result_memory, params, state.mutation_epoch)
        assert result["historical"] and result["workspace_changed"]
        pieces.append(result["content"])
        if result["next_offset"] is None:
            break
        params["offset"] = result["next_offset"]
    assert json.loads("".join(pieces)) == original
    state.record(params, result, operation=3)
    assert state.validation is None and state.verification is None and len(state.result_memory) == 1
    assert not recall_result(AgentExecutionState(1).result_memory, params, 0)["ok"]


@pytest.mark.parametrize("bad", [{"operation": False}, {"operation": 0}, {"limit": 4001},
                                  {"offset": -1}, {"path": "ignored"}, {"limit": None}])
def test_recall_validates_windows(bad):
    assert validate_agent_action({"action": "recall_result", "operation": 1, **bad})


def test_read_only_inspections_and_large_writes_do_not_fill_checkpoint_keys():
    state = AgentExecutionState(1)
    for i in range(70):
        state.record({"action": "read_file", "path": f"/workspace/work/{i}"}, {"ok": True, "content": "x"})
    assert len(state._observation_cache) <= 32
    data = "unique-body" * 2000
    write = {"action": "write_file", "path": "/workspace/work/test", "content": data}
    state.record(write, {"ok": True, "bytes": len(data)})
    assert data not in json.dumps(state_to_json(state))


def test_recall_eviction_respects_bytes_and_entry_count():
    state = AgentExecutionState(1)
    for n in range(1, 80):
        state.record({"action": "command", "argv": ["echo"]},
                     {"exit_code": 0, "stdout": "结" * (15000 if n < 40 else 3)}, operation=n)
        assert sum(item["bytes"] for item in state.result_memory) <= MAX_BYTES
    assert len(state.result_memory) == MAX_RESULTS
    assert state.result_memory[-1]["operation"] == 79
    assert not recall_result(state.result_memory, {"operation": 1}, 0)["ok"]


def test_large_batch_compacts_only_retrievable_output():
    state = AgentExecutionState(1)
    children = []
    for n in (1, 2):
        payload = {"exit_code": n - 1, "stdout": f"start{n}" + "汉" * 9000 + "done", "stderr": "detail"}
        state.record({"action": "command", "argv": [str(n)]}, payload, operation=n)
        children.append({"index": n, "tool": "command", "payload": payload})
    messages = [{"role": "system", "content": "rules"}, {"role": "user", "content": "request"},
                native({"action": "run_commands"})["choices"][0]["message"],
                {"role": "tool", "tool_call_id": "op0", "content": _tool_result("run_commands",
                  {"ok": False, "failed_index": 2, "skipped_indexes": [3], "results": children})}]
    before = deepcopy(messages)
    args = dict(checkpoint=state.checkpoint(), skill_contexts=[], loaded=set(), completed=set(),
                max_tokens=2400, tool_tokens=240)
    with pytest.raises(ValueError):
        project_context(messages, **args)
    stats = {}
    projected = project_context(messages, result_memory=state.result_memory, diagnostics=stats, **args)
    assert messages == before and projected[:3] == messages[:3]
    assert estimate_tokens(projected) + 240 <= 2400 and stats["recalled_output_excerpts"] == 2
    result = json.loads(projected[-2]["content"])["payload"]
    assert result["failed_index"] == 2 and result["skipped_indexes"] == [3]
    assert [item["payload"]["recall_operation"] for item in result["results"]] == [1, 2]
    assert result["results"][1]["payload"]["stderr"] == "detail"
    state.result_memory.clear()
    with pytest.raises(ValueError):
        project_context(messages, result_memory=state.result_memory, **args)


def test_identical_output_keeps_its_own_operation_even_after_eviction():
    state = AgentExecutionState(1)
    output = {"exit_code": 0, "stdout": "abc" * 5000}
    history = []
    for n in [1, 2]:
        state.record({"action": "command", "argv": [str(n)]}, output, operation=n)
        history.append({"role": "tool", "tool_call_id": str(n), "content": _tool_result("command", output)})
    view, count = compact_exchange(history, state.result_memory, 96)
    assert count == 2
    assert [json.loads(m["content"])["payload"]["recall_operation"] for m in view] == [1, 2]
    view, count = compact_exchange(history, state.result_memory[1:], 96)
    assert count == 1 and view[0] == history[0]
    assert json.loads(view[1]["content"])["payload"]["recall_operation"] == 2


def test_schema_scoped_to_job_keeps_gateway_and_other_jobs_unchanged():
    gateway = OpenAICompatibleGateway(connection=SimpleNamespace(native_tools=True))
    regular = gateway.for_sandbox(plan_required=False, fixed=False, workflows=False)
    full = gateway.for_sandbox(plan_required=True, fixed=True, workflows=True)
    names = lambda g: {tool["function"]["name"] for tool in g.agent_tools}
    assert names(gateway) == names(full)
    assert names(full) - names(regular) == {"update_plan", "run_fixed_skill", "run_skill_workflow"}
    assert "recall_result" in names(regular)
    regular._native_tools_available = False
    assert full._native_tools_available and gateway._native_tools_available


def test_oversized_snapshot_keeps_whole_turns_and_original_state():
    prefix = [{"role": "system", "content": "rules"}, {"role": "user", "content": "req"}]
    latest = [native({"action": "command"})["choices"][0]["message"],
              {"role": "tool", "tool_call_id": "op0", "content": "small"},
              {"role": "user", "content": "nudge"}]
    state = {"messages": prefix + [{"role": "assistant", "content": "x" * 2000}] + latest, "next_turn": 9}
    view = bounded_snapshot_state(state, 500)
    assert view["messages"] == prefix + latest
    assert view["omitted_history_messages"] == 1 and len(state["messages"]) == 6
    assert bounded_snapshot_state(state, 3000) is state


@pytest.mark.parametrize("scenario", ["invalid", "failed", "recall"])
def test_worker_native_turn_integrity_and_recovery(client, user_headers, scenario):
    _, version = create_version(client, user_headers, slug="worker-replay", package=sandbox_skill_zip())
    request = client.post("/api/v1/jobs", headers=user_headers,
                          data={"version_id": version["id"], "instruction": "prepare report"}).json()

    class Complete(Exception):
        pass

    class Sandbox(MemorySandbox):
        async def command(self, argv, **kwargs):
            self.calls.append(argv)
            return SandboxCommandResult(1 if scenario == "failed" else 0, "start" + "a" * 45000 + "done", "")

    class Gateway:
        connection = SimpleNamespace(context_tokens=20000)
        turn = 0

        async def agent_step(self, *, messages):
            self.turn += 1
            replies = [m for m in messages if m["role"] == "tool"]
            if self.turn == 1:
                actions = [{"action": "command", "argv": ["prepare"]}]
                if scenario != "recall":
                    actions.append({"action": "command", "argv": [] if scenario == "invalid" else ["export"]})
            elif self.turn == 2:
                assert [r["tool_call_id"] for r in replies] == (["op0"] if scenario == "recall" else ["op0", "op1"])
                payloads = [json.loads(m["content"])["payload"] for m in replies]
                if scenario == "invalid":
                    assert all(not item["ok"] for item in payloads)
                    raise Complete
                if scenario == "failed":
                    assert payloads[1]["error_code"] == "PRIOR_TOOL_FAILED"
                    raise Complete
                assert payloads[0]["context_excerpt"] and payloads[0]["recall_operation"] == 1
                actions = [{"action": "recall_result", "operation": 1, "limit": 90}]
            else:
                payload = json.loads(replies[-1]["content"])["payload"]
                assert payload["historical"] and "start" in payload["content"]
                raise Complete
            calls, assistant = _parse_agent_tool_response(native(*actions))
            return ModelResult(actions[0], "fixture", {}, assistant_message=assistant, tool_calls=tuple(calls))

    sandbox = Sandbox()
    with SessionLocal() as db:
        job = db.get(WorkflowJob, request["id"])
        job.follow_skill_flow = True
        with pytest.raises(Complete):
            asyncio.run(_run_agent_loop(db, job, sandbox, gateway=Gateway(), job_cancelled=lambda: False,
                skill_contexts=[{"name": "Test", "version": "1", "root": "/workspace/skill",
                                 "skill_md": "Check output", "runtime_requirements": {}}]))
        assert sandbox.calls == ([] if scenario == "invalid" else [["prepare"]])
        assert "private fixture" not in json.dumps([e.data for e in job.events])
