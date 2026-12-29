#!/bin/sh
# Build the unpacked IntraNet bar extension for a concrete hub.
#
#   sh extension/build.sh <hub-host> <domain> [outdir]
#   e.g. sh extension/build.sh intranet.example.org example.org
#
# The checked-in sources carry __HUB_HOST__ / __HUB_DOMAIN__ placeholders instead of a
# concrete internal domain (security review F-05: no internal naming baked into a
# distributed artifact). This copies bar.js, manifest.json and shell.css into
# <outdir> (default ~/.local/share/intranet-bar-ext) with the placeholders filled in.
set -eu

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
hub=${1:-}
domain=${2:-}
out=${3:-"$HOME/.local/share/intranet-bar-ext"}
if [ -z "$hub" ] || [ -z "$domain" ]; then
    echo "usage: sh extension/build.sh <hub-host> <domain> [outdir]" >&2
    exit 2
fi
case "$hub$domain" in
    *[!a-z0-9.-]*)
        echo "build.sh: host and domain must be bare hostnames (letters, digits, dots, hyphens)" >&2
        exit 2
        ;;
esac

mkdir -p "$out"
for f in bar.js manifest.json shell.css; do
    sed -e "s/__HUB_HOST__/$hub/g" -e "s/__HUB_DOMAIN__/$domain/g" "$here/$f" > "$out/$f"
done
echo "built $out (hub: https://$hub, domain: $domain)"
