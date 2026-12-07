# Backup job image: PostgreSQL 16 client tools, age and the AWS CLI (works with any S3-compatible store).
FROM postgres:16-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends age awscli curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY backup.sh restore-drill.sh /usr/local/bin/
RUN useradd --system --uid 10002 backup && mkdir -p /backups && chown backup /backups
USER backup
VOLUME /backups
ENTRYPOINT ["/usr/local/bin/backup.sh"]
