from __future__ import annotations

from pathlib import PurePosixPath
from typing import Any
import json

from .artifact_validation import pptx_only
from .config import settings
from .result_memory import MAX_PAGE
from .dependency_policy import INSTALLATION_ERROR, installation_command, python_installs_dependencies


BINARY_DOCUMENT_SUFFIXES = frozenset(
    {
        ".doc",
        ".docx",
        ".pdf",
        ".xls",
        ".xlsx",
        ".ppt",
        ".pptx",
        ".zip",
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
    }
)

TOOL_NAMES = frozenset(
    {
        "read_skill",
        "recall_result",
        "request_capability",
        "request_python_dependencies",
        "complete_skill",
        "update_plan",
        "record_validation",
        "list_files",
        "read_file",
        "read_files",
        "write_file",
        "write_json",
        "command",
        "run_commands",
        "run_skill_workflow",
        "run_python",
        "block",
        "finish",
        "run_verifier",
        "run_fixed_skill",
        "inspect_image",
        "inspect_document",
    }
)

WORKSPACE_MUTATING_TOOLS = frozenset({"write_file", "command", "run_python"})
VERIFIER_TOOLS = frozenset({"command", "run_python"})


def _validate_timeout(action: dict, tool: str) -> str | None:
    timeout = action.get("timeout_seconds")
    if timeout is not None and (
        not isinstance(timeout, int) or isinstance(timeout, bool)
    ):
        return f"{tool} timeout_seconds must be an integer"
    command_budget = settings.sandbox_command_timeout_seconds
    if isinstance(timeout, int) and command_budget <= 0 and timeout < 0:
        return f"{tool} timeout_seconds must be zero (unlimited) or positive"
    if isinstance(timeout, int) and command_budget > 0 and not 1 <= timeout <= command_budget:
        return f"{tool} timeout_seconds must be between 1 and {command_budget}"
    return None


