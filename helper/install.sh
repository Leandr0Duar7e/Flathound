#!/bin/sh
# Registers the HouseHunt helper with Chrome (native messaging). Re-run if you move this folder.
set -e
DIR="$(cd "$(dirname "$0")" && pwd)"
HOST_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"
EXTENSION_ID="febgggplffkaophmgopeljcmigdienmc" # fixed by the "key" in extension/manifest.json

[ -f "$DIR/../.env" ] || { echo "Missing .env: copy .env.example to .env and fill it in first."; exit 1; }
mkdir -p "$HOST_DIR" "$DIR/../logs"
chmod +x "$DIR/househunt_host.py" "$DIR/househunt_host.sh"
cat > "$HOST_DIR/com.househunt.reader.json" <<EOF
{
  "name": "com.househunt.reader",
  "description": "HouseHunt Reader helper",
  "path": "$DIR/househunt_host.sh",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXTENSION_ID/"]
}
EOF
echo "Registered com.househunt.reader -> $DIR/househunt_host.sh"
