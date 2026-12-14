#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

CANDIDATE_VERSION="${1:?usage: verify-update-from-previous-version.sh <candidate-version> <arm64|x64> <previous-version>}"
ARCH="${2:?usage: verify-update-from-previous-version.sh <candidate-version> <arm64|x64> <previous-version>}"
PREVIOUS_VERSION="${3:?usage: verify-update-from-previous-version.sh <candidate-version> <arm64|x64> <previous-version>}"

case "$ARCH" in arm64|x64) ;; *) echo "PRECONDITION FAIL: unsupported architecture: $ARCH" >&2; exit 2 ;; esac
: "${PREVIOUS_DMG_PATH:?PREVIOUS_DMG_PATH is required}"
: "${EXPECTED_CANDIDATE_ASAR_SHA256:?EXPECTED_CANDIDATE_ASAR_SHA256 is required}"
: "${PRIMARY_UPDATE_FEED_BASE:?PRIMARY_UPDATE_FEED_BASE is required}"
: "${FALLBACK_UPDATE_FEED_BASE:?FALLBACK_UPDATE_FEED_BASE is required}"
: "${UPDATE_MIRROR_REPO:?UPDATE_MIRROR_REPO is required}"
CANDIDATE_FALLBACK_UPDATE_FEED_BASE="${CANDIDATE_FALLBACK_UPDATE_FEED_BASE:-$FALLBACK_UPDATE_FEED_BASE}"
: "${CANARY_MODE:?CANARY_MODE must be bootstrap, steady-state, or production}"
case "$CANARY_MODE" in bootstrap|steady-state|production) ;; *) echo "PRECONDITION FAIL: invalid CANARY_MODE=$CANARY_MODE" >&2; exit 2 ;; esac
if [ "$CANARY_MODE" = production ]; then
  ROLLOUT_ID="${ROLLOUT_ID:-}"
else
  : "${ROLLOUT_ID:?ROLLOUT_ID is required for canary acceptance}"
fi
[[ "$EXPECTED_CANDIDATE_ASAR_SHA256" =~ ^[0-9a-f]{64}$ ]] || { echo "PRECONDITION FAIL: candidate ASAR digest is malformed" >&2; exit 2; }
[ "$CANDIDATE_VERSION" != "$PREVIOUS_VERSION" ] || { echo "PRECONDITION FAIL: versions must differ" >&2; exit 2; }
[ "$(uname -s)" = Darwin ] || { echo "PRECONDITION FAIL: macOS is required" >&2; exit 2; }
[ "${GITHUB_ACTIONS:-}" = true ] && \
  [ "${DNAFORGE_ACCEPTANCE_RUNNER_ENVIRONMENT:-}" = github-hosted ] || {
    echo "PRECONDITION FAIL: canonical-profile update acceptance requires an ephemeral GitHub-hosted runner" >&2
    exit 2
  }

RUN_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/dnaforge-public-update.XXXXXX")"
RUN_ROOT="$(cd "$RUN_ROOT" && pwd -P)"
MOUNT_POINT="$RUN_ROOT/mount"
APP_PATH="$RUN_ROOT/Applications/DNAForge.app"
EXECUTABLE="$APP_PATH/Contents/MacOS/DNAForge"
APP_ASAR="$APP_PATH/Contents/Resources/app.asar"
APP_UPDATE_CONFIG="$APP_PATH/Contents/Resources/app-update.yml"
CANONICAL_USER_DATA="$HOME/Library/Application Support/DNAForge"
PROFILE_OWNER_TOKEN="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
PROFILE_OWNER_MARKER="$CANONICAL_USER_DATA/.dnaforge-update-acceptance-owner"
INELIGIBLE_PROFILE="$RUN_ROOT/profile-ineligible"
EVIDENCE_ROOT="${UPDATE_ACCEPTANCE_EVIDENCE_DIR:-/tmp/dnaforge-public-update-${ARCH}}"
HOSTS_MARKER="DNAFORGE_UPDATE_ACCEPTANCE_${GITHUB_RUN_ID:-local}_${ARCH}"
USER_DATA_SENTINEL_VALUE="update-acceptance-${SOURCE_SHA:-local}-${ARCH}"
DATABASE_SENTINEL_KEY="release.acceptance.native-update"
DATABASE_SENTINEL_VALUE="native-update-database-sentinel-$PREVIOUS_VERSION-to-$CANDIDATE_VERSION-$ARCH"
APP_PID=""
APP_PROCESS_SNAPSHOT=""
APP_PROFILE=""
APP_BOOT_LOG=""
APP_BOOT_OFFSET=0
TELEMETRY_SINK_PID=""
MOUNTED=0
PRIMARY_BLOCKED=0
CANDIDATE_CONNECTION_REFUSED_VERIFIED=false
FALLBACK_PAYLOAD_FRESH=false
PROFILE_CLAIMED=0
UPDATER_CACHE_ROOT=""
UPDATER_CACHE_CLAIMED=0
OUTAGE_JSON="$(node scripts/release/update-acceptance-outage.mjs "$PREVIOUS_VERSION" "$PRIMARY_UPDATE_FEED_BASE")"
FALLBACK_FAULT="$(printf '%s' "$OUTAGE_JSON" | node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>process.stdout.write(JSON.parse(b).name))')"
FALLBACK_EXPECTED_ERROR="$(printf '%s' "$OUTAGE_JSON" | node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>process.stdout.write(JSON.parse(b).expectedError))')"
FALLBACK_RESOLVER_RULES="$(printf '%s' "$OUTAGE_JSON" | node -e 'let b="";process.stdin.on("data",c=>b+=c).on("end",()=>process.stdout.write(JSON.parse(b).resolverRules))')"
mkdir -p "$MOUNT_POINT" "$(dirname "$APP_PATH")" "$EVIDENCE_ROOT"
[ ! -e "$CANONICAL_USER_DATA" ] || { echo "PRECONDITION FAIL: packaged profile already exists: $CANONICAL_USER_DATA" >&2; exit 2; }

