#!/usr/bin/env python3
"""Fail if taskbud.exe does not embed every file of the built UI.

main.go embeds dist/ (`//go:embed all:dist`) and mygo serves it as the app's
frontend. Go's embed keeps each file's bytes verbatim in the read-only data
and its name in the file table, so both can be looked for in the exe. Every
file is checked, by name and by content: v0.1.0 shipped without
/app-icon.png (the sidebar logo, the empty list) because the file was missing
from a fresh checkout's dist/, and no other gate noticed.

Usage: check_embedded.py <path-to-exe> [<dist-dir>]

A file whose name or bytes the exe lacks fails the gate by its path in dist/.
"""
import pathlib
import sys


def dist_files(dist: pathlib.Path):
    """[(relative path with `/` separators, bytes), …] under dist, sorted."""
    files = []
    for path in sorted(p for p in dist.rglob("*") if p.is_file()):
        files.append((path.relative_to(dist).as_posix(), path.read_bytes()))
    return files


def missing_from(exe: bytes, files):
    """[(path, why), …] for the files the exe does not embed."""
    missing = []
    for rel, data in files:
        if pathlib.PurePosixPath(rel).name.encode() not in exe:
            missing.append((rel, "its name is not in the exe"))
        elif data and data not in exe:
            missing.append((rel, "its bytes are not in the exe"))
    return missing


def main() -> int:
    if len(sys.argv) not in (2, 3):
        print(__doc__)
        return 2
    exe_path, dist = sys.argv[1], pathlib.Path(sys.argv[2] if len(sys.argv) == 3 else "dist")
    try:
        exe = pathlib.Path(exe_path).read_bytes()
        if exe[:2] != b"MZ":
            raise ValueError(f"{exe_path} is not a Windows executable (no MZ signature)")
        files = dist_files(dist)
    except (OSError, ValueError) as e:
        print(f"FAIL: cannot check {exe_path} against {dist}: {e}")
        return 1
    if not files:
        print(f"FAIL: {dist} holds no files — did the UI build?")
        return 1
    missing = missing_from(exe, files)
    if missing:
        print(f"FAIL: {exe_path} does not embed {len(missing)} of {len(files)} files in {dist}/:")
        for rel, why in missing:
            print(f"       {rel}: {why}")
        print("       The exe embeds dist/ at compile time (main.go): build the UI first, and commit")
        print("       the files dist/ copies from public/ (is the source file tracked in git?).")
        return 1
    print(f"OK: {exe_path} embeds every file in {dist}/ ({len(files)} files), by name and by content")
    return 0


if __name__ == "__main__":
    sys.exit(main())
