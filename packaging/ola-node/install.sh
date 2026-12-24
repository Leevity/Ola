#!/usr/bin/env bash
set -euo pipefail

SERVICE_DIR="${HOME}/.config/systemd/user"
DATA_DIR="${HOME}/.ola-node"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

mkdir -p "${SERVICE_DIR}" "${DATA_DIR}"
chmod 700 "${DATA_DIR}"
cp "${SCRIPT_DIR}/ola-node.service" "${SERVICE_DIR}/ola-node.service"

if command -v systemctl >/dev/null 2>&1; then
  systemctl --user daemon-reload
  systemctl --user enable --now ola-node.service
  echo "[ola-node] Installed and started user systemd service."
else
  echo "[ola-node] Copied service file to ${SERVICE_DIR}/ola-node.service (systemctl not found)."
fi
