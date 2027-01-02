"""scripts/version.py: sets the version in every file and notices any file that disagrees."""
import importlib.util
import shutil
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "version.py"
if not SCRIPT.exists():
    pytest.skip("only backend/ is mounted here", allow_module_level=True)

spec = importlib.util.spec_from_file_location("kc_version", SCRIPT)
version = importlib.util.module_from_spec(spec)
spec.loader.exec_module(version)

FILES = sorted({name for name, _, _ in version.PLACES} | {"CHANGELOG.md", "SECURITY.md"})


@pytest.fixture
def copy(tmp_path):
    for name in FILES:
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / name, tmp_path / name)
    return tmp_path


def release(root, number):
    path = root / "CHANGELOG.md"
    text = path.read_bytes().decode("utf-8")
    path.write_bytes(text.replace("## [Unreleased]", "## [Unreleased]\n\n### Fixed\n- Something.\n", 1).encode("utf-8"))
    version.set_version(root, number, "2030-01-02")


def test_the_repo_agrees_with_itself():
    assert version.check(ROOT) == []


def test_set_updates_every_file(copy):
    major = version.read(copy, "VERSION").split(".")[0]
    release(copy, f"{major}.998.7")
    assert version.check(copy) == []
    assert f"## [{major}.998.7] - 2030-01-02" in version.read(copy, "CHANGELOG.md")


@pytest.mark.parametrize("place", version.PLACES, ids=lambda p: f"{p[0]}:{p[1][:12]}")
def test_one_stale_place_is_noticed(copy, place):
    name, pattern, _ = place
    stale = version.re.sub(pattern, r"\g<1>0.0.1\g<3>", version.read(copy, name), count=1, flags=version.re.MULTILINE)
    (copy / name).write_bytes(stale.encode("utf-8"))
    assert version.check(copy)


def test_a_new_major_needs_the_security_table(copy):
    release(copy, "998.0.0")
    assert any("SECURITY.md" in p for p in version.check(copy))


def test_refuses_a_lower_number_and_an_empty_changelog(copy):
    with pytest.raises(SystemExit, match="not higher"):
        version.set_version(copy, "0.1.0", "2030-01-02")
    release(copy, "997.0.0")  # leaves [Unreleased] empty
    before = version.read(copy, "VERSION")
    with pytest.raises(SystemExit, match="nothing under"):
        version.set_version(copy, "998.0.0", "2030-01-02")
    assert version.read(copy, "VERSION") == before
