#!/bin/bash
set -e

# ==========================================================
# RunOdoo Admin Password Reset Utility
# Usage:
#   bash reset-password-runodoo.sh
#   bash reset-password-runodoo.sh "<new-password>" [--disable-2fa]
# ==========================================================

echo "=========================================="
echo "   RunOdoo Admin Password Reset"
echo "=========================================="

DOCKER_CMD="docker"
if ! $DOCKER_CMD info >/dev/null 2>&1; then
    DOCKER_CMD="sudo docker"
fi

CONTAINER_NAME="runodoo"
DATA_DIR="${RUNODOO_DATA_DIR:-/var/runodoo}"
IMAGE_NAME="${RUNODOO_IMAGE:-runodoo:latest}"
WAS_RUNNING=false

if $DOCKER_CMD ps -a --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER_NAME"; then
    INSPECT_IMG="$($DOCKER_CMD inspect --format '{{.Config.Image}}' "$CONTAINER_NAME" 2>/dev/null || true)"
    if [ -n "$INSPECT_IMG" ]; then
        IMAGE_NAME="$INSPECT_IMG"
    fi
    INSPECT_DIR="$($DOCKER_CMD inspect --format '{{range .Mounts}}{{if eq .Destination "/var/runodoo"}}{{.Source}}{{end}}{{end}}' "$CONTAINER_NAME" 2>/dev/null || true)"
    if [ -n "$INSPECT_DIR" ]; then
        DATA_DIR="$INSPECT_DIR"
    fi
    if $DOCKER_CMD ps --format '{{.Names}}' 2>/dev/null | grep -qx "$CONTAINER_NAME"; then
        WAS_RUNNING=true
    fi
fi

if [ ! -f "${DATA_DIR}/config/state.json" ]; then
    echo "Error: RunOdoo state file not found at ${DATA_DIR}/config/state.json" >&2
    exit 1
fi

NEW_PASS="${1:-}"
DISABLE_2FA="false"
for arg in "$@"; do
    if [ "$arg" = "--disable-2fa" ]; then
        DISABLE_2FA="true"
    fi
done
if [ "$NEW_PASS" = "--disable-2fa" ]; then
    NEW_PASS=""
fi

if [ -z "$NEW_PASS" ]; then
    if [ ! -r /dev/tty ]; then
        echo "Error: No interactive terminal. Pass password as argument: bash reset-password-runodoo.sh '<new-password>'" >&2
        exit 1
    fi
    while true; do
        printf "Enter new admin password (min 10 chars): " > /dev/tty
        IFS= read -rs NEW_PASS < /dev/tty
        echo "" > /dev/tty
        if [ "${#NEW_PASS}" -lt 10 ]; then
            echo "Password must be at least 10 characters." > /dev/tty
            continue
        fi
        printf "Confirm new admin password: " > /dev/tty
        IFS= read -rs CONFIRM_PASS < /dev/tty
        echo "" > /dev/tty
        if [ "$NEW_PASS" != "$CONFIRM_PASS" ]; then
            echo "Passwords do not match. Please try again." > /dev/tty
            continue
        fi
        break
    done

    printf "Disable 2FA (TOTP) as well? [y/N]: " > /dev/tty
    IFS= read -r ANS < /dev/tty || ANS=""
    case "$ANS" in
        [yY]|[yY][eE][sS]) DISABLE_2FA="true" ;;
    esac
fi

if [ "${#NEW_PASS}" -lt 10 ]; then
    echo "Error: Password must be at least 10 characters." >&2
    exit 1
fi

if [ "$WAS_RUNNING" = true ]; then
    echo "Stopping ${CONTAINER_NAME} container..."
    $DOCKER_CMD stop "$CONTAINER_NAME" >/dev/null
fi

echo "Updating admin password in ${DATA_DIR}/config/state.json..."
$DOCKER_CMD run --rm \
    -v "${DATA_DIR}:/var/runodoo" \
    -e "RUNODOO_DATA_DIR=/var/runodoo" \
    -e "RUNODOO_RESET_PASSWORD=${NEW_PASS}" \
    -e "RUNODOO_RESET_DISABLE_2FA=${DISABLE_2FA}" \
    "${IMAGE_NAME}"

if [ "$WAS_RUNNING" = true ]; then
    echo "Starting ${CONTAINER_NAME} container..."
    $DOCKER_CMD start "$CONTAINER_NAME" >/dev/null
fi

echo ""
echo "=========================================="
echo " Password reset successful!"
if [ "$DISABLE_2FA" = "true" ]; then
    echo " 2FA (TOTP) has been disabled."
fi
echo " All previous sessions have been revoked."
echo "=========================================="
