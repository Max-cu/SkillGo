"""Build the stable task prefix from version metadata and this job's evidence."""
from __future__ import annotations

import json
from typing import Any

from .agent_protocol import build_execution_protocol
from .skill_phase_contracts import stage_contracts


def task_environment(job) -> dict:
    return (getattr(getattr(job, "memory", None), "data", None) or {}).get("environment") or {}


def environment_view(environment: dict) -> dict | None:
    """Keep verified direct dependencies, provider versions and current permissions.

    The full inventory is still available to the platform and in the workspace.
    Never infer that an omitted package is missing.
    """
    if not environment:
        return None
    view = dict(environment)
    distributions = view.get("python_distributions", {})
    if len(distributions) > 24:
        view.pop("python_distributions")
        view["distribution_count"] = len(distributions)
        view["inventory_file"] = "/workspace/work/environment.json"
        view["inventory_scope"] = "Partial. Omission does not imply a missing package."
    if not view.get("environment_upgrade_supported"):
        view.pop("requestable_capabilities", None)
    return view


def staged_files(context: dict, inputs: list) -> list[dict]:
    """Freshly provisioned files only. No claims about generated files or old tasks."""
    return [
        {"path": context["root"], "type": "directory"},
        {"path": "/workspace/work/environment.json", "type": "file"},
        *({"path": "/workspace/input/" + item.filename, "type": "file", "size": item.size_bytes}
          for item in inputs),
    ]


def _input_metadata(item) -> dict:
    mode = getattr(item, "analysis_mode", None)
    return {
        "path": f"/workspace/input/{item.filename}",
        "size_bytes": item.size_bytes,
        "platform_attachment_analysis": (getattr(item, "extracted_text", None) or "")[:20_000] if mode else None,
        "analysis_mode": mode,
        "analysis_status": getattr(item, "analysis_status", None),
    }


def _skill_metadata(item, contract) -> dict:
    return {
        "name": item["name"],
        "version": item["version"],
        "root": item["root"],
        "runtime_requirements": item["runtime_requirements"],
        "execution_mode": "fixed" if item.get("fixed_execution") else "agent",
        "stage_contracts": contract,
    }


def task_prefix(job, contexts: list[dict], files: list[dict], *, delivery_only: bool,
                contracts: list[dict] | None = None) -> list[dict[str, Any]]:
    if contracts is None:
        contracts = [stage_contracts(item) for item in contexts]
    system = build_execution_protocol(job, contexts, delivery_only=delivery_only,
                                      workflows=any(c["workflows"] for c in contracts))
    memory = getattr(getattr(job, "memory", None), "data", None) or {}
    request = {
        "job_instruction": job.instruction.strip() or "协调执行所选 Skill，并交付它们承诺的最终产物。",
        "confirmed_context": memory.get("context", []),
        "clarifications": memory.get("answers", []),
        "structured_message": getattr(job, "message_content", []),
        "routing_mode": getattr(job, "routing_mode", "legacy"),
        "input_files": [_input_metadata(item) for item in job.input_files],
        "selected_skills": [_skill_metadata(item, contract)
                            for item, contract in zip(contexts, contracts, strict=True)],
        "primary_skill_root": contexts[0]["root"],
        "runtime_environment": environment_view(task_environment(job)),
        "initial_file_tree": files,
    }
    # A plain prompt often arrives twice. Preserve structured references and
    # any non-identical text verbatim, including user-specified ordering.
    if request["structured_message"] == [{"type": "text", "text": job.instruction}]:
        request.pop("structured_message")
    return [{"role": "system", "content": system},
            {"role": "user", "content": json.dumps(request, ensure_ascii=False, separators=(",", ":"))}]


def refresh_environment(messages: list[dict], job, contexts: list[dict], *, delivery_only: bool,
                        contracts: list[dict]) -> None:
    """Update only the two platform-owned fields that change after an image switch."""
    try:
        request = json.loads(messages[1]["content"])
    except (IndexError, KeyError, ValueError, TypeError):
        # Old checkpoints may have a plain-text user message in this slot.
        return
    if not isinstance(request, dict) or "runtime_environment" not in request or "selected_skills" not in request:
        return
    request["runtime_environment"] = environment_view(task_environment(job))
    system = build_execution_protocol(job, contexts, delivery_only=delivery_only,
                                      workflows=any(c["workflows"] for c in contracts))
    messages[:2] = [
        {"role": "system", "content": system},
        {"role": "user", "content": json.dumps(request, ensure_ascii=False, separators=(",", ":"))},
    ]


def restored_memory(live: dict, saved: dict) -> dict:
    """Restore progress without overriding the live sandbox probe and current model budget."""
    restored = {**live, **saved}
    for key in ("model_budget", "environment", "prepared_environment_digest"):
        if key in live:
            restored[key] = live[key]
    return restored
