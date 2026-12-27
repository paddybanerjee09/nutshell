#!/bin/bash
# Root under deploy/nutshell's exclusive lock. Never source an environment file.
set -Eeuo pipefail
umask 077
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
cfg=/etc/nutshell
state=/var/lib/nutshell-backup
die() { echo "$*" >&2; exit 1; }
if [[ $1 == backup-test && ! -f $cfg/recipients ]]; then
  echo 'DRY RUN: no backup destination. Would dump PostgreSQL, encrypt data and secrets separately and verify both SSH receipts.'
  exit
fi
[[ $EUID == 0 ]] || die 'Root required.'
install -d -m0700 "$state"
. "$here/host/database.sh"
verify_database
if [[ $1 == backup-setup ]]; then
  [[ -t 0 ]] || die 'Private terminal required.'
  read -rp 'Data age PUBLIC recipient: ' data
  read -rp 'Separate secret age PUBLIC recipient: ' secrets
  for key in "$data" "$secrets"; do
    [[ $key =~ ^age1[a-z0-9]{58}$ ]] || die 'Expected a native public age recipient.'
    age -r "$key" </dev/null >/dev/null
  done
  [[ $data != "$secrets" ]] || die 'Use independent keys.'
  read -rp 'Dedicated archive account user@hostname: ' destination
  [[ $destination =~ ^[a-z][a-z0-9_-]*@[a-zA-Z0-9][a-zA-Z0-9.-]+$ ]] || die 'Expected user@hostname.'
  read -rp 'Independently verified SSH host public key (ssh-ed25519 AAAA...): ' hostkey
  [[ $hostkey =~ ^ssh-ed25519\ [a-zA-Z0-9+/=]+$ ]] || die 'Invalid host key.'
  read -rp 'Retention on receiver, whole days 7 to 365: ' days
  [[ $days =~ ^[1-9][0-9]{0,2}$ && $days -ge 7 && $days -le 365 ]] || die 'Invalid retention.'
  printf '%s\n' "$data" "$secrets" "$destination" "$days" > "$cfg/recipients"
  printf '%s %s\n' "$(cut -d@ -f2 <<< "$destination")" "$hostkey" > "$cfg/backup.hosts"
  if [[ ! -f $cfg/backup.key ]]; then ssh-keygen -q -t ed25519 -N '' -f "$cfg/backup.key"; fi
  echo 'Install this public entry in the isolated receiver account:'
  echo "restrict,command=\"/usr/local/bin/nutshell-receive $days\" $(cat "$cfg/backup.key.pub")"
  for file in "$here"/nutshell-{backup,monitor}.{service,timer}; do
    sed "s|@KIT@|$here|g" "$file" > "/etc/systemd/system/$(basename "$file")"
    chmod 644 "/etc/systemd/system/$(basename "$file")"
  done
  install -m0644 "$here/nutshell-alert.service" /etc/systemd/system/
  systemctl daemon-reload
  systemd-analyze verify /etc/systemd/system/nutshell-{backup,monitor}.{service,timer} /etc/systemd/system/nutshell-alert.service
  systemctl enable --now nutshell-{backup,monitor}.timer
  exit
fi
[[ -s $cfg/recipients ]] || die 'Run backup-setup with two offline age recipients first.'
mapfile -t settings < "$cfg/recipients"
context() {
  sha256sum "$cfg"/{recipients,backup.hosts,runtime.env,migration.env,provisioned} /opt/nutshell/current/revision | sha256sum | cut -d' ' -f1
}
fresh() {
  [[ -s $1 && $(cat "$1") == "$(context)" ]] || die 'No confirmed backup or restore for this configuration.'
  local elapsed=$(( $(date +%s) - $(stat -c %Y "$1") ))
  (( elapsed >= 0 && elapsed < $2 )) || die 'Backup or restore evidence expired.'
}
case "$1" in
  age|verified)
    fresh "$state/sent" 93600
    if [[ $1 == verified ]]; then
      fresh "$state/restored" 2592000
      for timer in backup monitor; do systemctl is-active --quiet "nutshell-$timer.timer"; done
    fi
    echo 'Backup evidence current.'
    exit ;;
  confirm-recovery)
    fresh "$state/sent" 93600
    read -rsp 'Enter the latest off-site restore proof: ' proof
    [[ $proof =~ ^[0-9a-f]{64}$ && $proof == "$(cat "$state/proof")" ]] || die 'Restore proof mismatch.'
    context > "$state/restored"
    echo ' Isolated recovery confirmed.'
    exit ;;
  snapshot|backup|backup-test) ;;
  *) die 'Unknown recovery command.' ;;
