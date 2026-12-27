[CmdletBinding()]
param(
  [Parameter(Mandatory,Position=0)]
  [ValidateSet('bundle','transfer','preflight','bootstrap','configure','check','deploy','private','restricted','status','backup-setup','backup','backup-test','confirm-recovery','rollback','maintenance','launch','enrollment')]
  [string]$Action,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Sha,
  [ValidatePattern('^ubuntu@[A-Za-z0-9][A-Za-z0-9.-]+$')][string]$Target,
  [string]$Identity,
  [string]$KnownHosts,
  [string]$Value,
  [switch]$DryRun
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
Push-Location (Split-Path $PSScriptRoot)
try {
  if ($Action -eq 'bundle') {
    if ($DryRun) { Write-Output "Would archive clean approved HEAD $Sha"; return }
    node deploy/bundle.mjs $Sha
    if ($LASTEXITCODE) {throw 'Bundle failed'}
    return
  }
  if ($Action -eq 'restricted') {
    $ip=$null
    if (!$Value -or $Value -notmatch '^[a-fA-F0-9:.]+$' -or ![Net.IPAddress]::TryParse($Value,[ref]$ip)) {throw 'Supply your public operator IP'}
    $Value=$ip.ToString()
  } elseif ($Action -eq 'enrollment') {
    if ($Value -cnotmatch '^(closed|invited|public)$') {throw 'Select closed, invited or public'}
  } elseif ($Value) {throw 'Unexpected argument'}
  $kit="/opt/nutshell/kits/$Sha"
  if ($DryRun) { Write-Output "Would run $Action $Value with $kit over verified SSH. No connection made."; return }
  if (!$Target -or !$Identity -or !$KnownHosts) {throw 'Supply -Target ubuntu@host -Identity key -KnownHosts verified_file'}
  $key=(Resolve-Path -LiteralPath $Identity).Path
  $hosts=(Resolve-Path -LiteralPath $KnownHosts).Path.Replace('\','/')
  if ($hosts -match '["%\r\n]') {throw 'Invalid known hosts file path'}
  $options=@('-F','none','-i',$key,'-o','IdentitiesOnly=yes','-o','ForwardAgent=no','-o','StrictHostKeyChecking=yes',
    '-o','GlobalKnownHostsFile=none','-o',('UserKnownHostsFile="'+$hosts+'"'),'-o','ConnectTimeout=15')
  if ($Action -eq 'transfer') {
    $file="dist/hosted/$Sha/release.tar"
    $sum=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifest=Get-Content -Raw -LiteralPath "dist/hosted/$Sha/manifest.json" | ConvertFrom-Json
    if ($manifest.sha -cne $Sha -or $manifest.sha256 -cne $sum) {throw 'Archive mismatch'}
    $upload='.nutshell-'+[guid]::NewGuid().ToString('N')
    scp @options $file "${Target}:$upload"
    if ($LASTEXITCODE) {throw 'Transfer failed'}
    # Verify a root-owned copy before extracting any operator code. No user-writable kit.
    $script=@'
set -eu
umask 022
install -d -m0755 /opt/nutshell/kits
stage=$(mktemp -d /opt/nutshell/kits/.incoming-XXXXXXXX)
trap 'if test -d "$stage"; then rm -rf -- "$stage"; fi' EXIT
install -m0644 "/home/ubuntu/$1" "$stage/release.tar"
cd "$stage"
echo "$2  release.tar" | sha256sum --check -
test "$(python3 -c 'import tarfile; print(tarfile.open("release.tar").pax_headers.get("comment"))')" = "$3"
tar --no-same-owner -xf release.tar deploy package.json .node-version
echo "$2  release.tar" > release.sha256
chmod 755 "$stage"
dest="/opt/nutshell/kits/$3"
if test -e "$dest"; then
  cmp release.tar "$dest/release.tar"
  echo "Kit already present"
else
  mv -T "$stage" "$dest"
fi
'@
    $remote=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($script.Replace([string][char]13,'')))
    ssh @options $Target "echo $remote | base64 -d | sudo -n bash -s -- $upload $sum $Sha && unlink $upload"
  } else {
    ssh @options -t $Target "sudo -n bash $kit/deploy/nutshell $Action $Value"
  }
  if ($LASTEXITCODE) {throw "$Action failed. Check the private host console."}
} finally { Pop-Location }