fail() { echo "FAIL: $*" >&2; exit 1; }
sha256() { shasum -a 256 "$1" | awk '{print $1}'; }
detach_mount() {
  local _attempt
  for _attempt in 1 2 3 4 5 6; do
    if hdiutil detach "$MOUNT_POINT" -quiet; then return 0; fi
    sleep 5
  done
  hdiutil detach "$MOUNT_POINT" -force -quiet
}

claim_update_cache() {
  local cache_name
  cache_name="$(node - "$APP_UPDATE_CONFIG" <<'NODE'
const { readFileSync } = require('node:fs');
const { parseDocument } = require('yaml');
const document = parseDocument(readFileSync(process.argv[2], 'utf8'));
if (document.errors.length) throw document.errors[0];
const name = document.get('updaterCacheDirName');
if (typeof name !== 'string' || !/^[A-Za-z0-9@._-]+$/.test(name) || name === '.' || name === '..') {
  throw new Error('Invalid updater cache name in the installed configuration.');
}
process.stdout.write(name);
NODE
)" || fail "could not read the installed updater cache identity"
  UPDATER_CACHE_ROOT="$HOME/Library/Caches/$cache_name"
  [ ! -e "$UPDATER_CACHE_ROOT" ] && [ ! -L "$UPDATER_CACHE_ROOT" ] || fail "refusing a pre-existing updater cache"
  mkdir -p "$HOME/Library/Caches"
  mkdir "$UPDATER_CACHE_ROOT" || fail "could not atomically claim the updater cache"
  printf '%s' "$PROFILE_OWNER_TOKEN" > "$UPDATER_CACHE_ROOT/.dnaforge-update-acceptance-owner"
  UPDATER_CACHE_CLAIMED=1
}

reset_update_cache() {
  local linked
  [ -d "$UPDATER_CACHE_ROOT" ] && [ ! -L "$UPDATER_CACHE_ROOT" ] || fail "updater cache ownership directory changed"
  [ "$(cat "$UPDATER_CACHE_ROOT/.dnaforge-update-acceptance-owner" 2>/dev/null || true)" = "$PROFILE_OWNER_TOKEN" ] || fail "updater cache owner changed"
  linked="$(find "$UPDATER_CACHE_ROOT" -type l -print -quit)" || fail "could not inspect the owned updater cache"
  [ -z "$linked" ] || fail "updater cache contains a symbolic link"
  [ ! -e "$RUN_ROOT/primary-updater-cache" ] && [ ! -L "$RUN_ROOT/primary-updater-cache" ] || fail "primary updater cache evidence already exists"
  mv "$UPDATER_CACHE_ROOT" "$RUN_ROOT/primary-updater-cache"
  mkdir "$UPDATER_CACHE_ROOT"
  printf '%s' "$PROFILE_OWNER_TOKEN" > "$UPDATER_CACHE_ROOT/.dnaforge-update-acceptance-owner"
}

release_update_cache() {
  [ "$UPDATER_CACHE_CLAIMED" = 1 ] || return 0
  local marker="$UPDATER_CACHE_ROOT/.dnaforge-update-acceptance-owner"
  if [ ! -d "$UPDATER_CACHE_ROOT" ] || [ -L "$UPDATER_CACHE_ROOT" ] || \
    [ ! -f "$marker" ] || [ -L "$marker" ] || \
    [ "$(cat "$marker")" != "$PROFILE_OWNER_TOKEN" ]; then
    echo 'REFUSING CLEANUP: updater cache ownership changed' >&2
    return 1
  fi
  if [ -n "$(pgrep -x DNAForge 2>/dev/null || true)" ]; then
    echo 'REFUSING CLEANUP: a DNAForge main process is still alive' >&2
    return 1
  fi
  if ! mkdir "$RUN_ROOT/released-updater-cache" || \
    ! mv "$UPDATER_CACHE_ROOT" "$RUN_ROOT/released-updater-cache/cache"; then
    echo 'REFUSING CLEANUP: updater cache could not be moved into the owned run root' >&2
    return 1
  fi
  [ ! -e "$UPDATER_CACHE_ROOT" ] && [ ! -L "$UPDATER_CACHE_ROOT" ] || return 1
  UPDATER_CACHE_CLAIMED=0
}

assert_no_dnaforge_main_processes() {
  local live
  live="$(pgrep -x DNAForge 2>/dev/null || true)"
  [ -z "$live" ] || fail "refusing canonical-profile mutation while DNAForge PID(s) ${live//$'\n'/,} are alive"
}

claim_canonical_profile() {
  [ "$PROFILE_CLAIMED" = 0 ] || fail "canonical profile is already claimed"
  assert_no_dnaforge_main_processes
  mkdir "$CANONICAL_USER_DATA" || fail "could not atomically claim canonical profile"
  printf '%s' "$PROFILE_OWNER_TOKEN" > "$PROFILE_OWNER_MARKER"
  chmod 600 "$PROFILE_OWNER_MARKER"
  PROFILE_CLAIMED=1
}

