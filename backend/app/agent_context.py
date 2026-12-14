"""Budgeted context projection; original history remains available for replay."""
from __future__ import annotations

import json
import hashlib
from typing import Any
from .skill_phase_contracts import reference_payloads
from .result_memory import compact_exchange, result_index
from .stage_context import StageContext
from .directory_listing import compact_listing


def _json_size(value: object) -> int:
    return len(json.dumps(value, ensure_ascii=False).encode("utf-8"))


def estimate_tokens(value: object) -> int:
    # Conservative UTF-8 estimate works for mixed Chinese/English without
    # assuming a tokenizer shared by all private model providers.
    return _json_size(value) // 2 + 1


def _reference_keys(message: dict) -> list[tuple[str, str]]:
    """Only complete immutable reads with a matching content digest qualify."""
    content = message.get('content')
    if message.get('role') != 'tool' or not isinstance(content, str):
        return []
    try:
        payloads = reference_payloads(json.loads(content))
    except (ValueError, TypeError, RecursionError):
        return []
    keys = []
    for payload in payloads:
        path, text = payload.get('path'), payload.get('content')
        if (payload.get('reference') is not True or payload.get('ok') is False
                or payload.get('truncated') or payload.get('offset', 0) != 0
                or not (payload.get('complete') is True or payload.get('retained') is True)
                or not isinstance(path, str) or not isinstance(text, str)):
            continue
        try:
            digest = hashlib.sha256(text.encode('utf-8')).hexdigest()
        except UnicodeEncodeError:
            continue
        if payload.get('sha256') in (None, digest):
            keys.append((path, digest))
    return keys


def _deduplicate_reference_shelf(shelf, retained_messages, *, keys_for=_reference_keys):
    """Deduplicate only against references actually visible in the current view."""
    references = {key: message.get('tool_call_id')
                  for message in retained_messages if message.get('role') == 'tool'
                  for key in keys_for(message)}
    view = []
    removed = 0
    removed_chars = 0
    for entry in shelf:
        text = entry.get('content')
        key = (entry.get('path'), entry.get('sha256'))
        if (isinstance(text, str) and isinstance(entry.get('path'), str)
                and isinstance(entry.get('sha256'), str) and key in references
                and hashlib.sha256(text.encode('utf-8')).hexdigest() == entry['sha256']):
            metadata = {k: v for k, v in entry.items() if k != 'content'}
            metadata.update(content_in_retained_tool_history=True,
                            history_tool_call_id=references[key])
            if estimate_tokens(metadata) < estimate_tokens(entry):
                view.append(metadata)
                removed += 1
                removed_chars += len(text)
                continue
        view.append(entry)
    return view, removed, removed_chars


class ExchangeIndex:
    """Offsets into one append-only transcript. Rebuild on resume or replacement."""

    def __init__(self) -> None:
        self._source: list[dict] | None = None
        self._length = 0
        self._starts: list[int] = []
        self._prices: dict[int, tuple[dict, int]] = {}
        self._keys: dict[int, tuple[dict, list]] = {}
        self.listings: dict[int, tuple[dict, int]] = {}

    def price(self, index: int, message: dict) -> int:
        # A new view of a stage guide replaces the cached price at its offset.
        cached = self._prices.get(index)
        if cached is None or cached[0] is not message:
            cached = self._prices[index] = (message, _json_size([message]))
        return cached[1]

    def keys_for(self, message: dict) -> list:
        key = id(message)
        if key not in self._keys:
            self._keys[key] = (message, _reference_keys(message))
        return self._keys[key][1]

    def update(self, messages: list[dict]) -> list[int]:
        if messages is not self._source or len(messages) < self._length:
            self._source = messages
            self._length = 0
            self._starts = []
            self._prices.clear()
            self._keys.clear()
            self.listings.clear()
        for i in range(max(2, self._length), len(messages)):
            if i == 2 or messages[i].get("role") == "assistant":
                self._starts.append(i)
            listing = compact_listing(messages[i])
            if listing is not messages[i]:
                self.listings[i] = (listing, _json_size(messages[i]) - _json_size(listing))
        self._length = len(messages)
        return self._starts


