#!/usr/bin/env python3
"""Remove inline [reference:N] markers from Markdown source files.

By default the script only previews the changes. Pass --write to update files.
Only numeric markers in the inclusive range [reference:0]..[reference:53]
are removed; all other text is left unchanged.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path


MARKER_PATTERN = re.compile(r"\[reference:(\d+)\]")
DEFAULT_MIN_INDEX = 0
DEFAULT_MAX_INDEX = 53
EXCLUDED_DIRECTORIES = {".git", "node_modules", "dist", "graphify-out"}


def markdown_files(root: Path):
    """Yield Markdown files below root, excluding generated/dependency trees."""
    for path in root.rglob("*.md"):
        if any(part in EXCLUDED_DIRECTORIES for part in path.parts):
            continue
        if path.is_file():
            yield path


def remove_markers(text: str, minimum: int, maximum: int) -> tuple[str, int]:
    removed = 0

    def replace(match: re.Match[str]) -> str:
        nonlocal removed
        index = int(match.group(1))
        if minimum <= index <= maximum:
            removed += 1
            return ""
        return match.group(0)

    return MARKER_PATTERN.sub(replace, text), removed


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--root",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="Project root to scan (default: repository root)",
    )
    parser.add_argument(
        "--min-index",
        type=int,
        default=DEFAULT_MIN_INDEX,
        help=f"Minimum reference index, inclusive (default: {DEFAULT_MIN_INDEX})",
    )
    parser.add_argument(
        "--max-index",
        type=int,
        default=DEFAULT_MAX_INDEX,
        help=f"Maximum reference index, inclusive (default: {DEFAULT_MAX_INDEX})",
    )
    parser.add_argument(
        "--write",
        action="store_true",
        help="Write the cleaned content back to Markdown files",
    )
    args = parser.parse_args()

    root = args.root.resolve()
    if not root.is_dir():
        parser.error(f"root directory does not exist: {root}")
    if args.min_index < 0 or args.max_index < args.min_index:
        parser.error("reference index range is invalid")

    total_files = 0
    changed_files = 0
    total_removed = 0

    for path in sorted(markdown_files(root)):
        original_bytes = path.read_bytes()
        try:
            original = original_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            print(f"SKIP {path}: not UTF-8 ({exc})", file=sys.stderr)
            continue

        cleaned, removed = remove_markers(original, args.min_index, args.max_index)
        total_files += 1
        if removed == 0:
            continue

        changed_files += 1
        total_removed += removed
        action = "WRITE" if args.write else "DRY-RUN"
        print(f"{action} {path.relative_to(root)}: remove {removed} marker(s)")

        if args.write:
            path.write_bytes(cleaned.encode("utf-8"))

    mode = "updated" if args.write else "would update"
    print(
        f"Scanned {total_files} Markdown file(s); {mode} {changed_files} file(s), "
        f"removed {total_removed} marker(s)."
    )
    if not args.write and total_removed:
        print("Re-run with --write to apply these changes.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
