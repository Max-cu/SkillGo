"""Keep raw Worker defaults and Compose installations in sync."""
import os
from pathlib import Path
import subprocess
import sys

import pytest


ROOT = Path(__file__).resolve().parents[2]
TURNS = "SKILLGO_SANDBOX_MAX_AGENT_TURNS"
TOOLS = "SKILLGO_SANDBOX_MAX_AGENT_TOOL_CALLS"
STEPS = "SKILLGO_SANDBOX_MAX_AGENT_STEPS"


@pytest.mark.parametrize("overrides, expected", [
    ({}, "0 0"),
    ({STEPS: "9"}, "9 0"),
    ({STEPS: "9", TURNS: "0", TOOLS: "12"}, "0 12"),
    ({TURNS: "3"}, "3 0"),
])
def test_worker_count_limits_in_fresh_process(overrides, expected):
    env = {k: v for k, v in os.environ.items() if k not in {TURNS, TOOLS, STEPS}}
    code = ("from app.config import settings as s\n"
            "print(s.sandbox_max_agent_turns, s.sandbox_max_agent_tool_calls)")
    output = subprocess.check_output([sys.executable, "-c", code], text=True,
                                     cwd=ROOT / "backend", env={**env, **overrides})
    assert output.strip() == expected


def test_deployments_leave_both_count_limits_off_by_default():
    compose = (ROOT / "compose.yaml").read_text(encoding="utf-8")
    for key in (TURNS, TOOLS):
        assert f"{key}: ${{{key}:-0}}" in compose
        for path in (ROOT / ".env.example", ROOT / "deploy/ecs.env.example"):
            values = [line for line in path.read_text(encoding="utf-8").splitlines() if line.startswith(key + "=")]
            assert values == [key + "=0"]
