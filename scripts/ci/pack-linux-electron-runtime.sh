#!/usr/bin/env bash
set -euo pipefail
test "$(uname -m)" = x86_64
test -s apps/desktop/out/main/index.js
test -s apps/desktop/out/renderer/index.html
test -d apps/desktop/resources/binaries/opendataloader-pdf
test -x apps/desktop/resources/helpers/dna-indexer-x86_64-unknown-linux-musl
test -x apps/desktop/resources/helpers/dna-coverage-x86_64-unknown-linux-musl
python_base="$(apps/api/.venv/bin/python -I -c 'import sys; print(sys.base_prefix)')"
python_site="$(apps/api/.venv/bin/python -I -c 'import sysconfig; print(sysconfig.get_path("purelib"))')"
python_lib="${python_site#*/.venv/}"
portable="$RUNNER_TEMP/portable-python"
mkdir -p "$portable/apps/api/.venv"
cp -a "$python_base/." "$portable/apps/api/.venv"
cp -a "$python_site/." "$portable/apps/api/.venv/$python_lib"
"$portable/apps/api/.venv/bin/python3" -I -c 'import fastapi, mappy, pysam'
ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/electron -e \
  'const Database = require("better-sqlite3"); if (new Database(":memory:").prepare("select 7 as n").get().n !== 7) process.exit(1)'
archive="$RUNNER_TEMP/linux-electron-runtime.tar.zst"
{
  printf '%s\0' node_modules apps/desktop/out apps/desktop/resources/binaries/opendataloader-pdf apps/desktop/resources/helpers
  find apps packages -type d -name node_modules -prune -print0
} > "$RUNNER_TEMP/linux-electron-runtime.paths"
tar --exclude='*/.cache' --exclude='*/.git' --exclude='*/.github' --exclude='*/__pycache__' \
  -I 'zstd -T2 -2' -cf "$archive" --null -T "$RUNNER_TEMP/linux-electron-runtime.paths" \
  -C "$portable" apps/api/.venv
python3 - "$archive" "$GITHUB_SHA" <<'PY'
import hashlib, json, pathlib, sys
archive = pathlib.Path(sys.argv[1])
with archive.open("rb") as stream:
    digest = hashlib.file_digest(stream, "sha256").hexdigest()
archive.with_name("linux-electron-runtime.json").write_text(json.dumps({
    "schema": 1, "repository": "humic-labs/dnaforge-app", "source": sys.argv[2],
    "platform": "linux-x64", "archiveSha256": digest, "archiveBytes": archive.stat().st_size,
}) + "\n")
PY