esac
current=/opt/nutshell/current
if [[ -L $current ]]; then sha=$(cat "$current/revision"); else sha=$(basename "$(dirname "$here")"); fi
[[ $sha =~ ^[a-f0-9]{40}$ ]] || die 'Missing release identity.'
if [[ $1 == backup-test ]]; then
  admin_sql -d nutshell_live -c 'select 1' >/dev/null
  for file in "$cfg"/{runtime.env,migration.env,backup.key,backup.hosts}; do test -s "$file"; done
  echo 'DRY RUN: local prerequisites present. No archive or transfer attempted.'
  exit
fi
stamp=$(date -u +%Y%m%dT%H%M%SZ)
id=$stamp-$sha
tmp=$(mktemp -d "$state/work-XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp"/{data,secrets}
# Connected images and agent evidence reside in PostgreSQL. Include private file storage as well.
runuser -u postgres -- pg_dump -w -h /var/run/postgresql -p 5432 -Fc nutshell_live > "$tmp/data/database.dump"
pg_restore --list "$tmp/data/database.dump" >/dev/null
if [[ $(admin_sql -d nutshell_live -c "select to_regclass('drizzle.__drizzle_migrations') is null") == t ]]; then
  journal='[]'
else
  journal=$(admin_sql -d nutshell_live -c "select coalesce(json_agg(created_at || ':' || hash order by id),'[]') from drizzle.__drizzle_migrations")
fi
printf '{"sha":"%s","timestamp":"%s","schema":%s}\n' "$sha" "$stamp" "$journal" > "$tmp/data/manifest.json"
cp -a /var/lib/nutshell/media "$tmp/data/"
[[ -d $tmp/data/media && -z $(find "$tmp/data/media" ! -type f ! -type d -print -quit) ]] || die 'Unsafe media entry.'
cp "$cfg/runtime.env" "$cfg/migration.env" "$tmp/secrets/"
for kind in data secrets; do
  (
    cd "$tmp/$kind"
    openssl rand -hex 32 > "$kind.challenge"
    find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
    index=0
    if [[ $kind == secrets ]]; then index=1; fi
    tar -cf - . | age -r "${settings[index]}" -o "$tmp/$id.$kind.age"
  )
done
if [[ $1 == snapshot ]]; then
  # Keep encrypted pre-migration pairs until the owner approves disposal.
  for kind in data secrets; do ln "$tmp/$id.$kind.age" "$state/previous-$id.$kind.age"; done
  echo "Encrypted pre-migration pair retained: $id"
  exit
fi
for kind in data secrets; do
  file="$id.$kind.age"
  digest=$(sha256sum "$tmp/$file" | cut -d' ' -f1)
  result=$(timeout 2h ssh -T -F none -o BatchMode=yes -o IdentityAgent=none -o IdentitiesOnly=yes \
    -o ConnectTimeout=15 -o StrictHostKeyChecking=yes -o GlobalKnownHostsFile=none \
    -o UserKnownHostsFile="$cfg/backup.hosts" -i "$cfg/backup.key" "${settings[2]}" \
    "store $file $digest" < "$tmp/$file")
  [[ $result == stored ]] || die 'Missing storage acknowledgement.'
done
cat "$tmp/data/data.challenge" "$tmp/secrets/secrets.challenge" | sha256sum | cut -d' ' -f1 > "$state/proof"
context > "$state/sent"
echo "Encrypted pair stored: $id"
