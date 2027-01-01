# Lensmon AI: PPE and hand-hygiene modules (plan, not built)

Status: **planned**. The detection itself is not implemented. The product, the website and sales material must not
offer these modules until the evaluation in section 7 passes. The demo may show them only under the
"Demo — sample data" label.

Modules covered:

| Module | What it reports |
|---|---|
| Mask | A person in a "mask required" zone without a face mask |
| Hairnet / cap | A person in a food or clean zone with uncovered hair |
| Gloves | A person handling product without gloves |
| Uniform | A person not wearing the site's uniform (colour or type set per site) |
| Handwashing | Whether people entering a production area washed their hands properly, within a configurable time (default 30 min) |

## 1. Principles carried over from the brief

* **Real recognition only.** Handwashing is recognised from the hand movements themselves (both hands under
  water, rubbing, for a minimum duration). Standing near a sink does not count.
* **No facial recognition and no identity.** Compliance is measured per zone and per track, not per named
  employee. Anything that links one person across cameras is opt-in, off by default and needs a privacy
  assessment (section 4).
* **Licensed models only.** Every model is registered in `services/ai/models/models.json` with its licence and
  SHA-256. The service already refuses unregistered models.
* **No accuracy claims before the field evaluation.** This is the same rule as `ai-evaluation.md`.

## 2. Camera placement decides what is possible

PPE and hand actions are small details, so general overview cameras (for example the BHIWANDI truck-yard
views) **cannot** do this reliably, at any model quality.

| Module | Camera needed | Minimum size in frame |
|---|---|---|
| Mask, hairnet | Facing the entry to the clean or production area, 2–4 m away, at head height or slightly above | Head ≥ 60 px tall on the sub-stream |
| Uniform | Same camera, or any camera that shows the full body | Person ≥ 150 px tall |
| Gloves | Over the work table or packing line | Hands ≥ 40 px |
| Handwashing | **Directly above or in front of each sink**, showing both hands and the tap | Hands ≥ 40 px, 10–15 fps |

The first site survey therefore lists the entries, sinks and work tables per branch, and proposes cameras for
them. The setup wizard will check the resolution and frame rate of the chosen camera before letting a module
be switched on.

## 3. How detection works (builds on the existing pipeline)

```
sub-stream → sampler → person detector (YOLOX, existing) → tracker (existing)
                           │
                           ├─ PPE: person crop → PPE classifier (multi-label) → vote over the track → PPE rule
                           │
                           └─ Sink zone: hand keypoints per frame → 2–4 s windows → washing classifier
                                         → wash events (start, end, duration) → hygiene rule
```

**PPE classifier**
* A small image model on person and head crops. It has multi-label outputs (mask, hairnet or cap, gloves,
  uniform A/B/none) and runs at 2–3 fps per tracked person.
* A violation needs the same result on most frames of a track for a minimum time (default 3 s). This reuses the
  rule engine's min-duration and cooldown logic, so one person produces one alert, not one per frame.
* Uniform is set up per site from 20–50 example crops the customer marks as "our uniform". This is
  fine-tuning or a nearest-example classifier on embeddings of clothing only, never of faces.

**Handwashing recogniser**
* A hand-keypoint model runs on the sink zone only.
* A small temporal model (a 1-D convolution or GRU over keypoint sequences plus a low-resolution crop stream)
  classifies each 2–4 s window as *washing*, *rinsing only*, *hands not under the water* or *no hands*.
* A wash counts when washing windows add up to at least the site's minimum (default 20 s, following WHO
  guidance; configurable). Rinsing without rubbing is reported separately as an "incomplete wash".
* Later: a score for which of the WHO steps were covered. This is not in the first release.

**Candidate models.** Every one needs its licence confirmed at download and recorded in `models.json`.
* Detector: the existing YOLOX (Apache-2.0), or RT-DETR (Apache-2.0).
* Hand and body keypoints: RTMPose / MMPose (Apache-2.0).
* Temporal model and PPE head: trained by us on our labelled data, so we own them.
* **Not allowed:** Ultralytics YOLOv5/v8/v11 weights or code (AGPL-3.0), unless an enterprise licence is
  bought. The same goes for any dataset or model whose licence forbids commercial use.

