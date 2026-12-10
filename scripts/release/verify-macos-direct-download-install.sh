#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

CANDIDATE_DMG_PATH="${1:?usage: verify-macos-direct-download-install.sh <candidate.dmg> <candidate-version> <previous.dmg> <previous-version>}"
EXPECTED_VERSION="${2:?usage: verify-macos-direct-download-install.sh <candidate.dmg> <candidate-version> <previous.dmg> <previous-version>}"
PREVIOUS_DMG_PATH="${3:?usage: verify-macos-direct-download-install.sh <candidate.dmg> <candidate-version> <previous.dmg> <previous-version>}"
PREVIOUS_VERSION="${4:?usage: verify-macos-direct-download-install.sh <candidate.dmg> <candidate-version> <previous.dmg> <previous-version>}"
[ "$(uname -s)" = Darwin ] || { echo 'PRECONDITION FAIL: macOS is required' >&2; exit 2; }
[[ "$EXPECTED_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] || { echo 'PRECONDITION FAIL: version must be X.Y.Z or X.Y.Z-rc.N' >&2; exit 2; }
[[ "$PREVIOUS_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo 'PRECONDITION FAIL: previous version must be X.Y.Z' >&2; exit 2; }
[ "$EXPECTED_VERSION" != "$PREVIOUS_VERSION" ] || { echo 'PRECONDITION FAIL: candidate and previous versions must differ' >&2; exit 2; }
[ "${GITHUB_ACTIONS:-}" = true ] && \
  [ "${DNAFORGE_ACCEPTANCE_RUNNER_ENVIRONMENT:-}" = github-hosted ] || {
    echo 'PRECONDITION FAIL: canonical-profile direct-install acceptance requires an ephemeral GitHub-hosted runner' >&2
    exit 2
  }
: "${DIRECT_INSTALL_SOURCE_SHA:?DIRECT_INSTALL_SOURCE_SHA is required}"
: "${DIRECT_INSTALL_ARCH:?DIRECT_INSTALL_ARCH is required}"
[[ "$DIRECT_INSTALL_SOURCE_SHA" =~ ^[0-9a-f]{40}$ ]] || { echo 'PRECONDITION FAIL: source SHA is malformed' >&2; exit 2; }
case "$DIRECT_INSTALL_ARCH" in arm64|x64) ;; *) echo 'PRECONDITION FAIL: arch must be arm64 or x64' >&2; exit 2 ;; esac
[ -f "$CANDIDATE_DMG_PATH" ] || { echo "PRECONDITION FAIL: candidate DMG is missing: $CANDIDATE_DMG_PATH" >&2; exit 2; }
[ -f "$PREVIOUS_DMG_PATH" ] || { echo "PRECONDITION FAIL: previous DMG is missing: $PREVIOUS_DMG_PATH" >&2; exit 2; }
CANDIDATE_DMG_PATH="$(cd "$(dirname "$CANDIDATE_DMG_PATH")" && pwd -P)/$(basename "$CANDIDATE_DMG_PATH")"
PREVIOUS_DMG_PATH="$(cd "$(dirname "$PREVIOUS_DMG_PATH")" && pwd -P)/$(basename "$PREVIOUS_DMG_PATH")"
CANDIDATE_DMG_QUARANTINE="$(xattr -p com.apple.quarantine "$CANDIDATE_DMG_PATH" 2>/dev/null || true)"
[ -n "$CANDIDATE_DMG_QUARANTINE" ] || {
  echo 'PRECONDITION FAIL: candidate DMG has no browser-style quarantine metadata' >&2
  exit 2
}
/usr/sbin/spctl --assess --type open --context context:primary-signature --verbose=4 \
  "$CANDIDATE_DMG_PATH"

RUN_PARENT="${TMPDIR:-/tmp}"
RUN_PARENT="$(cd "$RUN_PARENT" && pwd -P)"
RUN_ROOT="$(mktemp -d "$RUN_PARENT/dnaforge-direct-install.XXXXXX")"
RUN_ROOT="$(cd "$RUN_ROOT" && pwd -P)"
MOUNT_POINT="$RUN_ROOT/mount"
APP_PATH="$RUN_ROOT/Applications/DNAForge.app"
EXECUTABLE="$APP_PATH/Contents/MacOS/DNAForge"
CANONICAL_USER_DATA="$HOME/Library/Application Support/DNAForge"
PROFILE_OWNER_TOKEN="$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"
PROFILE_OWNER_MARKER="$CANONICAL_USER_DATA/.dnaforge-direct-install-acceptance-owner"
PROFILE="$CANONICAL_USER_DATA"
WORKSPACE="$RUN_ROOT/workspace"
BOOT_LOG="$PROFILE/logs/main-boot.log"
EVIDENCE_ROOT="${DIRECT_INSTALL_EVIDENCE_DIR:-/tmp/dnaforge-direct-install-evidence-$$}"
SENTINEL_VALUE="direct-upgrade-profile-sentinel-$EXPECTED_VERSION"
DATABASE_SENTINEL_KEY="release.acceptance.direct-upgrade"
DATABASE_SENTINEL_VALUE="direct-upgrade-database-sentinel-$PREVIOUS_VERSION-to-$EXPECTED_VERSION"
APP_PID=""
APP_PROCESS_SNAPSHOT=""
MOUNTED=0
PROFILE_CLAIMED=0
INSTALLED_APP_QUARANTINE=""
OPEN_PID=""
CANDIDATE_DMG_SHA256="$(shasum -a 256 "$CANDIDATE_DMG_PATH" | awk '{print $1}')"
PREVIOUS_DMG_SHA256="$(shasum -a 256 "$PREVIOUS_DMG_PATH" | awk '{print $1}')"
mkdir -p "$MOUNT_POINT" "$(dirname "$APP_PATH")" "$WORKSPACE" "$EVIDENCE_ROOT" \
  "$(dirname "$CANONICAL_USER_DATA")"

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

assert_no_dnaforge_main_processes() {
  local live
  live="$(pgrep -x DNAForge 2>/dev/null || true)"
  [ -z "$live" ] || fail "refusing canonical-profile mutation while DNAForge PID(s) ${live//$'\n'/,} are alive"
}

claim_canonical_profile() {
  [ "$PROFILE_CLAIMED" = 0 ] || fail 'canonical profile is already claimed'
  assert_no_dnaforge_main_processes
  [ ! -e "$CANONICAL_USER_DATA" ] || fail "packaged profile already exists: $CANONICAL_USER_DATA"
  mkdir "$CANONICAL_USER_DATA" || fail 'could not atomically claim canonical profile'
  printf '%s' "$PROFILE_OWNER_TOKEN" > "$PROFILE_OWNER_MARKER"
  chmod 600 "$PROFILE_OWNER_MARKER"
  PROFILE_CLAIMED=1
}

safe_remove_canonical_profile() {
  [ "$PROFILE_CLAIMED" = 1 ] || return 0
  if [ "$(cat "$PROFILE_OWNER_MARKER" 2>/dev/null || true)" != "$PROFILE_OWNER_TOKEN" ]; then
    echo 'REFUSING CLEANUP: canonical profile ownership marker changed or disappeared' >&2
    return 1
  fi
  if [ -n "$(pgrep -x DNAForge 2>/dev/null || true)" ]; then
    echo 'REFUSING CLEANUP: a DNAForge main process is still alive' >&2
    return 1
  fi
  rm -rf "$CANONICAL_USER_DATA"
  PROFILE_CLAIMED=0
}

find_exact_app_pid() {
  while IFS= read -r pid; do
    [ -n "$pid" ] || continue
    local command
    command="$(ps -ww -p "$pid" -o command= 2>/dev/null || true)"
    command="${command#"${command%%[![:space:]]*}"}"
    if [ "$command" = "$EXECUTABLE" ] || [[ "$command" == "$EXECUTABLE "* ]]; then
      printf '%s' "$pid"
      return 0
    fi
  done < <(pgrep -x DNAForge 2>/dev/null || true)
  return 1
}

cleanup_exact_app() {
  node scripts/release/process-exit-oracle.mjs \
    terminate-scoped "$EXECUTABLE" "$PROFILE" "$APP_PATH" 5 "$APP_PROCESS_SNAPSHOT" >/dev/null 2>&1 || return 1
  APP_PID=""
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  local processes_clean=1
  if [ -n "$OPEN_PID" ]; then kill "$OPEN_PID" 2>/dev/null || true; fi
  cleanup_exact_app || processes_clean=0
  if [ "$MOUNTED" = 1 ]; then
    hdiutil detach "$MOUNT_POINT" -quiet >/dev/null 2>&1 || true
  fi
  if [ "$processes_clean" = 1 ]; then
    if ! safe_remove_canonical_profile; then
      [ "$status" -ne 0 ] || status=1
    fi
  else
    echo 'REFUSING CLEANUP: bundle-scoped processes survived termination' >&2
    [ "$status" -ne 0 ] || status=1
  fi
  if [ "$processes_clean" = 1 ]; then
    case "$RUN_ROOT" in "$RUN_PARENT"/dnaforge-direct-install.*) rm -rf "$RUN_ROOT" ;; esac
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM
claim_canonical_profile

strict_quit_exact_app() {
  local label=$1
  if [ -z "$APP_PID" ] || ! kill -0 "$APP_PID" 2>/dev/null; then
    fail "$label has no live app to quit normally"
  fi
  local process_snapshot
  process_snapshot="$(node scripts/release/process-exit-oracle.mjs snapshot-process-tree "$APP_PID")" || \
    fail "$label could not capture the app process tree"
  APP_PROCESS_SNAPSHOT="$process_snapshot"
  if ! node scripts/release/request-macos-normal-quit.mjs "$APP_PID" "$EXECUTABLE" "$APP_PATH" \
    > "$EVIDENCE_ROOT/${label}-quit-request.txt" 2>&1; then
    cat "$EVIDENCE_ROOT/${label}-quit-request.txt" >&2
    ps -ww -p "$APP_PID" -o pid=,ppid=,stat=,etime=,command= \
      > "$EVIDENCE_ROOT/${label}-quit-process.txt" 2>&1 || true
    [ ! -f "$BOOT_LOG" ] || cp "$BOOT_LOG" "$EVIDENCE_ROOT/${label}-quit-main-boot.log"
    fail "$label normal app quit request failed"
  fi
  if node scripts/release/process-exit-oracle.mjs \
    "$APP_PID" 60 "$EXECUTABLE" "$PROFILE" 3 "$process_snapshot" "$APP_PATH" \
    > "$EVIDENCE_ROOT/${label}-exit-oracle.txt" 2>&1; then
    APP_PID=""
    return 0
  fi
  cat "$EVIDENCE_ROOT/${label}-exit-oracle.txt" >&2
  ps -ww -p "$APP_PID" -o pid=,ppid=,stat=,etime=,command= \
    > "$EVIDENCE_ROOT/${label}-quit-process.txt" 2>&1 || true
  [ ! -f "$BOOT_LOG" ] || cp "$BOOT_LOG" "$EVIDENCE_ROOT/${label}-quit-main-boot.log"
  fail "$label app did not exit after a successful normal quit request"
}

prepare_profile() {
  local preserve=$1
  [ "$PROFILE_CLAIMED" = 1 ] || fail 'canonical profile is not claimed'
  node scripts/release/telemetry-suppression-fence.mjs create \
    --user-data-dir "$PROFILE" \
    --reason packaged_validation_test \
    --lifetime-seconds 3600 >/dev/null
  if [ "$preserve" = preserve ]; then
    printf '%s' "$SENTINEL_VALUE" > "$PROFILE/direct-install-profile-sentinel"
  fi
}

grant_first_launch_consent() {
  xattr -dr com.apple.quarantine "$APP_PATH"
  local remaining
  remaining="$(xattr -p com.apple.quarantine "$APP_PATH" 2>/dev/null || true)"
  [ -z "$remaining" ] || fail 'could not clear the quarantine mark from the copied app bundle'
  remaining="$(xattr -p com.apple.quarantine "$EXECUTABLE" 2>/dev/null || true)"
  [ -z "$remaining" ] || fail 'could not clear the quarantine mark from the main executable'
}

install_from_dmg() {
  local dmg_path=$1 expected_version=$2
  local live_pid
  live_pid="$(find_exact_app_pid || true)"
  [ -z "$live_pid" ] || fail "refusing to replace the isolated app while PID $live_pid is alive"
  rm -rf "$MOUNT_POINT"
  mkdir -p "$MOUNT_POINT"
  hdiutil attach "$dmg_path" -mountpoint "$MOUNT_POINT" -nobrowse -readonly -quiet
  MOUNTED=1
  [ -d "$MOUNT_POINT/DNAForge.app" ] || fail 'downloaded DMG contains no DNAForge.app'
  /usr/bin/codesign --verify --deep --strict --verbose=2 "$MOUNT_POINT/DNAForge.app"
  if [ "$dmg_path" = "$CANDIDATE_DMG_PATH" ]; then
    /usr/sbin/spctl --assess --type execute --verbose=4 "$MOUNT_POINT/DNAForge.app" || \
      fail 'Gatekeeper rejected the quarantined downloaded application'
  fi
  if [ -e "$APP_PATH" ]; then
    case "$APP_PATH" in "$RUN_ROOT"/*) rm -rf "$APP_PATH" ;; *) fail 'refusing to replace an app outside the isolated run root' ;; esac
  fi
  ditto "$MOUNT_POINT/DNAForge.app" "$APP_PATH"
  hdiutil detach "$MOUNT_POINT" -quiet
  MOUNTED=0
  local installed_version
  installed_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP_PATH/Contents/Info.plist" 2>/dev/null || true)"
  [ "$installed_version" = "$expected_version" ] || fail "installed app version is $installed_version, expected $expected_version"
  /usr/bin/codesign --verify --deep --strict --verbose=2 "$APP_PATH"
  if [ "$dmg_path" = "$CANDIDATE_DMG_PATH" ]; then
    INSTALLED_APP_QUARANTINE="$(xattr -p com.apple.quarantine "$APP_PATH" 2>/dev/null || true)"
    [ -n "$INSTALLED_APP_QUARANTINE" ] || \
      fail 'copied candidate app lost quarantine metadata before LaunchServices'
    printf '%s\n' "$INSTALLED_APP_QUARANTINE" \
      > "$EVIDENCE_ROOT/installed-app-quarantine.txt"
    grant_first_launch_consent
  fi
}

launch_and_verify() {
  local offset=$1 label=$2 expected_version=$3 require_instance_marker=$4 launch_mode=$5
  local require_release_shared_marker=$6
  OPEN_PID=""
  if [ "$launch_mode" = launchservices ]; then
    open -na "$APP_PATH" --args "--workspace=$WORKSPACE" &
    OPEN_PID=$!
  elif [ "$launch_mode" = direct-predecessor-fixture ]; then
    "$EXECUTABLE" "--workspace=$WORKSPACE" >/dev/null 2>&1 &
  else
    fail "$label received unsupported launch mode $launch_mode"
  fi
  local deadline=$(( $(date +%s) + ${DIRECT_INSTALL_STARTUP_TIMEOUT:-300} ))
  local suffix='' pid='' pid_alive=0 oracle='' oracle_status='' open_status=0
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if [ -n "$OPEN_PID" ] && ! kill -0 "$OPEN_PID" 2>/dev/null; then
      wait "$OPEN_PID" || open_status=$?
      OPEN_PID=""
      [ "$open_status" = 0 ] || fail "$label LaunchServices launch request exited with status $open_status"
    fi
    pid="$(find_exact_app_pid || true)"
    if [ -n "$pid" ] && [ "$pid" != "$APP_PID" ]; then
      APP_PID="$pid"
      APP_PROCESS_SNAPSHOT="$(node scripts/release/process-exit-oracle.mjs snapshot-process-tree "$APP_PID")" || \
        fail "$label could not capture the launched app process identity"
    fi
    if [ -f "$BOOT_LOG" ]; then
      pid_alive=0
      if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
        pid_alive=1
      fi
      oracle="$(node scripts/release/startup-boot-oracle.mjs \
        "$BOOT_LOG" "$offset" "$expected_version" "$require_instance_marker" "$pid_alive")"
      oracle_status="$(jq -er .status <<<"$oracle")"
      if [ "$oracle_status" = fatal ]; then
        suffix="$(tail -c "+$((offset + 1))" "$BOOT_LOG" 2>/dev/null || true)"
        printf '%s\n' "$suffix" > "$EVIDENCE_ROOT/${label}-main-boot.log"
        fail "$label recorded a startup failure"
      fi
      if [ "$oracle_status" = ready ]; then
        APP_PID="$pid"
        sleep "${DIRECT_INSTALL_STABILITY_SECONDS:-3}"
        pid_alive=0
        if kill -0 "$APP_PID" 2>/dev/null; then pid_alive=1; fi
        oracle="$(node scripts/release/startup-boot-oracle.mjs \
          "$BOOT_LOG" "$offset" "$expected_version" "$require_instance_marker" "$pid_alive")"
        [ "$(jq -er .status <<<"$oracle")" = ready ] || fail "$label became unhealthy after renderer readiness"
        suffix="$(tail -c "+$((offset + 1))" "$BOOT_LOG" 2>/dev/null || true)"
        if [ "$require_release_shared_marker" = 1 ] && \
           ! grep -Fqa 'startup_profile kind=release-shared' <<<"$suffix"; then
          fail "$label did not use the release-shared startup profile"
        fi
        printf '%s\n' "$suffix" > "$EVIDENCE_ROOT/${label}-main-boot.log"
        kill -0 "$APP_PID" 2>/dev/null || fail "$label app exited after renderer readiness"
        return 0
      fi
    fi
    [ -z "$pid" ] || kill -0 "$pid" 2>/dev/null || fail "$label app exited during startup"
    sleep 2
  done
  [ ! -f "$BOOT_LOG" ] || tail -c "+$((offset + 1))" "$BOOT_LOG" > "$EVIDENCE_ROOT/${label}-main-boot.log"
  if [ -n "$OPEN_PID" ] && kill -0 "$OPEN_PID" 2>/dev/null; then
    kill "$OPEN_PID" 2>/dev/null || true
    OPEN_PID=""
    fail "$label LaunchServices launch request did not return within the startup budget; an interactive launch prompt is the usual cause"
  fi
  if [ "$require_instance_marker" = 1 ]; then
    fail "$label did not reach exactly one BrowserWindow instance, normal window marker, and renderer readiness marker"
  fi
  fail "$label predecessor did not reach exactly one normal window marker and renderer readiness marker"
}

prepare_profile clean
install_from_dmg "$CANDIDATE_DMG_PATH" "$EXPECTED_VERSION"
FRESH_OFFSET=0
[ ! -f "$BOOT_LOG" ] || FRESH_OFFSET="$(stat -f%z "$BOOT_LOG")"
launch_and_verify "$FRESH_OFFSET" fresh-install "$EXPECTED_VERSION" 1 launchservices 1
strict_quit_exact_app fresh-install
[ -s "$PROFILE/dnaforge.db" ] || fail 'fresh candidate launch did not create its SQLite profile'

FRESH_RELAUNCH_OFFSET="$(stat -f%z "$BOOT_LOG")"
launch_and_verify "$FRESH_RELAUNCH_OFFSET" fresh-relaunch "$EXPECTED_VERSION" 1 launchservices 1
strict_quit_exact_app fresh-relaunch

safe_remove_canonical_profile || fail 'could not safely reset the claimed canonical profile'
claim_canonical_profile
prepare_profile preserve
install_from_dmg "$PREVIOUS_DMG_PATH" "$PREVIOUS_VERSION"
PREVIOUS_OFFSET=0
[ ! -f "$BOOT_LOG" ] || PREVIOUS_OFFSET="$(stat -f%z "$BOOT_LOG")"
launch_and_verify "$PREVIOUS_OFFSET" previous-profile-seed "$PREVIOUS_VERSION" 0 direct-predecessor-fixture 0
strict_quit_exact_app previous-profile-seed
[ "$(cat "$PROFILE/direct-install-profile-sentinel")" = "$SENTINEL_VALUE" ] || fail 'previous install lost the upgrade profile sentinel'
[ -s "$PROFILE/dnaforge.db" ] || fail 'previous install did not create a real SQLite upgrade profile'
node --no-warnings scripts/release/profile-preservation-sentinel.mjs seed \
  "$PROFILE/dnaforge.db" "$DATABASE_SENTINEL_KEY" "$DATABASE_SENTINEL_VALUE"

UPGRADE_OFFSET=0
[ ! -f "$BOOT_LOG" ] || UPGRADE_OFFSET="$(stat -f%z "$BOOT_LOG")"
install_from_dmg "$CANDIDATE_DMG_PATH" "$EXPECTED_VERSION"
launch_and_verify "$UPGRADE_OFFSET" direct-upgrade "$EXPECTED_VERSION" 1 launchservices 1
[ "$(cat "$PROFILE/direct-install-profile-sentinel")" = "$SENTINEL_VALUE" ] || fail 'direct DMG upgrade lost the prior-version profile sentinel'
node --no-warnings scripts/release/profile-preservation-sentinel.mjs assert \
  "$PROFILE/dnaforge.db" "$DATABASE_SENTINEL_KEY" "$DATABASE_SENTINEL_VALUE"
strict_quit_exact_app direct-upgrade

UPGRADE_RELAUNCH_OFFSET="$(stat -f%z "$BOOT_LOG")"
launch_and_verify "$UPGRADE_RELAUNCH_OFFSET" direct-upgrade-relaunch "$EXPECTED_VERSION" 1 launchservices 1
node --no-warnings scripts/release/profile-preservation-sentinel.mjs assert \
  "$PROFILE/dnaforge.db" "$DATABASE_SENTINEL_KEY" "$DATABASE_SENTINEL_VALUE"
strict_quit_exact_app direct-upgrade-relaunch

[ "$(cat "$PROFILE_OWNER_MARKER" 2>/dev/null || true)" = "$PROFILE_OWNER_TOKEN" ] || \
  fail 'canonical profile ownership marker was not preserved'
[ -n "$INSTALLED_APP_QUARANTINE" ] || fail 'installed app quarantine evidence is missing'

DIRECT_INSTALL_RECEIPT_PATH="$EVIDENCE_ROOT/direct-install-receipt.json" \
CANDIDATE_DMG_SHA256="$CANDIDATE_DMG_SHA256" \
PREVIOUS_DMG_SHA256="$PREVIOUS_DMG_SHA256" \
CANDIDATE_DMG_QUARANTINE="$CANDIDATE_DMG_QUARANTINE" \
INSTALLED_APP_QUARANTINE="$INSTALLED_APP_QUARANTINE" \
EXPECTED_VERSION="$EXPECTED_VERSION" PREVIOUS_VERSION="$PREVIOUS_VERSION" \
DIRECT_INSTALL_SOURCE_SHA="$DIRECT_INSTALL_SOURCE_SHA" DIRECT_INSTALL_ARCH="$DIRECT_INSTALL_ARCH" \
node --input-type=module <<'NODE'
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const requiredSha = (value, label) => {
  if (!/^[0-9a-f]{64}$/.test(value ?? '')) throw new Error(`${label} is malformed`);
  return value;
};
const core = {
  schema: 'dnaforge.macos-direct-install-acceptance/v1',
  sourceSha: process.env.DIRECT_INSTALL_SOURCE_SHA,
  arch: process.env.DIRECT_INSTALL_ARCH,
  candidateVersion: process.env.EXPECTED_VERSION,
  previousVersion: process.env.PREVIOUS_VERSION,
  candidateDmgSha256: requiredSha(process.env.CANDIDATE_DMG_SHA256, 'candidate DMG digest'),
  previousDmgSha256: requiredSha(process.env.PREVIOUS_DMG_SHA256, 'previous DMG digest'),
  candidateDmgQuarantineSha256: sha256(process.env.CANDIDATE_DMG_QUARANTINE),
  installedAppQuarantineSha256: sha256(process.env.INSTALLED_APP_QUARANTINE),
  profileMode: 'release-shared',
  ownershipMarkerPreserved: true,
  startupProfileMarker: true,
  freshInstall: true,
  freshRelaunch: true,
  directUpgrade: true,
  upgradeRelaunch: true,
  userDataPreserved: true,
  copiedAppQuarantine: true,
  launchQuarantineCleared: true,
  gatekeeper: true,
  normalQuit: true,
};
if (!/^[0-9a-f]{40}$/.test(core.sourceSha ?? '')) throw new Error('source SHA is malformed');
if (!['arm64', 'x64'].includes(core.arch)) throw new Error('architecture is malformed');
const bindingSha256 = sha256(JSON.stringify(core));
writeFileSync(
  process.env.DIRECT_INSTALL_RECEIPT_PATH,
  `${JSON.stringify({ ...core, bindingSha256 }, null, 2)}\n`,
  { flag: 'wx', mode: 0o600 }
);
NODE
echo "PASS: downloaded v$EXPECTED_VERSION DMG passed fresh install and v$PREVIOUS_VERSION-to-v$EXPECTED_VERSION retained-profile direct upgrade"
