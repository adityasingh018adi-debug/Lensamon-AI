# Lensmon AI — Privacy Policy (DRAFT)

> **DRAFT — not reviewed by a lawyer. Do not publish as final.** See [README](README.md) for open questions.
> Last updated: `[[date]]` · Version `[[0.1-draft]]`

## 1. Who we are

Lensmon AI (`[[legal entity name, CIN, registered address]]`) provides a cloud service that connects to business CCTV cameras, checks camera health and raises AI-assisted alerts.

**Grievance Officer:** `[[name]]`, `[[email]]`, `[[postal address]]`. We acknowledge complaints within `[[x]]` days and aim to resolve them within `[[y]]` days.

## 2. Two different roles

| Data | Our role under the Digital Personal Data Protection Act, 2023 |
|---|---|
| Video, snapshots, detections and alerts from a customer's cameras; the customer's users and their activity | **Data Processor.** We act only on the instructions of the customer (the *Data Fiduciary*), under our [Data Processing Agreement](data-processing-agreement.md). If you appear on a customer's camera, contact that business first. |
| Visitors to our website; people who request a demo; customer account holders' sign-in, billing and support contact details | **Data Fiduciary.** This policy explains what we do. |

## 3. What we collect and why

| Category | Examples | Purpose | Basis |
|---|---|---|---|
| Account data | Name, work email, phone, role, company | Provide the service, sign-in, support | Contract with the customer; legitimate use |
| Security data | Sign-in times, IP address, browser, failed attempts, audit log of actions | Protect accounts, investigate misuse | Legitimate use (security) |
| Billing data | Company legal name, GSTIN, address, invoices, payment status (card details are handled by Razorpay, not stored by us) | Billing, tax compliance | Legal obligation; contract |
| Camera data (as Processor) | Camera name, location label, stream address, encrypted camera password, health checks, sampled video frames, detections, snapshots | Monitoring, alerts and reports as configured by the customer | Customer's instructions |
| Demo requests | Name, email, phone, company, message | Respond to the request | Consent (given in the form) |

We do **not**:
- perform facial recognition, biometric identification or emotion analysis;
- sell personal data, or use camera footage for advertising;
- use customer footage to train AI models, unless the customer has agreed in writing;
- record audio.

## 4. How long we keep data

| Data | Default period |
|---|---|
| Raw camera health checks | 30 days |
| AI detection events | 90 days |
| Alert snapshots | 30 days |
| Alerts and daily report summaries | While the customer account is active |
| Notifications (emails, in-app messages) | 180 days |
| Login attempts | 90 days |
| Audit log | 730 days (never less than 365) |
| Removed users' personal details | Anonymised 30 days after removal |
| Customer account after deletion | Restorable for 30 days, then erased |
| Invoices and payment records | As required by tax law (`[[confirm period]]`), also after deletion |
| Data of customers whose subscription ended | Reviewed after 90 days, then deleted on request or decision (`[[confirm practice]]`) |

## 5. Who we share data with

We share data only with service providers (sub-processors) that need it to run the service, under contracts that bind them to protect it:
- `[[cloud hosting provider, region]]`;
- `[[email delivery provider]]`;
- Razorpay (payments);
- the browser maker's push service (Google, Apple, Mozilla or Microsoft), only for people who turn on phone alerts. Messages are encrypted for the person's device;
- the browser maker's speech service (for example Google or Apple), only for people who use voice commands. The browser sends it the sound; we neither receive nor store it.

We disclose data to authorities only where Indian law requires it. The current list of sub-processors is kept at `[[URL]]`.

## 6. Security

- Each company's data is separated inside the database (row-level security), and the separation is tested automatically.
- Camera passwords are encrypted, and connections use HTTPS.
- Passwords are stored only as strong one-way hashes (Argon2id).
- Two-factor sign-in is available to every user, and required for our staff.
- Access to evidence is controlled by permissions and logged.

No system is perfectly secure. If a personal data breach occurs, we will inform affected customers and, where the law requires, the Data Protection Board of India and affected people, as required by the DPDP Act and Rules.

## 7. Your rights

Under the DPDP Act you may ask to:
- access a summary of your personal data;
- correct, complete or update it;
- erase it;
- nominate another person to exercise your rights.

You may also complain to our Grievance Officer, and then to the Data Protection Board of India.

How to exercise these rights:
- **Signed-in users:** download your own data from *Settings → Your data*.
- **Client Admins:** download the company's data from *Privacy & data*.
- **Anyone else:** write to the Grievance Officer.
- **People recorded on a customer's camera:** contact the business that operates the camera. We help that business answer your request.

## 8. Cookies

We use one strictly necessary cookie: the sign-in session, which is HttpOnly, Secure and SameSite. There are no advertising or analytics cookies (`[[update if analytics are added]]`).

## 9. Children

The service is for businesses, and accounts are not offered to children. Customers' cameras may record children in public areas. Lensmon AI does not identify, track or profile individuals.

## 10. Changes

We will notify customers of material changes at least `[[30]]` days in advance.
