#!/usr/bin/env bash
# ExoClaw Installer — curl -fsSL https://exoclaw.com/install.sh | sh
set -euo pipefail

REPO="exoclaw/exoclaw"
INSTALL_DIR="$HOME/.exoclaw"
BIN_DIR="$HOME/.local/bin"

RED='\033[0;31m'
GREEN='\033[0;32m'
CYAN='\033[0;36m'
NC='\033[0m'

log() { echo -e "${CYAN}[exoclaw]${NC} $1"; }
ok()  { echo -e "${GREEN}[exoclaw]${NC} $1"; }
err() { echo -e "${RED}[exoclaw]${NC} $1" >&2; exit 1; }

# Check platform
OS=$(uname -s)
ARCH=$(uname -m)
if [ "$OS" != "Darwin" ]; then
  err "ExoClaw currently supports macOS only. Found: $OS"
fi

log "Installing ExoClaw..."

# Check dependencies
command -v node >/dev/null 2>&1 || err "Node.js required. Install with: brew install node"
command -v git >/dev/null 2>&1 || err "Git required. Install with: xcode-select --install"

# Clone or update repo
if [ -d "${INSTALL_DIR}/repo" ]; then
  log "Updating ExoClaw..."
  (cd "${INSTALL_DIR}/repo" && git pull --quiet)
else
  log "Cloning ExoClaw..."
  mkdir -p "$INSTALL_DIR"
  git clone --depth 1 "https://github.com/${REPO}.git" "${INSTALL_DIR}/repo"
fi

# Install CLI
mkdir -p "$BIN_DIR"
ln -sf "${INSTALL_DIR}/repo/cli/exoclaw" "${BIN_DIR}/exoclaw"
chmod +x "${BIN_DIR}/exoclaw"

# Ensure bin dir is in PATH
if ! echo "$PATH" | grep -q "$BIN_DIR"; then
  SHELL_RC="$HOME/.zshrc"
  [ -f "$HOME/.bashrc" ] && SHELL_RC="$HOME/.bashrc"
  echo "" >> "$SHELL_RC"
  echo "# ExoClaw" >> "$SHELL_RC"
  echo "export PATH=\"\$HOME/.local/bin:\$PATH\"" >> "$SHELL_RC"
  log "Added ${BIN_DIR} to PATH in ${SHELL_RC}"
fi

# Check for OpenFang
if [ -f "$HOME/.openfang/bin/openfang" ]; then
  ok "OpenFang found"
else
  log "OpenFang not installed yet."
  log "Install it from: https://openfang.dev"
  log "Then run: exoclaw init"
fi

echo ""
ok "ExoClaw installed!"
echo ""
echo "  Next steps:"
echo "    1. exoclaw init     — Set up skills, agents, and config"
echo "    2. exoclaw start    — Launch the daemon"
echo "    3. exoclaw market   — Quick market data pull"
echo ""
