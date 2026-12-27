#!/bin/bash
# Run only inside the fresh private staging directory. Arguments are public identifiers.
set -euo pipefail
umask 077
id=$1
[[ $id =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{40}$ && ($2 == snapshot || $2 == backup) && $3 != "$4" ]]
read -r journal
# Native Windows OpenSSL uses CRLF. Hash the same LF-terminated bytes on both hosts.
openssl rand -hex 32 | tr -d '\r' > secrets/secrets.challenge
openssl rand -hex 32 | tr -d '\r' > data/data.challenge
# Bind the data to its own secrets without disclosing the other challenge.
pair=$(sha256sum secrets/secrets.challenge | cut -d' ' -f1)
printf '{"sha":"%s","timestamp":"%s","schema":%s,"kind":"%s","pair":"%s"}\n' \
  "${id#*-}" "${id%%-*}" "$journal" "$2" "$pair" > data/manifest.json

encrypt_archive() (
  cd "$1"
  find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
  tar -cf - . | age -r "$2" -o "../$id.$1.age"
)
encrypt_archive data "$3"
encrypt_archive secrets "$4"