## 4. The 30-minute handwashing rule without identifying people

The rule says that someone entering the production area must have washed their hands within the last N
minutes. Checking this needs the system to know that the person at the door is the person who was at the
sink. Lensmon will not use faces. The options, in order of privacy risk:

| Option | How it works | Privacy | When to use |
|---|---|---|---|
| **A. Compliance rate per zone (default)** | Count entries to the area and completed washes at its sinks per period. Report the ratio and alert when it drops below the target (for example fewer washes than entries over 30 min). | No identity at all | Every site; first release |
| **B. One-camera sequence** | If the sink and the entry door are in the same camera view, the tracker follows the person from sink to door. The alert is "entered without washing" or "washed more than 30 min ago". | Track only, deleted after the event | Sites where the layout allows it |
| **C. Badge tap** | The entry already has a badge, QR or RFID reader. Lensmon pairs a tap with a wash event at the sink next to the reader. | Uses an ID the employer already holds; needs a policy | Larger customers who ask for per-person reports |
| **D. Short-term appearance matching across cameras** | Clothing-only embeddings, kept on site for at most N minutes, never stored or shown. | Highest risk. Off by default; needs a DPDP assessment and signage. | Only if A–C are not enough and the customer opts in in writing |

The first release ships A and B. C and D are later options and need separate approval.

## 5. Data model and API changes (when built)

* `ai_rules.rule_type` gains `ppe` and `hand_hygiene`. Each rule's settings hold the required items (for
  example mask + hairnet), the minimum wash seconds, the time window (default 30 min), the target compliance
  rate and the linked sink and entry zones.
* There is a new table `hygiene_events`: tenant, camera, zone, start, end, duration, result
  (complete/incomplete), track id and confidence. It has RLS like every tenant table, and retention follows
  the tenant's privacy settings.
* A compliance rollup (hourly per zone) feeds the dashboard and reports: wash rate, PPE compliance %, and the
  top missing items.
* **Entitlements:** the modules are plan features (`features.ppe`, `features.hand_hygiene`) checked by the
  API. They are never hardcoded and never trusted from the browser.
* Alerts reuse the existing alerts centre with false-alarm marking. The evidence snapshot is blurred above the
  shoulders by default.

## 6. Data needed (from the owner and pilot customers)

| Purpose | Amount | Notes |
|---|---|---|
| PPE training and test | ~5,000 labelled person crops per item (with and without), from at least 3 sites | Frames extracted at 1 fps from consented footage; labelled in CVAT |
| Handwashing training | 300+ washes and 300+ non-wash sink visits, recorded from the planned sink cameras | Include rinse-only and partial washes, gloves on and off, different staff |
| Held-out test set | A different site from training: 4+ hours per module | Never used for training |

Consent: footage only from premises the customer controls, with CCTV signage and staff informed. Staff who
are recognisable must have been told how the footage is used for training.

Public datasets can help early experiments only if their licence allows commercial use. Check every
licence before download and record it, and do not rely on them for the final model.

## 7. Evaluation and release criteria

Measured on the held-out site, published in `ai-evaluation.md`, and agreed with the owner before release:

* **PPE:** precision ≥ 90% and recall ≥ 85% per item at the default threshold, and at most 3 false alerts per
  camera per day.
* **Handwashing:** ≥ 90% of real complete washes detected. At most 5% of rinse-only visits counted as
  complete. Wash duration within ±3 s.
* **30-minute rule (option A):** the compliance rate is within 5 points of a manual count over a full shift.
* Night or low light: measured separately. If it fails, the module is limited to well-lit hours in the UI.

## 8. Stages

| Stage | Output | Depends on |
|---|---|---|
| **P1. Site survey and cameras** | Camera list per site (entries, sinks, tables), resolution check in the wizard | Owner picks a pilot site (proposed: BHIWANDI, see `pilots/bhiwandi-pilot.md`) |
| **P2. Data collection and labelling** | Consented footage, labelling guide, labelled sets in section 6 | P1; labelling time or budget |
| **P3. PPE module** | Classifier, track voting, `ppe` rule type, compliance rollup, UI, tests | P2 (PPE part) |
| **P4. Handwashing recogniser** | Keypoints + temporal model, wash events, `hand_hygiene` rule (options A and B), UI, tests | P2 (sink part) |
| **P5. Field evaluation** | Section 7 report on a held-out site | P3, P4 |
| **P6. Release** | Plan entitlements switched on for paying customers | P5 passes |

