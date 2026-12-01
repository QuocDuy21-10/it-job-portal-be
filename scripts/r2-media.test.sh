#!/bin/sh
# Self-check for r2-media.sh with local folders in place of the bucket and the offsite remote.
# Needs rclone and GNU or busybox date:  docker run --rm -v "$PWD:/app" --entrypoint sh rclone/rclone /app/scripts/r2-media.test.sh
set -eu
SCRIPT="$(cd "$(dirname "$0")" && pwd)/r2-media.sh"
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
export MEDIA_SOURCE="$T/bucket"
DEST="$T/offsite/media"
TODAY=$(date +%F)
fail() { echo "FAIL: $1" >&2; exit 1; }

mkdir -p "$T/bucket/company" "$T/bucket/avatar"
echo logo > "$T/bucket/company/logo.webp"
echo face > "$T/bucket/avatar/face.jpg"

sh "$SCRIPT" backup "$DEST" >/dev/null
[ "$(cat "$DEST/company/logo.webp")" = logo ] || fail "backup did not copy"

rm "$T/bucket/avatar/face.jpg"
sh "$SCRIPT" backup "$DEST/" >/dev/null
[ ! -e "$DEST/avatar/face.jpg" ] || fail "removed object still in the mirror"
[ "$(cat "$DEST-deleted/$TODAY/avatar/face.jpg")" = face ] || fail "removed object not kept"

mkdir -p "$DEST-deleted/2000-01-01" "$DEST-deleted/notes"
echo old > "$DEST-deleted/2000-01-01/old.jpg"
echo keep > "$DEST-deleted/notes/keep.txt"
sh "$SCRIPT" backup "$DEST" >/dev/null
[ ! -e "$DEST-deleted/2000-01-01/old.jpg" ] || fail "expired folder not purged"
[ -e "$DEST-deleted/$TODAY/avatar/face.jpg" ] || fail "recent folder purged"
[ -e "$DEST-deleted/notes/keep.txt" ] || fail "folder that is not a date was purged"

mv "$T/bucket" "$T/saved" && mkdir "$T/bucket"
if sh "$SCRIPT" backup "$DEST" >/dev/null 2>&1; then fail "mirrored an empty bucket"; fi
[ -e "$DEST/company/logo.webp" ] || fail "empty bucket wiped the mirror"

if sh "$SCRIPT" backup "$T/offsite/new" >/dev/null 2>&1; then :; else fail "empty bucket and empty mirror must pass"; fi

if echo no | sh "$SCRIPT" restore "$DEST" >/dev/null 2>&1; then fail "restore ran without yes"; fi
mkdir -p "$T/bucket/company" && echo newer > "$T/bucket/company/logo.webp"
echo banner > "$DEST/company/banner.webp"
echo yes | sh "$SCRIPT" restore "$DEST" >/dev/null
[ "$(cat "$T/bucket/company/logo.webp")" = newer ] || fail "restore overwrote an existing object"
[ "$(cat "$T/bucket/company/banner.webp")" = banner ] || fail "restore did not copy a missing object"

echo "r2-media.sh: all checks passed"
