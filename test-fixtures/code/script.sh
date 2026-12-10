#!/usr/bin/env bash
# Deterministic-synthetic shell fixture. CodeMirror shell grammar:
# shebang, comments, variables, control flow. Not lab-derived.
set -euo pipefail

readonly TABLE=("ATG:M" "TTT:F" "TAA:*")

translate() {
  local seq="$1" out=""
  for ((i = 0; i + 3 <= ${#seq}; i += 3)); do
    out+="${seq:i:3} "
  done
  echo "${out% }"
}

translate "ATGTTTTAA"
