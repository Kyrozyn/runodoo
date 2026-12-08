#!/bin/bash
set -e

# ==========================================================
# RunOdoo Uninstaller — Remove Control Panel or Full Stack
# Supports Google Container-Optimized OS (COS) & Standard Linux
# ==========================================================

DATA_DIR="${RUNODOO_DATA_DIR:-/var/runodoo}"
IMAGE_NAME="${RUNODOO_IMAGE:-runodoo:latest}"
NETWORK_NAME="${RUNODOO_NETWORK:-runodoo-net}"

MODE=""
REMOVE_DATA="false"
AUTO_YES="false"

for arg in "$@"; do
    case "$arg" in
        --panel-only) MODE="panel" ;;
        --all)        MODE="all" ;;
        --remove-data) REMOVE_DATA="true" ;;
        -y|--yes)     AUTO_YES="true" ;;
        -h|--help)
            echo "Usage: bash uninstall-runodoo.sh [OPTIONS]"
            echo ""
            echo "Options:"
            echo "  --panel-only    Remove only the RunOdoo Control Panel container & image"
            echo "  --all           Remove RunOdoo AND all managed Odoo/DB/Nginx/Monitoring containers"
            echo "  --remove-data   Also delete host data directory (${DATA_DIR}) [use with care!]"
            echo "  -y, --yes       Skip confirmation prompts"
            exit 0
            ;;
        *)
            echo "Unknown option: $arg (use --help for usage)" >&2
            exit 1
            ;;
    esac
done

echo "=========================================="
echo "   RunOdoo Uninstaller"
echo "=========================================="

# Detect Docker command (docker or sudo docker)
DOCKER_CMD="docker"
if ! command -v docker >/dev/null 2>&1; then
    echo "Error: docker command not found." >&2
    exit 1
fi
if ! $DOCKER_CMD info >/dev/null 2>&1; then
    DOCKER_CMD="sudo docker"
fi

# Interactive prompt if mode not specified
if [ -z "$MODE" ]; then
    if [ ! -r /dev/tty ]; then
        echo "Error: No interactive terminal (/dev/tty). Re-run with --panel-only or --all." >&2
        exit 1
    fi
    echo ""
    echo "Select uninstall mode:"
    echo "  1) Uninstall RunOdoo Control Panel only (Odoo apps, PostgreSQL, Nginx & data remain intact)"
    echo "  2) Uninstall RunOdoo + ALL managed containers (Odoo, PostgreSQL, Nginx, Monitoring, pgAdmin)"
    echo "  0) Cancel"
    printf "Choice [1/2/0]: " > /dev/tty
    IFS= read -r CHOICE < /dev/tty || CHOICE=""
    case "$CHOICE" in
        1) MODE="panel" ;;
        2) MODE="all" ;;
        0|"")
            echo "Uninstall cancelled."
            exit 0
            ;;
        *)
            echo "Invalid choice." >&2
            exit 1
            ;;
    esac
fi

if [ "$MODE" = "all" ] && [ "$REMOVE_DATA" = "false" ] && [ "$AUTO_YES" = "false" ] && [ -r /dev/tty ]; then
    printf "Also delete data directory (${DATA_DIR}) including databases & filestore? [y/N]: " > /dev/tty
    IFS= read -r DEL_ANS < /dev/tty || DEL_ANS=""
    case "$DEL_ANS" in
        y|Y|yes|YES) REMOVE_DATA="true" ;;
    esac
fi

if [ "$AUTO_YES" = "false" ] && [ -r /dev/tty ]; then
    echo ""
    if [ "$MODE" = "panel" ]; then
        echo "Action: Removing 'runodoo' container & '${IMAGE_NAME}' image (Odoo apps & data remain intact)."
    else
        echo "Action: Removing 'runodoo' + ALL RunOdoo-managed containers (Odoo, PostgreSQL, Nginx, Monitoring, pgAdmin) + '${NETWORK_NAME}' network."
        if [ "$REMOVE_DATA" = "true" ]; then
            echo "WARNING: Data directory '${DATA_DIR}' WILL ALSO BE PERMANENTLY DELETED!"
        else
            echo "Data directory '${DATA_DIR}' will be preserved."
        fi
    fi
    printf "Proceed with uninstall? [y/N]: " > /dev/tty
    IFS= read -r CONFIRM < /dev/tty || CONFIRM=""
    case "$CONFIRM" in
        y|Y|yes|YES) ;;
        *)
            echo "Uninstall cancelled."
            exit 0
            ;;
    esac
fi

remove_container_if_exists() {
    local cname="$1"
    if $DOCKER_CMD ps -a --format '{{.Names}}' 2>/dev/null | grep -qx "$cname"; then
        echo "Removing container: $cname"
        $DOCKER_CMD rm -f "$cname" >/dev/null 2>&1 || true
    fi
}

if [ "$MODE" = "panel" ]; then
    remove_container_if_exists "runodoo"
    if $DOCKER_CMD image inspect "${IMAGE_NAME}" >/dev/null 2>&1; then
        echo "Removing image: ${IMAGE_NAME}"
        $DOCKER_CMD rmi "${IMAGE_NAME}" >/dev/null 2>&1 || true
    fi
    echo ""
    echo "RunOdoo Control Panel has been uninstalled."
    echo "Odoo, PostgreSQL, Nginx containers and data in ${DATA_DIR} were left untouched."
    exit 0
fi

# Mode: all — remove all containers labeled runodoo.managed=true plus known RunOdoo container names
MANAGED_IDS="$($DOCKER_CMD ps -aq --filter "label=runodoo.managed=true" 2>/dev/null || true)"
if [ -n "$MANAGED_IDS" ]; then
    echo "Stopping & removing all runodoo-managed containers..."
    # shellcheck disable=SC2086
    $DOCKER_CMD rm -f $MANAGED_IDS >/dev/null 2>&1 || true
fi

# Fallback sweep by RunOdoo naming prefixes in case older containers lack the label
PREFIX_CONTAINERS="$($DOCKER_CMD ps -a --format '{{.Names}}' 2>/dev/null | grep -E '^(runodoo|runodoo-nginx|runodoo-postgres-shared|runodoo-app-|runodoo-pg-|runodoo-prom-|runodoo-grafana-|runodoo-loki-|runodoo-pgexp-|runodoo-pgadmin-|runodoo-certbot-)' || true)"
if [ -n "$PREFIX_CONTAINERS" ]; then
    for cname in $PREFIX_CONTAINERS; do
        remove_container_if_exists "$cname"
    done
fi

if $DOCKER_CMD network inspect "${NETWORK_NAME}" >/dev/null 2>&1; then
    echo "Removing Docker network: ${NETWORK_NAME}"
    $DOCKER_CMD network rm "${NETWORK_NAME}" >/dev/null 2>&1 || true
fi

if $DOCKER_CMD image inspect "${IMAGE_NAME}" >/dev/null 2>&1; then
    echo "Removing image: ${IMAGE_NAME}"
    $DOCKER_CMD rmi "${IMAGE_NAME}" >/dev/null 2>&1 || true
fi

if [ "$REMOVE_DATA" = "true" ]; then
    if [ -n "${DATA_DIR}" ] && [ "${DATA_DIR}" != "/" ] && [ -d "${DATA_DIR}" ]; then
        echo "Removing data directory: ${DATA_DIR}"
        sudo rm -rf "${DATA_DIR}"
    fi
fi

echo ""
echo "Uninstall complete."
