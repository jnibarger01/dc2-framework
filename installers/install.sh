#!/bin/sh
# Install a checked-out or extracted release, no root and no network-fetched shell scripts.
set -eu
SRC=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
PREFIX=${DC2_INSTALL_PREFIX:-"$HOME/.local/share/dc2-framework"}
BIN=${DC2_BIN_DIR:-"$HOME/.local/bin"}
command -v node >/dev/null || { echo 'Install Node.js 22+ first.' >&2; exit 1; }
command -v npm >/dev/null || { echo 'npm is required.' >&2; exit 1; }
node -e 'if(+process.versions.node.split(".")[0]<22)process.exit(1)' || { echo 'Node.js 22+ required.' >&2; exit 1; }
umask 077
mkdir -p "$PREFIX/releases" "$BIN"
PREFIX=$(CDPATH= cd -- "$PREFIX" && pwd)
BIN=$(CDPATH= cd -- "$BIN" && pwd)
if [ -e "$BIN/dc2" ] || [ -L "$BIN/dc2" ]; then
  echo "Refusing to overwrite existing $BIN/dc2. Set DC2_BIN_DIR to a separate directory." >&2; exit 1
fi
stage=$(mktemp -d "$PREFIX/releases/.stage.XXXXXX")
trap 'rm -rf -- "$stage"' EXIT HUP INT TERM
cp "$SRC/package.json" "$SRC/package-lock.json" "$SRC/LICENSE" "$SRC/README.md" "$stage/"
cp -R "$SRC/src" "$stage/src"
(cd "$stage" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
node "$stage/src/cli.mjs" doctor
chmod 700 "$stage/src/cli.mjs"
release="$PREFIX/releases/$(basename "$stage" | sed 's/^\.stage\./release-/')"
mv "$stage" "$release"
if ! ln -s "$release/src/cli.mjs" "$BIN/dc2"; then rm -rf -- "$release"; exit 1; fi
printf 'Installed: %s\nAdd %s to PATH if necessary. Run dc2 setup and dc2 connect.\n' "$BIN/dc2" "$BIN"
