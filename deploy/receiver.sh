#!/bin/bash
# Dedicated non-root storage account. Force this command with restrict in authorized_keys.
set -euo pipefail
umask 077
exec /usr/bin/python3 -I - "$@" 3<&0 <<'PY'
import datetime, fcntl, hashlib, os, pathlib, pwd, re, shutil, stat, sys, tempfile, time

archive = re.compile(r"([0-9]{8}T[0-9]{6}Z-[a-f0-9]{40})\.(data|secrets)\.age")

def parse(argv, original):
    if len(argv) != 2 or not re.fullmatch("[1-9][0-9]{0,2}", argv[1]):
        raise ValueError()
    days = int(argv[1])
    if not 7 <= days <= 365:
        raise ValueError()
    command = re.fullmatch(r"store ([^ ]+) ([0-9a-f]{64})", original)
    if not command or not (name := archive.fullmatch(command[1])):
        raise ValueError()
    datetime.datetime.strptime(name[1][:16], "%Y%m%dT%H%M%SZ")
    return days, name, command[2]

def store():
    if os.geteuid() == 0:
        raise PermissionError()
    days, name, expected = parse(sys.argv, os.environ.get("SSH_ORIGINAL_COMMAND", ""))
    directory = pathlib.Path(pwd.getpwuid(os.geteuid()).pw_dir) / "nutshell-archive"
    directory.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(directory, os.O_DIRECTORY | os.O_NOFOLLOW)
    info = os.fstat(fd)
    if info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise PermissionError()
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    destination = directory / name[0]
    available = shutil.disk_usage(directory).free - 2**30
    digest = hashlib.sha256()
    # A temporary file in this directory and a hard link give atomic no-replace.
    with tempfile.NamedTemporaryFile(dir=directory) as temp, os.fdopen(3, "rb") as stream:
        first = True
        while chunk := stream.read(1024 * 1024):
            if first and not chunk.startswith(b"age-encryption.org/v1\n"):
                raise ValueError()
            first = False
            available -= len(chunk)
            if available < 0:
                raise OSError()
            digest.update(chunk)
            temp.write(chunk)
        if first or digest.hexdigest() != expected:
            raise ValueError()
        temp.flush()
        os.fsync(temp.fileno())
        os.link(temp.name, destination)
        os.fsync(fd)

    # Use arrival times, never the sender's clock. Keep the current pair and
    # never prune in response to a partial or failed upload.
    if all((directory / (name[1] + suffix)).is_file() for suffix in (".data.age", ".secrets.age")):
        cutoff = time.time() - days * 86400
        for entry in directory.iterdir():
            match = archive.fullmatch(entry.name)
            if match and match[1] != name[1]:
                old = entry.lstat()
                if stat.S_ISREG(old.st_mode) and old.st_uid == info.st_uid and old.st_mtime < cutoff:
                    entry.unlink()
        os.fsync(fd)

try:
    store()
except Exception:
    sys.exit("Archive refused. Check command, retention, checksum, space, lock and existing files.")
print("stored")
PY
