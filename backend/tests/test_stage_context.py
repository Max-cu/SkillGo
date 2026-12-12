import copy
import json

import pytest

from app.agent_context import estimate_tokens, project_context
from app.sandbox_agent_loop import _observation_in_context
from app.skill_phase_contracts import available_reference_paths, stage_contracts
from app.stage_context import StageContext

ROOT = '/workspace/skill'
CHECK = 'scripts/validators/check_design.py'
FIRST, STYLE, NEXT = [f'{ROOT}/references/{name}.md' for name in ('design', 'style', 'build')]
GUIDE = """## Step 0: Design
全文加载 `references/design.md` 和 `style.md`
运行 `python scripts/validators/check_design.py --pages <n>`
## Step 1: Build
Load `references/build.md` in full.
"""
TEXT = '正文\n"二" ' * 5000


def stages(guide=GUIDE):
    handoffs = {}
    groups = stage_contracts({'root': ROOT, 'skill_md': guide}, handoffs=handoffs)['groups']
    return StageContext(ROOT, groups, handoffs)


def read(path, text):
    return dict(ok=True, reference=True, required_reference=True, complete=True, eof=True,
                retained=False, offset=0, path=path, content=text, total_chars=len(text))


def exchange(call_id, tool, payload):
    return [{'role': 'assistant', 'reasoning_content': 'unchanged', 'tool_calls': [{'id': call_id}]},
            {'role': 'tool', 'tool_call_id': call_id,
             'content': json.dumps({'tool_result': tool, 'payload': payload}, ensure_ascii=False)}]


def transcript(first=None, check=None, last=None):
    early = {**read(FIRST, TEXT), 'phase_references': [read(STYLE, 'ongoing constraints')], **(first or {})}
    return [{'role': 'system', 'content': GUIDE}, {'role': 'user', 'content': 'deliver'}] + (
        exchange('one', 'read_file', early)
        + exchange('two', 'command', {'stage_check': CHECK, 'exit_code': 0, **(check or {})})
        + exchange('three', 'read_file', {**read(NEXT, 'build guide'), **(last or {})}))


def project(messages, index, budget=872000):
    diagnostics = {}
    view = project_context(messages, checkpoint='{}', skill_contexts=[], loaded=set(), completed=set(),
                           max_tokens=budget, stage_context=index, diagnostics=diagnostics)
    assert estimate_tokens(view) == diagnostics['request_estimated_tokens'] <= budget
    return view, diagnostics


def test_projection_saves_only_visible_bytes_and_recovers_without_state():
    messages = transcript()
    original = copy.deepcopy(messages)
    raw, _ = project(messages, None)
    view, stats = project(messages, stages())
    assert view[:3] == raw[:3] and view[4:] == raw[4:] and messages == original
    assert stats['folded_stage_guides'] == 1
    assert abs(estimate_tokens(raw) - estimate_tokens(view) - stats['stage_tokens_saved_estimate']) <= 1
    assert available_reference_paths(view) == {STYLE, NEXT}
    assert not _observation_in_context(read(FIRST, TEXT), view)
    assert _observation_in_context(read(FIRST, TEXT), raw)
    assert project(copy.deepcopy(original), stages())[0] == view
    # Under tight pressure, keeping the smaller result preserves every call ID.
    compact, stats = project(messages, stages(), budget=estimate_tokens(view))
    assert compact == view and stats['dropped_exchange_count'] == 0
    _, stats = project(messages, stages(), budget=estimate_tokens(view) - 1)
    assert stats['dropped_exchange_count'] == 1 and not stats.get('folded_stage_guides')


@pytest.mark.parametrize('change', [
    {'first': {'phase_references': []}}, {'first': {'reference': False}},
    {'first': {'required_reference': False}}, {'check': {'error_code': 'FAILED'}},
    {'first': {'truncated': True}}, {'first': {'eof': False}},
    {'first': {'sha256': 'other'}}, {'first': {'retained': True}},
    {'first': {'offset': 5}}, {'first': {'path': '/workspace/input/design.md'}},
    {'first': {'path': ROOT + '/work/design.md'}}, {'first': read(FIRST, 'small')},
    {'check': {'exit_code': 1}}, {'check': {'ok': False}}, {'check': {'stage_check': 'different'}},
    {'last': {'ok': False}}, {'last': {'complete': False}}, {'last': {'error_code': 'FAILED'}},
])
def test_no_handoff_without_complete_validated_evidence(change):
    messages = transcript(**change)
    assert project(messages, stages()) == project(messages, None)


