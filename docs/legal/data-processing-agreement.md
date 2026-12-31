# Data Processing Agreement (DRAFT)

> **DRAFT — not reviewed by a lawyer.** Between the Customer (**Data Fiduciary**) and Lensmon AI (**Data Processor**) under s. 8(2) of the Digital Personal Data Protection Act, 2023.

## 1. Subject matter
Lensmon AI processes personal data on the Customer's behalf only to provide the service described in the Terms of Service.

## 2. Nature, purpose and data

| | |
|---|---|
| **Purpose** | Camera connection and health monitoring, live viewing, AI detection of object classes per the Customer's rules, alerts, reports, user management, support. |
| **Data Principals** | People within the view of the Customer's cameras (staff, visitors, customers, the public); the Customer's users. |
| **Personal data** | Video frames sampled for analysis; snapshots attached to alerts; detection metadata (class, confidence, box, time); users' names, emails, phone numbers, sign-in and activity logs. No biometric identifiers are produced. |
| **Duration** | The term of the subscription plus the retention and erasure periods in section 8. |

## 3. Instructions
Lensmon AI processes the data only on the Customer's documented instructions. These are:
- this agreement;
- the configuration the Customer makes in the product (cameras, rules, zones, users, retention options where offered).

Lensmon AI tells the Customer if it believes an instruction breaks the law.

## 4. Confidentiality
Lensmon AI staff with access to customer data are bound by confidentiality. Lensmon AI staff do not view camera footage except:
- to provide support the Customer requested; or
- where required by law.

Every staff action on a customer account is recorded in the audit log.

## 5. Security measures (technical and organisational)
- **Tenant isolation.**
  - PostgreSQL row-level security on every customer table. The application connects with a role that cannot bypass it.
  - Isolation and permission tests run on every build, including a suite that calls every API route as another company.
- **Encryption.**
  - TLS in transit (`[[confirm TLS termination in production]]`).
  - Camera passwords sealed with AES-256-GCM using versioned keys.
  - Two-factor secrets encrypted the same way.
  - Passwords hashed with Argon2id.
- **Access control.**
  - Roles and permissions are checked on the server for every request.
  - Viewers see only the cameras granted to them.
  - Two-factor sign-in is required for Lensmon AI staff, and can be required by the Customer for all its users.
- **Session security.**
  - HttpOnly, SameSite cookies with absolute and idle timeouts.
  - CSRF tokens and an Origin check on every state-changing request.
  - Account lockout after repeated failures; rate limits on sign-in and exports.
- **Application hardening.**
  - Strict Content-Security-Policy with per-request nonces.
  - Camera addresses that point to internal or private networks are refused (SSRF protection).
- **Logging.** Append-only audit log of administrative actions. The application cannot edit or delete it.
- **Dependencies.** Dependency vulnerability scanning runs in CI weekly and on every change.
- **People and process.** `[[Staff vetting, access reviews, incident response plan, backups and restore tests — to be documented.]]`

## 6. Sub-processors
The Customer authorises the following sub-processors:
- `[[cloud hosting provider and region]]`;
- `[[email provider]]`;
- Razorpay (payments, billing data only);
- browser push services (Google, Apple, Mozilla, Microsoft), only for users who turn on phone alerts; message content is end-to-end encrypted;
- browser speech services (for example Google or Apple), only for people who use voice commands. The browser sends it the sound; we neither receive nor store it.

Lensmon AI gives `[[30]]` days' notice of new sub-processors, and the Customer may object. Each sub-processor is bound by obligations no weaker than this agreement.

## 7. Personal data breaches
Lensmon AI notifies the Customer without undue delay, and in any case within `[[24]]` hours of becoming aware of a breach affecting the Customer's data. The notice includes:
- what happened;
- the data and people affected;
- likely consequences;
- the measures taken.

Lensmon AI helps the Customer meet its own duty to notify the Data Protection Board and affected Data Principals.

## 8. Retention, return and erasure
- **Defaults** (set by Lensmon AI; see the Privacy Policy):
  - snapshots 30 days;
  - AI events 90 days;
  - health checks 30 days;
  - notifications 180 days;
  - audit log 730 days.
- **Export.** The Customer can export its data at any time (Privacy & data → Download company data).
- **On deletion of the account:**
  - data stays restorable for 30 days;
  - it is then erased automatically from the live database;
  - invoices, payments and billing orders are kept for tax law.
- **Backups.** Backups containing the data expire within `[[x]]` days.
- **Removed users.** Their name, email and phone are anonymised 30 days after removal.

## 9. Assistance with Data Principal requests
Lensmon AI helps the Customer answer requests for access, correction, erasure and grievances:
- users can download their own data in the product;
- Client Admins can export company data and remove users;
- Lensmon AI support assists with anything else.

## 10. Audits
On reasonable notice, and no more than once a year, Lensmon AI provides information needed to demonstrate compliance. `[[Third-party audit reports, if any.]]`

## 11. Cross-border transfers
Data is hosted in `[[region]]`. Any transfer outside India complies with s. 16 of the DPDP Act and any restrictions notified under it.
