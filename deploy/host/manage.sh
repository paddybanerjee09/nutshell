#!/usr/bin/env bash
# Internal commands. Run via deploy/nutshell, which owns the exclusive lock.
set -euo pipefail
umask 077
export PATH=/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
unset PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE PGOPTIONS PGSERVICE NODE_OPTIONS NODE_PATH
die() { echo "$*" >&2; exit 1; }
[[ $EUID == 0 ]] || die "Requires root via the deployment entry point."
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
. "$here/bootstrap.sh"
. "$here/database.sh"

# The signed ARM64 security patch release remains within the checked-in range.
node_pin=24.24.0
pnpm_pin=11.25.0
verify_pins() {
  [[ $(< "$here/../../.node-version") == 24.18.0 ]] &&
    grep -Fq '"node": ">=24.18.0 <25"' "$here/../../package.json" &&
    grep -Fq "\"packageManager\": \"pnpm@$pnpm_pin\"" "$here/../../package.json" ||
    die "Review the runtime and signing pins for the updated repository."
}

edge_files() {
  local mode=$1 storage=/var/lib/nutshell-edge
  if [[ $mode == restricted || $mode == public ]]; then storage+=/acme; fi
  node "$here/edge.mjs" "$@" > "$tmp/Caddyfile" || return 1
  echo "XDG_DATA_HOME=$storage" > "$tmp/storage.env" || return 1
  (cd / && runuser -u nutshell-edge -- env "XDG_DATA_HOME=$storage" XDG_CONFIG_HOME=/var/lib/nutshell-edge/config \
    /usr/bin/caddy validate --config - --adapter caddyfile < "$tmp/Caddyfile") || return 1
  install -m0644 "$tmp/storage.env" /etc/nutshell-edge/storage.env || return 1
  install -m0644 "$tmp/Caddyfile" /etc/nutshell-edge/Caddyfile || return 1
  echo "$mode" > /etc/nutshell-edge/mode
}

edge_mode() {
  # Never leave the old public policy active if validation or startup fails.
  systemctl stop nutshell-edge.service
  if systemctl is-failed --quiet nutshell-edge.service; then
    systemctl reset-failed nutshell-edge.service
  fi
  # Invalidate stale ingress before attempting to render any replacement.
  : > /etc/nutshell-edge/Caddyfile
  edge_files maintenance
  if [[ $1 != maintenance ]]; then
    if ! edge_files "$@"; then
      edge_files maintenance
      systemctl start nutshell-edge.service
      die "Invalid access mode. Maintenance only."
    fi
  fi
  if ! systemctl start nutshell-edge.service; then
    edge_files maintenance
    systemctl start nutshell-edge.service
    die "Could not start HTTPS. Maintenance only."
  fi
}

case "${1:-}" in
  preflight) verify_pins; host_preflight ;;
  bootstrap) verify_pins; bootstrap ;;
  configure) configure_host ;;
  enrollment) verify_database; node "$here/settings.mjs" enrollment "${2:-}" ;;
  check|migrate) release_action "$1" "${2:-}" ;;
  maintenance|private|restricted|public) edge_mode "$@" ;;
  *) die "Unknown host operation." ;;
esac
