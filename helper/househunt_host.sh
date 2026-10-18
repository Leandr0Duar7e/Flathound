#!/bin/sh
# Chrome starts this (registered by install.sh). It runs the helper with the Python set as PYTHON in .env.
DIR="$(cd "$(dirname "$0")" && pwd)"
PYTHON="$(sed -n 's/^PYTHON=//p' "$DIR/../.env" 2>/dev/null | tail -n 1 | tr -d "\"'")"
exec "${PYTHON:-python3}" "$DIR/househunt_host.py" "$@"
