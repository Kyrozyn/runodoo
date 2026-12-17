#!/usr/bin/env bash
set -euo pipefail

# ==========================================================
# RunOdoo Community — 1-Line Quick Installer
# Automatically detects OS, installs Git (or falls back to
# tarball on Google COS), clones/updates $HOME/runodoo, and
# runs install-runodoo.sh.
# ==========================================================

REPO_URL="${RUNODOO_REPO_URL:-https://github.com/Kyrozyn/runodoo.git}"
TARBALL_URL="${RUNODOO_TARBALL_URL:-https://github.com/Kyrozyn/runodoo/archive/refs/heads/main.tar.gz}"
INSTALL_DIR="${RUNODOO_DIR:-$HOME/runodoo}"

echo "=========================================="
echo "   RunOdoo Community Quick Installer"
echo "=========================================="

# 1. Detect OS
OS_ID="unknown"
OS_LIKE=""
OS_PRETTY="Linux"
IS_COS=false

if [ -f /etc/os-release ]; then
    # shellcheck disable=SC1091
    . /etc/os-release
    OS_ID="${ID:-unknown}"
    OS_LIKE="${ID_LIKE:-}"
    OS_PRETTY="${PRETTY_NAME:-$OS_ID}"
    if [ "$OS_ID" = "cos" ]; then
        IS_COS=true
    fi
fi

echo "Detected OS: ${OS_PRETTY} (id=${OS_ID}, cos=${IS_COS})"

run_priv() {
    if [ "$(id -u)" -eq 0 ]; then
        "$@"
    elif command -v sudo >/dev/null 2>&1; then
        sudo "$@"
    else
        echo "Error: root privileges or 'sudo' required to run: $*" >&2
        exit 1
    fi
}

install_pkg() {
    local pkgs=("$@")
    if command -v apt-get >/dev/null 2>&1; then
        run_priv apt-get update -y
        run_priv DEBIAN_FRONTEND=noninteractive apt-get install -y "${pkgs[@]}"
    elif command -v dnf >/dev/null 2>&1; then
        run_priv dnf install -y "${pkgs[@]}"
    elif command -v yum >/dev/null 2>&1; then
        run_priv yum install -y "${pkgs[@]}"
    elif command -v apk >/dev/null 2>&1; then
        run_priv apk add --no-cache "${pkgs[@]}"
    elif command -v pacman >/dev/null 2>&1; then
        run_priv pacman -Sy --noconfirm "${pkgs[@]}"
    elif command -v zypper >/dev/null 2>&1; then
        run_priv zypper --non-interactive install "${pkgs[@]}"
    else
        return 1
    fi
}

# 2. Ensure Git (or curl+tar fallback on Google COS)
USE_TARBALL=false
if [ "$IS_COS" = true ]; then
    if ! command -v git >/dev/null 2>&1; then
        echo "Google COS detected without git; using curl + tar tarball fallback."
        USE_TARBALL=true
    fi
else
    MISSING_PKGS=()
    command -v git >/dev/null 2>&1 || MISSING_PKGS+=("git")
    command -v curl >/dev/null 2>&1 || MISSING_PKGS+=("curl")
    if [ ${#MISSING_PKGS[@]} -gt 0 ]; then
        echo "Installing required package(s): ${MISSING_PKGS[*]}..."
        if ! install_pkg "${MISSING_PKGS[@]}"; then
            if command -v curl >/dev/null 2>&1 && command -v tar >/dev/null 2>&1; then
                echo "No supported package manager found; falling back to curl + tar."
                USE_TARBALL=true
            else
                echo "Error: could not install ${MISSING_PKGS[*]} (unsupported package manager: ${OS_ID} ${OS_LIKE})." >&2
                exit 1
            fi
        fi
    fi
fi

# 3. Clone or update RunOdoo Community in $HOME/runodoo
echo "Target directory: ${INSTALL_DIR}"
if [ "$USE_TARBALL" = true ]; then
    if ! command -v curl >/dev/null 2>&1 || ! command -v tar >/dev/null 2>&1; then
        echo "Error: curl and tar are required for tarball fallback." >&2
        exit 1
    fi
    TMP_DIR="$(mktemp -d)"
    trap 'rm -rf "$TMP_DIR"' EXIT
    echo "Downloading RunOdoo Community archive..."
    curl -fsSL "$TARBALL_URL" -o "$TMP_DIR/runodoo.tar.gz"
    tar -xzf "$TMP_DIR/runodoo.tar.gz" -C "$TMP_DIR"
    EXTRACTED_DIR="$(find "$TMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n1)"
    if [ -z "$EXTRACTED_DIR" ]; then
        echo "Error: failed extracting RunOdoo archive." >&2
        exit 1
    fi
    mkdir -p "$INSTALL_DIR"
    cp -a "$EXTRACTED_DIR"/. "$INSTALL_DIR"/
else
    if [ -d "$INSTALL_DIR/.git" ]; then
        echo "Existing repository found in ${INSTALL_DIR}; pulling latest changes..."
        git -C "$INSTALL_DIR" pull --ff-only
    elif [ -d "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null || true)" ]; then
        echo "Updating existing directory ${INSTALL_DIR}..."
        TMP_DIR="$(mktemp -d)"
        trap 'rm -rf "$TMP_DIR"' EXIT
        git clone --depth 1 "$REPO_URL" "$TMP_DIR/repo"
        cp -a "$TMP_DIR/repo"/. "$INSTALL_DIR"/
    else
        echo "Cloning RunOdoo Community into ${INSTALL_DIR}..."
        git clone "$REPO_URL" "$INSTALL_DIR"
    fi
fi

# 4. Run main installer (OS detection, Docker setup, build & start)
cd "$INSTALL_DIR"
chmod +x install-runodoo.sh
exec ./install-runodoo.sh
