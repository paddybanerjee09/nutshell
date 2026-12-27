# Only for the cluster created on the dedicated VM by bootstrap.sh.
admin_sql() (
  cd /
  runuser -u postgres -- psql -XwqAt -h /var/run/postgresql -p 5432 -v ON_ERROR_STOP=1 "$@"
)

database_identity() {
  admin_sql -d nutshell_live <<'SQL'
SELECT system_identifier, d.oid, m.oid, a.oid
FROM pg_control_system(), pg_database d, pg_roles m, pg_roles a
WHERE datname='nutshell_live' AND datdba=m.oid
  AND m.rolname='nutshell_migrate' AND a.rolname='nutshell_app'
  AND NOT (a.rolsuper OR a.rolcreatedb OR a.rolcreaterole OR a.rolreplication OR a.rolbypassrls
           OR m.rolsuper OR m.rolcreatedb OR m.rolcreaterole OR m.rolreplication OR m.rolbypassrls)
  AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member IN (m.oid, a.oid))
  AND NOT has_schema_privilege(a.oid,'public','CREATE')
  AND NOT has_database_privilege(a.oid,d.oid,'CREATE')
  AND current_setting('listen_addresses')='127.0.0.1'
  AND current_setting('password_encryption')='scram-sha-256'
  AND current_setting('server_version_num')::int / 10000 = 18;
SQL
}

initialize_database() {
  # Intentionally no IF EXISTS, DROP or ALTER PASSWORD on an existing database.
  admin_sql -d postgres <<'SQL'
CREATE ROLE nutshell_app LOGIN;
CREATE ROLE nutshell_migrate LOGIN;
CREATE DATABASE nutshell_live OWNER nutshell_migrate TEMPLATE template0 ENCODING 'UTF8';
REVOKE ALL ON DATABASE nutshell_live FROM PUBLIC;
GRANT CONNECT ON DATABASE nutshell_live TO nutshell_app;
SQL
  admin_sql -d nutshell_live <<'SQL'
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO nutshell_app;
GRANT USAGE, CREATE ON SCHEMA public TO nutshell_migrate;
ALTER DEFAULT PRIVILEGES FOR ROLE nutshell_migrate IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO nutshell_app;
ALTER DEFAULT PRIVILEGES FOR ROLE nutshell_migrate IN SCHEMA public
  GRANT USAGE ON SEQUENCES TO nutshell_app;
SQL
  database_identity > /etc/nutshell/provisioned
  verify_database
}

verify_database() {
  local id
  id=$(database_identity)
  [[ -n $id && $id == "$(cat /etc/nutshell/provisioned)" ]] ||
    die "Cluster, database, grants or roles changed. Inspect before proceeding."
}

configure_host() (
  verify_database
  if [[ ! -e /etc/nutshell/runtime.env && ! -e /etc/nutshell/migration.env ]]; then
    [[ $(admin_sql -d postgres -c "SELECT count(*) FROM pg_authid WHERE rolname IN ('nutshell_app','nutshell_migrate') AND rolpassword IS NULL") == 2 ]] ||
      die "Missing credential files on initialized database. Recover the original secrets."
  fi
  [[ -t 0 && -t 2 ]] || die "Use a private interactive SSH TTY for setup."
  local tty
  tty=$(stty -g </dev/tty)
  trap 'stty "$tty" </dev/tty' EXIT
  stty -echo </dev/tty
  node "$here/settings.mjs" configure
)

release_action() {
  local action=$1 release=$2
  [[ $release =~ ^/opt/nutshell/releases/[a-f0-9]{40}$ && $(realpath -e "$release") == "$release" &&
     $(stat -c %u "$release") == 0 ]] || die "Expected a sealed release."
  verify_database
  node "$here/settings.mjs" check
  local run=(systemd-run --quiet --wait --collect --pipe --working-directory="$release"
    -p EnvironmentFile=/etc/nutshell/runtime.env -p ProtectSystem=strict -p NoNewPrivileges=yes
    -p PrivateTmp=yes -p LimitCORE=0 -p RuntimeMaxSec=300 -p IPAddressDeny=any -p IPAddressAllow=localhost)
  "${run[@]}" --uid=nutshell /usr/local/bin/node --input-type=module -e '
    try {
      const { loadConfig } = await import("@nutshell/server/config");
      const c = loadConfig();
      if (c.mode !== "live" || c.deployment !== "hosted" || !c.smtp || !c.githubApp) throw Error();
    } catch { process.exitCode = 1; }
  ' </dev/null || die "Staged runtime rejected the configuration."
  if [[ $action == migrate ]]; then
    # A separate OS identity keeps migration credentials out of app processes.
    "${run[@]}" --uid=nutshell-migrate -p EnvironmentFile=/etc/nutshell/migration.env \
      /usr/local/bin/node scripts/live-migrate.ts </dev/null
  fi
}