def test_failed_recheck_or_backtracking_reopens_guide_and_invalidates_stale_signal():
    index = stages()
    messages = transcript()
    assert project(messages, index)[1]['folded_stage_guides'] == 1
    messages.extend(exchange('repeat', 'command', {'stage_check': CHECK, 'exit_code': 1}))
    assert project(messages, index) == project(messages, None)
    messages.extend(exchange('retry', 'command', {'stage_check': CHECK, 'exit_code': 0}))
    assert project(messages, index) == project(messages, None)
    messages.extend(exchange('later', 'read_file', read(NEXT, 'more')))
    assert project(messages, index)[1]['folded_stage_guides'] == 1
    messages.extend(exchange('again', 'read_file', read(FIRST, TEXT)))
    assert project(messages, index) == project(messages, None)
    assert project(transcript()[:-2], index) == project(transcript()[:-2], None)


def test_read_files_preserves_other_results_and_native_fields():
    messages = transcript()
    batch = {'ok': True, 'results': [{'tool': 'read_file', 'payload': read(path, text)} for path, text in
                                   [(FIRST, TEXT), (STYLE, 'style'), ('/workspace/input/data', TEXT)]]}
    messages[2:4] = exchange('one', 'read_files', batch)
    view, stats = project(messages, stages())
    items = json.loads(view[3]['content'])['payload']['results']
    assert stats['folded_stage_guides'] == 1 and items[1:] == batch['results'][1:]
    assert view[3]['tool_call_id'] == 'one' and items[0]['payload']['stage_guide_folded']


def test_only_unique_adjacent_stages_and_actual_validator_path():
    assert not stages(GUIDE + GUIDE).handoffs
    assert not stages(GUIDE.replace('Step 1', 'Step 2')).handoffs
    assert not stages(GUIDE.replace('in full.', 'and `design.md` in full.')).handoffs
    assert not stages(GUIDE + '\nRun `' + CHECK + '`').handoffs
    index = stages()
    assert index.validator(['python3', CHECK], ROOT) == CHECK
    assert index.validator(['python', ROOT + '/' + CHECK], '/workspace') == CHECK
    assert not index.validator(['python', CHECK], '/workspace/work')
    assert not index.validator(['python', CHECK, '--help'], ROOT)
    assert not index.validator(['echo', CHECK], ROOT)


@pytest.mark.parametrize('tool', ['run_commands', 'run_skill_workflow'])
@pytest.mark.parametrize('invalid', ['', 'failed', 'skipped', 'incomplete', 'timed_out', 'other_tool'])
def test_handoff_requires_complete_batch_and_actual_command_result(tool, invalid):
    result = {'exit_code': 0, 'stage_check': CHECK}
    child = {'index': 1, 'tool': 'command', 'payload': result}
    batch = dict(ok=True, results=[child], skipped_indexes=[], requested_count=1, executed_count=1, succeeded_count=1)
    if invalid == 'failed':
        batch['ok'] = False
    elif invalid == 'skipped':
        batch['skipped_indexes'] = [2]
    elif invalid == 'incomplete':
        batch['requested_count'] = 2
    elif invalid == 'timed_out':
        result['timed_out'] = True
    elif invalid == 'other_tool':
        child['tool'] = 'read_file'
    messages = transcript()
    messages[4:6] = exchange('two', tool, batch)
    view, diagnostics = project(messages, stages())
    assert diagnostics.get('folded_stage_guides', 0) == int(not invalid)
    assert view[5] == messages[5]


@pytest.mark.parametrize('interpreter,script', [('node', 'qa/reconcile.mjs'), ('Rscript', 'analysis/fit.R'),
                                               ('bash', 'validate.sh'), ('python', 'tools/metrics.py')])
def test_explicit_validation_can_be_outside_python_and_workflow_catalog(interpreter, script):
    guide = GUIDE.replace('运行 `python scripts/validators/check_design.py --pages <n>`',
                          f'Validation: `{interpreter} {script}`')
    index = stages(guide)
    assert index.validator([interpreter, script], ROOT) == script
    assert not stage_contracts({'root': ROOT, 'skill_md': guide})['workflows']
    assert project(transcript(check={'stage_check': script}), index)[1]['folded_stage_guides'] == 1
