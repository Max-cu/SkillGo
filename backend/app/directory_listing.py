"""Lossless model view of large sandbox directory listings."""
from __future__ import annotations

import json


def compact_listing(message: dict) -> dict:
    """Keep original order and metadata. Unknown schemas stay byte-for-byte intact."""
    content = message.get("content")
    if (message.get("role") != "tool" or not isinstance(content, str) or len(content) < 4000
            or '"list_files"' not in content[:64]):
        return message
    try:
        body = json.loads(content)
    except (ValueError, RecursionError):
        return message
    if not isinstance(body, dict) or body.get("tool_result") != "list_files":
        return message
    payload = body.get("payload")
    if not isinstance(payload, dict) or payload.get("ok") is False or payload.get("truncated"):
        return message
    entries = payload.get("content")
    if not isinstance(entries, list) or not payload.get("full_result_path"):
        return message
    # Only coalesce consecutive siblings. A parent may recur after a subdirectory.
    groups = []
    for item in entries:
        if (not isinstance(item, dict) or item.keys() != {"path", "type", "size"}
                or not isinstance(item["path"], str) or not item["path"].startswith("/workspace/")
                or item["type"] not in ("file", "dir") or type(item["size"]) is not int):
            return message
        parent, _, name = item["path"].rpartition("/")
        if not name:
            return message
        if not groups or groups[-1]["directory"] != parent:
            groups.append({"directory": parent, "entries": []})
        groups[-1]["entries"].append([name, item["type"], item["size"]])
    payload["content"] = {"columns": ["name", "type", "size"], "groups": groups}
    encoded = json.dumps(body, ensure_ascii=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) >= len(content.encode("utf-8")):
        return message
    return {**message, "content": encoded}
