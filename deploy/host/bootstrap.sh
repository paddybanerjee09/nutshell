# Sourced by manage.sh under the deployment lock. Dedicated Ubuntu VM only.
host_preflight() {
  . /etc/os-release
  [[ $ID == ubuntu && $VERSION_ID == 24.04 && $(dpkg --print-architecture) == arm64 &&
     $(uname -m) == aarch64 && $(nproc) -ge 2 ]] || die "Need Ubuntu 24.04 arm64 with 2 CPUs."
  awk '$1=="MemTotal:" {ok=$2>=11000000} END {exit !ok}' /proc/meminfo ||
    die "Allocate 12 GB RAM."
  df -B1 --output=size,avail /opt | awk 'NR==2 {exit !($1>=85000000000 && $2>=20000000000)}' ||
    die "Check the 100 GB boot disk, expand the partition and leave 20 GB free."
  [[ -d /run/systemd/system ]] || die "systemd required."
  openssl version | grep -q '^OpenSSL 3\.' || die "OpenSSL 3 required."
  ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
  local host line port address pid
  for host in apt.postgresql.org dl.cloudsmith.io nodejs.org raw.githubusercontent.com registry.npmjs.org; do
    getent ahosts "$host" >/dev/null || die "Cannot resolve $host."
    timeout 15 bash -c 'exec 3<>"/dev/tcp/$1/443"' bash "$host" || die "No outbound HTTPS route to $host."
  done
  # Check process cgroups and bind addresses, including already managed listeners.
  local listeners
  listeners=$(ss -H -lntup)
  while read -r line; do
    address=$(awk '{print $5}' <<< "$line")
    port=${address##*:}
    case "$port" in
      80|443|8443) unit=nutshell-edge.service ;;
      3000) unit=nutshell-web.service ;;
      5432) unit=postgresql@18-main.service ;;
      3443|3444|3445) die "Review port $port in use." ;;
      *) continue ;;
    esac
    [[ -f /etc/nutshell/provisioned && $line =~ pid=([0-9]+) ]] || die "Port $port occupied."
    pid=${BASH_REMATCH[1]}
    grep -Fq "/$unit" "/proc/$pid/cgroup" || die "Unexpected listener on $port."
    case "$port" in 3000|5432|8443)
      [[ $address == "127.0.0.1:$port" ]] || die "Non-private listener on $port." ;;
    esac
  done <<< "$listeners"
  if [[ -f /etc/nutshell/provisioned ]]; then
    host_versions
    verify_database
  else
    [[ ! -d /etc/postgresql && ! -d /var/lib/postgresql && ! -d /etc/caddy ]] ||
      die "Existing cluster or web server. Use a fresh VM."
    for name in nutshell nutshell-build nutshell-migrate nutshell-edge; do
      if getent passwd "$name" >/dev/null || getent group "$name" >/dev/null; then
        die "Account $name already exists. Inspect the VM before proceeding."
      fi
    done
  fi
  echo "Host preflight passed. Compare the SSH fingerprint with the console."
}

host_versions() {
  [[ $(node -p 'process.versions.node') == "$node_pin" && $(pnpm --version) == "$pnpm_pin" ]] ||
    die "Runtime versions differ from the approved bootstrap."
  [[ $(node -p 'process.arch + ":" + process.versions.openssl.split(".")[0]') == arm64:3 ]] ||
    die "Node requires arm64 and OpenSSL 3."
  psql -V | grep -q ' 18\.' || die "PostgreSQL 18 required."
  dpkg --compare-versions "$(dpkg-query -W -f='${Version}' caddy)" ge 2.10 ||
    die "Caddy >=2.10 required."
}

# Refuse additional bundled primary keys and key rotations until reviewed.
signed_key() {
  local url=$1 fingerprint=$2 destination=$3
  curl -fsSL --proto '=https' "$url" -o "$tmp/key.asc"
  [[ $(gpg --batch --show-keys --with-colons "$tmp/key.asc" |
      awk -F: '$1=="pub"{want=1} $1=="fpr"&&want{print $10;want=0}') == "$fingerprint" ]] ||
    die "Signing key mismatch. Review upstream rotation."
  gpg --batch --dearmor < "$tmp/key.asc" > "$tmp/pkg.gpg"
  install -m0644 "$tmp/pkg.gpg" "$destination"
}

