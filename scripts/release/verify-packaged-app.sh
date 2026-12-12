#!/usr/bin/env bash
set -uo pipefail
cd "$(git rev-parse --show-toplevel)" || exit

APP="${WAYPOINT_APP_PATH:-apps/desktop/dist-electron/mac-arm64/DNAForge.app}"
APP="$(node -e 'process.stdout.write(require("node:path").resolve(process.argv[1]))' "$APP")"
BUNDLE_EXECUTABLE="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$APP/Contents/Info.plist" 2>/dev/null || true)"
case "$BUNDLE_EXECUTABLE" in
  ""|"."|".."|*/*)
    echo "PRECONDITION FAIL: $APP has an invalid CFBundleExecutable: ${BUNDLE_EXECUTABLE:-<missing>}"
    exit 2
    ;;
esac
EXEC="$APP/Contents/MacOS/$BUNDLE_EXECUTABLE"
if [ ! -x "$EXEC" ]; then
  echo "PRECONDITION FAIL: no packaged build at $EXEC"
  exit 2
fi

EXPECTED_VERSION="${VERIFY_EXPECTED_VERSION:-$(node -p "require('./apps/desktop/package.json').version" 2>/dev/null || echo '?')}"
TIMEOUT="${VERIFY_TIMEOUT:-200}"
STARTUP_BUDGET="${STARTUP_BUDGET:-45}"
SESSION_TOKEN="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))")"
WS="$HOME/.waypoint-acceptance/ws"
UD="$HOME/.waypoint-acceptance/ud-$$"
VERIFY_OUTPUT_DIR="${VERIFY_OUTPUT_DIR:-/tmp}"
LOG="$VERIFY_OUTPUT_DIR/verify-packaged-$$.log"
rm -rf "$UD"; mkdir -p "$WS" "$UD"
cp -f test-fixtures/sequences/circular/pUC19.gb "$WS/pUC19.gb" 2>/dev/null || true

APP_PID=""
APP_PROCESS_SNAPSHOT=""
TELEMETRY_FENCE_LEASE_ID=""
# shellcheck disable=SC2329 # Invoked by the EXIT trap below.
cleanup() {
  node scripts/release/process-exit-oracle.mjs terminate-scoped "$EXEC" "$UD" "$APP" 5 "$APP_PROCESS_SNAPSHOT" \
    >/dev/null 2>&1 || true
  APP_PID=""
  if [ -n "$TELEMETRY_FENCE_LEASE_ID" ]; then
    node scripts/release/telemetry-suppression-fence.mjs clear \
      --user-data-dir "$UD" \
      --lease-id "$TELEMETRY_FENCE_LEASE_ID" >/dev/null 2>&1 || true
  fi
  rm -rf "$UD" 2>/dev/null || true
}
trap cleanup EXIT

fail() { echo ""; echo "FAIL ($1): $2"; echo "  evidence: $LOG"; exit 1; }

strict_quit_exact_app() {
  if [ -z "$APP_PID" ] || ! kill -0 "$APP_PID" 2>/dev/null; then
    fail "FINAL-QUIT" "packaged app was not alive for the normal quit proof"
  fi
  local process_snapshot
  process_snapshot="$(node scripts/release/process-exit-oracle.mjs snapshot-process-tree "$APP_PID")" || \
    fail "FINAL-QUIT" "could not capture the packaged app process tree"
  APP_PROCESS_SNAPSHOT="$process_snapshot"
  local quit_request
  if ! quit_request="$(
    node scripts/release/request-macos-normal-quit.mjs "$APP_PID" "$EXEC" "$APP" 2>&1
  )"; then
    printf '%s\n' "$quit_request" >&2
    printf 'normal quit request failed: %s\n' "$quit_request" >> "$LOG"
    fail "FINAL-QUIT" "normal app quit request failed"
  fi
  printf 'verify: %s\n' "$quit_request"
  local exit_oracle
  if ! exit_oracle="$(
    node scripts/release/process-exit-oracle.mjs \
      "$APP_PID" 60 "$EXEC" "$UD" 3 "$process_snapshot" "$APP" 2>&1
  )"; then
    printf '%s\n' "$exit_oracle" >&2
    printf 'normal quit exit oracle failed: %s\n' "$exit_oracle" >> "$LOG"
    fail "FINAL-QUIT" "app or one of its bundle-owned sidecars survived normal quit"
  fi
  APP_PID=""
}

TELEMETRY_FENCE_RESULT="$(node scripts/release/telemetry-suppression-fence.mjs create \
  --user-data-dir "$UD" \
  --reason packaged_validation_test \
  --lifetime-seconds 3600)" || exit 2
TELEMETRY_FENCE_LEASE_ID="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).leaseId)' "$TELEMETRY_FENCE_RESULT")"
LAUNCH_ENV=(HOME="$HOME" PATH="/usr/bin:/bin:/usr/sbin:/sbin" TMPDIR="${TMPDIR:-/tmp}" "DNAFORGE_MCP_SESSION_TOKEN=$SESSION_TOKEN")
if [ "${DNAFORGE_BACKGROUND_WINDOW:-0}" = "1" ]; then
  LAUNCH_ENV+=("DNAFORGE_BACKGROUND_WINDOW=1")
fi
LAUNCH_MODE="clean env"
env -i "${LAUNCH_ENV[@]}" "$EXEC" --workspace="$WS" --user-data-dir="$UD" --enable-logging=stderr > "$LOG" 2>&1 &
APP_PID=$!
START_EPOCH=$(date +%s)
APP_PROCESS_SNAPSHOT="$(node scripts/release/process-exit-oracle.mjs snapshot-process-tree "$APP_PID")" || \
  fail "A" "could not capture the launched packaged app process identity"
echo "verify: launched packaged app pid=$APP_PID ($LAUNCH_MODE), startup budget ${STARTUP_BUDGET}s, hang ceiling ${TIMEOUT}s"
echo "verify: expecting app_version=$EXPECTED_VERSION"

deadline=$(( START_EPOCH + TIMEOUT ))
while :; do
  if ! kill -0 "$APP_PID" 2>/dev/null; then fail "A" "app process exited before sidecar became healthy"; fi
  if grep -qaE 'Traceback|ImportError|ERR_MODULE_NOT_FOUND|Cannot find package|Cannot find module|A JavaScript error occurred|\[Sidecar\] Process terminated: code=1|\[Sidecar\] Could not clear an abandoned profile lock|A different Waypoint .* sidecar is bound|sidecar.*could not|Failed to spawn|\[Sidecar\] Binary not found|\[main\] Startup error' "$LOG" 2>/dev/null; then
    fail "A" "sidecar crashed/refused — see the [Sidecar] lines in evidence"
  fi
  if grep -qa '\[Sidecar\] Health check passed' "$LOG" 2>/dev/null; then
    ELAPSED=$(( $(date +%s) - START_EPOCH ))
    echo "verify: GATE A PASS — app certified the sidecar in ${ELAPSED}s ($(grep -a 'Health check passed' "$LOG" | tail -1 | sed 's/.*\[Sidecar\]/[Sidecar]/'))"
    if [ "$ELAPSED" -gt "$STARTUP_BUDGET" ]; then
      fail "A-SPEED" "sidecar took ${ELAPSED}s to become ready (budget ${STARTUP_BUDGET}s). It loaded, but this slow a start is a non-starter for users — likely a regression to Nuitka --onefile (per-launch self-extraction). Check apps/api/scripts/build-sidecar.sh."
    fi
    break
  fi
  [ "$(date +%s)" -ge "$deadline" ] && fail "A" "sidecar never reached 'Health check passed' within ${TIMEOUT}s (it is hanging — this is the user-visible 'Starting Analysis Engine')"
  sleep 3
done

BOOT_LOG="$UD/logs/main-boot.log"
while :; do
  if ! kill -0 "$APP_PID" 2>/dev/null; then fail "A2" "app process exited before renderer readiness"; fi
  if grep -qaE '\[main\] Startup error|Attempted to register a second handler' "$LOG" 2>/dev/null || \
     grep -qaE 'failure kind=(boot_failure|crash)( |$)' "$BOOT_LOG" 2>/dev/null; then
    fail "A2" "packaged startup failed before a usable renderer"
  fi
  WINDOW_INSTANCE_COUNT=$(grep -Fca 'main_window_instance_created id=' "$BOOT_LOG" 2>/dev/null || true)
  MAIN_WINDOW_COUNT=$(grep -Fca 'main_window_created' "$BOOT_LOG" 2>/dev/null || true)
  RENDERER_READY_COUNT=$(grep -Fca 'renderer_shell_ready load=' "$BOOT_LOG" 2>/dev/null || true)
  WINDOW_INSTANCE_COUNT=$(printf '%s' "${WINDOW_INSTANCE_COUNT:-0}" | tr -dc '0-9'); WINDOW_INSTANCE_COUNT=${WINDOW_INSTANCE_COUNT:-0}
  MAIN_WINDOW_COUNT=$(printf '%s' "${MAIN_WINDOW_COUNT:-0}" | tr -dc '0-9'); MAIN_WINDOW_COUNT=${MAIN_WINDOW_COUNT:-0}
  RENDERER_READY_COUNT=$(printf '%s' "${RENDERER_READY_COUNT:-0}" | tr -dc '0-9'); RENDERER_READY_COUNT=${RENDERER_READY_COUNT:-0}
  if [ "$WINDOW_INSTANCE_COUNT" -eq 1 ] && [ "$MAIN_WINDOW_COUNT" -eq 1 ] && [ "$RENDERER_READY_COUNT" -eq 1 ]; then
    echo "verify: GATE A2 PASS — one BrowserWindow instance reached renderer shell readiness"
    break
  fi
  [ "$WINDOW_INSTANCE_COUNT" -le 1 ] || fail "A2" "startup constructed $WINDOW_INSTANCE_COUNT BrowserWindow instances"
  [ "$MAIN_WINDOW_COUNT" -le 1 ] || fail "A2" "startup created $MAIN_WINDOW_COUNT normal windows"
  [ "$RENDERER_READY_COUNT" -le 1 ] || fail "A2" "startup reported $RENDERER_READY_COUNT renderer-ready loads"
  [ "$(date +%s)" -ge "$deadline" ] && fail "A2" "normal window and renderer did not become ready within ${TIMEOUT}s"
  sleep 2
done

PORT=$(grep -aoE 'Per-instance sidecar port [0-9]+|API URL from main process: http://[^ ]+|on port [0-9]+' "$LOG" 2>/dev/null \
        | grep -oE '[0-9]{2,5}' | tail -1)
[ -z "$PORT" ] && fail "B" "could not determine the sidecar port the app chose"
echo "verify: app chose sidecar port $PORT"

PUBLIC_H=$(curl -s --max-time 5 "http://127.0.0.1:$PORT/health" 2>/dev/null)
echo "$PUBLIC_H" | grep -q '"status"[: ]*"healthy"' || fail "B" "/health not healthy on :$PORT -> ${PUBLIC_H:-<no response>}"
echo "$PUBLIC_H" | grep -q '"app_version"' && fail "B" "public /health leaked compatibility details -> $PUBLIC_H"
H=$(curl -s --max-time 5 -H "X-DNAForge-Session: $SESSION_TOKEN" "http://127.0.0.1:$PORT/health" 2>/dev/null)
echo "$H" | grep -q '"status"[: ]*"healthy"' || fail "B" "/health not healthy on :$PORT -> ${H:-<no response>}"
echo "$H" | grep -q "\"app_version\"[: ]*\"$EXPECTED_VERSION\"" || fail "B" "app_version mismatch (expected $EXPECTED_VERSION) -> $H"
echo "$H" | grep -q '"mcp_session_fingerprint"' && fail "B" "authenticated /health leaked token-derived material -> $H"
echo "verify: GATE B PASS — authenticated /health accepted this launch token, app_version=$EXPECTED_VERSION"

SEQ="ATGAGCAAAGGCGAAGAACTGTTTACCGGCGTGGTGCCGATTCTGGTGGAACTGGATGGCGATGTGAACGGCCATAAATTTAGC"
C_STARTED_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
C_RAW=$(curl -s --max-time 30 -w '\n%{http_code} %{time_total}' -X POST "http://127.0.0.1:$PORT/annotation" \
      -H "X-DNAForge-Session: $SESSION_TOKEN" \
      -H 'Content-Type: application/json' -d "{\"sequence\":\"$SEQ\",\"linear\":true}" 2>/dev/null)
C_EXIT=$?
C_ENDED_UTC="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
NL=$'\n'
case "$C_RAW" in
  *"$NL"*) C_OUTCOME="${C_RAW##*"$NL"}"; C="${C_RAW%"$NL"*}" ;;
  *) C_OUTCOME=""; C="$C_RAW" ;;
esac
C_HTTP="${C_OUTCOME%% *}"
C_ELAPSED="${C_OUTCOME#* }"
[ -n "$C_OUTCOME" ] || { C_HTTP="none"; C_ELAPSED="none"; }
echo "verify: gate C request curl_exit=$C_EXIT http_status=$C_HTTP elapsed_s=$C_ELAPSED started=$C_STARTED_UTC ended=$C_ENDED_UTC"
echo "$C" | grep -q '"features"' || fail "C" "compute round-trip returned no features (sidecar up but not computing) -> ${C:0:200}"
echo "verify: GATE C PASS — plannotate computed real annotations"

STORM=$(grep -ac 'sentry-ipc' "$LOG" 2>/dev/null || true)
STORM=$(printf '%s' "${STORM:-0}" | tr -dc '0-9'); STORM=${STORM:-0}
[ "$STORM" -gt 0 ] && fail "D" "renderer sentry-ipc error storm ($STORM) — dev-shell secret baked into bundle"
grep -qa 'Maximum update depth exceeded' "$LOG" && fail "D" "renderer infinite render loop"
echo "verify: GATE D PASS — renderer clean (0 sentry-ipc, no render loop)"

GATE_E_JS='let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{
  let j;try{j=JSON.parse(d)}catch{process.exit(2)}                       // 2: not JSON
  const caps=j.capabilities||[];
  if(!caps.length)process.exit(3);                                       // 3: no capabilities
  const ann=caps.find(c=>c.id==="annotation");
  if(!ann)process.exit(5);                                               // 5: annotation cap absent
  const bins=(ann.components||[]).filter(c=>c.id!=="databases");         // bundled binaries (not the downloaded DB)
  if(!bins.length)process.exit(6);                                       // 6: registry shape changed (no binary comps)
  const unready=bins.filter(c=>c.status!=="ready").map(c=>c.id+":"+c.status);
  if(unready.length){console.error("GATE E unready bundled binaries: "+unready.join(", "));process.exit(7)} // 7: a bundled binary missing/errored
  console.error("GATE E ok: "+bins.map(c=>c.id+":"+c.status).join(", "));
  process.exit(0)
})'
TB=""
for _try in 1 2 3; do
  TB=$(curl -s --max-time 15 -H "X-DNAForge-Session: $SESSION_TOKEN" "http://127.0.0.1:$PORT/toolbox/status" 2>/dev/null)
  printf '%s' "$TB" | node -e "$GATE_E_JS" && break
  sleep 3
done
echo "verify: GATE E /toolbox/status -> $TB"
printf '%s' "$TB" | node -e "$GATE_E_JS" \
  || fail "E" "toolbox/status: a bundled bio binary is not ready (annotation capability components, excl. databases) -> ${TB:0:400}"
echo "verify: GATE E PASS — every bundled annotation binary reports ready"

sleep "${PACKAGED_STABILITY_SECONDS:-3}"
kill -0 "$APP_PID" 2>/dev/null || fail "FINAL" "app exited after passing the packaged gates"
FINAL_ORACLE=$(node scripts/release/startup-boot-oracle.mjs "$BOOT_LOG" 0 "$EXPECTED_VERSION" 1 1)
if [ "$(printf '%s' "$FINAL_ORACLE" | node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>process.stdout.write(JSON.parse(b).status))')" != ready ] || \
   grep -qaE '\[main\] Startup error|Attempted to register a second handler' "$LOG" 2>/dev/null; then
  fail "FINAL" "app recorded a boot or crash failure after reaching readiness"
fi
strict_quit_exact_app

echo ""
echo "PASS: packaged app verified end-to-end — sidecar loaded + one ready renderer + handshake + real compute + clean renderer + bundled bio binaries + clean normal quit."
echo "  evidence: $LOG"
exit 0
