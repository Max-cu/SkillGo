"""Run the same scripted model and in-memory sandbox against two Git revisions."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BASE = "7b61c62d413ce8be9ec99fbaeea41b55a17897af"
SCRIPT = "backend/tests/replay_agent.py"


def measure(revision):
    with TemporaryDirectory() as tmp:
        directory = Path(tmp)
        archive = directory / "backend.zip"
        subprocess.run(["git", "archive", "--format=zip", "-o", str(archive), revision, "backend"],
                       check=True, cwd=ROOT)
        shutil.unpack_archive(archive, directory)
        for fixture in [SCRIPT, "backend/tests/test_single_skill_runtime.py"]:
            shutil.copyfile(ROOT / fixture, directory / fixture)
        subprocess.run([sys.executable, "-B", "-m", "pytest", "-q", SCRIPT], cwd=directory, check=True)
        return {f.stem: json.loads(f.read_text(encoding="utf8")) for f in sorted(directory.glob("*-*.json"))}


if __name__ == "__main__":
    samples = {"current": measure("HEAD"), BASE[:7]: measure(BASE)}
    assert samples["current"].keys() == samples[BASE[:7]].keys()
    (HERE / "measured.json").write_text(json.dumps(samples, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
