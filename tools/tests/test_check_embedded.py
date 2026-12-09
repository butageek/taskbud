"""Unit tests for tools/check_embedded.py — the release gate that refuses an
exe that does not carry every file of the built UI.

Run from the repo root (stdlib only, no pytest):

    python3 -m unittest discover -s tools/tests -v

The "exe" is whatever bytes a file holds: the gate looks names and file
contents up in it, as it does in taskbud.exe.
"""
import contextlib
import io
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import check_embedded as gate  # noqa: E402


def make_dist(root: pathlib.Path):
    """A dist/ like Vite leaves: index.html, a public file, hashed assets."""
    (root / "assets").mkdir(parents=True)
    files = {
        "index.html": b'<script type="module" src="/assets/index-AbC123.js"></script>',
        "app-icon.png": bytes(range(256)) + b"\x00\x01\x02",
        "theme-boot.js": b"(function(){})();",
        "assets/index-AbC123.js": b"console.log('ui')" * 50,
        "assets/index-AbC123.css": b"body{color:red}",
        "assets/inter-latin-Dx4kXJAl.woff2": bytes(3000),
    }
    for rel, data in files.items():
        (root / rel).write_bytes(data)
    return files


def fake_exe(files, drop=()):
    """An "exe" made of a file table (the names) and the files' bytes."""
    out = b"MZ" + b"\x00" * 60
    for rel, data in files.items():
        out += rel.rsplit("/", 1)[-1].encode() + b"\x00"
    for rel, data in files.items():
        if rel not in drop:
            out += data
    return out


class Gate(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dist = pathlib.Path(self.tmp.name) / "dist"
        self.files = make_dist(self.dist)
        self.exe = pathlib.Path(self.tmp.name) / "taskbud.exe"

    def run_gate(self, *argv):
        with mock.patch.object(sys, "argv", ["check_embedded.py", *argv]):
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                code = gate.main()
        return code, out.getvalue()

    def test_dist_files_are_listed_with_forward_slashes(self):
        files = gate.dist_files(self.dist)
        self.assertEqual([rel for rel, _ in files][:2], ["app-icon.png", "assets/index-AbC123.css"])
        self.assertIn(("assets/index-AbC123.js", self.files["assets/index-AbC123.js"]), files)

    def test_an_exe_with_everything_passes_and_counts(self):
        self.exe.write_bytes(fake_exe(self.files))
        code, out = self.run_gate(str(self.exe), str(self.dist))
        self.assertEqual(code, 0, out)
        self.assertIn("embeds every file in", out)
        self.assertIn("(6 files)", out)

    def test_a_missing_file_fails_by_name_and_content(self):
        # An exe built from an older dist/ lacks what the new one has.
        self.exe.write_bytes(fake_exe(self.files, drop=("assets/index-AbC123.css", "app-icon.png")))
        code, out = self.run_gate(str(self.exe), str(self.dist))
        self.assertEqual(code, 1, out)
        self.assertIn("does not embed 2 of 6 files", out)
        self.assertIn("app-icon.png: its bytes are not in the exe", out)
        self.assertIn("assets/index-AbC123.css: its bytes are not in the exe", out)
        # The gate compares exe and dist/: a dist/ that itself lacks
        # app-icon.png (the v0.1.0 lesson) is why public/app-icon.png must be
        # tracked, which the failure message reminds of.
        (self.dist / "app-icon.png").unlink()
        files = gate.dist_files(self.dist)
        self.exe.write_bytes(fake_exe(self.files))
        self.assertEqual(gate.missing_from(self.exe.read_bytes(), files), [])
        self.assertIn("is the source file tracked in git?", out)

    def test_a_name_that_is_there_for_another_reason_does_not_hide_missing_bytes(self):
        # "index.html" is a string in mygo's own code; the content decides.
        self.exe.write_bytes(fake_exe(self.files, drop=("index.html",)) + b"index.html\0")
        missing = gate.missing_from(self.exe.read_bytes(), gate.dist_files(self.dist))
        self.assertEqual(missing, [("index.html", "its bytes are not in the exe")])

    def test_an_exe_with_nothing_embedded_fails_on_every_file(self):
        self.exe.write_bytes(b"MZ" + b"\x00" * 100)
        code, out = self.run_gate(str(self.exe), str(self.dist))
        self.assertEqual(code, 1, out)
        self.assertIn("does not embed 6 of 6 files", out)
        self.assertIn("index.html: its name is not in the exe", out)

    def test_an_empty_dist_fails(self):
        self.exe.write_bytes(fake_exe(self.files))
        code, out = self.run_gate(str(self.exe), str(pathlib.Path(self.tmp.name) / "empty"))
        self.assertEqual(code, 1, out)
        self.assertIn("holds no files", out)

    def test_non_pe_input_fails_with_the_reason(self):
        self.exe.write_bytes(b"not an exe")
        code, out = self.run_gate(str(self.exe), str(self.dist))
        self.assertEqual(code, 1, out)
        self.assertIn("no MZ signature", out)

    def test_wrong_usage_prints_the_usage_and_returns_2(self):
        code, out = self.run_gate()
        self.assertEqual(code, 2)
        self.assertIn("Usage", out)


if __name__ == "__main__":
    unittest.main()
