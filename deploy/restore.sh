#!/bin/bash
# Run on an independent owner machine. No connection string or target database is accepted.
set -euo pipefail
umask 077
exec /usr/bin/python3 -I - "$@" <<'PY'
import errno, hashlib, json, os, pathlib, re, shutil, socket, stat, subprocess, sys, tarfile, tempfile

Path = pathlib.Path
env = {"PATH": "/usr/lib/postgresql/18/bin:/usr/bin:/bin", "LC_ALL": "C"}
image = re.compile(r"media/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
phase = "arguments"

def require(ok):
    if not ok:
        raise ValueError()

def isolate():
    # Install before spawning age or PostgreSQL. Descendants inherit this policy.
    import seccomp
    policy = seccomp.SyscallFilter(defaction=seccomp.ALLOW)
    policy.add_rule(seccomp.ERRNO(errno.EPERM), "socket", seccomp.Arg(0, seccomp.NE, socket.AF_UNIX))
    policy.add_rule(seccomp.ERRNO(errno.EPERM), "io_uring_setup")
    policy.load()
    for family in (socket.AF_INET, socket.AF_INET6):
        try:
            with socket.socket(family):
                raise RuntimeError()
        except PermissionError:
            pass

def unpack(stream, kind, target):
    target.mkdir(mode=0o700)
    required = {"runtime.env", "migration.env", "secrets.challenge"} if kind == "secrets" else {
        "manifest.json", "database.dump", "data.challenge", "media"}
    seen, actual = set(), {}
    with tarfile.open(fileobj=stream, mode="r|") as tar:
        for member in tar:
            name = member.name.removeprefix("./")
            if name == "." and member.isdir():
                continue
            require(name not in seen)
            seen.add(name)
            if kind == "data" and name == "media":
                require(member.isdir())
                (target / name).mkdir(exist_ok=True)
                continue
            media = kind == "data" and image.fullmatch(name)
            require(member.isreg() and not member.issparse() and (name in required or name == "SHA256SUMS" or media))
            limit = {"database.dump": 100 * 2**30, "SHA256SUMS": 128 * 2**20}.get(name, 8 * 2**20)
            require(0 < member.size <= limit and member.size < shutil.disk_usage(target).free - 2**30)
            if media:
                (target / "media").mkdir(exist_ok=True)
            with tar.extractfile(member) as src, (target / name).open("xb") as out:
                shutil.copyfileobj(src, out)
            if name != "SHA256SUMS":
                with (target / name).open("rb") as f:
                    actual[name] = hashlib.file_digest(f, "sha256").hexdigest()
    require(required <= seen)
    expected = {}
    with (target / "SHA256SUMS").open("r", encoding="ascii") as sums:
        for line in sums:
            row = re.fullmatch(r"([a-f0-9]{64}) [ *](?:\./)?([a-zA-Z0-9./_-]+)\n", line)
            require(row and row[2] not in expected)
            expected[row[2]] = row[1]
    require(actual == expected)
    challenge = (target / (kind + ".challenge")).read_bytes()
    require(re.fullmatch(rb"[a-f0-9]{64}\n", challenge))
    return challenge, actual

def decrypt(prefix, key, kind, target):
    filename = Path(str(prefix) + "." + kind + ".age")
    require(stat.S_ISREG(filename.lstat().st_mode))
    with subprocess.Popen(["age", "--decrypt", "-i", key, filename], env=env,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as proc:
        with proc.stdout as stream:
            result = unpack(stream, kind, target)
            # Consume the encrypted stream's final authentication tag before accepting.
            while stream.read(1024 * 1024):
                pass
        require(proc.wait() == 0)
        return result

def command(*args):
    return subprocess.run(args, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL, check=True).stdout.decode("utf8").splitlines()

def validate_pair(prefix, manifest, secrets):
    name = re.fullmatch(r"(previous-)?([0-9]{8}T[0-9]{6}Z)-([a-f0-9]{40})", prefix.name)
    require(name and manifest["sha"] == name[3] and manifest["timestamp"] == name[2])
    require(manifest["kind"] == ("snapshot" if name[1] else "backup"))
    require(manifest["pair"] == hashlib.sha256(secrets).hexdigest())
    schema = manifest["schema"]
    require(isinstance(schema, list) and (schema or name[1]) and
            all(re.fullmatch("[0-9]+:[0-9a-f]{64}", x) for x in schema))
    return schema

def restore(work, schema, files):
    cluster = work / "pgdata"
    require(command("postgres", "--version")[0].startswith("postgres (PostgreSQL) 18."))
    command("initdb", "-D", cluster, "--no-locale", "--encoding=UTF8", "-U", "restore_admin",
            "--auth-host=reject", "--auth-local=trust")
    with tempfile.TemporaryDirectory(prefix="nutshell-socket-", dir="/tmp") as sock:
        with (cluster / "postgresql.conf").open("a") as conf:
            conf.write("\nlisten_addresses=''\nunix_socket_permissions=0700\nunix_socket_directories='" + sock + "'\n")
        client = ["-w", "-h", sock, "-U", "restore_owner", "-d", "isolated"]
        def query(sql):
            return command("psql", *client, "-XAt", "-v", "ON_ERROR_STOP=1", "-c", sql)
        try:
            command("pg_ctl", "-D", cluster, "-l", "/dev/null", "-w", "start")
            admin = ["-w", "-h", sock, "-U", "restore_admin"]
            command("createuser", *admin, "--no-superuser", "--no-createdb", "--no-createrole", "restore_owner")
            command("createdb", *admin, "-T", "template0", "-O", "restore_owner", "isolated")
            require(query("select current_database(), inet_server_addr() is null, current_setting('listen_addresses') = ''")
                    == ["isolated|t|t"])
            command("pg_restore", *client, "--format=custom", "--single-transaction", "--exit-on-error",
                    "--no-owner", "--no-privileges", "--no-tablespaces", "--no-publications",
                    "--no-subscriptions", work / "data/database.dump")
            if not schema:
                # The first deployment snapshots an empty database before any migrations.
                require(query("select count(*) from pg_tables where schemaname in ('public','drizzle')") == ["0"])
                require(not any(name.startswith("media/") for name in files))
                return 0
            require(query("select created_at || ':' || hash from drizzle.__drizzle_migrations order by id") == schema)
            rows = query("select storage_key, byte_length, sha256 from public.screenshot_asset")
            for row in rows:
                key, length, digest = row.split("|")
                name = "media/" + key
                require(image.fullmatch(name) and files.get(name) == digest and
                        (work / "data" / name).stat().st_size == int(length))
            count, invalid = query("select count(*), count(*) filter (where encode(sha256(bytes), 'hex') "
                                   "is distinct from evidence->>'sha256') from public.agent_image")[0].split("|")
            require(invalid == "0")
            return len(rows) + int(count)
        finally:
            if (cluster / "postmaster.pid").exists():
                command("pg_ctl", "-D", cluster, "-m", "fast", "-w", "stop")

def main():
    global phase
    keep = sys.argv[-1] == "--retain-private-copy"
    args = sys.argv[1:-1] if keep else sys.argv[1:]
    require(os.geteuid() != 0 and len(args) in (2, 3))
    prefix, *keys = [Path(arg).absolute() for arg in args]
    for key in keys:
        info = key.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid() and not info.st_mode & 0o077)
    phase = "network isolation (install python3-seccomp)"
    isolate()
    work = Path(tempfile.mkdtemp(prefix="nutshell-recovered-", dir=prefix.parent))
    retain = False
    try:
        phase = "decryption and archive checks"
        data, files = decrypt(prefix, keys[0], "data", work / "data")
        secrets, _ = decrypt(prefix, keys[-1], "secrets", work / "secrets")
        manifest = json.loads((work / "data/manifest.json").read_bytes())
        schema = validate_pair(prefix, manifest, secrets)
        phase = "isolated PostgreSQL 18, migration and media checks"
        images = restore(work, schema, files)
        shutil.rmtree(work / "pgdata")
        print(f"Verified {len(schema)} migrations and {images} images. Isolated cluster stopped.", file=sys.stderr)
        if keep:
            print("Private plaintext retained in", work, file=sys.stderr)
            retain = True
    finally:
        if not retain and not (work / "pgdata/postmaster.pid").exists():
            shutil.rmtree(work)
    if manifest["kind"] == "backup":
        print(hashlib.sha256(data + secrets).hexdigest())
    else:
        print("Local snapshot verified. No off-site recovery proof issued.", file=sys.stderr)

if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt):
        sys.exit("Restore failed during " + phase + ". Check private recovery directory before retrying.")
PY
