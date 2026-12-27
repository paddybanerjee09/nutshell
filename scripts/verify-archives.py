"""Offline archive-format test. Requires Bash, coreutils, tar, OpenSSL, age and Python 3.11+."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / "deploy/host/pack.sh"
PREFIX = "20261227T023000Z-" + "a" * 40
JOURNAL = ["1234:" + "b" * 64]
# Load the same embedded reader shipped to the offline recovery machine. Never run its CLI.
source = (ROOT / "deploy/restore.sh").read_text(encoding="utf8").split("<<'PY'\n", 1)[1].removesuffix("PY\n")
reader = {"__name__": "archive_test"}
exec(compile(source, "deploy/restore.sh", "exec"), reader)
reader["env"] = {key: value for key, value in os.environ.items() if key.upper() in ("PATH", "SYSTEMROOT", "WINDIR")}


class Archives(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        self.keys = [self.root / "data.key", self.root / "secrets.key"]
        for key in self.keys:
            subprocess.run(["age-keygen", "-o", key], check=True, capture_output=True)
        self.recipients = [subprocess.check_output(["age-keygen", "-y", key], text=True).strip() for key in self.keys]

    def pack(self, folder, kind="backup", journal=JOURNAL):
        path = self.root / folder
        (path / "data/media").mkdir(parents=True)
        (path / "secrets").mkdir()
        (path / "data/database.dump").write_bytes(b"PGDMP\x00\xff")
        for filename in ("migration.env", "runtime.env"):
            (path / "secrets" / filename).write_bytes(os.urandom(64))
        subprocess.run(["bash", PACK, PREFIX, kind, *self.recipients], cwd=path,
                       input=json.dumps(journal) + "\n", text=True, check=True)
        name = ("previous-" if kind == "snapshot" else "") + PREFIX
        for part in ("secrets", "data"):
            suffix = "." + part + ".age"
            if name != PREFIX:
                (path / (PREFIX + suffix)).rename(path / (name + suffix))
        return path / name

    def check_pair(self, prefix):
        with tempfile.TemporaryDirectory(dir=self.root) as scratch:
            work = Path(scratch)
            data, _ = reader["decrypt"](prefix, self.keys[0], "data", work / "data")
            secrets, _ = reader["decrypt"](prefix, self.keys[1], "secrets", work / "secrets")
            manifest = json.loads((work / "data/manifest.json").read_bytes())
            journal = reader["validate_pair"](prefix, manifest, secrets)
            for part, challenge in (("data", data), ("secrets", secrets)):
                self.assertTrue(challenge == (prefix.parent / part / (part + ".challenge")).read_bytes())
            self.assertEqual((work / "data/database.dump").read_bytes(), b"PGDMP\x00\xff")
            return journal

    def test_offsite_and_local_naming(self):
        self.assertEqual(self.check_pair(self.pack("daily")), JOURNAL)
        self.assertEqual(self.check_pair(self.pack("before", "snapshot")), JOURNAL)
        self.assertEqual(self.check_pair(self.pack("initial", "snapshot", [])), [])
        with self.assertRaises(ValueError):
            self.check_pair(self.pack("empty", "backup", []))

    def test_snapshot_cannot_be_renamed_as_an_offsite_backup(self):
        prefix = self.pack("local", "snapshot")
        for suffix in (".data.age", ".secrets.age"):
            Path(str(prefix) + suffix).rename(prefix.parent / (PREFIX + suffix))
        with self.assertRaises(ValueError):
            self.check_pair(prefix.parent / PREFIX)

    def test_reject_swapped_keys_and_mixed_archives_even_for_identical_revision_and_time(self):
        first, second = self.pack("one"), self.pack("two")
        self.assertEqual(self.check_pair(first), JOURNAL)
        self.assertEqual(self.check_pair(second), JOURNAL)
        with self.assertRaises((ValueError, EOFError, OSError, tarfile.ReadError)):
            reader["decrypt"](first, self.keys[1], "data", self.root / "wrong")
        shutil.copyfile(str(second) + ".secrets.age", str(first) + ".secrets.age")
        with self.assertRaises(ValueError):
            self.check_pair(first)


if __name__ == "__main__":
    unittest.main()