def validate_agent_action(action: dict[str, Any]) -> str | None:
    """Validate one model-authored tool request before trusted dispatch."""

    action_name = action.get("action")
    if not isinstance(action_name, str) or action_name not in TOOL_NAMES:
        if action_name == "ask_user":
            return (
                "Asking the user is not supported: tasks run unattended end-to-end. "
                "Choose the most reasonable assumption for the missing detail, state it, "
                "and continue to completion instead of pausing."
            )
        return f"Unknown sandbox tool: {action_name}"
    if "reason" in action and not isinstance(action.get("reason"), str):
        return "reason must be text"
    if action_name == "recall_result":
        if set(action) - {"action", "operation", "offset", "limit", "reason"}:
            return "recall_result only accepts operation, offset, limit and reason"
        for key, minimum in (("operation", 1), ("offset", 0), ("limit", 1)):
            value = action.get(key, None if key == "operation" else minimum)
            if type(value) is not int or value < minimum or (key == "limit" and value > MAX_PAGE):
                return f"Invalid recall_result {key}"
        return None
    if 'delivery' in action:
        from .operation_delivery import DELIVERY_TOOLS
        delivery = action['delivery']
        if action_name not in DELIVERY_TOOLS:
            return 'delivery is only supported on final file-producing operations'
        if (not isinstance(delivery, dict) or set(delivery) != {'summary', 'artifacts'}
                or not isinstance(delivery['summary'], str)
                or not 1 <= len(delivery['summary'].strip()) <= 4000):
            return 'delivery requires a nonempty summary (max 4000 characters) and exact artifacts'
        paths = delivery['artifacts']
        if (not isinstance(paths, list) or not 1 <= len(paths) <= 50
                or any(not isinstance(p, str) or not p or len(p) > 1024 or '\x00' in p for p in paths)):
            return 'delivery artifacts must declare 1-50 exact file paths'
        for path in paths:
            parsed = PurePosixPath(path)
            if (not parsed.is_absolute() or not parsed.is_relative_to('/workspace')
                    or parsed == PurePosixPath('/workspace') or '..' in parsed.parts
                    or any(char in path for char in '*?[]')):
                return 'delivery artifacts must be exact absolute workspace paths, without globs'
        if len({str(PurePosixPath(path)) for path in paths}) != len(paths):
            return 'delivery artifacts must not contain duplicate resolved paths'
    if action_name == 'run_skill_workflow':
        if (not isinstance(action.get('skill_index'), int) or isinstance(action.get('skill_index'), bool)
                or action['skill_index'] < 1):
            return 'run_skill_workflow skill_index must be a positive integer'
        if not isinstance(action.get('workflow_id'), str) or not 1 <= len(action['workflow_id']) <= 100:
            return 'run_skill_workflow requires an exact catalog workflow_id'
        for flag in ('restart','retry_failed'):
            if flag in action and not isinstance(action[flag], bool):
                return f'run_skill_workflow {flag} must be boolean'
        if set(action)-{'action','skill_index','workflow_id','restart','retry_failed','reason','delivery'}:
            return 'run_skill_workflow has invalid fields; commands come only from the approved Skill'
        return None
    if action_name in {'read_files', 'run_commands'}:
        field = 'files' if action_name == 'read_files' else 'commands'
        single = 'read_file' if action_name == 'read_files' else 'command'
        allowed = ({'path', 'offset', 'limit', 'reason'} if single == 'read_file'
                   else {'argv', 'cwd', 'timeout_seconds', 'reason'})
        items = action.get(field)
        if not isinstance(items, list) or not 1 <= len(items) <= 8:
            return f'{action_name} {field} must contain 1-8 items'
        for index, item in enumerate(items, 1):
            if not isinstance(item, dict) or set(item) - allowed:
                return f'{action_name} item {index} has invalid fields'
            error = validate_agent_action({**item, 'action': single})
            if error:
                return f'{action_name} item {index}: {error}'
        return None
    if action_name == 'request_python_dependencies':
        from .python_dependencies import normalize_requirements, normalize_imports
        try:
            if not normalize_requirements(action.get('requirements')):
                return 'At least one Python package requirement is required'
            normalize_imports(action.get('imports', []))
        except ValueError as exc:
            return str(exc)
        if not isinstance(action.get('reason'), str) or not 1 <= len(action['reason'].strip()) <= 500:
            return 'reason must contain 1-500 characters'
        return None
    if action_name == 'request_capability':
        if not isinstance(action.get('capability'), str) or not 1 <= len(action['capability']) <= 80:
            return 'capability must be a platform capability name of 1-80 characters'
        if not isinstance(action.get('reason'), str) or not 1 <= len(action['reason'].strip()) <= 500:
            return 'reason must contain 1-500 characters'
        return None
    if action_name == "run_verifier":
        artifacts = action.get("artifacts", [])
        if 'artifacts' in action:
            if (not isinstance(artifacts,list) or not 1<=len(artifacts)<=50
                    or any(not isinstance(path,str) or not path or len(path)>1024 or '\x00' in path for path in artifacts)):
                return 'run_verifier artifacts must declare 1-50 exact file paths'
        if 'expected_slide_count' in action:
            expected = action['expected_slide_count']
            if len(artifacts) != 1 or not pptx_only(artifacts) or type(expected) is not int or expected < 1:
                return 'expected_slide_count must be a positive integer for one declared PPTX'
        if pptx_only(artifacts) and "argv" not in action:
            if "cwd" in action and not isinstance(action["cwd"], str):
                return "run_verifier cwd must be text"
            return None
        return validate_agent_action({**{k:v for k,v in action.items() if k!='artifacts'}, "action": "command"})
    if action_name == 'write_json':
        normalized=_json_write_action(action)
        if normalized is None:return 'write_json data must be a finite JSON object'
        return validate_agent_action(normalized)
    if action_name == "run_fixed_skill":
        return validate_agent_action({**action, "action": "read_skill"})
    if action_name == "inspect_image":
        if not isinstance(action.get("path"), str) or not isinstance(action.get("question"), str) or not action['question'].strip():
            return "inspect_image requires path and question"
    elif action_name == "inspect_document":
        if not isinstance(action.get("path"), str) or not action["path"].strip():
            return "inspect_document requires path"
        intent = action.get("intent", "auto")
        if intent not in {"structure", "understand", "auto"}:
            return "inspect_document intent must be structure, understand or auto"
        if "question" in action and not isinstance(action.get("question"), str):
            return "inspect_document question must be text"
        pages = action.get("pages")
        if pages is not None:
            if (
                not isinstance(pages, list) or len(pages) != 2
                or any(not isinstance(v, int) or isinstance(v, bool) for v in pages)
            ):
                return "inspect_document pages must be [start, end] integers"
            if pages[0] < 0 or pages[1] < pages[0]:
                return "inspect_document pages must satisfy 0 <= start <= end"
    if action_name == "read_skill":
        index = action.get("skill_index")
        if not isinstance(index, int) or isinstance(index, bool) or index < 1:
            return "read_skill skill_index must be a positive integer"
    elif action_name == "complete_skill":
        index = action.get("skill_index")
        if not isinstance(index, int) or isinstance(index, bool) or index < 1:
            return "complete_skill skill_index must be a positive integer"
        if not isinstance(action.get("evidence"), str) or not action.get(
            "evidence", ""
        ).strip():
            return "complete_skill evidence must be non-empty text"
    elif action_name == "update_plan":
        goal = action.get("goal")
        # A missing/null goal is resolved against the previous plan by the
        # update_plan handler; a list of goal phrases is joined by the
        # normalizer. Only uninterpretable shapes are rejected here.
        if goal is not None and not isinstance(goal, str):
            if not (isinstance(goal, list) and goal
                    and all(isinstance(part, str) and part.strip() for part in goal)):
                return "update_plan goal must be text"
        if not isinstance(action.get("steps"), list):
            return "update_plan steps must be an array"
        for step in action['steps']:
            if not isinstance(step, dict):
                return "update_plan steps must contain objects"
            for key in ('depends_on', 'input_refs', 'output_refs'):
                values = step.get(key, [])
                if not isinstance(values, list) or not all(isinstance(value, str) and value for value in values):
                    return f"update_plan {key} must be a string array"
        criteria = action.get("success_criteria")
        # A missing/null criteria list is resolved against the previous plan
        # by the update_plan handler; a bare string is wrapped by the
        # normalizer. Only uninterpretable shapes are rejected here.
        if criteria is not None and not isinstance(criteria, (list, str)):
            return "update_plan success_criteria must be an array"
        step_id = action.get("validation_step_id")
        # A missing/null validation_step_id is resolved against the previous
        # plan by the update_plan handler. Only uninterpretable shapes are
        # rejected here.
        if step_id is not None and not isinstance(step_id, str):
            return "update_plan validation_step_id must be text"
    elif action_name == "record_validation":
        if action.get("status") not in {"passed", "failed"}:
            return "record_validation status must be passed or failed"
        for field in ("summary", "evidence"):
            if not isinstance(action.get(field), str) or not action.get(field, "").strip():
                return f"record_validation {field} must be non-empty text"
        checks = action.get("checks")
        if not isinstance(checks, list) or not 1 <= len(checks) <= 200:
            return "record_validation checks must contain 1-200 items"
        if not all(isinstance(item, str) and item.strip() for item in checks):
            return "record_validation checks must contain non-empty text"
    elif action_name == "list_files":
        if "path" in action and not isinstance(action.get("path"), str):
            return "list_files path must be text"
    elif action_name == "read_file":
        if not isinstance(action.get("path"), str) or not action.get("path"):
            return "read_file path must be a non-empty string"
        for field in ("offset", "limit"):
            value = action.get(field)
            if value is not None and (
                not isinstance(value, int) or isinstance(value, bool)
            ):
                return f"read_file {field} must be an integer"
        if isinstance(action.get("offset"), int) and action["offset"] < 0:
            return "read_file offset must be at least 0"
        if isinstance(action.get("limit"), int) and not 1 <= action["limit"] <= 30_000:
            return "read_file limit must be between 1 and 30000"
    elif action_name == "write_file":
        if not isinstance(action.get("path"), str) or not action.get("path"):
            return "write_file path must be a non-empty string"
        if not isinstance(action.get("content"), str):
            return "write_file content must be text"
    elif action_name == "command":
        argv = action.get("argv")
        if (
            not isinstance(argv, list)
            or not argv
            or not all(isinstance(item, str) and item for item in argv)
        ):
            return "command argv must be a non-empty string array"
        if len(argv) > 64:
            return "command argv may contain at most 64 items"
        if any(len(item) > 4096 for item in argv):
            return (
                "one command argument exceeds 4096 characters; write long code or content "
                "to a workspace file first, then run the file"
            )
        if installation_command(argv):
            return INSTALLATION_ERROR
        shell_tokens = {
            "|",
            "||",
            "&&",
            ";",
            "&",
            ">",
            ">>",
            "<",
            "<<",
            "2>",
            "2>>",
            "2>&1",
        }
        if any(
            item in shell_tokens
            or item.startswith((">/", ">>/", "1>/", "1>>/", "2>/", "2>>/"))
            for item in argv[1:]
        ):
            return (
                "command argv is executed directly without a shell; remove pipes/redirections "
                "and use Python APIs or separate tool calls"
            )
        if "cwd" in action and not isinstance(action.get("cwd"), str):
            return "command cwd must be text"
        return _validate_timeout(action, action_name)
    elif action_name == "run_python":
        code = action.get("code")
        if not isinstance(code, str) or not code.strip():
            return "run_python code must be non-empty text"
        if len(code) > 60_000:
            return "run_python code may contain at most 60000 characters"
        if python_installs_dependencies(code):
            return INSTALLATION_ERROR
        args = action.get("args", [])
        if not isinstance(args, list) or not all(isinstance(item, str) for item in args):
            return "run_python args must be a string array"
        if len(args) > 16 or any(len(item) > 1000 for item in args):
            return "run_python args may contain at most 16 items of 1000 characters"
        if "cwd" in action and not isinstance(action.get("cwd"), str):
            return "run_python cwd must be text"
        return _validate_timeout(action, action_name)
    elif action_name == "block":
        for field in ("summary", "evidence"):
            if not isinstance(action.get(field), str) or not action.get(field, "").strip():
                return f"block {field} must be non-empty text"
    elif action_name == "finish":
        if not isinstance(action.get("summary"), str):
            return "finish summary must be text"
        artifacts = action.get("artifacts")
        if not isinstance(artifacts, list) or not all(
            isinstance(item, str) and item for item in artifacts
        ):
            return "finish artifacts must be a string array"
    return None


