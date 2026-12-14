param(
  [Parameter(Mandatory = $true)]
  [string]$AppLogPath,

  [string]$AppErrLogPath = '',

  [Parameter(Mandatory = $true)]
  [string]$ExpectedVersion,

  [Parameter(Mandatory = $true)]
  [string]$SessionToken,

  [string]$OperationToken = '',

  [int]$StartupBudget = 45,

  [int]$TimeoutSeconds = 300,

  [Parameter(Mandatory = $true)]
  [System.Diagnostics.Process]$AppProcess
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

function Fail-Gate {
  param(
    [Parameter(Mandatory = $true)][string]$Gate,
    [Parameter(Mandatory = $true)][string]$Message
  )
  throw "FAIL ($Gate): $Message`n  evidence: $AppLogPath"
}

function Read-AppLog {
  $parts = @()
  if (Test-Path -LiteralPath $AppLogPath) {
    $parts += Get-Content -LiteralPath $AppLogPath -Raw -ErrorAction SilentlyContinue
  }
  if ($AppErrLogPath -and (Test-Path -LiteralPath $AppErrLogPath)) {
    $parts += Get-Content -LiteralPath $AppErrLogPath -Raw -ErrorAction SilentlyContinue
  }
  return ($parts -join "`n")
}

function Get-RepoRoot {
  return (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
}

function Get-GenBankOriginSequence {
  param([Parameter(Mandatory = $true)][string]$Path)

  $inOrigin = $false
  $parts = New-Object System.Collections.Generic.List[string]
  foreach ($line in Get-Content -LiteralPath $Path) {
    if ($line -match '^ORIGIN') {
      $inOrigin = $true
      continue
    }
    if ($line -match '^//') {
      $inOrigin = $false
    }
    if ($inOrigin) {
      $parts.Add((($line -replace '[0-9\s]', '').ToUpperInvariant()))
    }
  }
  return ($parts -join '')
}

function Get-GenBankFeatureSubsequence {
  param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$FeatureName
  )

  $sequence = Get-GenBankOriginSequence -Path $Path
  $featureMatches = New-Object System.Collections.Generic.List[object]
  $featureType = ''
  $start1 = $null
  $end1 = $null

  foreach ($line in Get-Content -LiteralPath $Path) {
    if ($line -match '^     (\S+)\s+(\d+)\.\.(\d+)') {
      $featureType = $Matches[1]
      $start1 = [int]$Matches[2]
      $end1 = [int]$Matches[3]
      continue
    }
    if ($featureType -eq 'gene' -and $line -match '^                     /gene="([^"]+)"' -and $Matches[1] -eq $FeatureName) {
      $featureMatches.Add([pscustomobject]@{ Start1 = $start1; End1 = $end1 })
    }
  }

  if ($featureMatches.Count -ne 1) {
    throw "Expected exactly one gene '$FeatureName' in GenBank fixture $Path; found $($featureMatches.Count)"
  }
  $match = $featureMatches[0]
  if ($match.Start1 -lt 1 -or $match.End1 -lt $match.Start1 -or $match.End1 -gt $sequence.Length) {
    throw "Invalid GenBank range for gene '$FeatureName': $($match.Start1)..$($match.End1)"
  }
  return $sequence.Substring($match.Start1 - 1, $match.End1 - $match.Start1 + 1)
}

function Get-SidecarAuthHeaders {
  $headers = [System.Collections.Generic.List[string]]::new()
  $headers.Add("X-DNAForge-Session: $SessionToken")
  if ($OperationToken) {
    $headers.Add("X-DNAForge-Operation-Authority: $OperationToken")
  }
  return $headers
}

function Invoke-SidecarHttp {
  param(
    [Parameter(Mandatory = $true)][string]$Method,
    [Parameter(Mandatory = $true)][string]$Url,
    [string]$BodyPath = '',
    [int]$Timeout = 30
  )

  $outPath = [System.IO.Path]::GetTempFileName()
  try {
    $curlArgs = @(
      '-sS',
      '--max-time', [string]$Timeout,
      '-o', $outPath,
      '-w', '%{http_code}',
      '-X', $Method,
      $Url
    )
    foreach ($header in @(Get-SidecarAuthHeaders)) {
      $curlArgs += @('-H', $header)
    }
    if ($BodyPath) {
      $curlArgs += @('-H', 'Content-Type: application/json', '--data-binary', "@$BodyPath")
    }
    $codeText = ([string](& curl.exe @curlArgs)).Trim()
    if ($LASTEXITCODE -ne 0) {
      return [pscustomobject]@{ StatusCode = 0; Raw = ''; Object = $null }
    }
    $raw = ''
    if (Test-Path -LiteralPath $outPath) {
      $raw = [string](Get-Content -LiteralPath $outPath -Raw -ErrorAction SilentlyContinue)
    }
    $object = $null
    if ($raw) {
      try { $object = $raw | ConvertFrom-Json } catch { $object = $null }
    }
    $statusCode = 0
    if ($codeText -match '^\d+$') {
      $statusCode = [int]$codeText
    }
    return [pscustomobject]@{
      StatusCode = $statusCode
      Raw = $raw
      Object = $object
    }
  } finally {
    Remove-Item -LiteralPath $outPath -Force -ErrorAction SilentlyContinue
  }
}

function Resolve-AnnotationResult {
  param(
    [Parameter(Mandatory = $true)]$Payload,
    [Parameter(Mandatory = $true)][string]$Label
  )

  if ($null -eq $Payload) {
    Fail-Gate 'C' "$Label annotation returned no JSON object"
  }
  $props = $Payload.PSObject.Properties
  if ($props['detail']) {
    $snippet = ($Payload | ConvertTo-Json -Compress -Depth 6)
    Fail-Gate 'C' "$Label annotation returned a non-result payload -> $snippet"
  }
  if ($props['error'] -and $null -ne $Payload.error -and [string]$Payload.error) {
    Fail-Gate 'C' "$Label annotation returned error -> $($Payload.error)"
  }
  if (-not $props['features']) {
    $snippet = ($Payload | ConvertTo-Json -Compress -Depth 6)
    Fail-Gate 'C' "$Label annotation response had no features field -> $snippet"
  }
  return @($Payload.features)
}

function Invoke-ManagedAnnotation {
  param(
    [Parameter(Mandatory = $true)][int]$Port,
    [Parameter(Mandatory = $true)][string]$Sequence,
    [Parameter(Mandatory = $true)][bool]$Linear,
    [Parameter(Mandatory = $true)][string]$SubjectId,
    [int]$Timeout = 180
  )

  $catalog = Invoke-SidecarHttp -Method GET -Url "http://127.0.0.1:$Port/operations/catalog" -Timeout 15
  if ($catalog.StatusCode -ne 200 -or -not $catalog.Object -or -not $catalog.Object.PSObject.Properties['scope_id']) {
    $snippet = if ($catalog.Raw) { $catalog.Raw.Substring(0, [Math]::Min(400, $catalog.Raw.Length)) } else { '<no response>' }
    Fail-Gate 'C' "operations catalog was unavailable (HTTP $($catalog.StatusCode)) -> $snippet"
  }
  $scopeId = [string]$catalog.Object.scope_id
  if (-not $scopeId) {
    Fail-Gate 'C' 'operations catalog returned an empty scope_id'
  }

  $bodyPath = [System.IO.Path]::GetTempFileName()
  try {
    @{
      submission_key = $SubjectId
      subject = @{
        scope_id = $scopeId
        subject_id = $SubjectId
      }
      input = @{
        sequence = $Sequence
        linear = $Linear
      }
    } | ConvertTo-Json -Compress -Depth 6 | Set-Content -LiteralPath $bodyPath -Encoding UTF8

    $started = Invoke-SidecarHttp `
      -Method POST `
      -Url "http://127.0.0.1:$Port/operations/annotation" `
      -BodyPath $bodyPath `
      -Timeout 30
    if ($started.StatusCode -ne 202 -or -not $started.Object -or -not $started.Object.PSObject.Properties['id']) {
      $snippet = if ($started.Raw) { $started.Raw.Substring(0, [Math]::Min(400, $started.Raw.Length)) } else { '<no response>' }
      Fail-Gate 'C' "POST /operations/annotation failed (HTTP $($started.StatusCode)) -> $snippet"
    }
    $operationId = [string]$started.Object.id
    $deadline = (Get-Date).AddSeconds($Timeout)
    $snapshot = $started.Object
    while ($true) {
      $state = ''
      if ($snapshot -and $snapshot.PSObject.Properties['state']) {
        $state = [string]$snapshot.state
      }
      if ($state -in @('succeeded', 'failed', 'canceled', 'interrupted')) {
        break
      }
      if ((Get-Date) -ge $deadline) {
        $snippet = if ($snapshot) { ($snapshot | ConvertTo-Json -Compress -Depth 6) } else { '<no snapshot>' }
        Fail-Gate 'C' "managed annotation $SubjectId did not finish within ${Timeout}s -> $snippet"
      }
      Start-Sleep -Seconds 2
      $polled = Invoke-SidecarHttp -Method GET -Url "http://127.0.0.1:$Port/operations/$operationId" -Timeout 15
      if ($polled.StatusCode -ne 200 -or -not $polled.Object) {
        $snippet = if ($polled.Raw) { $polled.Raw.Substring(0, [Math]::Min(400, $polled.Raw.Length)) } else { '<no response>' }
        Fail-Gate 'C' "GET /operations/$operationId failed (HTTP $($polled.StatusCode)) -> $snippet"
      }
      $snapshot = $polled.Object
    }
    if ($state -ne 'succeeded') {
      $snippet = ($snapshot | ConvertTo-Json -Compress -Depth 6)
      Fail-Gate 'C' "managed annotation $SubjectId ended in state '$state' -> $snippet"
    }

    $envelope = Invoke-SidecarHttp -Method GET -Url "http://127.0.0.1:$Port/operations/$operationId/result" -Timeout 15
    if ($envelope.StatusCode -ne 200 -or -not $envelope.Object) {
      $snippet = if ($envelope.Raw) { $envelope.Raw.Substring(0, [Math]::Min(400, $envelope.Raw.Length)) } else { '<no response>' }
      Fail-Gate 'C' "GET /operations/$operationId/result failed (HTTP $($envelope.StatusCode)) -> $snippet"
    }
    $status = ''
    if ($envelope.Object.PSObject.Properties['status']) {
      $status = [string]$envelope.Object.status
    }
    if ($status -ne 'available' -or -not $envelope.Object.PSObject.Properties['result']) {
      $snippet = ($envelope.Object | ConvertTo-Json -Compress -Depth 6)
      Fail-Gate 'C' "managed annotation $SubjectId result was not available -> $snippet"
    }
    return $envelope.Object.result
  } finally {
    Remove-Item -LiteralPath $bodyPath -Force -ErrorAction SilentlyContinue
  }
}

function Invoke-Annotation {
  param(
    [Parameter(Mandatory = $true)][int]$Port,
    [Parameter(Mandatory = $true)][string]$Sequence,
    [Parameter(Mandatory = $true)][bool]$Linear,
    [Parameter(Mandatory = $true)][string]$SubjectId,
    [int]$Timeout = 180
  )

  if ($OperationToken) {
    return (Invoke-ManagedAnnotation -Port $Port -Sequence $Sequence -Linear $Linear -SubjectId $SubjectId -Timeout $Timeout)
  }

  $bodyPath = [System.IO.Path]::GetTempFileName()
  try {
    @{ sequence = $Sequence; linear = $Linear } |
      ConvertTo-Json -Compress |
      Set-Content -LiteralPath $bodyPath -Encoding UTF8

    $response = Invoke-SidecarHttp `
      -Method POST `
      -Url "http://127.0.0.1:$Port/annotation" `
      -BodyPath $bodyPath `
      -Timeout $Timeout
    if (-not $response.Raw) {
      Fail-Gate 'C' 'annotation endpoint returned no response'
    }
    if ($response.StatusCode -eq 409 -and $response.Object -and $response.Object.PSObject.Properties['detail']) {
      $detail = $response.Object.detail
      $code = ''
      if ($detail -is [string]) { $code = $detail }
      elseif ($detail.PSObject.Properties['code']) { $code = [string]$detail.code }
      if ($code -eq 'MANAGED_ANNOTATION_REQUIRED') {
        $snippet = ($response.Object | ConvertTo-Json -Compress -Depth 6)
        Fail-Gate 'C' "POST /annotation is closed (MANAGED_ANNOTATION_REQUIRED) and no OperationToken was supplied -> $snippet"
      }
    }
    if ($response.StatusCode -ne 200 -or -not $response.Object) {
      $snippet = if ($response.Raw) { $response.Raw.Substring(0, [Math]::Min(400, $response.Raw.Length)) } else { '<no response>' }
      Fail-Gate 'C' "annotation endpoint returned HTTP $($response.StatusCode) -> $snippet"
    }
    return $response.Object
  } finally {
    Remove-Item -LiteralPath $bodyPath -Force -ErrorAction SilentlyContinue
  }
}

function Wait-AnnotationReady {
  param(
    [Parameter(Mandatory = $true)][int]$Port,
    [int]$TimeoutSeconds = 180
  )

  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  $last = ''
  $lastSummary = ''
  $lastReadiness = ''
  $lastReadinessError = ''
  do {
    $last = curl.exe -s --max-time 15 -H "X-DNAForge-Session: $SessionToken" "http://127.0.0.1:$Port/toolbox/status"
    if ($last) {
      try {
        $status = $last | ConvertFrom-Json
        $annotation = @($status.capabilities) | Where-Object { $_.id -eq 'annotation' } | Select-Object -First 1
        if ($annotation) {
          $components = @($annotation.components)
          $unready = @($components | Where-Object { [string]$_.status -ne 'ready' })
          $ids = @($components | ForEach-Object { [string]$_.id })
          $summary = ($components | ForEach-Object { "$($_.id):$($_.status)" }) -join ', '
          if ($summary -and $summary -ne $lastSummary) {
            Write-Host "verify: annotation toolbox waiting — $summary"
            $lastSummary = $summary
          }
          $allReady = ($unready.Count -eq 0)
          $hasCmscan = $false
          $hasDatabases = $false
          foreach ($id in $ids) {
            if ($id -eq 'cmscan') { $hasCmscan = $true }
            if ($id -eq 'databases') { $hasDatabases = $true }
          }
          $readiness = "allReady=$allReady hasCmscan=$hasCmscan hasDatabases=$hasDatabases"
          if ($allReady -and $hasCmscan -and $hasDatabases) {
            Write-Host ("verify: annotation toolbox ready — {0}" -f (($ids | Sort-Object) -join ', '))
            return
          }
          if ($readiness -and $readiness -ne $lastReadiness) {
            Write-Host "verify: annotation toolbox readiness booleans — $readiness"
            $lastReadiness = $readiness
          }
        }
      } catch {
        $readinessError = $_.Exception.Message
        if ($readinessError -and $readinessError -ne $lastReadinessError) {
          Write-Host "verify: annotation toolbox readiness parse error — $readinessError"
          $lastReadinessError = $readinessError
        }
      }
    }
    Start-Sleep -Seconds 3
  } while ((Get-Date) -lt $deadline)

  if ($last) {
    $statusPath = "$AppLogPath.toolbox-status.json"
    Set-Content -LiteralPath $statusPath -Value $last -Encoding UTF8
    Write-Host "verify: saved final toolbox status snapshot to $statusPath"
  }
  $snippet = if ($last) { $last.Substring(0, [Math]::Min(4000, $last.Length)) } else { '<no response>' }
  Fail-Gate 'E' "annotation toolbox did not become fully ready with cmscan + databases -> $snippet"
}

$startEpoch = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$deadline = $startEpoch + $TimeoutSeconds

while ($true) {
  if ($AppProcess.HasExited) {
    Fail-Gate 'A' 'app process exited before sidecar became healthy'
  }

  $log = Read-AppLog
  if ($log -match 'Traceback|ImportError|\[Sidecar\] Process terminated: code=1|sidecar.*could not|Failed to spawn') {
    Fail-Gate 'A' 'sidecar crashed/refused — see [Sidecar] lines in evidence'
  }
  if ($log -match '\[Sidecar\] Health check passed') {
    $elapsed = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - $startEpoch
    Write-Host "verify: GATE A PASS — sidecar ready in ${elapsed}s"
    if ($elapsed -gt $StartupBudget) {
      Fail-Gate 'A-SPEED' "sidecar took ${elapsed}s (budget ${StartupBudget}s)"
    }
    break
  }

  if ([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() -ge $deadline) {
    Fail-Gate 'A' "sidecar never reached 'Health check passed' within ${TimeoutSeconds}s"
  }
  Start-Sleep -Seconds 3
}

$log = Read-AppLog
$port = $null
if ($log -match 'Per-instance sidecar port (\d+)') { $port = $Matches[1] }
elseif ($log -match 'API URL from main process: http://[^\s]+:(\d+)') { $port = $Matches[1] }
elseif ($log -match 'on port (\d+)') { $port = $Matches[1] }
if (-not $port) { Fail-Gate 'B' 'could not determine sidecar port from app log' }
Write-Host "verify: app chose sidecar port $port"

$healthUrl = "http://127.0.0.1:$port/health"
$publicHealthJson = curl.exe -s --max-time 5 $healthUrl
if (-not $publicHealthJson) { Fail-Gate 'B' "/health no response on :$port" }
if ($publicHealthJson -match '"app_version"') {
  Fail-Gate 'B' "public /health leaked compatibility details -> $publicHealthJson"
}
$healthJson = curl.exe -s --max-time 5 -H "X-DNAForge-Session: $SessionToken" $healthUrl
if (-not $healthJson) { Fail-Gate 'B' "/health no response on :$port" }
if ($healthJson -notmatch '"status"\s*:\s*"healthy"') {
  Fail-Gate 'B' "/health not healthy on :$port -> $healthJson"
}
if ($healthJson -notmatch "`"app_version`"\s*:\s*`"$([regex]::Escape($ExpectedVersion))`"") {
  Fail-Gate 'B' "app_version mismatch (expected $ExpectedVersion) -> $healthJson"
}
if ($healthJson -match '"mcp_session_fingerprint"') {
  Fail-Gate 'B' "authenticated /health leaked token-derived material -> $healthJson"
}
Write-Host "verify: GATE B PASS — authenticated /health accepted this launch token, app_version=$ExpectedVersion"

Wait-AnnotationReady -Port $port

$repoRoot = Get-RepoRoot
$puc19Path = Join-Path $repoRoot 'test-fixtures\sequences\circular\pUC19.gb'
$mg1655Path = Join-Path $repoRoot 'test-fixtures\sequences\circular\ecoli-mg1655-complete.gb'
if (!(Test-Path -LiteralPath $puc19Path)) { Fail-Gate 'C' "missing pUC19 fixture: $puc19Path" }
if (!(Test-Path -LiteralPath $mg1655Path)) { Fail-Gate 'C' "missing MG1655 fixture: $mg1655Path" }

$puc19Seq = Get-GenBankOriginSequence -Path $puc19Path
$puc19 = Invoke-Annotation -Port $port -Sequence $puc19Seq -Linear $false -SubjectId 'windows-packaged-smoke-puc19' -Timeout 180
$puc19Features = Resolve-AnnotationResult -Payload $puc19 -Label 'pUC19'
if ($puc19Features.Count -eq 0) {
  Fail-Gate 'C' 'pUC19 annotation returned zero features'
}
$nonRfam = $puc19Features | Where-Object { $_.db_source -ne 'rna' } | Select-Object -First 1
if (-not $nonRfam) {
  Fail-Gate 'C' 'pUC19 annotation returned no non-Rfam feature'
}

$tmRnaSeq = Get-GenBankFeatureSubsequence -Path $mg1655Path -FeatureName 'ssrA'
if ($tmRnaSeq.Length -ne 363) {
  Fail-Gate 'C' "MG1655 ssrA feature extraction produced $($tmRnaSeq.Length) bp, expected 363"
}
$rfam = Invoke-Annotation -Port $port -Sequence $tmRnaSeq -Linear $true -SubjectId 'windows-packaged-smoke-ssra' -Timeout 240
$rfamFeatures = Resolve-AnnotationResult -Payload $rfam -Label 'Rfam ssrA'
$tmRnaHit = $rfamFeatures | Where-Object {
  $_.db_source -eq 'rna' -and (
    $_.accession -eq 'RF00023' -or
    $_.name -match 'tmRNA|transfer-messenger' -or
    $_.description -match 'tmRNA|transfer-messenger'
  )
} | Select-Object -First 1
if (-not $tmRnaHit) {
  $sample = ($rfamFeatures | ConvertTo-Json -Compress -Depth 6)
  $snippet = if ($sample) { $sample.Substring(0, [Math]::Min(800, $sample.Length)) } else { '<no features>' }
  Fail-Gate 'C' "expected Rfam RF00023/tmRNA hit was absent -> $snippet"
}
if ($tmRnaHit.start -ne 1 -or $tmRnaHit.end -ne 363) {
  Fail-Gate 'C' "Rfam RF00023/tmRNA coordinates were $($tmRnaHit.start)..$($tmRnaHit.end), expected 1..363"
}

Write-Host "verify: GATE C PASS — pUC19 non-Rfam feature '$($nonRfam.name)' and Rfam hit '$($tmRnaHit.name)'"

$log = Read-AppLog
$logPath = Join-Path (Split-Path -Parent $AppLogPath) 'packaged-renderer-health.log'
[System.IO.File]::WriteAllText($logPath, $log, [System.Text.UTF8Encoding]::new($false))
& node (Join-Path $PSScriptRoot 'verify-packaged-renderer-log.mjs') $logPath
if ($LASTEXITCODE -ne 0) { Fail-Gate 'D' 'renderer workspace import or fatal renderer error' }
$storm = ([regex]::Matches($log, 'sentry-ipc')).Count
if ($storm -gt 0) { Fail-Gate 'D' "renderer sentry-ipc error storm ($storm)" }
if ($log -match 'Maximum update depth exceeded') { Fail-Gate 'D' 'renderer infinite render loop' }
Write-Host 'verify: GATE D PASS — renderer clean'

$gateEJs = @'
let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{
  let j;try{j=JSON.parse(d)}catch{process.exit(2)}
  const caps=j.capabilities||[];
  if(!caps.length)process.exit(3);
  const ann=caps.find(c=>c.id==="annotation");
  if(!ann)process.exit(5);
  const components=ann.components||[];
  const byId=new Map(components.map(c=>[c.id,c]));
  for (const id of ["blastn","makeblastdb","diamond","cmscan","databases"]) {
    if(!byId.has(id)){console.error("GATE E missing component: "+id);process.exit(6)}
  }
  const unready=components.filter(c=>["blastn","makeblastdb","diamond","cmscan","databases"].includes(c.id)&&c.status!=="ready").map(c=>c.id+":"+c.status);
  if(unready.length){console.error("GATE E unready bundled binaries: "+unready.join(", "));process.exit(7)}
  console.error("GATE E ok: "+components.map(c=>c.id+":"+c.status).join(", "));
  process.exit(0)
})
'@

$toolboxJson = $null
$gateEPassed = $false
for ($try = 1; $try -le 3; $try++) {
  $toolboxJson = curl.exe -s --max-time 15 -H "X-DNAForge-Session: $SessionToken" "http://127.0.0.1:$port/toolbox/status"
  if (-not $toolboxJson) {
    Start-Sleep -Seconds 3
    continue
  }
  $toolboxJson | node -e $gateEJs
  if ($LASTEXITCODE -eq 0) {
    $gateEPassed = $true
    break
  }
  Start-Sleep -Seconds 3
}
if (-not $gateEPassed) {
  $snippet = if ($toolboxJson) { $toolboxJson.Substring(0, [Math]::Min(400, $toolboxJson.Length)) } else { '<no response>' }
  Fail-Gate 'E' "bundled annotation binaries/databases not ready -> $snippet"
} else {
  Write-Host 'verify: GATE E PASS — bundled annotation binaries and databases ready'
}

$global:LASTEXITCODE = 0

Write-Host ''
Write-Host 'PASS: Windows packaged app verified — sidecar + handshake + pUC19 compute + Rfam RF00023 + renderer.'
Write-Host "  evidence: $AppLogPath"
