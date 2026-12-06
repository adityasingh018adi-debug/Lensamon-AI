# Legal drafts — NOT reviewed by a lawyer

> **Status: DRAFT. Needs review by a qualified Indian lawyer before any commercial use.**
> These documents were written by the engineering team to describe what the software actually does.
> They are not legal advice, and they are not complete. Placeholders are shown as `[[like this]]`.

| File | Purpose | Who signs / publishes |
|---|---|---|
| [privacy-policy.md](privacy-policy.md) | Privacy notice for the Lensmon AI website and service (DPDP Act 2023). | Published by Lensmon AI on `/privacy`. |
| [terms-of-service.md](terms-of-service.md) | Customer terms for the subscription service. | Accepted by each customer. |
| [data-processing-agreement.md](data-processing-agreement.md) | Lensmon AI processes camera data **on behalf of** the customer. Sets the instructions, security, sub-processors, breach notice and deletion. | Signed with each customer (or incorporated by reference into the terms). |
| [cctv-surveillance-policy-template.md](cctv-surveillance-policy-template.md) | Template the **customer** adapts and publishes for its own premises, plus CCTV signage text. | Each customer, for its own sites. |

## Questions for the lawyer (open)

1. **Roles under the DPDP Act 2023.** We describe the customer as the *Data Fiduciary* for camera footage and its own users' data, and Lensmon AI as its *Data Processor* (s. 8(2)). For visitor-facing data on our own website, account sign-up and billing, Lensmon AI is a Data Fiduciary. Is this split right?
2. **Lawful basis for CCTV.** Most customers will rely on "legitimate uses" (s. 7), for example employment-related purposes and the safety of premises, rather than consent from every person on camera. Which limbs apply to retail, offices and warehouses, and what notice must customers give?
3. **DPDP Rules, 2025.** Confirm which obligations are in force on the launch date (phased commencement), the breach-notice timelines to the Data Protection Board and to Data Principals, and the format of notices.
4. **Significant Data Fiduciary.** Could any customer (or Lensmon AI) be notified as one, and what would change (DPIA, audit, Data Protection Officer)?
5. **Children.** Cameras may record minors (for example shop visitors). The service does no identification or profiling. Is anything more needed under s. 9?
6. **Retention after deletion.** We keep invoices, payment records and billing orders after erasing a company, for GST and accounting (CGST Act s. 36: 72 months from the annual return due date; Companies Act s. 128: 8 years). Confirm periods.
7. **Audit logs.** Kept 730 days by default (minimum 365) for security. Confirm this is proportionate and how it interacts with erasure requests.
8. **Cross-border transfer** (s. 16). Hosting region is `[[region]]`. Email and payment providers may process data outside India. Check against any restricted-country notification.
9. **Liability cap, indemnities, governing law, jurisdiction and dispute resolution** in the terms.
10. **Grievance Officer** name, address, email and response time (to be published).
11. **Workplace monitoring.** State-specific labour or shops-and-establishments rules, and any union or works-council consultation customers may need.
12. **Audio.** The product does not record audio. Should the terms forbid customers from enabling it on their own devices in a way that sends audio to us?

## What the software enforces (facts for the lawyer)

- Each company's data is isolated by PostgreSQL row-level security. Isolation is tested on every build, including a penetration-style suite that calls every API route as another company.
- Camera passwords are encrypted (AES-256-GCM) and never shown again after they are saved.
- No facial recognition or biometric identification is built in. Detections are object classes (person, vehicle, …) only.
- Two-factor sign-in (TOTP): required for Lensmon AI staff; each company can require it for all its users.
- Retention defaults (platform settings, changeable by Lensmon AI):
  - raw health checks 30 days;
  - AI detection events 90 days;
  - snapshots 30 days;
  - notifications 180 days;
  - login attempts 90 days;
  - audit log 730 days;
  - removed users anonymised after 30 days;
  - deleted company restorable for 30 days, then erased (except tax records).
- Self-service data export:
  - Client Admins can download all company data;
  - every user can download their own personal data.
- Company deletion is requested in the app. It creates an urgent ticket for Lensmon AI, which confirms the request with the customer before deleting.
