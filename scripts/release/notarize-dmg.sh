#!/usr/bin/env bash
set -euo pipefail

DMG="${1:-}"
if [ -z "$DMG" ] || [ ! -f "$DMG" ]; then
  echo "usage: $0 <path/to/Foo.dmg>   (file not found: '${DMG:-}')" >&2
  exit 2
fi

missing=()
for v in APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID; do
  [ -z "${!v:-}" ] && missing+=("$v")
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "::error::notarize-dmg: missing env: ${missing[*]}" >&2
  exit 2
fi

if ! codesign --verify --strict "$DMG" 2>/dev/null; then
  echo "::error::notarize-dmg: $DMG is NOT codesigned — notarytool will reject it." >&2
  echo "::error::Root cause: electron-builder did not codesign the .dmg container. Confirm" >&2
  echo "::error::'dmg: { sign: true }' is set in electron-builder.yml AND the CSC creds" >&2
  echo "::error::(CSC_LINK/CSC_KEY_PASSWORD) resolved a Developer ID Application identity." >&2
  exit 1
fi
echo "notarize-dmg: dmg container is codesigned ✓ (pre-notarize check)"

echo "notarize-dmg: submitting $DMG to notarytool (this waits for Apple) ..."
DIAGNOSTIC_DIR="${NOTARY_DIAGNOSTIC_DIR:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}}"
mkdir -p "$DIAGNOSTIC_DIR"
DMG_BASENAME=$(printf '%s' "$(basename "$DMG")" | tr -c 'A-Za-z0-9._-' '_')
SUBMIT_RECEIPT="$DIAGNOSTIC_DIR/notarytool-submit-${DMG_BASENAME}.json"
SUBMIT_OUTPUT="$DIAGNOSTIC_DIR/notarytool-submit-${DMG_BASENAME}.log"
SUBMISSION_ID_PATTERN='^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$'

json_field() {
  node -e '
    const fs = require("node:fs");
    try {
      const value = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))[process.argv[2]];
      if (typeof value === "string") process.stdout.write(value);
    } catch {}
  ' "$1" "$2"
}

lost_connection_to_apple() {
  grep -qiE 'NSURLErrorDomain Code=-10(01|05|09)|network connection was lost|request timed out' "$1"
}

SUBMIT_ATTEMPTS=4
for attempt in $(seq 1 "$SUBMIT_ATTEMPTS"); do
  set +e
  xcrun notarytool submit "$DMG" \
    --apple-id "$APPLE_ID" \
    --password "$APPLE_APP_SPECIFIC_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" \
    --wait \
    --output-format json > "$SUBMIT_RECEIPT" 2> "$SUBMIT_OUTPUT"
  SUBMIT_EXIT=$?
  set -e
  cat "$SUBMIT_RECEIPT"
  cat "$SUBMIT_OUTPUT" >&2
  SUBMISSION_ID=$(json_field "$SUBMIT_RECEIPT" id)
  SUBMISSION_STATUS=$(json_field "$SUBMIT_RECEIPT" status)
  if [[ "$SUBMISSION_ID" =~ $SUBMISSION_ID_PATTERN ]] || [ "$attempt" = "$SUBMIT_ATTEMPTS" ] ||
    ! lost_connection_to_apple "$SUBMIT_OUTPUT"; then
    break
  fi
  echo "notarize-dmg: lost the connection to Apple's notary service before it returned a result (attempt $attempt/$SUBMIT_ATTEMPTS); submitting again in $((60 * attempt))s" >&2
  sleep $((60 * attempt))
done

if [ "$SUBMIT_EXIT" -ne 0 ] || [ "$SUBMISSION_STATUS" != "Accepted" ]; then
  if [[ "$SUBMISSION_ID" =~ $SUBMISSION_ID_PATTERN ]]; then
    NOTARY_LOG="$DIAGNOSTIC_DIR/notarytool-log-${SUBMISSION_ID}.json"
    if ! "$(dirname "$0")/fetch-notary-log.sh" "$SUBMISSION_ID" "$NOTARY_LOG"; then
      echo "::error::notarize-dmg: Apple report retrieval also failed; partial output remains at $NOTARY_LOG" >&2
    fi
    echo "::error::notarize-dmg: Apple did not accept $DMG (submission $SUBMISSION_ID, status '${SUBMISSION_STATUS:-missing}', exit $SUBMIT_EXIT)" >&2
  elif lost_connection_to_apple "$SUBMIT_OUTPUT"; then
    echo "::error::notarize-dmg: lost the connection to Apple's notary service on all $SUBMIT_ATTEMPTS attempts; Apple returned no result for $DMG" >&2
  else
    echo "::error::notarize-dmg: notarytool failed for $DMG without a submission id (exit $SUBMIT_EXIT)" >&2
  fi
  echo "::error::notarize-dmg: submission receipt retained at $SUBMIT_RECEIPT and notarytool output at $SUBMIT_OUTPUT" >&2
  exit 1
fi
echo "notarize-dmg: Apple accepted submission $SUBMISSION_ID"

stapler_with_retry() {
  local attempt out
  for attempt in 1 2 3 4 5 6; do
    if out=$(xcrun stapler "$@" 2>&1); then echo "$out"; return 0; fi
    echo "$out" >&2
    if [ "$attempt" = 6 ] || ! grep -qiE 'NSURLErrorDomain Code=-10(01|05|09)|network connection was lost|request timed out' <<<"$out"; then
      return 1
    fi
    echo "notarize-dmg: stapler lost its connection to Apple (attempt $attempt/6); retrying in $((30 * attempt))s" >&2
    sleep $((30 * attempt))
  done
}

echo "notarize-dmg: stapling the ticket onto $DMG ..."
stapler_with_retry staple "$DMG"

echo "notarize-dmg: validating the staple ..."
stapler_with_retry validate "$DMG"

echo "notarize-dmg: Gatekeeper (spctl) acceptance check ..."
SPCTL_OUTPUT="$DIAGNOSTIC_DIR/spctl-dmg-${DMG_BASENAME}.out"
if ! spctl -a -t open --context context:primary-signature -vv "$DMG" 2>"$SPCTL_OUTPUT"; then
  echo "::error::notarize-dmg: spctl rejected $DMG — Gatekeeper would block it at user-launch" >&2
  cat "$SPCTL_OUTPUT" >&2
  exit 1
fi
if ! grep -q "source=Notarized Developer ID" "$SPCTL_OUTPUT"; then
  echo "::error::notarize-dmg: spctl did not report 'Notarized Developer ID' for $DMG" >&2
  cat "$SPCTL_OUTPUT" >&2
  exit 1
fi
echo "notarize-dmg: Gatekeeper-accepted ✓ (Notarized Developer ID)"

echo "notarize-dmg: ✓ $DMG notarized + stapled + Gatekeeper-cleared"
