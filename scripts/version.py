#!/usr/bin/env python3
"""The app's version number: set it everywhere, or check that every place agrees.

    python scripts/version.py set 1.2.0   # edits every file and dates the changelog
    python scripts/version.py check       # what CI runs

Which number to pick: "Version numbers" in docs/RELEASE.md. VERSION is the source of truth.
"""
import datetime
import re
import sys
from pathlib import Path

NUMBER = r"\d+\.\d+\.\d+"

# file, pattern whose middle group is the number, how many times it must occur
PLACES = [
    ("VERSION", rf"(^)({NUMBER})(\s*$)", 1),
    ("frontend/package.json", rf'(^  "version": ")({NUMBER})(")', 1),
    # the lockfile names the app twice: at the top and as its root package
    ("frontend/package-lock.json", rf'("name": "kidschores-frontend",\s+"version": ")({NUMBER})(")', 2),
    ("backend/app/main.py", rf'(^    version=")({NUMBER})(")', 1),
    ("README.md", rf"(badge/Version-v)({NUMBER})(-)", 1),
    ("README.md", rf"(Current version: \*\*)({NUMBER})(\*\*)", 1),
]


def read(root: Path, name: str) -> str:
    return (root / name).read_bytes().decode("utf-8")


def check(root: Path) -> list[str]:
    """Every problem found, empty when all places agree."""
    version = read(root, "VERSION").strip()
    if not re.fullmatch(NUMBER, version):
        return [f"VERSION is {version!r}, expected a number such as 1.2.0"]
    problems = []
    for name, pattern, times in PLACES:
        found = [m[1] for m in re.findall(pattern, read(root, name), re.MULTILINE)]
        if found != [version] * times:
            problems.append(f"{name}: expected {times} x {version}, found {found or 'none'}")
    if not re.search(rf"^## \[{re.escape(version)}\] - \d{{4}}-\d\d-\d\d", read(root, "CHANGELOG.md"), re.MULTILINE):
        problems.append(f"CHANGELOG.md: no dated entry for {version}")
    major = version.split(".")[0]
    if not re.search(rf"^\| *{major}\.x +\| *Yes", read(root, "SECURITY.md"), re.MULTILINE):
        problems.append(f"SECURITY.md: the supported-versions table has no '{major}.x | Yes' row")
    return problems


def set_version(root: Path, version: str, today: str) -> None:
    if not re.fullmatch(NUMBER, version):
        sys.exit(f"{version!r} is not a number such as 1.2.0")
    current = read(root, "VERSION").strip()
    if [int(n) for n in version.split(".")] <= [int(n) for n in current.split(".")]:
        sys.exit(f"{version} is not higher than the current {current}")

    changelog = read(root, "CHANGELOG.md")
    section = re.search(r"^## \[Unreleased\]\s*?(\r?\n)(.*?)(?=^## \[)", changelog, re.MULTILINE | re.DOTALL)
    if not section or not section[2].strip():
        sys.exit("CHANGELOG.md has nothing under [Unreleased]; describe the release there first")
    newline = section[1]
    heading = f"## [Unreleased]{newline}{newline}## [{version}] - {today}{newline}"

    edited = {"CHANGELOG.md": changelog[:section.start()] + heading + section[2] + changelog[section.end():]}
    for name, pattern, times in PLACES:
        text, count = re.subn(
            pattern, lambda m: m[1] + version + m[3], edited.get(name) or read(root, name), flags=re.MULTILINE
        )
        if count != times:
            sys.exit(f"{name}: expected {times} version number(s), found {count}; nothing was changed")
        edited[name] = text
    for name, text in edited.items():
        (root / name).write_bytes(text.encode("utf-8"))
        print("updated", name)


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    args = sys.argv[1:]
    if len(args) == 2 and args[0] == "set":
        set_version(root, args[1], datetime.date.today().isoformat())
    elif args != ["check"]:
        sys.exit(__doc__)
    problems = check(root)
    for problem in problems:
        print("FAIL:", problem)
    if problems:
        sys.exit("The version is not the same everywhere. See docs/RELEASE.md, section 1.")
    print("All places agree on", read(root, "VERSION").strip())


if __name__ == "__main__":
    main()