## 9. Built so far (no footage needed)

| Part | Where |
|---|---|
| Module catalogue, `planned` until a Super Admin releases it with an active model of the right kind and an evaluation report (also enforced by a CHECK constraint) | migration `0016`, `apps/api/src/ai/modules.ts`, `PATCH /api/platform/ai-modules/:code`, Super Admin → AI modules |
| Rule types `ppe` and `hand_hygiene` with their settings (required items; minimum wash time, time window, target rate, optional entry zone). Refused with 409 `module_not_released` while planned. | `apps/api/src/ai/rules.ts`, rule editor ("coming later") |
| Plan features `ai_ppe` and `ai_hand_hygiene`. No plan includes them; the owner adds them when pricing the modules. "Everything in Business" covers the core types only. | `apps/api/src/ai/plan.ts` |
| The AI service is never sent rules of an unreleased module, and skips rule types it cannot evaluate instead of stopping the camera | `ai-internal.ts` assignments, `services/ai/lensmon_ai/worker.py` |
| Site survey (what each camera looks at) and a suitability check on the measured sub-stream: placement, online, resolution, frame rate, codec, plus a reminder to check framing by eye | `GET /api/tenant/ai/modules`, `PUT/DELETE /api/tenant/cameras/:id/placement`, AI set-up → PPE & hygiene readiness |
| `hygiene_events` table (no identity; opaque per-camera track reference), with RLS | migration `0016` |
| Labelling guide | `ai-labelling-guide.md` |
| Collecting and marking training photos (off until a Client Admin confirms staff were told; deleted after 180 days or on request; stops at 3,000 photos) | migration `0019`, `/api/tenant/training`, `workers/training.ts`, Kitchen hygiene → Teach AI |
| Tests | `apps/api/test/ai-modules.test.ts`, `services/ai/tests/test_rules.py` |

Built since (January 2027): clothing checks (cap or hairnet, uniform, shoes, mask, gloves) that a customer teaches with their own marked photos.
Kitchen hygiene → Teach AI trains each item and tests it on photos it did not learn from. It can be turned on only when it finds at least 85% of
missing items and at least 90% of what it reports is right, with at least 100 photos with and 100 without from 5 or more different hours
(`services/ai/lensmon_ai/clothing.py`, `apps/api/src/ai/clothing.ts`, migration `0031`). No item has been measured on a customer's photos yet.

Not built: the handwashing recogniser, writing `hygiene_events`, compliance
rollups and reports. These are stages P2–P5.

P3 and P4 can run in parallel once data exists. Work that does not need footage can start straight away:
* the rule types;
* the schema;
* the entitlements;
* the setup screens;
* the labelling guide;
* the camera-placement check.

## Feasibility measurement (31 December 2026)

How many marked photos does a first model need? Measured on a stand-in task, because no openly licensed hairnet or cap photos were found:
heads with and without a safety helmet (`Voxel51/hard-hat-detection`, CC0). Features from SigLIP 2 base (`google/siglip2-base-patch16-224`,
Apache-2.0, int8 ONNX) and a logistic classifier; 1,474 heads of at least 26 px, median 49 px, from 800 pictures. Average of 12 runs, tested on 200 pictures not used for training.

| Marked photos (half without) | Missing item caught | False alarms | Caught / false alarms when it speaks only if very sure |
|---|---|---|---|
| 50 | 87% | 16% | 75% / 9% |
| 100 | 89% | 13% | 77% / 6% |
| 200 | 91% | 10% | 79% / 4% |
| 400 | 92% | 8% | 82% / 3% |

About 28 ms per head on 4 CPU cores. **This is not the accuracy of the cap, uniform or shoes check**: a helmet is easier to see than a hairnet, and
the heads were given, not detected. It only shows that about 100 photos with and 100 without an item are enough for a first test. The check is
switched on for customers only after it is measured on their own marked photos.
