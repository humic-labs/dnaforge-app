param([Parameter(Mandatory=$true)][ValidateSet('native-helpers','verify-stage')][string]$Operation)
$ErrorActionPreference = 'Stop'
switch ($Operation) {
  'native-helpers' {
    Push-Location apps/desktop
    try {
      node scripts/build-helpers.cjs dna-indexer
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
      $env:EXPLICIT_REBUILD = '1'
      node scripts/rebuild-native.cjs
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
      node scripts/ensure-dugite-git.cjs
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
      scripts/prepare-windows-bioinformatics-tools.ps1
    } finally { Pop-Location }
  }
  'verify-stage' {
    $exe = "apps/desktop/dist-electron/DNAForge-Setup-$env:VERSION.exe"
    $sig = Get-AuthenticodeSignature -LiteralPath $exe
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notlike '*Humic Labs Inc.*') {
      throw "Installer signature is not a valid Humic Labs Inc. signature: $($sig.Status)"
    }
    Push-Location apps/desktop
    try {
      node scripts/verify-package.cjs --platform win32 --arch x64 --expected-source-commit (git rev-parse HEAD) --require-release-stamp --hosted-release-mode
      if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally { Pop-Location }
    $stage = Join-Path $env:RUNNER_TEMP 'stage'
    New-Item -ItemType Directory -Force -Path $stage | Out-Null
    Copy-Item $exe, "$exe.blockmap", apps/desktop/dist-electron/latest.yml -Destination $stage
    Get-ChildItem -LiteralPath $stage -File | Sort-Object Name | ForEach-Object {
      "$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $($_.Name)"
    } | Set-Content -LiteralPath (Join-Path $stage 'SHA256SUMS-windows-x64') -Encoding ascii
    "STAGE=$stage" | Out-File -FilePath $env:GITHUB_ENV -Append -Encoding utf8
  }
}
