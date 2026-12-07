#!/usr/bin/env bash
#
# Ship the relay's database snapshots off the instance.
#
# The relay already writes a consistent snapshot (SQLite VACUUM INTO) into
# BACKUP_DIR every few minutes, which protects against a corrupted database.
# It does not protect against losing the instance, because it is on the same
# disk. This does.
#
# Lightsail instances cannot use IAM roles — that is EC2 — so this needs an
# IAM user's access key stored on the box. See DEPLOY-LIGHTSAIL.md step 9 for
# a policy scoped to one bucket prefix.
#
# Run it by hand once before trusting the cron job; an IAM mistake should
# surface now rather than on event day:
#
#   sudo -u pks8golf S3_BUCKET=your-bucket /opt/pks8golf/deploy/backup-to-s3.sh
#
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/lib/pks8golf/backups}"
: "${S3_BUCKET:?S3_BUCKET is not set — see DEPLOY-LIGHTSAIL.md step 9}"
PREFIX="${S3_PREFIX:-pks8golf}"

if [[ ! -d "$BACKUP_DIR" ]]; then
	echo "no backup directory at $BACKUP_DIR — is the relay running, and is BACKUP_DIR set?" >&2
	exit 1
fi

# Nothing to do is not a failure; it means the relay has not written a
# snapshot yet.
if [[ -z "$(find "$BACKUP_DIR" -type f -print -quit)" ]]; then
	echo "no snapshots yet in $BACKUP_DIR"
	exit 0
fi

aws s3 sync "$BACKUP_DIR" "s3://${S3_BUCKET}/${PREFIX}/" --only-show-errors

# Keep the disk from filling. Anything older than a day is in S3 already, and
# bucket versioning holds the history.
find "$BACKUP_DIR" -type f -mtime +1 -delete

echo "synced $(find "$BACKUP_DIR" -type f | wc -l) snapshot(s) to s3://${S3_BUCKET}/${PREFIX}/"