safe_remove_canonical_profile() {
  [ "$PROFILE_CLAIMED" = 1 ] || return 0
  if [ ! -d "$CANONICAL_USER_DATA" ] || [ -L "$CANONICAL_USER_DATA" ] || \
    [ ! -f "$PROFILE_OWNER_MARKER" ] || [ -L "$PROFILE_OWNER_MARKER" ] || \
    [ "$(cat "$PROFILE_OWNER_MARKER" 2>/dev/null || true)" != "$PROFILE_OWNER_TOKEN" ]; then
    echo "WARNING: canonical profile ownership marker changed or disappeared; leaving $CANONICAL_USER_DATA in place for inspection" >&2
    ls -la "$CANONICAL_USER_DATA" > "$EVIDENCE_ROOT/canonical-profile-after-run.txt" 2>&1 || true
    return 1
  fi
  if [ -n "$(pgrep -x DNAForge 2>/dev/null || true)" ]; then
    echo "REFUSING CLEANUP: a DNAForge main process is still alive" >&2
    return 1
  fi
  rm -rf "$CANONICAL_USER_DATA" || return 1
  [ ! -e "$CANONICAL_USER_DATA" ] && [ ! -L "$CANONICAL_USER_DATA" ] || return 1
  PROFILE_CLAIMED=0
}

force_cleanup_exact_app() {
  if [ -n "$APP_PROFILE" ]; then
    node scripts/release/process-exit-oracle.mjs \
      terminate-scoped "$EXECUTABLE" "$APP_PROFILE" "$APP_PATH" 5 "$APP_PROCESS_SNAPSHOT" >/dev/null 2>&1 || true
  fi
  APP_PID=""
  APP_PROFILE=""
}

strict_quit_exact_app() {
  local label=$1 timeout=${2:-60}
  [ -n "$APP_PID" ] || return 0
  kill -0 "$APP_PID" 2>/dev/null || fail "$label app exited before the normal quit proof"
  [ -n "$APP_PROFILE" ] || fail "$label app has no bound profile identity"
  local process_snapshot
  process_snapshot="$(node scripts/release/process-exit-oracle.mjs snapshot-process-tree "$APP_PID")" || \
    fail "$label could not capture the app process tree"
  APP_PROCESS_SNAPSHOT="$process_snapshot"
  local quit_request
  if ! quit_request="$(
    node scripts/release/request-macos-normal-quit.mjs "$APP_PID" "$EXECUTABLE" "$APP_PATH" 2>&1
  )"; then
    printf '%s\n' "$quit_request" >&2
    printf '%s\n' "$quit_request" > "$EVIDENCE_ROOT/${label}-quit-request.txt"
    fail "$label normal app quit request failed"
  fi
  printf '%s\n' "$quit_request" > "$EVIDENCE_ROOT/${label}-quit-request.txt"
  if ! node scripts/release/process-exit-oracle.mjs \
    "$APP_PID" "$timeout" "$EXECUTABLE" "$APP_PROFILE" 3 "$process_snapshot" "$APP_PATH" \
    > "$EVIDENCE_ROOT/${label}-exit-oracle.txt" 2>&1; then
    cat "$EVIDENCE_ROOT/${label}-exit-oracle.txt" >&2
    fail "$label app or one of its bundle-owned sidecars survived normal quit"
  fi
  APP_PID=""
  APP_PROFILE=""
}

unblock_primary_hostname() {
  [ "$PRIMARY_BLOCKED" = 1 ] || return 0
  local replacement
  replacement="$(mktemp "${TMPDIR:-/tmp}/dnaforge-hosts.XXXXXX")"
  awk -v marker="$HOSTS_MARKER" 'index($0, marker) == 0 { print }' /etc/hosts > "$replacement"
  sudo --non-interactive install -m 644 "$replacement" /etc/hosts
  rm -f "$replacement"
  PRIMARY_BLOCKED=0
}

cleanup() {
  local status=$? release_failed=0
  if [ "$PROFILE_CLAIMED" = 1 ] && [ "$(cat "$PROFILE_OWNER_MARKER" 2>/dev/null || true)" = "$PROFILE_OWNER_TOKEN" ] && [ -d "$CANONICAL_USER_DATA/logs" ]; then
    mkdir -p "$EVIDENCE_ROOT/update-status"
    find "$CANONICAL_USER_DATA/logs" -maxdepth 1 -type f -name 'update-status-*.jsonl' -exec cp {} "$EVIDENCE_ROOT/update-status/" \; || true
  fi
  if [ -n "$APP_BOOT_LOG" ] && [ -f "$APP_BOOT_LOG" ]; then
    cp "$APP_BOOT_LOG" "$EVIDENCE_ROOT/final-main-boot.log" || true
  fi
  force_cleanup_exact_app
  if [ -n "$TELEMETRY_SINK_PID" ] && kill -0 "$TELEMETRY_SINK_PID" 2>/dev/null; then
    kill "$TELEMETRY_SINK_PID" 2>/dev/null || true
    wait "$TELEMETRY_SINK_PID" 2>/dev/null || true
  fi
  unblock_primary_hostname || true
  if [ "$MOUNTED" = 1 ] && ! hdiutil detach "$MOUNT_POINT" -quiet; then
    echo "REFUSING CLEANUP: the owned disk image is still mounted at $MOUNT_POINT" >&2
    release_failed=1
  fi
  safe_remove_canonical_profile || release_failed=1
  release_update_cache || release_failed=1
  if [ "$release_failed" = 0 ]; then
    rm -rf "$RUN_ROOT" || release_failed=1
  fi
  if [ "$release_failed" = 1 ] && [ "$status" = 0 ]; then
    status=1
  fi
  exit "$status"
}

trap cleanup EXIT INT TERM
claim_canonical_profile