install_runtime() (
  cd "$tmp"
  export GNUPGHOME="$tmp/gnupg"
  install -d -m0700 "$GNUPGHOME"
  local fingerprint=5BE8A3F6C8A5C01D106C0AD820B1A390B168D356
  signed_key "https://raw.githubusercontent.com/nodejs/release-keys/main/keys/$fingerprint.asc" "$fingerprint" "$tmp/node.gpg"
  local archive="node-v$node_pin-linux-arm64.tar.xz" file
  for file in SHASUMS256.txt SHASUMS256.txt.sig "$archive"; do
    curl -fsSL --proto '=https' "https://nodejs.org/dist/v$node_pin/$file" -o "$file"
  done
  gpgv --keyring "$tmp/node.gpg" SHASUMS256.txt.sig SHASUMS256.txt
  grep -F "  $archive" SHASUMS256.txt | sha256sum -c --strict -
  echo "1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31  $archive" | sha256sum -c -
  local prefix=/opt/nutshell/runtime
  install -d -m0755 "$prefix"
  tar --no-same-owner -xJf "$archive" -C "$prefix" --strip-components=1
  ln -s "$prefix/bin/node" /usr/local/bin/node
  install -d -m0755 "$prefix/tools"
  cd "$prefix/tools"
  printf '{"private":true,"name":"nutshell-build-tools","version":"1.0.0"}\n' > package.json
  "$prefix/bin/npm" install --ignore-scripts --no-fund --no-audit --save-exact "pnpm@$pnpm_pin"
  "$prefix/bin/npm" audit signatures
  ln -s "$prefix/tools/node_modules/.bin/pnpm" /usr/local/bin/pnpm
)

bootstrap() {
  host_preflight
  if [[ ! -f /etc/nutshell/provisioned ]]; then
    [[ ! -e /usr/local/bin/node && ! -e /usr/local/bin/pnpm && ! -e /opt/nutshell/runtime ]] ||
      die "Existing Node installation. Use a fresh VM."
    export DEBIAN_FRONTEND=noninteractive
    umask 022
    apt-get update --error-on=any
    apt-get install -y --no-install-recommends ca-certificates curl gnupg xz-utils openssh-client age rsync python3
    signed_key https://www.postgresql.org/media/keys/ACCC4CF8.asc \
      B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8 /usr/share/keyrings/nutshell-pgdg.gpg
    signed_key https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
      65760C51EDEA2017CEA2CA15155B6D79CA56EA34 /usr/share/keyrings/nutshell-caddy.gpg
    echo 'deb [arch=arm64 signed-by=/usr/share/keyrings/nutshell-pgdg.gpg] https://apt.postgresql.org/pub/repos/apt noble-pgdg main' > /etc/apt/sources.list.d/nutshell-pgdg.list
    echo 'deb [arch=arm64 signed-by=/usr/share/keyrings/nutshell-caddy.gpg] https://dl.cloudsmith.io/public/caddy/stable/deb/debian any-version main' > /etc/apt/sources.list.d/nutshell-caddy.list
    apt-get update --error-on=any
    # Never let the package's stock listener expose a page during installation.
    systemctl mask caddy.service caddy-api.service
    apt-get install -y --no-install-recommends postgresql-18 postgresql-client-18 caddy
    install -d -m0755 /opt/nutshell /opt/nutshell/releases /etc/nutshell-edge
    install -d -m0700 /etc/nutshell
    install_runtime
    host_versions
    for name in nutshell nutshell-migrate nutshell-build nutshell-edge; do
      useradd --system --user-group --home-dir "/var/lib/$name" --shell /usr/sbin/nologin "$name"
      install -d -o "$name" -g "$name" -m0700 "/var/lib/$name"
    done
    install -d -o nutshell -g nutshell -m0700 /var/lib/nutshell/media
    pg_conftool 18 main set listen_addresses 127.0.0.1
    pg_conftool 18 main set password_encryption scram-sha-256
    pg_conftool 18 main set log_parameter_max_length_on_error 0
    systemctl enable postgresql.service
    systemctl restart postgresql@18-main
    initialize_database
    umask 077
  fi
  for name in web worker edge; do
    install -m0644 "$here/nutshell-$name.service" /etc/systemd/system/
  done
  systemctl daemon-reload
  systemd-analyze verify /etc/systemd/system/nutshell-{web,worker,edge}.service
  systemctl enable nutshell-edge.service
  if [[ ! -f /etc/nutshell-edge/Caddyfile ]]; then edge_mode maintenance; fi
  echo "Host configured. Existing enrollment and access settings retained."
}
