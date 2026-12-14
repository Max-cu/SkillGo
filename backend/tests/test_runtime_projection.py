"""Shared engine contracts using unrelated, free-form workloads."""
import asyncio
import copy
import json

import pytest

from app.agent_context import ExchangeIndex, estimate_tokens, project_context
from app.agent_policy import AgentExecutionState
from app.directory_listing import compact_listing
from app.model_adapter import _StreamReply
from app.result_memory import remember_result, recall_result
from app.sandbox_agent_loop import _read_file_payload
from app.sandbox_runtime import SandboxRuntimeError


def exchange(key, name, payload):
    return [{'role': 'assistant', 'tool_calls': [{'id': key}], 'reasoning_content': 'original'},
            {'role': 'tool', 'tool_call_id': key,
             'content': json.dumps({'tool_result': name, 'payload': payload}, ensure_ascii=False)}]


def view(messages, budget=60000, **kwargs):
    stats = {}
    result = project_context(messages, checkpoint='{}', skill_contexts=[], loaded=set(),
                             completed=set(), max_tokens=budget, tool_tokens=120, diagnostics=stats, **kwargs)
    assert stats['request_estimated_tokens'] == estimate_tokens(result) + 120 <= budget
    return result, stats


def listing():
    files = [{'path': f'/workspace/skills/catalog/图册/{i // 20}/item "x" {i}.png',
              'type': 'file' if i % 7 else 'dir', 'size': i} for i in range(500)]
    return dict(full_result_path='/workspace/work/tool-results/catalog.json', content=files)


def test_lossless_grouping_survives_recovery_and_eviction():
    payload = listing()
    messages = [{'role': 'system', 'content': 'Catalog assets'}, {'role': 'user', 'content': '用户目标'},
                *exchange('catalog', 'list_files', payload)]
    pristine = copy.deepcopy(messages)
    index = ExchangeIndex()
    projected, stats = view(messages, exchange_index=index)
    assert stats['listing_tokens_saved_estimate'] > 10000
    compact = json.loads(projected[3]['content'])['payload']
    assert compact['full_result_path'] == payload['full_result_path']
    assert [{'path': group['directory'] + '/' + name, 'type': kind, 'size': size}
            for group in compact['content']['groups']
            for name, kind, size in group['entries']] == payload['content']
    assert messages == pristine and projected[2] == pristine[2]
    assert view(pristine) == (projected, stats)
    messages.extend(exchange('work', 'command', {'exit_code': 0}))
    assert view(messages, exchange_index=index) == view(messages)
    _, tight = view(messages, budget=1200, exchange_index=index)
    assert tight['dropped_exchange_count'] == 1 and 'listing_tokens_saved_estimate' not in tight
    plain = messages[:2] + messages[-2:]
    assert view(plain, exchange_index=index) == view(plain)


def test_do_not_drop_unknown_metadata_or_transform_user_data():
    payload = listing()
    payload['content'][3]['extra'] = 'preserve'
    message = exchange('id', 'list_files', payload)[1]
    assert compact_listing(message) is message
    for name in ('read_file', 'run_python', 'command'):
        message = exchange('id', name, listing())[1]
        assert compact_listing(message) is message


def test_long_simulation_log_keeps_tool_pair_only_with_exact_recall():
    log = {'stdout': 'iteration 42\n' * 2000, 'stderr': '', 'exit_code': 0}
    entries = []
    remember_result(entries, operation=5, tool='command', payload=log, epoch=1)
    messages = [{'role': 'system', 'content': 'Solve'}, {'role': 'user', 'content': '模型输入'},
                *exchange('solve', 'command', log), *exchange('write', 'write_file', {'ok': True})]
    before = copy.deepcopy(messages)
    projected, stats = view(messages, budget=1700, result_memory=entries)
    assert stats['dropped_exchange_count'] == 0 and stats['history_output_excerpts'] == 1
    assert projected[2] == before[2] and projected[4:-1] == before[4:] and messages == before
    operation = json.loads(projected[3]['content'])['payload']['recall_operation']
    assert operation == 5 and recall_result(entries, {'operation': operation}, 2)['workspace_changed']
    assert view(messages, budget=1700)[1]['dropped_exchange_count'] == 1
    # Same output from a newer command cannot restore an evicted operation.
    messages[4:] = exchange('solve2', 'command', log)
    assert view(messages, budget=1700, result_memory=entries)[1]['dropped_exchange_count'] == 1


@pytest.mark.parametrize('fault', [None, 'offset', 'total_chars', 'eof', 'short', 'read'])
def test_parallel_reference_pages_are_bounded_ordered_and_atomic(fault):
    text = ''.join(str(i) * 30000 for i in range(6)) + '末尾'
    path = '/workspace/skill/manual.txt'

    class Pages:
        active = peak = 0

        async def read_text_window(self, name, *, offset, limit):
            self.active += 1
            self.peak = max(self.active, self.peak)
            try:
                await asyncio.sleep(0.002 if offset == 30000 else 0)
                part = text[offset:offset + limit]
                result = dict(path=name, offset=offset, content=part, total_chars=len(text),
                              eof=offset + len(part) == len(text))
                if offset == 60000 and fault:
                    if fault == 'read':
                        raise SandboxRuntimeError('SANDBOX_READ_FAILED', 'read failed')
                    if fault == 'short':
                        result['content'] = part[:-1]
                    else:
                        result[fault] = -1
                return result
            finally:
                self.active -= 1

    pages = Pages()
    state = AgentExecutionState(1)
    pending = _read_file_payload(pages, state, path, ['/workspace/skill'], offset=0, limit=30000,
                                 complete_reference=True, max_complete_chars=200000)
    if fault:
        with pytest.raises(SandboxRuntimeError):
            asyncio.run(pending)
        assert not state.reference_shelf
    else:
        assert asyncio.run(pending)['content'] == text
    assert pages.peak == 3 and pages.active == 0


def test_stream_interleaves_native_calls_and_preserves_usage_trailer():
    stream = _StreamReply()
    for n in range(2500):
        calls = [{'index': i, 'id': str(i) if not n else '',
                  'function': {'name': 'read_file' if not n else '', 'arguments': letter}}
                 for i, letter in [(1, '中'), (0, 'b')]]
        stream.add({'model': 'fixture', 'choices': [{'delta': {'tool_calls': calls}}]})
    stream.add({'choices': [{'finish_reason': 'tool_calls', 'delta': {'content': 'done'}}]})
    stream.add({'choices': [], 'usage': {'completion_tokens': 32}})
    payload = stream.payload()
    result = payload['choices'][0]
    assert result['finish_reason'] == 'tool_calls' and payload['usage']['completion_tokens'] == 32
    assert result['message']['content'] == 'done'
    assert [(call['id'], call['function']['arguments']) for call in result['message']['tool_calls']] == [
        ('0', 'b' * 2500), ('1', '中' * 2500)]
