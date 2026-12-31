# Labelling guide: PPE and handwashing (stage P2)

This guide is for the people who label footage for the PPE and hand-hygiene modules
(`05-ppe-and-hygiene-plan.md`). The rules keep labels consistent between people and sites, so that the
evaluation numbers mean something. Follow it exactly. If a case is not covered, write it down in the
"unclear cases" sheet and skip that item. Never guess.

## Before you start

* **Consent and source.** Only label footage listed in the data register. Each entry must have a site, dates, the
  customer's written consent, and confirmation that CCTV signage and staff notices were in place. Footage from
  anywhere else must not be opened.
* **Keep it on approved storage.** Use the labelling server (CVAT or Label Studio) only. Do not copy clips to
  laptops, phones, chat or email.
* **No identities.** Never record names, employee numbers or anything that says who a person is. Labels describe
  what is visible, not who it is.
* **Split by site before labelling.** One site is the held-out test site. Its clips go only into the test set,
  are labelled by two people, and are never used for training.

## Frames and tools

* Extract frames from the camera's **sub-stream resolution** (the resolution Lensmon analyses):
  `ffmpeg -i clip.mp4 -vf fps=1 frames/%05d.jpg` for PPE. Handwashing is labelled on the video itself
  (see below).
* Export PPE labels in YOLO format. Export handwashing labels as CSV: `clip, start_s, end_s, label`.

## PPE: one box per person, with attributes

Draw a box around **each person whose head is at least about 60 px tall**. Smaller people are not labelled and
must not be counted as missing PPE. Then set every attribute:

| Attribute | Values | Rules |
|---|---|---|
| `mask` | `yes` / `no` / `not_visible` | `yes` only if the mask covers the nose and mouth. A mask under the chin is `no`. Face turned away is `not_visible`. |
| `hairnet` | `yes` / `no` / `not_visible` | A hairnet, bouffant cap or hood that covers the hair. A baseball cap alone is `no`, unless the site's rule says caps count (see the site sheet). |
| `cap` | `yes` / `no` / `not_visible` | A kitchen cap or baseball cap without a hairnet. Never `yes` together with `hairnet`. |
| `shoes` | `yes` / `no` / `not_visible` | Closed kitchen shoes on both feet. Slippers, sandals and bare feet are `no`. |
| `gloves` | `yes` / `no` / `not_visible` | Both visible hands gloved means `yes`. One bare visible hand means `no`. Hands hidden means `not_visible`. |
| `uniform` | site code (for example `A`, `B`) / `none` / `not_visible` | Use the uniform codes from the site sheet, which has a photo for each code. |
| `occluded` | `yes` / `no` | More than half the person is hidden. |

* `not_visible` is not the same as `no`. A missed `not_visible` turns into a false alarm in the evaluation, so
  use it whenever you cannot actually see the item.
* Night or IR frames: label them the same way, but tick `night` on the frame. Results are reported
  separately for night frames.

## Handwashing: time segments on the sink camera

Watch each sink visit at normal speed and mark segments on the timeline:

| Label | When |
|---|---|
| `washing` | Both hands are under the water or soaped **and rubbing against each other**. |
| `rinsing_only` | Hands under the water without rubbing (a quick rinse). |
| `soap` | Taking soap or sanitiser; hands are not yet rubbing. |
| `not_under_water` | At the sink, hands visible, doing something else (for example filling a bottle or washing an object). |
| `no_hands` | Nobody's hands are in the sink zone. |

Then add one row per visit:
* `visit_start` and `visit_end`;
* `total_washing_s`, the sum of the `washing` segments;
* `outcome`: `complete` if `total_washing_s` is at least the site's minimum (default 20 s); `incomplete` if
  there was some washing but less than that; `no_wash` if there was none;
* `gloves_on`: `yes` / `no`.

* **Two people at one sink** are labelled as two visits. Each visit follows one pair of hands.
* Washing an object (a utensil, a tool) is `not_under_water`, never `washing`.
* If the hands leave the view for more than 3 s, end the segment there.

## Quality checks

* **Overlap.** 10% of the training clips and the whole test site are labelled by two people. For the test set,
  disagreements are settled by a third person.
  - Target agreement: 95% on PPE attributes (ignoring `not_visible` pairs);
  - Target agreement: ±2 s on `total_washing_s`.
* **Spot checks.** Each day the lead reviews 20 random items per labeller and records any errors.
* **Counts per site.** Keep a running count of examples per attribute value. Section 6 of the plan gives the
  minimums.
