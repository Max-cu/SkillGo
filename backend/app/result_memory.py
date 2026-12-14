"""Task-local recall of tool replies. Never stores prompts or assistant messages."""
from __future__ import annotations

import json

RECALL_TOOLS = frozenset({"command", "run_python", "run_verifier"})
MAX_RESULTS = 32
MAX_BYTES = 512 * 1024
MAX_PAGE = 4000


def remember_result(entries: list[dict], *, operation: int, tool: str, payload: object, epoch: int) -> None:
    """Keep exactly the model-visible reply after normal file offload."""
    if tool not in RECALL_TOOLS or not isinstance(payload, dict) or "exit_code" not in payload:
        return
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    size = len(text.encode("utf-8"))
    if size > MAX_BYTES:
        return
    entries.append({"operation": operation, "tool": tool, "epoch": epoch, "bytes": size,
                    "ok": payload.get("ok") is not False and payload["exit_code"] == 0,
                    "text": text})
    total = sum(entry["bytes"] for entry in entries)
    while total > MAX_BYTES or len(entries) > MAX_RESULTS:
        total -= entries.pop(0)["bytes"]


def result_index(entries: list[dict]) -> list[dict]:
    return [{k: entry[k] for k in ("operation", "tool", "ok", "epoch")} for entry in entries]


def recall_result(entries: list[dict], action: dict, epoch: int) -> dict:
    """Return a character window, never re-run anything or reinstate proof."""
    operation = action["operation"]
    entry = next((e for e in reversed(entries) if e["operation"] == operation), None)
    if not entry:
        return {"ok": False, "error_code": "RESULT_NOT_RETAINED",
                "available_operations": [e["operation"] for e in entries],
                "hint": "Check saved workspace logs or artifacts. Do not blindly repeat a command."}
    text = entry["text"]
    start = min(action.get("offset", 0), len(text))
    end = min(start + action.get("limit", MAX_PAGE), len(text))
    return {"ok": True, "historical": True, "source_operation": operation,
            "source_tool": entry["tool"], "source_ok": entry["ok"],
            "workspace_changed": entry["epoch"] != epoch,
            "offset": start, "next_offset": end if end < len(text) else None,
            "total_chars": len(text), "content": text[start:end]}


def compact_exchange(exchange: list[dict], entries: list[dict], edge: int,
                     *, keep_tail: int = 0) -> tuple[list[dict], int]:
    """Replace only exact, retrievable command output. Never truncate an instruction,
    tool call, reference, verifier decision, batch cursor or failure code.
    """
    if not entries:
        return exchange, 0
    # Multiple children may produce byte-identical output. Match them backwards
    # in execution order. An evicted copy must never borrow another operation.
    available: dict[tuple[str, str], list[int]] = {}
    for entry in entries:
        available.setdefault((entry["tool"], entry["text"]), []).append(entry["operation"])
    count = 0

    def compact(tool: str, payload: object, *, preserve: bool):
        nonlocal count
        if tool not in RECALL_TOOLS or not isinstance(payload, dict):
            return payload
        key = (tool, json.dumps(payload, ensure_ascii=False, separators=(",", ":")))
        matches = available.get(key)
        if not matches:
            return payload
        operation = matches.pop()
        if preserve:
            return payload
        shortened = dict(payload)
        for field in ("stdout", "stderr"):
            value = payload.get(field)
            if isinstance(value, str) and len(value) > edge * 2 + 256:
                shortened[field] = value[:edge] + "\n[… omitted …]\n" + value[-edge:]
        if shortened == payload:
            return payload
        count += 1
        shortened.update(context_excerpt=True, recall_operation=operation,
                         recall_hint="Already executed. Use recall_result for the original reply; do not rerun.")
        return shortened

    view = []
    for offset, message in enumerate(reversed(exchange)):
        # Reserve the operations belonging to newer replies first, even if
        # they are being kept intact. Never borrow a duplicate for an old log.
        preserve = offset < keep_tail
        content = message.get("content")
        if message.get("role") in ("tool", "user") and isinstance(content, str) and content.startswith('{"tool_result":'):
            try:
                result = json.loads(content)
            except (ValueError, RecursionError):
                view.append(message)
                continue
            before = count
            tool, payload = result.get("tool_result"), result.get("payload")
            if tool in ("run_commands", "run_skill_workflow") and isinstance(payload, dict):
                for item in reversed(payload.get("results") or []):
                    if isinstance(item, dict) and isinstance(item.get("tool"), str):
                        item["payload"] = compact(item["tool"], item.get("payload"), preserve=preserve)
            elif isinstance(tool, str):
                result["payload"] = compact(tool, payload, preserve=preserve)
            if count != before:
                message = {**message, "content": json.dumps(result, ensure_ascii=False)}
        view.append(message)
    view.reverse()
    return view, count