start_local_telemetry_sink() {
  local sink_log="$EVIDENCE_ROOT/telemetry-sink.log"
  node apps/desktop/scripts/mock-diagnostics-server.mjs \
    --port 0 --journal "$EVIDENCE_ROOT/telemetry-sink.json" > "$sink_log" 2>&1 &
  TELEMETRY_SINK_PID=$!
  local deadline=$(( $(date +%s) + 30 ))
  until grep -Fqa '[mock-diagnostics] listening on http://127.0.0.1:' "$sink_log" 2>/dev/null; do
    kill -0 "$TELEMETRY_SINK_PID" 2>/dev/null || fail "local telemetry sink exited before becoming ready"
    [ "$(date +%s)" -lt "$deadline" ] || fail "local telemetry sink did not become ready"
    sleep 1
  done
  TELEMETRY_SINK_ORIGIN="$(sed -n 's/^\[mock-diagnostics\] listening on //p' "$sink_log" | head -1)"
  [[ "$TELEMETRY_SINK_ORIGIN" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || fail "local telemetry sink returned an invalid origin"
}

wait_for_log() {
  local log=$1 pattern=$2 timeout=$3
  local deadline=$(( $(date +%s) + timeout ))
  until grep -Fqa "$pattern" "$log" 2>/dev/null; do
    [ -z "$APP_PID" ] || kill -0 "$APP_PID" 2>/dev/null || fail "app exited before marker: $pattern"
    [ "$(date +%s)" -lt "$deadline" ] || fail "timed out waiting for marker: $pattern"
    sleep 2
  done
}

wait_for_native_preparation() {
  local label=$1 timeout=${2:-150}
  local deadline=$(( $(date +%s) + timeout ))
  local result alive
  while true; do
    alive=0
    kill -0 "$APP_PID" 2>/dev/null && alive=1
    if [ -f "$APP_BOOT_LOG" ]; then
      cp "$APP_BOOT_LOG" "$EVIDENCE_ROOT/${label}-preparation-main-boot.log"
      result="$(node scripts/release/startup-boot-oracle.mjs update-preparation "$APP_BOOT_LOG" "$APP_BOOT_OFFSET" "$alive")" || \
        fail "$label could not inspect native update preparation"
      printf '%s\n' "$result" > "$EVIDENCE_ROOT/${label}-preparation-oracle.json"
      case "$result" in
        *'"status":"ready"'*) return 0 ;;
        *'"status":"fatal"'*) fail "$label native update preparation failed: $result" ;;
      esac
    fi
    [ "$alive" = 1 ] || fail "$label app exited before native update preparation"
    [ "$(date +%s)" -lt "$deadline" ] || fail "$label native update preparation did not become ready"
    sleep 2
  done
}

seed_profile() {
  local profile=$1 admission=$2
  mkdir -p "$profile"
  node scripts/release/telemetry-suppression-fence.mjs create \
    --user-data-dir "$profile" --reason packaged_update_test --lifetime-seconds 3600 >/dev/null
  if [ "$admission" = eligible ]; then
    printf '%s' "$USER_DATA_SENTINEL_VALUE" > "$profile/update-acceptance-user-data-sentinel"
  fi
  if [ "$CANARY_MODE" = production ]; then
    [ "$admission" = eligible ] || fail "production acceptance has no synthetic ineligible profile"
    [ ! -e "$profile/.updaterId" ] || fail "production profile unexpectedly contains a preseeded updater ID"
    [ ! -e "$profile/install-id" ] || fail "production profile unexpectedly contains a preseeded install ID"
    return
  elif [ "$CANARY_MODE" = bootstrap ]; then
    if [ "$admission" = eligible ]; then
      printf '%s' '00000000-0000-5000-8000-000000000001' > "$profile/.updaterId"
    else
      printf '%s' '00000000-0000-5000-8000-0000ffffffff' > "$profile/.updaterId"
    fi
    printf '%s' "$ROLLOUT_ID" > "$profile/install-id"
  else
    printf '%s' '00000000-0000-5000-8000-0000ffffffff' > "$profile/.updaterId"
    if [ "$admission" = eligible ]; then
      printf '%s' "$ROLLOUT_ID" > "$profile/install-id"
    else
      printf '%s' "not-$ROLLOUT_ID" > "$profile/install-id"
    fi
  fi
  chmod 600 "$profile/.updaterId" "$profile/install-id"
}

assert_user_data_preserved() {
  local profile=$1
  [ "$(cat "$profile/update-acceptance-user-data-sentinel" 2>/dev/null || true)" = "$USER_DATA_SENTINEL_VALUE" ] || \
    fail "native replacement did not preserve the exact user-data sentinel"
  node --no-warnings scripts/release/profile-preservation-sentinel.mjs assert \
    "$profile/dnaforge.db" "$DATABASE_SENTINEL_KEY" "$DATABASE_SENTINEL_VALUE" || \
    fail "native replacement did not preserve the predecessor database sentinel"
}

seed_database_sentinel() {
  local profile=$1
  node --no-warnings scripts/release/profile-preservation-sentinel.mjs seed \
    "$profile/dnaforge.db" "$DATABASE_SENTINEL_KEY" "$DATABASE_SENTINEL_VALUE" || \
    fail "could not commit a sentinel into the predecessor database"
}

