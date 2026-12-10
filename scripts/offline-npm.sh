#!/bin/sh
# Offline npm helper for machines where `npm install` cannot reach the registry
# (e.g. behind a proxy that only lets plain downloads through).
#
#   scripts/offline-npm.sh get      list the tarballs of package-lock.json and
#                                   download them with wget (run where the
#                                   network is reachable)
#   scripts/offline-npm.sh install  load the tarballs into the npm cache and run
#                                   `npm ci --offline` (run on the isolated machine)
#
# Directory holding urls.txt and tarballs/ : $OFFLINE_DIR, default ./.offline
set -eu

DIR="${OFFLINE_DIR:-.offline}"

case "${1:-}" in
  get)
    mkdir -p "$DIR/tarballs"
    grep -o '"resolved": "[^"]*"' package-lock.json | cut -d'"' -f4 | sort -u > "$DIR/urls.txt"
    wget -i "$DIR/urls.txt" -P "$DIR/tarballs"
    ;;
  install)
    for tarball in "$DIR"/tarballs/*.tgz; do
      npm cache add "$tarball"
    done
    npm ci --offline --no-audit --no-fund
    ;;
  *)
    echo "usage: $0 get|install   (directory: \$OFFLINE_DIR, default ./.offline)" >&2
    exit 2
    ;;
esac
