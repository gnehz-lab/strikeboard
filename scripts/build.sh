#!/bin/bash
# Build wrapper for boxes WITHOUT rustup. With a normal rustup install, plain `anchor build` works.
set -euo pipefail
cd "$(dirname "$0")/.."
PT="${PLATFORM_TOOLS_DIR:-$HOME/.cache/solana/v1.48/platform-tools}"
export PATH="$PWD/scripts/toolchain-shim:$PT/rust/bin:/home/box/.local/share/solana/install/active_release/bin:$HOME/.local/bin:$PATH"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}"
CMD="${1:-build}"; shift || true
exec anchor "$CMD" "$@"
