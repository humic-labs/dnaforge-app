$env:DNAFORGE_TERMINAL_ELECTRON = node -p "require('electron')"
$env:DNAFORGE_TERMINAL_PWSH = (Get-Command pwsh.exe).Source
if ($env:DNAFORGE_WINDOWS_PROOF_SCOPE -eq 'titlebar') {
  $directory = Join-Path $env:GITHUB_WORKSPACE 'test-results/titlebar-windows'
  New-Item -ItemType Directory -Force $directory | Out-Null
  $source = (git rev-parse HEAD).Trim()
  if ($source -ne $env:GITHUB_SHA) { throw 'Native Windows source does not match the workflow SHA' }
  $receipt = @{
    source = $source
    platform = (node -p "process.platform").Trim()
    compiledMainSha256 = (Get-FileHash apps/desktop/out/main/index.js -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  $env:PLAYWRIGHT_JSON_OUTPUT_FILE = Join-Path $directory 'results.json'
  pnpm exec playwright test --config e2e/electron/playwright.terminal-windows.config.ts e2e/electron/windows-titlebar.e2e.ts --grep 'Windows consolidated titlebar' --workers=1 --reporter=line,json --output=test-results/titlebar-windows
  $nativeExit = $LASTEXITCODE
  New-Item -ItemType Directory -Force $directory | Out-Null
  $receipt | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $directory 'source-receipt.json')
  exit $nativeExit
} elseif ($env:DNAFORGE_WINDOWS_PROOF_SCOPE -eq 'terminal') {
  pnpm exec playwright test --config e2e/electron/playwright.terminal-windows.config.ts integrated-terminal-windows.e2e.ts
  exit $LASTEXITCODE
} elseif ($env:DNAFORGE_WINDOWS_PROOF_SCOPE -in @('updater-recovery', 'updater-dirty-work', 'updater-denied-write', 'updater-install-intent-lineage', 'translation-clipboard')) {
  $proofScope = $env:DNAFORGE_WINDOWS_PROOF_SCOPE
  $output = "test-results/$proofScope-windows"
  $directory = Join-Path $env:GITHUB_WORKSPACE $output
  New-Item -ItemType Directory -Force $directory | Out-Null
  $source = (git rev-parse HEAD).Trim()
  if ($source -ne $env:GITHUB_SHA) { throw 'Native Windows source does not match the workflow SHA' }
  $platform = (node -p "process.platform").Trim()
  if ($platform -ne 'win32') { throw 'Selected proof requires native Windows' }
  $env:DNAFORGE_E2E_WINDOWS_GUARDIAN = Join-Path $env:GITHUB_WORKSPACE 'apps/desktop/resources/helpers/dna-process-guardian-x86_64-pc-windows-msvc.exe'
  $receipt = @{
    source = $source
    platform = $platform
    compiledMainSha256 = (Get-FileHash apps/desktop/out/main/index.js -Algorithm SHA256).Hash.ToLowerInvariant()
    guardianSha256 = (Get-FileHash $env:DNAFORGE_E2E_WINDOWS_GUARDIAN -Algorithm SHA256).Hash.ToLowerInvariant()
  }
  $env:PLAYWRIGHT_JSON_OUTPUT_FILE = Join-Path $directory 'results.json'
  $testArgs = @('e2e/electron/updater-operation-recovery.e2e.ts')
  if ($proofScope -eq 'updater-dirty-work') {
    $testArgs = @(
      'e2e/electron/updater-dirty-notebook.e2e.ts',
      '--grep-invert', 'updater Save and Restart keeps the notebook draft when saving fails$'
    )
  } elseif ($proofScope -eq 'updater-denied-write') {
    $testArgs = @(
      'e2e/electron/updater-dirty-notebook.e2e.ts',
      '--grep', 'updater Save and Restart keeps the notebook draft when saving fails$'
    )
  } elseif ($proofScope -eq 'updater-install-intent-lineage') {
    $testArgs = @('e2e/electron/updater-install-intent-lineage.e2e.ts')
  } elseif ($proofScope -eq 'translation-clipboard') {
    $testArgs = @('e2e/electron/translation-native-clipboard.e2e.ts')
  }
  pnpm exec playwright test --config e2e/electron/playwright.terminal-windows.config.ts @testArgs --workers=1 --retries=0 --reporter=line,json "--output=$output/attachments"
  $nativeExit = $LASTEXITCODE
  $receipt | ConvertTo-Json -Depth 3 | Set-Content -Encoding utf8 (Join-Path $directory 'source-receipt.json')
  exit $nativeExit
} else {
  throw 'Unsupported native Windows proof scope'
}
