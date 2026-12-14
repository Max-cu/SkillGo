"""Run from backend with python -m benchmarks.agent_runtime. No external services."""
import asyncio
import hashlib
import json
import statistics
import time
import tracemalloc

from app import model_adapter
from app.agent_context import ExchangeIndex, estimate_tokens, project_context
from app.result_memory import remember_result


def exchange(index, tool, payload):
    return [{"role": "assistant", "tool_calls": [{"id": str(index)}]},
            {"role": "tool", "tool_call_id": str(index),
             "content": json.dumps({"tool_result": tool, "payload": payload}, ensure_ascii=False)}]


def case(name):
    messages = [{"role": "system", "content": name}, {"role": "user", "content": "Start"}]
    memory, stats = [], {}
    budget, state = 872000, {}
    index = ExchangeIndex()
    if name == "media_catalog":
        files = [{"path": f"/workspace/skills/media/library/originals/series-{i // 50}/sample-{i}.jpg",
                  "size": 88000 + i, "type": "file"} for i in range(500)]
        messages.extend(exchange(1, "list_files", {"content": files,
                        "full_result_path": "/workspace/work/tool-results/catalog.json"}))
    elif name == "numerical_solver":
        budget = 2600
        result = {"exit_code": 0, "stdout": "step 001 converged\n" * 1500}
        remember_result(memory, operation=1, tool="command", payload=result, epoch=1)
        messages.extend(exchange(1, "command", result))
        messages.extend(exchange(2, "write_file", {"ok": True, "bytes": 120}))
    elif name == "reference_review":
        for i in range(32):
            content = "资料核对/verify\n" * 1300
            item = {"path": f"/workspace/input/paper-{i}.txt", "content": content,
                    "sha256": hashlib.sha256(content.encode()).hexdigest()}
            messages.extend(exchange(i, "read_file", {**item, "reference": True, "complete": True}))
        state["reference_shelf"] = [item]
    else:
        raise ValueError(name)
    checkpoint = json.dumps(state, ensure_ascii=False)
    times = []
    for i in range(24):
        if name == "reference_review":
            messages.extend(exchange(32 + i, "command", {"exit_code": 0, "stdout": str(i)}))
        start = time.perf_counter()
        stats = {}
        view = project_context(messages, checkpoint=checkpoint, skill_contexts=[], loaded=set(),
                               completed=set(), max_tokens=budget, exchange_index=index,
                               result_memory=memory, diagnostics=stats)
        times.append(1000 * (time.perf_counter() - start))
        assert stats["request_estimated_tokens"] == estimate_tokens(view) <= budget
    return {"last_input_estimate": stats["request_estimated_tokens"],
            "kept": stats["retained_exchange_count"], "dropped": stats["dropped_exchange_count"],
            "median_ms": round(statistics.median(times[1:]), 3)}


async def stream():
    class Progress:
        async def wait(self, operation):
            return await operation()

        def advance(self):
            pass

    async def lines():
        part = {"index": 0, "function": {"arguments": "中文a"}}
        line = "data: " + json.dumps({"choices": [{"delta": {"tool_calls": [part]}}]})
        for _ in range(10000):
            yield line
        yield "data: [DONE]"

    stats = {"first_chunk_ms": None, "bytes": 0, "chunks": 0}
    tracemalloc.start()
    result = await model_adapter._consume_sse(lines().__aiter__(), progress=Progress(),
                                               request_started=time.monotonic(), stats=stats)
    if isinstance(result, list):  # Compare against the pre-incremental implementation.
        result = model_adapter._merge_stream_events(result)
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    assert result["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"] == "中文a" * 10000
    return {"chunks": stats["chunks"], "peak_python_bytes": peak}


if __name__ == "__main__":
    for scenario in ("media_catalog", "numerical_solver", "reference_review"):
        print(scenario, case(scenario))
    print("tool_stream", asyncio.run(stream()))
