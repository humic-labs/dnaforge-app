runtime_tools_dir() {
  local platform="$1"
  if [[ -n "${WAYPOINT_DATA_DIR:-}" ]]; then
    echo "${WAYPOINT_DATA_DIR}/tools/${platform}"
  elif [[ "$(uname -s)" == "Darwin" ]]; then
    echo "$HOME/Library/Application Support/Waypoint/tools/${platform}"
  else
    echo "${XDG_DATA_HOME:-$HOME/.local/share}/waypoint/tools/${platform}"
  fi
}

bundle_tool_platform() {
  local os arch suffix
  os="$(uname -s)"
  arch="$(uname -m)"
  if [[ "$os" == "Darwin" ]]; then
    local cpu_brand
    cpu_brand="$(sysctl -n machdep.cpu.brand_string 2>/dev/null || echo "")"
    if [[ "$cpu_brand" == *"Apple"* ]]; then
      arch="arm64"
    fi
  fi
  case "$os" in
    Darwin)
      case "$arch" in
        arm64) suffix="aarch64-apple-darwin" ;;
        x86_64) suffix="x86_64-apple-darwin" ;;
        *) echo "Unsupported macOS architecture: $arch" >&2; exit 1 ;;
      esac
      ;;
    Linux)
      case "$arch" in
        x86_64) suffix="x86_64-unknown-linux-gnu" ;;
        aarch64) suffix="aarch64-unknown-linux-gnu" ;;
        *) echo "Unsupported Linux architecture: $arch" >&2; exit 1 ;;
      esac
      ;;
    *)
      echo "Unsupported OS: $os" >&2
      exit 1
      ;;
  esac
  echo "$suffix"
}
