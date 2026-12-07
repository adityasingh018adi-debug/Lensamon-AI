# Evidence object storage

Phase 8. Alert snapshots (JPEG evidence) are stored in an S3-compatible bucket when `STORAGE_DRIVER=s3`.
The development default, `db`, keeps them in PostgreSQL. That is fine for a demo, but it bloats
backups in production.

## How it works

- **Keys are per client:** `tenants/<tenant id>/snapshots/<random uuid>.jpg`. The database enforces the
  prefix: a row cannot point at another client's key (`media_objects_key_tenant` check).
- **No public URLs, no pre-signed links.** The browser asks the API. The API checks the session, the
  client and (for viewers) the camera grant, and only then reads the object and streams it back. A
  wrong-client request returns 404 without touching the bucket (tested).
- **Deletion follows retention.** When a snapshot expires, or a client is erased, a database trigger
  queues the object key in `storage_deletions`. The worker deletes queued keys about once a minute,
  retrying with backoff. `StorageDeletionsFailing` alerts after repeated failures.
  Super Admin → System status shows what is waiting.
- Server-side encryption: set `S3_SERVER_SIDE_ENCRYPTION=AES256` (or `aws:kms`) on AWS. R2 and Spaces
  encrypt by default.

## Bucket set-up (AWS S3, `ap-south-1`; others are similar)

1. Create `lensmon-evidence-<company>` in `ap-south-1`. Turn on **Block all public access**.
2. Encryption: SSE-S3 (or SSE-KMS with a customer key).
3. Versioning is optional. If it is on, add a lifecycle rule that **expires non-current versions after
   7 days**, otherwise deleted evidence lingers and retention promises are broken.
4. Create an IAM user (or role) for the app, limited to this bucket:

```json
{ "Version": "2012-10-17", "Statement": [
  { "Effect": "Allow", "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"], "Resource": "arn:aws:s3:::lensmon-evidence-<company>/tenants/*" },
  { "Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": "arn:aws:s3:::lensmon-evidence-<company>" } ] }
```

5. Put the keys in `deploy/.env` (`S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`) or as `_FILE` secrets.
   Restart api and worker. Super Admin → System status → *Object storage* must read **Healthy**.

Other providers:
- Cloudflare R2: `S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com`, `S3_REGION=auto`.
- DigitalOcean Spaces: `S3_ENDPOINT=https://blr1.digitaloceanspaces.com`.
- Self-hosted SeaweedFS (`--profile storage`): `S3_ENDPOINT=http://seaweedfs:8333`, `S3_FORCE_PATH_STYLE=true`,
  with the identities in `deploy/seaweedfs-s3.json` (copy the example). Put its volume on a disk that is
  itself backed up: SeaweedFS keeps a single copy.

In production the API refuses a plain `http://` endpoint unless it is a private service name such as `seaweedfs`.

## Sizing

The load test stored 12,394 snapshots of 60 KB in 60 s (12 MB/s) without errors. Typical real
snapshots are 50–150 KB. Expect about `alerts per day × 100 KB × retention days`. Example: 1,000
alerts/day kept 30 days ≈ 3 GB.

## Moving existing snapshots from the database

Switching `STORAGE_DRIVER` from `db` to `s3` affects **new** snapshots. Old ones stay in PostgreSQL
and are still served; they expire through normal retention. No migration step is needed.

## Backups of evidence

Evidence is not in the database dump. If losing it would matter beyond the retention period, turn on
bucket versioning (with the non-current expiry above) or provider replication to a second region.
