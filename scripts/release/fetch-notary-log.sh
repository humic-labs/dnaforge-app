#!/usr/bin/env bash
set -euo pipefail

SUBMISSION_ID="${1:-}"
OUTPUT="${2:-}"

if [[ ! "$SUBMISSION_ID" =~ ^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$ ]]; then
  echo "::error::fetch-notary-log: expected a notarization submission UUID" >&2
  exit 2
fi
if [ -z "$OUTPUT" ]; then
  echo "usage: $0 <submission-id> <output.json>" >&2
  exit 2
fi

missing=()
for v in APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID; do
  [ -z "${!v:-}" ] && missing+=("$v")
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "::error::fetch-notary-log: missing env: ${missing[*]}" >&2
  exit 2
fi

mkdir -p "$(dirname "$OUTPUT")"
TEMP_OUTPUT="${OUTPUT}.tmp"
set +e
xcrun notarytool log "$SUBMISSION_ID" \
  --apple-id "$APPLE_ID" \
  --password "$APPLE_APP_SPECIFIC_PASSWORD" \
  --team-id "$APPLE_TEAM_ID" \
  --output-format json > "$TEMP_OUTPUT"
LOG_EXIT=$?
set -e

mv "$TEMP_OUTPUT" "$OUTPUT"
cat "$OUTPUT"
if [ "$LOG_EXIT" -ne 0 ]; then
  echo "::error::fetch-notary-log: Apple report retrieval failed for $SUBMISSION_ID (exit $LOG_EXIT)" >&2
  exit "$LOG_EXIT"
fi
echo "fetch-notary-log: retained Apple report at $OUTPUT"
