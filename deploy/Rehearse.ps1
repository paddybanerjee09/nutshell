# Build only a clean local archive. Never inherit credentials into the build or contact a VM.
[CmdletBinding()]
param([Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Sha)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
Push-Location (Split-Path $PSScriptRoot)
$previous=@{}
$isolated=$false
try {
  & .\deploy\Operate.ps1 bundle -Sha $Sha
  $archive=(Resolve-Path "dist/hosted/$Sha/release.tar").Path
  $manifest=Get-Content -Raw -LiteralPath "dist/hosted/$Sha/manifest.json" | ConvertFrom-Json
  $entries=@(tar -tf $archive | Where-Object {!$_.EndsWith('/')})
  if ($LASTEXITCODE -or $entries.Count -ne $manifest.files.Count -or (Compare-Object $entries $manifest.files) -or
      (Get-FileHash $archive -Algorithm SHA256).Hash -ne $manifest.sha256) {throw 'Archive verification failed'}
  $root=$PWD.Path
  $kit=(New-Item -ItemType Directory -Path ('.local/kit-'+[guid]::NewGuid().ToString('N').Substring(0,10))).FullName
  tar -xf $archive -C $kit
  if ($LASTEXITCODE) {throw 'Extraction failed'}
  $isolated=$true
  foreach ($variable in @(Get-ChildItem Env:)) {
    if ($variable.Name -match '^(NUTSHELL_|BETTER_AUTH_|GITHUB_|GH_|SMTP_|GOOGLE_|DATABASE_URL|TEST_DATABASE_URL|PG|NODE_|NEXT_|NPM_TOKEN|NPM_CONFIG_|PNPM_CONFIG_|RAYON_)') {
      $previous[$variable.Name]=$variable.Value
      [Environment]::SetEnvironmentVariable($variable.Name,$null,'Process')
    }
  }
  Set-Location -LiteralPath $kit
  Copy-Item deploy/empty-seed.ts packages/server/src/local-fixtures.ts
  $env:NUTSHELL_MODE='live'
  $env:NUTSHELL_DEPLOYMENT='hosted'
  $env:NUTSHELL_ORIGIN='https://nutshelldev.com'
  $env:NEXT_TELEMETRY_DISABLED='1'
  $env:RAYON_NUM_THREADS='2'
  $env:NODE_OPTIONS='--max-old-space-size=1024 --max-semi-space-size=8'
  $env:pnpm_config_store_dir=Join-Path $root '.local/pnpm-store'
  pnpm.cmd install --frozen-lockfile
  if ($LASTEXITCODE) {throw 'Frozen install failed'}
  Set-Location packages/server
  node --input-type=module -e 'import sharp from "sharp"; await sharp({create:{width:2,height:2,channels:3,background:"red"}}).webp().toBuffer()'
  if ($LASTEXITCODE) {throw 'Native image probe failed'}
  Set-Location -LiteralPath $kit
  $env:NODE_ENV='production'
  pnpm.cmd --filter @nutshell/web build
  if ($LASTEXITCODE) {throw 'Production build failed'}
  Set-Location -LiteralPath $root
  [IO.File]::WriteAllText((Join-Path $root '.local/hosted-build-path'),$kit)
  Write-Output "Isolated build complete. Run node scripts/verify-hosted.ts --smoke deploy"
} finally {
  if ($isolated) {
    foreach ($key in 'NUTSHELL_MODE','NUTSHELL_DEPLOYMENT','NUTSHELL_ORIGIN','NEXT_TELEMETRY_DISABLED','RAYON_NUM_THREADS','NODE_OPTIONS','NODE_ENV','pnpm_config_store_dir') {
      [Environment]::SetEnvironmentVariable($key,$null,'Process')
    }
    foreach ($key in $previous.Keys) {[Environment]::SetEnvironmentVariable($key,$previous[$key],'Process')}
  }
  Pop-Location
}
