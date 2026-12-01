#!/bin/sh
# Mirror the R2 media bucket (uploaded images) to an rclone destination, or put it back.
#   ./scripts/r2-media.sh backup  gdrive-crypt:job-portal-be-media   # nightly, called by backup-mongo.sh
#   ./scripts/r2-media.sh restore gdrive-crypt:job-portal-be-media   # copy missing objects back
# Objects that left the bucket move to <destination>-deleted/<date> and are purged after 30 days,
# the same retention as the other offsite backups. Backup only reads from the bucket.
set -eu
cd "$(dirname "$0")/.."
USAGE="usage: $0 backup|restore <rclone destination>"
MODE="${1:?$USAGE}"
REMOTE="${2:?$USAGE}"
REMOTE="${REMOTE%/}"
ENV_FILE="${ENV_FILE:-.env.production}"
RETENTION_DAYS=30

# Value of KEY in the env file, without surrounding quotes.
setting() {
  value=$(sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | tr -d '\r' | sed "s/^[\"']//; s/[\"']\$//")
  [ -n "$value" ] || { echo "$1 is not set in $ENV_FILE" >&2; exit 1; }
  printf '%s' "$value"
}

# MEDIA_SOURCE replaces the bucket in scripts/r2-media.test.sh.
if [ -n "${MEDIA_SOURCE:-}" ]; then
  BUCKET_PATH="$MEDIA_SOURCE"
else
  BUCKET=$(setting R2_MEDIA_BUCKET)
  ACCOUNT=$(setting R2_ACCOUNT_ID)
  # An rclone remote defined only in the environment: the keys stay out of arguments and rclone.conf.
  RCLONE_CONFIG_R2MEDIA_ACCESS_KEY_ID=$(setting R2_ACCESS_KEY_ID)
  RCLONE_CONFIG_R2MEDIA_SECRET_ACCESS_KEY=$(setting R2_SECRET_ACCESS_KEY)
  RCLONE_CONFIG_R2MEDIA_ENDPOINT="https://$ACCOUNT.r2.cloudflarestorage.com"
  RCLONE_CONFIG_R2MEDIA_TYPE=s3
  RCLONE_CONFIG_R2MEDIA_PROVIDER=Cloudflare
  RCLONE_CONFIG_R2MEDIA_REGION=auto
  # The token is scoped to objects, so rclone must not try to look up or create the bucket.
  RCLONE_CONFIG_R2MEDIA_NO_CHECK_BUCKET=true
  export RCLONE_CONFIG_R2MEDIA_ACCESS_KEY_ID RCLONE_CONFIG_R2MEDIA_SECRET_ACCESS_KEY \
    RCLONE_CONFIG_R2MEDIA_ENDPOINT RCLONE_CONFIG_R2MEDIA_TYPE RCLONE_CONFIG_R2MEDIA_PROVIDER \
    RCLONE_CONFIG_R2MEDIA_REGION RCLONE_CONFIG_R2MEDIA_NO_CHECK_BUCKET
  BUCKET_PATH="r2media:$BUCKET/images"
fi

case $MODE in
  backup)
    # Assigned on its own line so a listing error stops the script instead of looking like an empty bucket.
    files=$(rclone lsf --recursive --files-only "$BUCKET_PATH")
    if [ -z "$files" ]; then
      if [ -n "$(rclone lsf --recursive --files-only "$REMOTE" 2>/dev/null)" ]; then
        echo "Refusing to mirror: the bucket lists no objects but $REMOTE has some" >&2
        exit 1
      fi
      echo "media: nothing to back up"
      exit 0
    fi
    rclone sync "$BUCKET_PATH" "$REMOTE" --use-server-modtime --backup-dir "$REMOTE-deleted/$(date +%F)"
    # Purged by folder date: a moved file keeps its old modification time, so --min-age cannot be used.
    cutoff=$(date -d "@$(($(date +%s) - RETENTION_DAYS * 86400))" +%Y%m%d)
    for day in $(rclone lsf --dirs-only "$REMOTE-deleted" 2>/dev/null); do
      day=${day%/}
      case $day in
        [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9])
          if [ "$(printf '%s' "$day" | tr -d -)" -lt "$cutoff" ]; then rclone purge "$REMOTE-deleted/$day"; fi
          ;;
      esac
    done
    echo "media: $(printf '%s\n' "$files" | wc -l | tr -d ' ') objects mirrored to $REMOTE"
    ;;
  restore)
    printf 'Copy the objects in %s into the media bucket (existing objects are kept)? Type yes: ' "$REMOTE"
    read -r ANSWER
    [ "$ANSWER" = yes ] || { echo "Aborted"; exit 1; }
    rclone copy "$REMOTE" "$BUCKET_PATH" --ignore-existing \
      --header-upload "Cache-Control: public, max-age=31536000, immutable"
    echo "media: restored from $REMOTE"
    ;;
  *)
    echo "$USAGE" >&2
    exit 64
    ;;
esac
