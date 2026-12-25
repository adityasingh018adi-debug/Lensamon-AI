# Launch checklist

For the first pilot on a single Hostinger VPS (database and storage on the server), follow
`hostinger-vps.md`. The "Required" lines below still apply before paying customers.

Tick each line with a date and initials. **Do not take paying customers until every "Required" line
is done.** Lines marked *(owner)* need a business decision, an account or a signature that engineering
cannot provide.

## Required

### Accounts and legal *(owner)*
- [ ] Domain bought; DNS for the app and video domains (`deployment.md` §2)
- [ ] Cloud account in an India region; billing alerts set
- [ ] Managed PostgreSQL 16 with PITR (7+ days), private network, TLS
- [ ] Email provider with SPF, DKIM, DMARC on the sending domain; test mail reaches Gmail and Outlook inboxes
- [ ] Razorpay account activated (KYC); live keys and live webhook; a ₹1 live payment and refund done
- [ ] Legal review of `docs/legal/` (privacy policy, terms, DPA, CCTV policy template); placeholders filled; Grievance Officer named
- [ ] Company GSTIN and invoice details entered (Super Admin → Billing → Set-up)
- [ ] External penetration test by an independent firm; findings fixed or accepted in writing

### Server
- [ ] `./setup.sh` reports complete; `deploy/.env` is `chmod 600` and backed up in the password manager
- [ ] `CREDENTIALS_ENCRYPTION_KEYS`, `SESSION_SECRET` and the age private key stored offline (two people know where)
- [ ] Firewall: only 22 (your IP), 80, 443 tcp/udp, 8189/udp, 8554 (or 8322) open; Grafana only through SSH
- [ ] `https://<domain>/api/health` all `ok`; HTTP→HTTPS redirect; `/api/internal/*` returns 404 from outside
- [ ] SSL Labs grade A or better for both domains
- [ ] Super Admin created with 2FA; recovery codes stored offline; the second admin account (if any) also has 2FA
- [ ] Super Admin → System status: all dependencies healthy, migrations at the latest file, every queue *On schedule*
- [ ] `DEMO_MODE` is off (the API refuses to start in production otherwise)

### Data safety
- [ ] Nightly backup cron installed; `BACKUP_PING_URL` alerts when a night is missed
- [ ] Backup bucket in a separate account or with separate keys; lifecycle 35 days
- [ ] **Restore drill run on the production setup and recorded** (`backup-recovery.md`), including signing in to an app pointed at the restored database
- [ ] PITR restore tried once in the provider console (into a new instance, then deleted)
- [ ] Evidence bucket private, encrypted, least-privilege keys; versioning with non-current expiry, or a written decision not to (`object-storage.md`)
- [ ] All evidence keys referenced by `media_objects` exist in the bucket (spot-check 20)

### Monitoring
- [ ] `--profile monitoring` running; the Grafana dashboard has data in every panel (including blackbox and node exporters, untested in the lab)
- [ ] Alertmanager email delivers: trigger a test alert (stop the worker for 10 minutes)
- [ ] Outside uptime check on `/api/health` paging a phone
- [ ] `SENTRY_DSN` set; a test error arrives with no personal data in it

### Product checks on the live system
- [ ] A test client: add a real camera (direct and via Edge), live view on mobile data (TURN if needed)
- [ ] AI on one camera: a person walking past creates an alert, a snapshot and an email within a minute
- [ ] Subscription: checkout, invoice PDF, webhook, renewal reminder email
- [ ] Support ticket round trip; privacy data export and deletion request
- [ ] Load test on the production server before the first big customer (`load-test-2026-12.md`, against a scratch copy, never the live database)

## Recommended within the first month
- [ ] Second API container (`--scale api=2`) once traffic warrants it
- [ ] GPU node tested and measured, if AI-heavy plans are sold (`deployment.md` §10)
- [ ] Monthly restore drill in the calendar; quarterly key and password review
- [ ] Status page for customers
