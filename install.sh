#!/bin/sh
set -eu
case "$0" in
  *.sh)
    base=$(CDPATH='' cd -P "$(dirname "$0")" && pwd)
    if [ -f "$base/package.json" ]; then
      for ext in ts js; do
        entry="$base/cli/install.$ext"
        if [ -f "$entry" ]; then exec node --disable-warning=ExperimentalWarning "$entry" "$@"; fi
      done
    fi
    ;;
esac
export CYCLEPILOT_REPO="${CYCLEPILOT_REPO:-https://github.com/LeopoldinShenzhen/CyclePilot.git}"
work=$(mktemp -d "${TMPDIR:-/tmp}/cyclepilot-bootstrap-XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
git clone --quiet --depth 1 -- "$CYCLEPILOT_REPO" "$work"
node --disable-warning=ExperimentalWarning "$work/cli/install.ts" "$@"
