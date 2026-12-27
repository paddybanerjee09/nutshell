---
id: run-hosted-release
date: "2026-12-27"
status: active
tags: [operations, hosting, release, recovery]
---
# Nutshell hosted release

## Context

Preparation is local. Nothing here creates accounts, changes DNS or authorizes deployment. The [verification ledger](ACCEPTANCE.md) separates rehearsals from live evidence. [Local review](PRIVATE_RELEASE.md) keeps its own accounts, data and private SMTP list. Never copy a review directory, database, certificate or environment onto this VM.

## Decision

### 1. Check eligibility and capacity before committing to a host

Use one fresh Ubuntu 24.04 ARM64 VM in the home region, shape VM.Standard.A1.Flex, **2 OCPUs, 12 GB, 100 GB boot disk**. Check the actual Always Free eligibility and zero ongoing cost for compute, storage, network and IP in the console. Decline upgrades, extra services, paid CI and trial-only credits. Oracle currently lists 1,500 OCPU-hours and 9,000 GB-hours monthly for A1. A 31-day month uses 1,488 and 8,928 here. Storage shares a 200 GB pool. Subtract existing usage first. If unavailable, wait, try another eligible availability domain or keep the portable archive for an equivalent dedicated host. No automated paid fallback.

The [Oracle allowance and seven-day idle rules](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) permit reclamation. The [Free Tier FAQ](https://www.oracle.com/cloud/free/faq/) offers no SLA or Always Free support entitlement. Verify your specific [Oracle agreement](https://www.oracle.com/contracts/cloud-services/), permitted commercial workload and data region before accepting. Review [Resend terms](https://resend.com/legal/terms-of-service), [acceptable use](https://resend.com/legal/acceptable-use), sender approval and consent obligations. Published allowances do not confirm account eligibility, commercial approval or capacity. A single server means maintenance downtime and no failover.

Use signed Ubuntu, [PGDG Noble ARM64](https://www.postgresql.org/download/linux/ubuntu/), [Caddy stable](https://caddyserver.com/docs/install) and the signed [Node 24.24.0 Linux ARM64 release](https://nodejs.org/en/blog/release/v24.24.0). The installer checks the repository floor 24.18.0 and major ceiling 25, pnpm 11.25.0 registry signatures, PostgreSQL 18 and OpenSSL 3. Treat a signature, dependency or architecture failure as a stop. Review new pins before changing them.

### 2. Prepare private keys, provider settings and DNS records

- Create a fresh SSH key for this server. In OCI and the guest firewall allow TCP 22 only from your operator IP. Verify console fallback, keep the first SSH session open and prove a second login before narrowing any rule. Preserve OCI metadata and established traffic. Leave all inbound HTTP(S) closed until the restricted stage. Never expose 3000, 5432, 3443–3445 or 8443, including IPv6. Allow necessary outbound DNS, NTP, package and provider HTTPS, SMTP 465 and SSH to backup storage. The installer changes no firewall rules.
- Create a separate [GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app). Use homepage `https://nutshelldev.com`, callback `https://nutshelldev.com/api/auth/callback/github`, setup `https://nutshelldev.com/app`, expiring user tokens, Metadata read, Contents and Pull requests read/write. Keep webhook inactive initially. Prepare a unique random webhook secret of at least 32 characters. Subscribe to push and repository when enabling delivery. Checks write and pull_request are paired opt-ins for validation checks. Keep installation limited to selected repositories, review organization consent and [App visibility](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private) before other organizations join. Keep proposal writes under explicit user review.
- Verify **mail.nutshelldev.com** in [Resend](https://resend.com/docs/dashboard/domains/introduction). Add only its exact DKIM and return-path SPF/MX records at Porkbun. Preserve the Lark apex MX, SPF, DKIM, verification and DMARC records. Export the zone first. Do not create a second SPF policy on a name. Use sending-only credentials restricted to this domain, no tracking of token links, no inbound use or paid overages. [SMTP](https://resend.com/docs/send-with-smtp) uses smtp.resend.com, implicit TLS 465, user resend, sender notifications@mail.nutshelldev.com.
- Optionally configure a [Google web client](https://developers.google.com/identity/protocols/oauth2/web-server) with the exact apex and callback `https://nutshelldev.com/api/auth/callback/google`. Supply both values or neither. Keep OAuth test users restricted until consent and privacy review.
- Use a separate owner-controlled Linux storage account with sufficient existing free space and no other login keys. Set up recovery below **before** the first private deploy. Do not use the app VM as the only backup location.

### 3. Bundle and install privately

Local rehearsal on Windows needs no provider accounts. With the repository's dependencies, Node 24 and local PostgreSQL 18 binaries available, run `pwsh -NoProfile -File deploy/Rehearse.ps1 -Sha (git rev-parse HEAD)`, then `node scripts/verify-hosted.ts --smoke deploy packages/server/src/hosted-mail.test.ts packages/server/src/email-auth.test.ts`. Expect an isolated production build, two migrations, a restored binary probe, two worker starts and passing tests. Verification uses port 55441 for a fresh database and a free loopback web port. The app starts directly via the installed Next CLI. Artifacts remain private under `.local` and `dist`.

Use Windows PowerShell from the clean, reviewed checkout. Confirm the exact full SHA against trusted source checks. Supply your own host, paths and operator IP. The example address is reserved for documentation. Verify the host Ed25519 public key out of band via the OCI console, then place the full `host ssh-ed25519 public-key` line in the dedicated known-hosts file. An unauthenticated key scan alone cannot establish trust.

```powershell
$sha = git rev-parse HEAD
$op = ".\deploy\Operate.ps1"
& $op bundle -Sha $sha
$vm = @{ Sha=$sha; Target='ubuntu@192.0.2.10'; Identity="$HOME\.ssh\nutshell"; KnownHosts="$HOME\.ssh\nutshell_hosts" }
& $op transfer @vm -DryRun
& $op transfer @vm
& $op preflight @vm
& $op bootstrap @vm
& $op configure @vm
& $op backup-test @vm
& $op backup-setup @vm
```

Expect `Prepared dist/hosted/<sha>`, a SHA-256, then matching remote checksum and `Host preflight passed`. The [operator](../../deploy/Operate.ps1) uses verified SSH, a separate identity and no agent forwarding. Only the tracked allowlisted source archive travels. Its manifest excludes local credentials, dependency trees, CLI test harnesses and seed data. Shared authorization modules and historical SQL migrations remain. Use `-DryRun` for a no-connection preview of each command. The VM runs `sudo bash /opt/nutshell/kits/<sha>/deploy/nutshell <operation>` with an exclusive lock. Never run internal scripts directly on the VM.

The [template](../../deploy/host/hosted.env.example) lists settings. Enter secrets only at the hidden on-server prompts. Provide the owner's **numeric GitHub user ID**, a 1–50 address list including the owner's verified mailbox, restricted SMTP key, GitHub App ID, client ID, secret, webhook secret, full unencrypted RSA PEM through its END line and optional Google pair. Enter preserves previous values. Use a dash in both Google fields to clear them. Independent database passwords and Better Auth secret are generated once in root-only files. Preserve both files and the Better Auth key across upgrades. Reconfiguration stops the app and closes ingress until redeploy. Never source, print, attach or send those files. A partial bootstrap requires inspecting the failed phase on the dedicated VM. Never reset an existing cluster.

### 4. Independent backups and first deploy

On a private independent Ubuntu machine install age, Python 3.11+ with python3-seccomp, PostgreSQL 18 and client tools. Run as an ordinary user. Choose an explicit retention period of 7–365 days. Keep private age identities in separate protected offline storage with an independent recovery copy. Generate once and supply **only public recipients** to backup-setup, then the dedicated storage user@host, independently verified storage host public key and days.

```sh
umask 077
age-keygen -o data.key
age-keygen -o secrets.key
sudo install -m 0755 deploy/receiver.sh /usr/local/bin/nutshell-receive
```

Install the exact restricted public-key entry printed by backup-setup in the storage user's `~/.ssh/authorized_keys` (directory 0700 and file 0600). Its forced command accepts only new, checksummed age files and prunes expired archives after complete pairs. Check the days on the receiver. The VM never holds the private age keys. Without setup, backup-test prints a dry run. Private activation needs the public recipients for an encrypted snapshot even on an empty database.

```powershell
& $op backup-test @vm
& $op deploy @vm
& $op check @vm
& $op backup @vm
```

Expect `Private release healthy` and `Encrypted pair stored` with a UTC timestamp and SHA. The archive is staged by an isolated build user under a 7 GB memory ceiling. It uses `pnpm install --frozen-lockfile`, a sharp WebP probe and `pnpm --filter @nutshell/web build` with no service secrets. The migration identity runs `node scripts/live-migrate.ts` only when journal entries remain after snapshot. Activation restarts `pnpm --filter @nutshell/web exec next start --hostname 127.0.0.1 --port 3000` and `node apps/worker/src/main.ts` under systemd. Check the private internal CA, both queue loops, database, HTTPS pages, redirect and hidden diagnostics locally without public DNS. Use `& $op private @vm` to return an active service to loopback HTTPS.

Retrieve both encrypted files independently from the storage account. On the private recovery machine use the shared filename prefix without the suffix, alongside both files. The isolated [restore script](../../deploy/restore.sh) denies external sockets, starts an empty local PostgreSQL 18 cluster, checks the journal and image digests, stops it and removes plaintext by default.

```sh
bash deploy/restore.sh /private/archive/TIMESTAMP-SHA /offline/data.key /offline/secrets.key
```

Expect migration and image counts plus a proof. Transfer that proof privately via the next prompt, never through chat. Repeat for a new revision or changed configuration, and at least monthly. If the daily job produced a newer pair, use that pair.

The restore tool checks that both encrypted files belong to one backup before restoring or retaining plaintext. Keep the original names. For a private pre-migration recovery, copy both files out of `/var/lib/nutshell-backup` and use the prefix `/private/archive/previous-TIMESTAMP-SHA`. A first-install snapshot may contain an empty database and no media. Local snapshots never issue an off-site launch proof. The updated reader requires the pair metadata from the [archive writer](../../deploy/host/pack.sh). Preserve older archives with their matching tools and make a fresh pair before relying on the new check.

For a provider-free archive check, run `python3 -I scripts/verify-archives.py -v` with Python 3.11+, Bash, coreutils, tar, OpenSSL, age and age-keygen available. This tests encrypted files with disposable keys. The independent Linux restore remains necessary for launch.

```powershell
& $op confirm-recovery @vm
& $op status @vm
```

### 5. Restricted HTTPS requires a separate decision

Only now set the Porkbun apex A record to the verified VM IP and www CNAME to the apex. Remove conflicting web records only after preserving the previous values. Add AAAA only for a tested IPv6 path with equivalent rules. Check CAA compatibility with Caddy issuers. Open TCP 80 and 443 at both firewall layers for automatic certificate issuance. Confirm maintenance or loopback mode first. Do not forward private ports. Public DNS, certificate issuance and the signed ingress are externally visible steps.

```powershell
& $op restricted @vm -Value '192.0.2.25'
& $op status @vm
```

Verify HTTPS from the allowed address and HTTP 403 from another network. Check www path and query preservation, login, account recovery, secure cookies, denied registrations, real owner ID and optional Google consent. Only with explicit approval enable `https://nutshelldev.com/api/github/webhook` using the matching secret. Test delivery and redelivery on a disposable selected repository. Check revocation, job processing and retained access boundaries. Test email delivery only to authorized recipients. Owner review is still needed for product repository writes. Use maintenance on any discrepancy.

### 6. Public access and enrollment are independent decisions

After all restricted checks, legal review and confirmed backup recovery, the separate PowerShell command `& $op launch @vm` opens HTTPS to everyone. It requires the tested restricted revision and current restore evidence. Enrollment stays closed by default. Existing verified users can return and recover access. The closed exception is the configured numeric GitHub identity after explicit confirmation. No workspace authority follows from enrollment.

For a later cohort use `& $op enrollment @vm -Value invited`. Password and Google signups require a listed verified address before GitHub linking. For unrestricted registration choose `public` explicitly. Use `closed` to stop new registrations. Use the active release's kit. A schema mismatch blocks the change until the release has been repaired. Each change restarts privately. Repeat backup, restore confirmation, restricted checks and separate launch. Never use enrollment as a substitute for closing network access.

### 7. Recover from VM reclamation or an IP change

1. If the old server is reachable, put it in maintenance. Pause webhook delivery. If the old IP is no longer yours, withdraw stale web A and AAAA records immediately, including any direct www addresses. Preserve the zone export, Lark mail, domain verification and Resend records. Keep the www alias only if it still targets the controlled apex.
2. Verify the replacement IP, instance identity and SSH host key in the OCI console. Update the dedicated known-hosts file and `$vm.Target`. For an address change on the same server, investigate any unexpected key change before connecting. For a lost VM, repeat the private setup on an eligible fresh server and follow the disaster recovery procedure below before starting services. Prevent two workers from processing the same restored queue.
3. With web ingress closed, verify the private app and worker, provider settings, backup destination and fresh recovery proof. Restore only verified web records as in step 5. Check apex and www resolution after the old TTL expires, repeat restricted TLS and login checks, and confirm signed delivery before resuming webhooks. Reopening public access still requires step 6.

## Consequences

- Daily backup at 02:30 UTC captures the database including connected images and encrypted provider tokens, private media, revision and schema manifest, plus a separately encrypted recovery pair of runtime and migration settings. Preserve the reviewed source archive and host configuration separately. Budget for temporary dump space, retained snapshots and receiver headroom. No automatic purge of production records or local pre-migration pairs.
- Five-minute status checks test HTTPS locally, database, systemd, worker PID and heartbeat, queue backlog, disk, delivery metrics and last off-site receipt. Inspect `systemctl list-timers 'nutshell-*'` and `journalctl -u nutshell-monitor -u nutshell-backup` privately. Failures notify logged-in operators via wall. Warn on a stale heartbeat (20 seconds after unsuccessful or stalled polling), ready work delayed 300 seconds, failed jobs, recent failed email, disk at 80%, backup age 26 hours or usage at 80/day or 2,400/31 days. Check [Resend usage](https://resend.com/docs/knowledge-base/account-quotas-and-limits) and GitHub rate-limit responses separately. A dedicated free sender allows 100/day and 3,000/month, including inbound traffic. Rolling reservations leave at least 20/day and 600/31 days for authentication. Task notices persist in-app. Request another identity link after an interrupted send.
- A dead VM cannot alert. On the independent owner machine check the latest complete pair daily, and use an existing scheduler to run status from the operator network and alert on nonzero exit. Verify public TLS externally after launch. Account for OCI reclamation and losing up to the last backup interval.
- Use `& $op maintenance @vm` to close ingress. For an upgrade transfer the next reviewed kit, rerun bootstrap to verify prerequisites and update units, run backup-setup to update timers, then deploy privately. Failed upgrades automatically reactivate only schema-compatible code. Use `& $op rollback @vm` for the previous compatible build. Both require healthy private checks before exposure.
- After an incompatible migration keep maintenance, block outbound effects and preserve the failed database. Prefer a reviewed forward migration. For explicit disaster recovery use the restore command with `--retain-private-copy` on isolated storage. Confirm acceptable data loss before using a new VM, fresh cluster and empty named database. Retain its fresh role URLs and cluster marker. Recover the original Better Auth key and provider settings securely. Restore as the migration owner with `pg_restore --exit-on-error --single-transaction --no-owner --no-privileges`, restore matched media with private service ownership, recheck grants, schema and secret decryption. Never target an occupied database. Inspect pending sends, stale sessions and GitHub revocations before allowing egress. Protect then remove the retained plaintext. Reverify SSH fingerprints, IP, DNS, TLS, keys and checks before reopening. Rotate exposed provider and SSH credentials, update webhooks in tandem and reauthorize affected accounts. Replacing the Better Auth key requires a token migration or reauthorization plan.
- Resolve privacy notices, processor and regional terms, deletion and retention policy, owner support, incident response and abuse monitoring before launch. Full account erasure and automatic production retention are absent. Downloads, Git history, messages, audit data, images, backups and third-party records can outlive access. No external security audit or continuous availability guarantee.

## Affected files

- [Host bootstrap](../../deploy/host/bootstrap.sh), [edge](../../deploy/host/Caddyfile), [release switch](../../deploy/release.mjs), [recovery](../../deploy/recovery.sh), [receiver](../../deploy/receiver.sh)
- [Decision](../decisions/2026-12-27-hosted-deployment.md), [GitHub contract](../architecture/GITHUB_CONTRACT.md), [private review](PRIVATE_RELEASE.md), [verification](ACCEPTANCE.md)
