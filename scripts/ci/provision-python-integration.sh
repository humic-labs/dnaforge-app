#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
ASSET_LOCK="$REPO_ROOT/.ci/release-assets.lock.json"
CACHE_ROOT="${CI_PYTHON_INTEGRATION_CACHE_ROOT:-$HOME/.cache/dnaforge/python-integration}"

if [ ! -f "$ASSET_LOCK" ]; then
  echo "::error::missing release asset lock: $ASSET_LOCK"
  exit 1
fi

asset_info=$(node -e '
  const fs = require("fs");
  const lock = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  if (lock.contract !== "dnaforge-release-assets.v1") {
    throw new Error(`unsupported asset lock: ${lock.contract}`);
  }
  const asset = lock.preparedCiAssets.pythonAnnotationData;
  const base = lock.publicBaseUrl.replace(/\/$/, "");
  process.stdout.write(`${base}/${asset.key}\t${asset.sha256}`);
' "$ASSET_LOCK")
IFS=$'\t' read -r asset_url asset_sha256 <<<"$asset_info"

if [[ ! "$asset_sha256" =~ ^[a-f0-9]{64}$ ]]; then
  echo "::error::invalid Python integration asset digest"
  exit 1
fi

mkdir -p "$CACHE_ROOT"
cache_dir="$CACHE_ROOT/$asset_sha256"
annotation_sentinel="$cache_dir/.annotation-payload-complete"
integration_sentinel="$cache_dir/.python-integration-complete"

if [ ! -f "$annotation_sentinel" ]; then
  if [ -e "$cache_dir" ]; then
    quarantine="$CACHE_ROOT/.incomplete-$asset_sha256-$(date +%s)"
    echo "[python-integration] quarantining incomplete exact-digest cache"
    mv "$cache_dir" "$quarantine"
  fi

  stage_dir=$(mktemp -d "$CACHE_ROOT/.staging.XXXXXX")
  archive="$stage_dir/annotation-data.tar.gz"
  echo "[python-integration] downloading prepared annotation payload"
  curl -fsSL \
    --retry 3 \
    --retry-all-errors \
    --retry-delay 2 \
    --connect-timeout 20 \
    --max-time 600 \
    "$asset_url" \
    -o "$archive"

  actual_sha256=$(shasum -a 256 "$archive" | awk '{print $1}')
  if [ "$actual_sha256" != "$asset_sha256" ]; then
    echo "::error::annotation payload checksum mismatch: expected $asset_sha256, got $actual_sha256"
    exit 1
  fi

  tar xzf "$archive" -C "$stage_dir"
  rm -f "$archive"
  for required in \
    annotation/BLAST_dbs/snapgene.nsq \
    annotation/BLAST_dbs/fpbase.dmnd \
    annotation/BLAST_dbs/swissprot.dmnd \
    annotation/BLAST_dbs/Rfam.cm \
    annotation/BLAST_dbs/Rfam.cm.i1f \
    annotation/swissprot.csv.gz \
    annotation/version.json \
    annotation/rfam-version.json \
    annotation/plannotate-dbs-version.json; do
    if [ ! -s "$stage_dir/$required" ]; then
      echo "::error::prepared annotation payload is missing $required"
      exit 1
    fi
  done
  touch "$stage_dir/.annotation-payload-complete"
  mv "$stage_dir" "$cache_dir"
fi

echo "[python-integration] provisioning checksum-pinned native tools"
(
  cd "$REPO_ROOT/apps/api"
  WAYPOINT_DATA_DIR="$cache_dir" uv run --frozen python - <<'PY'
import asyncio

from src.annotation.setup import get_annotation_data_dir, validate_databases
from src.annotation.tools import ensure_tools, get_tools_dir, validate_tools

asyncio.run(ensure_tools())
tool_status = validate_tools(get_tools_dir())
if not tool_status or not all(tool_status.values()):
    raise SystemExit(f"native tool provisioning incomplete: {tool_status}")
if not validate_databases(get_annotation_data_dir()):
    raise SystemExit("prepared annotation database validation failed")
PY
)

touch "$integration_sentinel"

if [ -n "${GITHUB_ENV:-}" ]; then
  {
    echo "WAYPOINT_DATA_DIR=$cache_dir"
    echo "DNAFORGE_OFFLINE_ANNOTATION=1"
  } >>"$GITHUB_ENV"
fi

echo "[python-integration] ready: $cache_dir"