launch_with_profile() {
  local profile=$1 log=$2
  local resolver_rules=${3:-}
  local workspace=${4:-}
  local launch_args=()
  if [ "$profile" != "$CANONICAL_USER_DATA" ]; then
    launch_args+=("--user-data-dir=$profile")
  fi
  [ -z "$resolver_rules" ] || launch_args+=("--host-resolver-rules=$resolver_rules")
  [ -z "$workspace" ] || launch_args+=("--workspace=$workspace")
  APP_BOOT_LOG="$profile/logs/main-boot.log"
  APP_BOOT_OFFSET=0
  [ ! -f "$APP_BOOT_LOG" ] || APP_BOOT_OFFSET="$(stat -f%z "$APP_BOOT_LOG")"
  : > "$log"
  env -i \
    HOME="$HOME" USER="${USER:-runner}" LOGNAME="${LOGNAME:-${USER:-runner}}" \
    PATH="/usr/bin:/bin:/usr/sbin:/sbin" TMPDIR="${TMPDIR:-/tmp}" \
    POSTHOG_API_KEY=phc_packaged_update_sink \
    POSTHOG_HOST="$TELEMETRY_SINK_ORIGIN" DIAGNOSTICS_URL="$TELEMETRY_SINK_ORIGIN" \
    "$EXECUTABLE" ${launch_args[@]+"${launch_args[@]}"} > "$log" 2>&1 &
  APP_PID=$!
  APP_PROFILE="$profile"
  APP_PROCESS_SNAPSHOT="$(node scripts/release/process-exit-oracle.mjs snapshot-process-tree "$APP_PID")" || \
    fail "could not capture the launched app process identity"
}

find_exact_app_pid() {
  while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    command="$(ps -ww -p "$pid" -o command= 2>/dev/null || true)"
    command="${command#"${command%%[![:space:]]*}"}"
    if [ "$command" = "$EXECUTABLE" ] || [[ "$command" == "$EXECUTABLE "* ]]; then
      printf '%s' "$pid"
      return 0
    fi
  done < <(pgrep -x DNAForge 2>/dev/null || true)
  return 1
}

restore_previous_public_app() {
  strict_quit_exact_app "candidate before predecessor restore"
  if [ -e "$APP_PATH" ]; then
    case "$APP_PATH" in "$RUN_ROOT"/*) rm -rf "$APP_PATH" ;; *) fail "refusing app restore outside run root" ;; esac
  fi
  hdiutil attach "$PREVIOUS_DMG_PATH" -mountpoint "$MOUNT_POINT" -nobrowse -readonly -quiet
  MOUNTED=1
  [ -d "$MOUNT_POINT/DNAForge.app" ] || fail "previous public DMG contains no DNAForge.app"
  /usr/bin/codesign --verify --deep --strict --verbose=2 "$MOUNT_POINT/DNAForge.app"
  ditto "$MOUNT_POINT/DNAForge.app" "$APP_PATH"
  detach_mount
  MOUNTED=0
  [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP_PATH/Contents/Info.plist")" = "$PREVIOUS_VERSION" ] || fail "previous DMG version mismatch"
}

wait_for_candidate_relaunch() {
  local boot_log=$1 boot_offset=$2 journey=${3:-candidate}
  local deadline=$(( $(date +%s) + ${INSTALL_RELAUNCH_TIMEOUT:-420} ))
  local installed_version="" relaunch_pid="" boot_suffix="" instance_count=0 window_count=0 readiness_count=0
  while [ "$(date +%s)" -lt "$deadline" ]; do
    installed_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP_PATH/Contents/Info.plist" 2>/dev/null || true)"
    relaunch_pid="$(find_exact_app_pid || true)"
    if [ -n "$relaunch_pid" ] && [ "$relaunch_pid" != "$APP_PID" ]; then
      APP_PID="$relaunch_pid"
      APP_PROFILE="$CANONICAL_USER_DATA"
      APP_PROCESS_SNAPSHOT="$(node scripts/release/process-exit-oracle.mjs snapshot-process-tree "$APP_PID")" || \
        fail "$journey could not capture the relaunched app process identity"
    fi
    if [ -f "$boot_log" ]; then
      boot_suffix="$(tail -c "+$((boot_offset + 1))" "$boot_log" 2>/dev/null || true)"
      if grep -Eqa 'failure kind=(boot_failure|crash)( |$)' <<<"$boot_suffix" || \
         grep -Fqa 'Attempted to register a second handler' <<<"$boot_suffix"; then
        printf '%s\n' "$boot_suffix" > "$EVIDENCE_ROOT/${journey}-candidate-relaunch-main-boot.log"
        fail "$journey candidate relaunch recorded a startup failure"
      fi
      instance_count="$(grep -Fca 'main_window_instance_created id=' <<<"$boot_suffix" || true)"
      window_count="$(grep -Fca 'main_window_created' <<<"$boot_suffix" || true)"
      readiness_count="$(grep -Fca 'renderer_shell_ready load=' <<<"$boot_suffix" || true)"
      if [ "$installed_version" = "$CANDIDATE_VERSION" ] && [ -n "$relaunch_pid" ] && \
        grep -Fqa "version=$CANDIDATE_VERSION platform=" <<<"$boot_suffix" && \
        grep -Fqa 'startup_profile kind=release-shared' <<<"$boot_suffix" && \
        [ "$instance_count" = 1 ] && [ "$window_count" = 1 ] && [ "$readiness_count" = 1 ]; then
        APP_PID="$relaunch_pid"
        APP_PROFILE="$CANONICAL_USER_DATA"
        [ "$(sha256 "$APP_ASAR")" = "$EXPECTED_CANDIDATE_ASAR_SHA256" ] || fail "installed candidate app.asar differs from the exact retained artifact"
        /usr/bin/codesign --verify --deep --strict --verbose=2 "$APP_PATH"
        printf '%s\n' "$boot_suffix" > "$EVIDENCE_ROOT/${journey}-candidate-relaunch-main-boot.log"
        sleep "${UPDATE_RELAUNCH_STABILITY_SECONDS:-3}"
        local pid_alive=0 final_oracle
        if kill -0 "$APP_PID" 2>/dev/null; then pid_alive=1; fi
        final_oracle="$(node scripts/release/startup-boot-oracle.mjs \
          "$boot_log" "$boot_offset" "$CANDIDATE_VERSION" 1 "$pid_alive")"
        if [ "$(jq -er .status <<<"$final_oracle")" != ready ]; then
          fail "$journey candidate became unhealthy after renderer readiness"
        fi
        kill -0 "$APP_PID" 2>/dev/null || fail "$journey candidate exited after renderer readiness"
        return 0
      fi
    fi
    sleep 2
  done
  if [ -f "$boot_log" ]; then
    cp "$boot_log" "$EVIDENCE_ROOT/relaunch-main-boot.log"
  fi
  while IFS= read -r pid; do
    ps -ww -p "$pid" -o pid=,command= 2>/dev/null || true
  done < <(pgrep -x DNAForge 2>/dev/null || true) > "$EVIDENCE_ROOT/relaunch-processes.txt"
  fail "candidate did not replace, relaunch, and reach one usable renderer (journey=$journey bundle=$installed_version pid=${relaunch_pid:-none} instances=$instance_count windows=$window_count readiness=$readiness_count)"
}

assert_app_bytes_unchanged() {
  local expected_executable=$1 expected_asar=$2 expected_config=$3 label=$4
  [ "$(sha256 "$EXECUTABLE")" = "$expected_executable" ] || fail "$label changed executable bytes"
  [ "$(sha256 "$APP_ASAR")" = "$expected_asar" ] || fail "$label changed app.asar bytes"
  [ "$(sha256 "$APP_UPDATE_CONFIG")" = "$expected_config" ] || fail "$label changed app-update.yml bytes"
  /usr/bin/codesign --verify --deep --strict --verbose=2 "$APP_PATH"
}

installed_fallback_feed_base() {
  local base status=0
  base="$(node scripts/lib/patch-update-feed-base.mjs sealed-authority "$APP_ASAR" 2 "$PRIMARY_UPDATE_FEED_BASE")" || status=$?
  case "$status" in
    0) printf '%s' "$base" ;;
    3) printf '%s' "$FALLBACK_UPDATE_FEED_BASE" ;;
    *) return 1 ;;
  esac
}

block_primary_hostname() {
  local host
  host="$(node -e 'process.stdout.write(new URL(process.argv[1]).hostname)' "$PRIMARY_UPDATE_FEED_BASE")"
  [ -n "$host" ] || fail "primary authority has no hostname"
  printf '127.0.0.1 %s # %s\n::1 %s # %s\n' "$host" "$HOSTS_MARKER" "$host" "$HOSTS_MARKER" | sudo --non-interactive tee -a /etc/hosts >/dev/null
  PRIMARY_BLOCKED=1
}

start_local_telemetry_sink

node scripts/release/verify-macos-update-feed.mjs --assert-newer "$CANDIDATE_VERSION" "$PREVIOUS_VERSION"
if [ "$CANARY_MODE" = bootstrap ]; then
  node scripts/release/verify-macos-update-feed.mjs \
    --manifest-url "${FALLBACK_UPDATE_FEED_BASE%/}/updates/stable/${ARCH}/latest-mac.yml" \
    --expected-version "$CANDIDATE_VERSION"
else
  for base in "$PRIMARY_UPDATE_FEED_BASE" "$FALLBACK_UPDATE_FEED_BASE"; do
    artifact_args=(--expected-version "$CANDIDATE_VERSION")
    if [ "${base%/}" = "${PRIMARY_UPDATE_FEED_BASE%/}" ]; then
      artifact_args+=(--allowed-absolute-artifact-base-url "https://github.com/${UPDATE_MIRROR_REPO}/releases/download/v${CANDIDATE_VERSION}/")
    elif [ "${base%/}" = "${FALLBACK_UPDATE_FEED_BASE%/}" ] && [[ "${base%/}" = */humic ]]; then
      artifact_args+=(--allowed-absolute-artifact-base-url "${base%/humic}/desktop/${CANDIDATE_VERSION}/")
    fi
    node scripts/release/verify-macos-update-feed.mjs \
      --manifest-url "${base%/}/updates/stable/${ARCH}/latest-mac.yml" \
      ${artifact_args[@]+"${artifact_args[@]}"}
  done
