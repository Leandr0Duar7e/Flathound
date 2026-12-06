#!/bin/sh
# Builds dist/flathound-extension-v<version>.zip from extension/ as committed at HEAD,
# for "Load unpacked". The manifest "key" is kept, so the extension id (and the helper's
# allowed origin) stays the same.
set -e
cd "$(dirname "$0")/.."
VERSION="$(git show HEAD:extension/manifest.json | sed -n 's/.*"version": *"\([^"]*\)".*/\1/p')"
OUT="dist/flathound-extension-v$VERSION.zip"
mkdir -p dist
rm -f "$OUT"
# Committed files only (HEAD), so nothing local or uncommitted slips in.
git archive --format=zip -o "$OUT" HEAD extension
echo "$OUT"
unzip -l "$OUT"
