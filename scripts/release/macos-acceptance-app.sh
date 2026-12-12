#!/usr/bin/env bash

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

quit_acceptance_app() {
  local label=$1 profile=$2 timeout=$3 scope=$4
  local scope_executable="$EXECUTABLE" scope_bundle="$APP_PATH" scope_profile="$profile"
  if [ -z "$APP_PID" ] || ! kill -0 "$APP_PID" 2>/dev/null; then
    fail "$label has no live app to quit normally"
  fi
  [ -n "$profile" ] || fail "$label has no bound profile identity"
  APP_PROCESS_SNAPSHOT="$(node scripts/release/process-exit-oracle.mjs snapshot-process-tree "$APP_PID")" || \
    fail "$label could not capture the app process tree"
  if ! node scripts/release/request-macos-normal-quit.mjs "$APP_PID" "$EXECUTABLE" "$APP_PATH" \
    > "$EVIDENCE_ROOT/${label}-quit-request.txt" 2>&1; then
    quit_failure "$label" quit-request 'normal app quit request failed' "$profile"
  fi
  if [ "$scope" = predecessor ]; then
    scope_executable="-"
    scope_profile="-"
    scope_bundle="-"
  fi
  if ! node scripts/release/process-exit-oracle.mjs \
    "$APP_PID" "$timeout" "$scope_executable" "$scope_profile" 3 "$APP_PROCESS_SNAPSHOT" "$scope_bundle" \
    > "$EVIDENCE_ROOT/${label}-exit-oracle.txt" 2>&1; then
    quit_failure "$label" exit-oracle 'app or one of its sidecars survived normal quit' "$profile"
  fi
  APP_PID=""
}

quit_failure() {
  local label=$1 stage=$2 message=$3 profile=$4
  cat "$EVIDENCE_ROOT/${label}-${stage}.txt" >&2
  ps -ww -p "$APP_PID" -o pid=,ppid=,stat=,etime=,command= \
    > "$EVIDENCE_ROOT/${label}-quit-process.txt" 2>&1 || true
  [ ! -f "$profile/logs/main-boot.log" ] || cp "$profile/logs/main-boot.log" "$EVIDENCE_ROOT/${label}-quit-main-boot.log"
  fail "$label $message"
}