fi

restore_previous_public_app
PREVIOUS_FALLBACK_UPDATE_FEED_BASE="$(installed_fallback_feed_base)" || \
  fail "could not read the previous app's compiled fallback update authority"
echo "Previous app fallback authority: $PREVIOUS_FALLBACK_UPDATE_FEED_BASE"
echo "Candidate fallback authority: $CANDIDATE_FALLBACK_UPDATE_FEED_BASE"
claim_update_cache

PREVIOUS_EXECUTABLE_SHA256="$(sha256 "$EXECUTABLE")"
PREVIOUS_ASAR_SHA256="$(sha256 "$APP_ASAR")"
PREVIOUS_UPDATE_CONFIG_SHA256="$(sha256 "$APP_UPDATE_CONFIG")"
if [ "$CANARY_MODE" != production ]; then
  INELIGIBLE_LOG="$EVIDENCE_ROOT/ineligible.log"
  seed_profile "$INELIGIBLE_PROFILE" ineligible
  launch_with_profile "$INELIGIBLE_PROFILE" "$INELIGIBLE_LOG"
  if [ "$CANARY_MODE" = bootstrap ]; then
    wait_for_log "$INELIGIBLE_LOG" "[AutoUpdater] Feed (generic): ${FALLBACK_UPDATE_FEED_BASE%/}/updates/stable/${ARCH}" 150
    wait_for_log "$INELIGIBLE_LOG" 'Staging percentage: 0.01' 150
  else
    wait_for_log "$INELIGIBLE_LOG" "[AutoUpdater] Feed 1/2: ${PRIMARY_UPDATE_FEED_BASE%/}/updates/stable/${ARCH}" 150
    wait_for_log "$INELIGIBLE_LOG" 'Exact CI rollout profile rejected: profile-mismatch.' 150
  fi
  wait_for_log "$INELIGIBLE_LOG" "Update for version $PREVIOUS_VERSION is not available" 150
  strict_quit_exact_app "ineligible predecessor"
  assert_app_bytes_unchanged "$PREVIOUS_EXECUTABLE_SHA256" "$PREVIOUS_ASAR_SHA256" "$PREVIOUS_UPDATE_CONFIG_SHA256" 'ineligible public check'
