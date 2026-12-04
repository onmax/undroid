#!/bin/sh
# Restore platform-signed Trebuchet and install Undroid Home as the default
# HOME activity.
set -e
root=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd)
web=$root/run
tdata=$root/.build/tmp-data
[ -f "$web/system.img" ] || { echo "missing $web/system.img" >&2; exit 1; }
[ -f "$web/system.img.full" ] || { echo "missing $web/system.img.full" >&2; exit 1; }
[ -f "$tdata/Trebuchet.orig.apk" ] || { echo "missing Trebuchet.orig.apk" >&2; exit 1; }

docker run --rm \
  -v "$root:/src" \
  -v "$web:/img" \
  -v "$tdata:/tdata" \
  undroid-kernel-build bash /src/scripts/install-home-launcher.docker.sh
