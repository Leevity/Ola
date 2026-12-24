#!/usr/bin/env bash
set -euo pipefail

# WP-SEC-2 & WP-SEC-5: Least-privilege installer for headless Linux ola-node.
# Runs as a dedicated non-root system user (`ola-node`) with 0700 data dir and 0600 credentials.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OLA_USER="ola-node"
DATA_DIR="/var/lib/ola-node"
CRED_DIR="/etc/ola-node"
SYSTEMD_DIR="/etc/systemd/system"

if [[ "$(id -u)" -eq 0 ]]; then
  if ! id -u "${OLA_USER}" >/dev/null 2>&1; then
    useradd --system --no-create-home --shell /usr/sbin/nologin "${OLA_USER}"
  fi
  install -d -m 0700 -o "${OLA_USER}" -g "${OLA_USER}" "${DATA_DIR}"
  install -d -m 0700 -o root -g root "${CRED_DIR}"
  install -m 0644 "${SCRIPT_DIR}/ola-node.service" "${SYSTEMD_DIR}/ola-node.service"

  echo "[ola-node] Place secrets with 0600 permissions in:"
  echo "  - ${CRED_DIR}/access-token"
  echo "  - ${CRED_DIR}/device-token"

  if command -v systemctl >/dev/null 2>&1; then
    systemctl daemon-reload
    systemctl enable --now ola-node.service
    echo "[ola-node] Installed and started hardened systemd service as non-root user '${OLA_USER}'."
  fi
else
  # Non-root fallback: user-scoped installation with strict 0700 data dir.
  USER_SERVICE_DIR="${HOME}/.config/systemd/user"
  USER_DATA_DIR="${HOME}/.ola-node"
  mkdir -p "${USER_SERVICE_DIR}" "${USER_DATA_DIR}"
  chmod 700 "${USER_DATA_DIR}"
  cp "${SCRIPT_DIR}/ola-node.service" "${USER_SERVICE_DIR}/ola-node.service"
  echo "[ola-node] Copied hardened unit template to ${USER_SERVICE_DIR}/ola-node.service (run as root for dedicated '${OLA_USER}' system service)."
fi
