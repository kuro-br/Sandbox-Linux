#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if [[ -z "${EXECUTOR_TOKEN:-}" ]]; then
  echo "ERRO: configure a variável secreta EXECUTOR_TOKEN no Render." >&2
  exit 1
fi

if [[ "${#EXECUTOR_TOKEN}" -lt 32 ]]; then
  echo "ERRO: EXECUTOR_TOKEN precisa ter pelo menos 32 caracteres." >&2
  exit 1
fi

TOKEN_FILE="/run/arena-terminal/executor-token"
printf '%s' "$EXECUTOR_TOKEN" > "$TOKEN_FILE"
chmod 600 "$TOKEN_FILE"

# O token não permanece no ambiente do processo Node nem nos comandos executados.
unset EXECUTOR_TOKEN

mkdir -p /workspace
chown -R 10001:10001 /workspace

exec node /app/server.js