def project_context(messages: list[dict[str, Any]], *, checkpoint: str,
                    skill_contexts: list[dict[str, Any]], loaded: set[int],
                    completed: set[int], max_tokens: int,
                    tool_tokens: int = 0, initial_exchange_reserve: int = 1024,
                    deduplicate_references: bool = True,
                    result_memory: list[dict] | None = None,
                    exchange_index: ExchangeIndex | None = None,
                    stage_context: StageContext | None = None,
                    diagnostics: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    pinned = messages[:2]
    # Single-Skill instructions already live in the pinned system message.
    # Keep that stable prefix intact and avoid sending the full guide twice.
    pinned_system = "\n".join(message['content'] for message in pinned
                              if message.get('role') == 'system' and isinstance(message.get('content'), str))
    active = [{"index": i, "root": item["root"], "skill_md": item["skill_md"]}
              for i, item in enumerate(skill_contexts, 1)
              if i in loaded and i not in completed and item['skill_md'] not in pinned_system]
    state = json.loads(checkpoint)
    observations = state.pop('recent_observations', [])
    shelf_entries = state.pop('reference_shelf', []) or []
    # Only observation excerpts are expendable. Requirements, plan, validation
    # evidence and active guides remain intact or the request fails explicitly.
    def memory_message(recent: list[dict], shelf: list[dict], recall: list[dict] | None = None) -> dict[str, Any]:
        return {"role": "user", "content": "Execution state and active Skill instructions (user requirements take precedence):\n" +
                json.dumps({"checkpoint": {**state, 'recent_observations': recent,
                                           **({"recallable_results": recall} if recall else {}),
                                           'reference_shelf': shelf},
                            "active_skills": active}, ensure_ascii=False)}

    memory = memory_message([], [])
    # Drop complete exchanges, never edit native assistant reasoning/tool fields.
    index = exchange_index or ExchangeIndex()
    starts = index.update(messages)
    latest_start = starts[-1] if starts else len(messages)
    guides = stage_context.replacements(messages, latest_start) if stage_context else []
    if guides or index.listings:
        messages = messages.copy()
        for offset, (listing, _) in index.listings.items():
            messages[offset] = listing
        for guide in guides:
            messages[guide.index] = guide.message
    latest = messages[latest_start:]
    reserve = initial_exchange_reserve if not latest else 0
    # With json.dumps' default ", " separator, joining non-empty JSON arrays
    # adds exactly their byte lengths (the two brackets become ", "). Keep
    # byte counts until division to preserve mixed UTF-8 rounding boundaries.
    fixed_bytes = _json_size([*pinned, *latest]) if pinned or latest else 0
    def minimum_tokens(state_message):
        return (fixed_bytes + _json_size([state_message])) // 2 + 1 + tool_tokens + reserve

    required = minimum_tokens(memory)
    original_required = required
    excerpt_count = 0
    if required > max_tokens and result_memory and latest:
        # Work on a projection only. Try progressively smaller log windows
        # before rejecting the turn. The original wire history stays intact.
        for edge in (1024, 384, 96):
            view, count = compact_exchange(latest, result_memory, edge)
            if count:
                fixed_bytes = _json_size([*pinned, *view])
                if minimum_tokens(memory) <= max_tokens:
                    latest, excerpt_count = view, count
                    required = minimum_tokens(memory)
                    break
    parts = {
        'input_budget_tokens': max_tokens,
        'pinned_estimated_tokens': estimate_tokens(pinned),
        'state_estimated_tokens': estimate_tokens([memory]),
        'latest_exchange_estimated_tokens': estimate_tokens(latest) if latest else 0,
        'tool_schema_estimated_tokens': tool_tokens,
        'initial_exchange_reserve_tokens': reserve,
        'minimum_required_tokens': required,
        'uncompressed_minimum_tokens': original_required,
        'recalled_output_excerpts': excerpt_count,
        'output_tokens_recovered': original_required - required,
    }
    if diagnostics is not None:
        diagnostics.update(parts)
    if required > max_tokens:
        raise ValueError(
            'Original request / 上下文预算不足：'
            f'输入预算 {max_tokens}，至少需要约 {required} token'
            f'（固定指令 {parts["pinned_estimated_tokens"]}、状态与活动 Skill {parts["state_estimated_tokens"]}、'
            f'最近完整交互 {parts["latest_exchange_estimated_tokens"]}、工具定义 {tool_tokens}、启动预留 {reserve}）。'
            '已停止请求，避免丢失最近工具结果；请配置模型实际支持的预算或减少本次 Skill 范围。'
        )

    # Pin retained immutable references (Skill specs, user inputs) so they
    # remain usable after old exchanges leave the window. Newest entries win;
    # an entry that does not fit the remaining budget is skipped, never fatal.
    shelf: list[dict[str, Any]] = []
    candidates = [entry for entry in shelf_entries if isinstance(entry, dict)]
    # The latest exchange is mandatory, so its duplicate reference bytes can
    # be made available to other guides and exchanges before packing history.
    priced, _, _ = (_deduplicate_reference_shelf(candidates, latest, keys_for=index.keys_for)
                    if deduplicate_references and candidates else (candidates, 0, 0))
    priced_shelf = []
    for entry, price in reversed(list(zip(candidates, priced))):
        trial = memory_message([], [price, *priced_shelf])
        if minimum_tokens(trial) > max_tokens:
            continue
        shelf = [entry, *shelf]
        priced_shelf = [price, *priced_shelf]
    memory = memory_message([], priced_shelf)

    # Keep at most 1024 estimated tokens of observation metadata. Raw stdout and
    # file content stay in the history/files, never in the pinned checkpoint.
    recent: list[dict] = []
    for observation in reversed(observations[-10:]):
        compact = {key: value for key, value in observation.items()
                   if key in {'tool', 'ok', 'operation', 'mutation_epoch', 'path', 'cwd',
                              'exit_code', 'error_code', 'full_result_path'}}
        compact = {key: value[:300] if isinstance(value, str) else value
                   for key, value in compact.items()}
        candidate = [compact, *recent]
        if estimate_tokens(candidate) > 1024:
            break
        trial = memory_message(candidate, priced_shelf)
        if minimum_tokens(trial) > max_tokens:
            break
        recent = candidate
        memory = trial

    def pack_earlier(first: int, used: int, state_message: dict) -> tuple[int, int]:
        """Keep contiguous complete exchanges. Retry the first miss if state shrinks."""
        state_bytes = _json_size([state_message])
        while first > 0:
            candidate = used + sum(index.price(i, messages[i])
                                   for i in range(starts[first - 1], starts[first]))
            if (candidate + state_bytes) // 2 + 1 + tool_tokens > max_tokens:
                break
            used = candidate
            first -= 1
        return first, used

    def history_from(first: int) -> list[dict]:
        # The latest exchange may have a compact view. Never overwrite the original.
        earlier = messages[starts[first]:latest_start] if starts else []
        return [*pinned, *earlier, *latest]

    first, history_bytes = pack_earlier(max(0, len(starts) - 1), fixed_bytes, memory)
    # Keep the mutable state last so providers can reuse the stable prefix.
    history = history_from(first)
    shelf_view, duplicate_count, duplicate_chars = (
        _deduplicate_reference_shelf(shelf, history, keys_for=index.keys_for) if deduplicate_references and shelf else (shelf, 0, 0)
    )
    memory = memory_message(recent, shelf_view)
    if duplicate_count:
        previous = first
        first, history_bytes = pack_earlier(first, history_bytes, memory)
        if first != previous:
            history = history_from(first)
    # Before discarding an entire exchange, try a recallable excerpt of its
    # long logs. No changes to already retained replies, including the latest.
    restored_logs = 0
    if first and result_memory:
        start, stop = starts[first - 1], starts[first]
        if any(m.get('role') in ('tool', 'user') and isinstance(m.get('content'), str)
               and len(m['content']) > 1024 for m in messages[start:stop]):
            view, count = compact_exchange(messages[start:], result_memory, 384,
                                           keep_tail=len(messages) - stop)
            if count:
                group = view[:stop - start]
                candidate = history_bytes + _json_size(group)
                if (candidate + _json_size([memory])) // 2 + 1 + tool_tokens <= max_tokens:
                    restored_logs = count
                    first, history_bytes = pack_earlier(first - 1, candidate, memory)
                    history = [*pinned, *messages[starts[first]:start], *group,
                               *messages[stop:latest_start], *latest]
    recall = []
    if result_memory and first:
        # A full context should never lose a complete exchange for the index.
        # Prioritize operations no longer listed in recent observations.
        visible = {item.get("operation") for item in recent}
        recall_index = result_index(result_memory)
        for item in sorted(reversed(recall_index), key=lambda i: i["operation"] in visible):
            candidate = [item, *recall]
            if len(candidate) > 12:
                break
            trial = memory_message(recent, shelf_view, candidate)
            if (history_bytes + _json_size([trial])) // 2 + 1 + tool_tokens > max_tokens:
                break
            memory, recall = trial, candidate
    projected = [*history, memory]
    if diagnostics is not None:
        visible_start = starts[first] if starts else len(messages)
        listing_bytes = sum(saved for offset, (_, saved) in index.listings.items() if offset >= visible_start)
        if listing_bytes:
            diagnostics['listing_tokens_saved_estimate'] = listing_bytes // 2
        if restored_logs:
            diagnostics['history_output_excerpts'] = restored_logs
        visible_guides = [g for g in guides if g.index >= visible_start]
        if visible_guides:
            diagnostics.update(
                folded_stage_guides=len(visible_guides),
                stage_tokens_saved_estimate=sum(g.saved_bytes for g in visible_guides) // 2,
            )
        diagnostics.update({
            'state_estimated_tokens': estimate_tokens([memory]),
            'request_estimated_tokens': (history_bytes + _json_size([memory])) // 2 + 1 + tool_tokens,
            'dropped_exchange_count': first,
            'retained_exchange_count': len(starts) - first,
            'indexed_result_count': len(recall),
            'retained_observation_count': len(recent),
            'reference_duplicate_copies_removed': duplicate_count,
            'reference_duplicate_chars_removed': duplicate_chars,
        })
    return projected
