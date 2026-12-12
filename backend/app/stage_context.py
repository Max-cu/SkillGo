"""Keep large, validated stage guides recoverable without replaying them forever."""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import PurePosixPath

from .agent_policy import REFERENCE_ENTRY_CAP, is_reference_path
from .skill_phase_contracts import INTERPRETERS, reference_payloads


@dataclass(frozen=True)
class FoldedGuide:
    index: int
    message: dict
    saved_bytes: int


def _complete(item: dict) -> bool:
    text = item.get('content')
    return (item.get('ok') is True and item.get('reference') is True and item.get('required_reference') is True
            and item.get('complete') is True and item.get('eof') is True
            and not item.get('truncated') and not item.get('error_code')
            and item.get('offset', 0) == 0 and isinstance(text, str) and bool(text)
            and item.get('total_chars', len(text)) == len(text))


def _encoded_size(text: str) -> int:
    return len(json.dumps(text, ensure_ascii=False).encode('utf-8'))


def _fold(index: int, message: dict, body: dict, item: dict) -> FoldedGuide | None:
    # Only the primary guide changes in this decoded copy. Keep all sibling
    # reads, command output, native IDs and the original transcript intact.
    data = item['content'].encode('utf-8')
    if len(data) <= REFERENCE_ENTRY_CAP or item.get('retained'):
        return None
    digest = hashlib.sha256(data).hexdigest()
    if item.get('sha256', digest) != digest or item.get('bytes', len(data)) != len(data):
        return None
    del item['content']
    item.update(stage_guide_folded=True, bytes=len(data), sha256=digest,
                hint='This complete guide was read and its stage check passed. Text omitted here. '
                     'Use read_file on this path to restore it if needed.')
    content = json.dumps(body, ensure_ascii=False)
    saved = _encoded_size(message['content']) - _encoded_size(content)
    return FoldedGuide(index, {**message, 'content': content}, saved) if saved > 0 else None


class StageContext:
    """Index new native results once. Rebuild deterministically after a resume."""

    def __init__(self, root: str, groups: dict, handoffs: dict):
        self.root = PurePosixPath(root)
        self.groups = groups
        self.handoffs = {script: (source, target) for script, (source, target) in handoffs.items()
                         if is_reference_path(source, [root]) and not source.startswith('/workspace/input/')}
        self._reset(None)

    def _reset(self, messages):
        self._source = messages
        self._length = 2
        self._guides: dict[str, FoldedGuide] = {}
        self._checked: set[str] = set()
        self._folded: set[str] = set()

    def validator(self, argv: list[str], cwd: str) -> str | None:
        if (len(argv) < 2 or argv[0] not in INTERPRETERS
                or any(arg in ('-h', '--help', '--version', '--dry-run') for arg in argv[2:])):
            return None
        script = PurePosixPath(cwd) / argv[1]
        if script.is_relative_to(self.root):
            relative = str(script.relative_to(self.root))
            if relative in self.handoffs:
                return relative
        return None

    def _record_check(self, payload, *, batch_ok=True):
        if not isinstance(payload, dict):
            return
        check = payload.get('stage_check')
        if not isinstance(check, str) or check not in self.handoffs:
            return
        source, _ = self.handoffs[check]
        if (batch_ok and source in self._guides and type(payload.get('exit_code')) is int
                and payload['exit_code'] == 0 and payload.get('ok') is not False
                and not any(payload.get(k) for k in ('error_code', 'skipped', 'timed_out'))):
            self._checked.add(source)
        else:
            self._checked.discard(source)
            self._folded.discard(source)

    def _observe(self, index, message):
        if message.get('role') != 'tool' or not isinstance(message.get('content'), str):
            return
        try:
            body = json.loads(message['content'])
        except ValueError:
            return
        payload = body.get('payload') if isinstance(body, dict) else None
        if not isinstance(payload, dict):
            return
        tool = body.get('tool_result')
        if tool == 'command':
            self._record_check(payload)
            return
        if tool in ('run_commands', 'run_skill_workflow'):
            children = payload.get('results')
            if not isinstance(children, list):
                return
            # Only actual runtime results count. A partial or failed batch
            # invalidates its checks even if an earlier child exited cleanly.
            batch_ok = (payload.get('ok') is True and not payload.get('skipped_indexes')
                        and not payload.get('error_code') and payload.get('requested_count')
                        == payload.get('executed_count') == payload.get('succeeded_count') == len(children))
            for item in children:
                if isinstance(item, dict) and item.get('tool') == 'command':
                    self._record_check(item.get('payload'), batch_ok=batch_ok)
            if not batch_ok or tool == 'run_commands':
                return

        reads = {item['path']: item for item in reference_payloads(body)
                 if isinstance(item.get('path'), str)}
        primaries = self.groups.keys() & reads.keys()
        # Backtracking (including a partial read) invalidates the old check.
        for path in primaries:
            self._checked.discard(path)
            self._folded.discard(path)
            self._guides.pop(path, None)
        if payload.get('ok') is not True or payload.get('error_code'):
            return
        for path in primaries:
            if not all(_complete(reads.get(ref, {})) for ref in self.groups[path]):
                continue
            for source, target in self.handoffs.values():
                if path == target and source in self._checked:
                    self._folded.add(source)
                # Never rewrite a batch that preloads multiple stages.
                if path == source and len(primaries) == 1:
                    guide = _fold(index, message, body, reads[path])
                    if guide:
                        self._guides[path] = guide

    def replacements(self, messages, latest_start: int) -> list[FoldedGuide]:
        if not self.handoffs:
            return []
        if self._source is not messages or self._length > len(messages):
            self._reset(messages)
        for index in range(self._length, len(messages)):
            self._observe(index, messages[index])
        self._length = len(messages)
        return [self._guides[path] for path in self._folded if self._guides[path].index < latest_start]