fi

ELIGIBLE_LOG="$EVIDENCE_ROOT/eligible-update.log"
seed_profile "$CANONICAL_USER_DATA" eligible
launch_with_profile "$CANONICAL_USER_DATA" "$ELIGIBLE_LOG"
if [ "$CANARY_MODE" = production ]; then
  wait_for_log "$ELIGIBLE_LOG" "[AutoUpdater] Feed 1/2: ${PRIMARY_UPDATE_FEED_BASE%/}/updates/stable/${ARCH}" 150
elif [ "$CANARY_MODE" = bootstrap ]; then
  wait_for_log "$ELIGIBLE_LOG" "[AutoUpdater] Feed (generic): ${FALLBACK_UPDATE_FEED_BASE%/}/updates/stable/${ARCH}" 150
  wait_for_log "$ELIGIBLE_LOG" 'Staging percentage: 0.01' 150
else
  wait_for_log "$ELIGIBLE_LOG" "[AutoUpdater] Feed 1/2: ${PRIMARY_UPDATE_FEED_BASE%/}/updates/stable/${ARCH}" 150
  wait_for_log "$ELIGIBLE_LOG" 'Exact CI rollout profile admitted.' 150
fi
wait_for_log "$ELIGIBLE_LOG" "[AutoUpdater] Update available: $CANDIDATE_VERSION" 150
wait_for_log "$ELIGIBLE_LOG" "[AutoUpdater] Update downloaded: $CANDIDATE_VERSION" "${UPDATE_DOWNLOAD_TIMEOUT:-1200}"
wait_for_native_preparation primary 150 "$ELIGIBLE_LOG"
seed_database_sentinel "$CANONICAL_USER_DATA"
assert_app_bytes_unchanged "$PREVIOUS_EXECUTABLE_SHA256" "$PREVIOUS_ASAR_SHA256" "$PREVIOUS_UPDATE_CONFIG_SHA256" 'eligible pre-install download'
BOOT_LOG="$CANONICAL_USER_DATA/logs/main-boot.log"
BOOT_OFFSET=0
[ ! -f "$BOOT_LOG" ] || BOOT_OFFSET="$(stat -f%z "$BOOT_LOG")"
PROCESS_SNAPSHOT="$(node scripts/release/process-exit-oracle.mjs snapshot-process-tree "$APP_PID")" || \
  fail "could not capture the previous app process tree before installation"
node scripts/release/request-macos-normal-quit.mjs "$APP_PID" "$EXECUTABLE" "$APP_PATH" \
  > "$EVIDENCE_ROOT/primary-install-quit-request.txt" 2>&1 || \
  fail "normal app quit request failed"
if ! node scripts/release/process-exit-oracle.mjs "$APP_PID" 180 - - 3 "$PROCESS_SNAPSHOT" \
  > "$EVIDENCE_ROOT/primary-install-exit-oracle.txt" 2>&1; then
  cat "$EVIDENCE_ROOT/primary-install-exit-oracle.txt" >&2
  fail "previous app or one of its sidecars did not exit for installation"
fi
APP_PID=""
APP_PROFILE=""

wait_for_candidate_relaunch "$BOOT_LOG" "$BOOT_OFFSET" primary
assert_user_data_preserved "$CANONICAL_USER_DATA"
CANDIDATE_ASAR_SHA256="$(sha256 "$APP_ASAR")"

