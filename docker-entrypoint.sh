#!/bin/sh
# Runs on every container start (nginx image runs everything in /docker-entrypoint.d).
# If ANILIST_CLIENT_ID is set, it overrides the client id in config.js.
set -e

CID="${ANILIST_CLIENT_ID:-}"
[ -z "$CID" ] && exit 0

case "$CID" in
  *[!0-9]*)
    echo "ANILIST_CLIENT_ID must be a number, ignoring it" >&2
    exit 0
    ;;
esac

printf 'window.APP_CONFIG = { clientId: "%s" };\n' "$CID" > /usr/share/nginx/html/config.js