def _json_write_action(action: dict[str, Any]) -> dict[str, Any] | None:
    if not isinstance(action.get('data'),dict):return None
    try:
        content=json.dumps(action['data'],ensure_ascii=False,indent=2,allow_nan=False)
        content.encode('utf-8')
    except (ValueError,TypeError,RecursionError,UnicodeError):return None
    return {**{k:v for k,v in action.items() if k!='data'},'action':'write_file','content':content}


def normalize_agent_action(action: dict[str, Any]) -> dict[str, Any]:
    """Only unambiguous shape repairs; never discard checks or infer evidence."""
    normalized = dict(action)
    if action.get('action')=='write_json':return _json_write_action(action) or normalized
    if action.get('action') == 'update_plan':
        if isinstance(action.get('success_criteria'), str):
            normalized['success_criteria'] = [action['success_criteria']]
        goal = action.get('goal')
        if isinstance(goal, list) and goal and all(isinstance(part, str) and part.strip() for part in goal):
            normalized['goal'] = '；'.join(part.strip() for part in goal)[:800]
    if action.get('action') == 'record_validation' and isinstance(action.get('checks'), str):
        normalized['checks'] = [action['checks']]
    return normalized


def validate_native_group(actions: list[dict], *, plan_required: bool) -> str | None:
    """Check all arguments before any side effect. Runtime guards still run in order."""
    if len(actions) < 2:
        return None
    exclusive = {"request_capability", "request_python_dependencies", "run_skill_workflow",
                 "read_files", "run_commands", "finish", "block"}
    for index, action in enumerate(actions, 1):
        name = action.get("action")
        if name in exclusive or "delivery" in action:
            return f"Call {index} must be alone in its turn. No calls were executed."
        if name == "update_plan" and not plan_required:
            continue
        error = validate_agent_action(normalize_agent_action(action))
        if error:
            return f"Call {index} is invalid. No calls were executed. {error}"
    return None


_validate_agent_action = validate_agent_action