if [ "$CANARY_MODE" != bootstrap ]; then
  restore_previous_public_app
  reset_update_cache
  assert_app_bytes_unchanged "$PREVIOUS_EXECUTABLE_SHA256" "$PREVIOUS_ASAR_SHA256" "$PREVIOUS_UPDATE_CONFIG_SHA256" 'restored previous app before fallback'
  safe_remove_canonical_profile || fail "could not safely reset the claimed canonical profile"
  claim_canonical_profile
  seed_profile "$CANONICAL_USER_DATA" eligible
  block_primary_hostname
  FALLBACK_LOG="$EVIDENCE_ROOT/fallback-update.log"
  echo "Declared predecessor fallback outage: $FALLBACK_FAULT ($FALLBACK_EXPECTED_ERROR)"
  launch_with_profile "$CANONICAL_USER_DATA" "$FALLBACK_LOG" "$FALLBACK_RESOLVER_RULES"
  wait_for_log "$FALLBACK_LOG" '[AutoUpdater] Feed 1/2:' 150
  wait_for_log "$FALLBACK_LOG" "$FALLBACK_EXPECTED_ERROR" 150
  wait_for_log "$FALLBACK_LOG" '[AutoUpdater] Authority 1 failed; trying 2/2' 150
  wait_for_log "$FALLBACK_LOG" "[AutoUpdater] Feed 2/2: ${PREVIOUS_FALLBACK_UPDATE_FEED_BASE%/}/updates/stable/${ARCH}" 150
  if [ "$CANARY_MODE" = steady-state ]; then
    wait_for_log "$FALLBACK_LOG" 'Exact CI rollout profile admitted.' 150
  fi
  wait_for_log "$FALLBACK_LOG" "[AutoUpdater] Update downloaded: $CANDIDATE_VERSION" "${UPDATE_DOWNLOAD_TIMEOUT:-1200}"
  wait_for_native_preparation fallback 150 "$FALLBACK_LOG"
  ! grep -Fq 'Update has already been downloaded' "$FALLBACK_LOG" || fail 'fallback reused a cached payload'
  grep -Fq "New version $CANDIDATE_VERSION has been downloaded to " "$FALLBACK_LOG" || fail 'fallback did not establish a fresh payload download'
  FALLBACK_PAYLOAD_FRESH=true
  seed_database_sentinel "$CANONICAL_USER_DATA"
  assert_app_bytes_unchanged "$PREVIOUS_EXECUTABLE_SHA256" "$PREVIOUS_ASAR_SHA256" "$PREVIOUS_UPDATE_CONFIG_SHA256" 'fallback pre-install download'
  BOOT_LOG="$CANONICAL_USER_DATA/logs/main-boot.log"
  BOOT_OFFSET=0
  [ ! -f "$BOOT_LOG" ] || BOOT_OFFSET="$(stat -f%z "$BOOT_LOG")"
  PROCESS_SNAPSHOT="$(node scripts/release/process-exit-oracle.mjs snapshot-process-tree "$APP_PID")" || \
    fail "could not capture the fallback app process tree before installation"
  node scripts/release/request-macos-normal-quit.mjs "$APP_PID" "$EXECUTABLE" "$APP_PATH" \
    > "$EVIDENCE_ROOT/fallback-install-quit-request.txt" 2>&1 || \
    fail "fallback normal app quit request failed"
  if ! node scripts/release/process-exit-oracle.mjs "$APP_PID" 180 - - 3 "$PROCESS_SNAPSHOT" \
    > "$EVIDENCE_ROOT/fallback-install-exit-oracle.txt" 2>&1; then
    cat "$EVIDENCE_ROOT/fallback-install-exit-oracle.txt" >&2
    fail "fallback previous app or one of its sidecars did not exit for installation"
  fi
  APP_PID=""
  APP_PROFILE=""
  wait_for_candidate_relaunch "$BOOT_LOG" "$BOOT_OFFSET" fallback
  assert_user_data_preserved "$CANONICAL_USER_DATA"
  strict_quit_exact_app "fallback candidate"
  CANDIDATE_FALLBACK_LOG="$EVIDENCE_ROOT/candidate-connection-refused.log"
  launch_with_profile "$CANONICAL_USER_DATA" "$CANDIDATE_FALLBACK_LOG"
  wait_for_log "$CANDIDATE_FALLBACK_LOG" 'net::ERR_CONNECTION_REFUSED' 150
  wait_for_log "$CANDIDATE_FALLBACK_LOG" '[AutoUpdater] Authority 1 failed; trying 2/2' 150
  wait_for_log "$CANDIDATE_FALLBACK_LOG" "[AutoUpdater] Feed 2/2: ${CANDIDATE_FALLBACK_UPDATE_FEED_BASE%/}/updates/stable/${ARCH}" 150
  wait_for_log "$CANDIDATE_FALLBACK_LOG" "Update for version $CANDIDATE_VERSION is not available (latest version: $CANDIDATE_VERSION," 150
  ! grep -Fq '[AutoUpdater] Check failed:' "$CANDIDATE_FALLBACK_LOG" || fail 'candidate fallback ended in a terminal check error'
  assert_user_data_preserved "$CANONICAL_USER_DATA"
  CANDIDATE_CONNECTION_REFUSED_VERIFIED=true
  unblock_primary_hostname
  CANDIDATE_ASAR_SHA256="$(sha256 "$APP_ASAR")"
fi

strict_quit_exact_app "final candidate"

printf 'source_run_id=%s\nsource_attempt_id=%s\nsource_sha=%s\ntag=v%s\nprevious_version=%s\ncandidate_version=%s\nplatform=darwin\narch=%s\nacceptance_mode=%s\nprofile_mode=release-shared\nuser_data_preserved=true\ncandidate_app_asar_sha256=%s\n' \
  "${SOURCE_RUN_ID:-unknown}" "${SOURCE_ATTEMPT_ID:-unknown}" "${SOURCE_SHA:-unknown}" "$CANDIDATE_VERSION" "$PREVIOUS_VERSION" "$CANDIDATE_VERSION" "$ARCH" "$CANARY_MODE" "$CANDIDATE_ASAR_SHA256" \
  > "$EVIDENCE_ROOT/acceptance-identity.txt"
printf 'fallback_fault=%s\ncandidate_connection_refused_verified=%s\n' "$FALLBACK_FAULT" "$CANDIDATE_CONNECTION_REFUSED_VERIFIED" >> "$EVIDENCE_ROOT/acceptance-identity.txt"
printf 'fallback_payload_fresh=%s\n' "$FALLBACK_PAYLOAD_FRESH" >> "$EVIDENCE_ROOT/acceptance-identity.txt"
printf 'database_preserved=true\nrenderer_ready=true\n' >> "$EVIDENCE_ROOT/acceptance-identity.txt"
if [ "$CANARY_MODE" = production ]; then
  echo "PASS: ordinary untouched public v${PREVIOUS_VERSION} profile updated to v${CANDIDATE_VERSION} through final production primary and fallback feeds ($ARCH)"
elif [ "$CANARY_MODE" = bootstrap ]; then
  echo "PASS: untouched public v${PREVIOUS_VERSION} updated to v${CANDIDATE_VERSION} through the bootstrap R2 feed ($ARCH)"
else
  echo "PASS: untouched public v${PREVIOUS_VERSION} updated to v${CANDIDATE_VERSION}; primary and Feed 2/2 fallback passed ($ARCH)"
fi
