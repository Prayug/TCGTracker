# Vision service: current status

As of 2026-12-18. Service version 2.0.0, contract version 1 (`CONTRACT.md`).

Short version: capture checks, geometry and the response contract are tested on
generated images. Grading accuracy on real cards is **not measured**, because
there is no real, labelled, held-out photo of a raw card anywhere in this
repository or its datasets. The models that would need such data stay
experimental and do not change any score.

## What runs

| Part | State | Notes |
| --- | --- | --- |
| Liveness, readiness | Works | `/health` is liveness only. `/readiness` reports the API, the vision pipeline, the reference index per game, each inference provider, OCR and the limits separately. |
| Startup | No download, no other process | Needs OpenCV, NumPy and Pillow. `pokemon-card-recognizer`, `ollama`, `torch` and `onnxruntime` are not needed to start or to grade. |
| Intake | Works | 12 MB per image, 40 MP decoded, 64 MB per request. EXIF orientation is applied, then EXIF and GPS are dropped. Photos are not written to disk. |
| Idempotency | Works | `X-Operation-Id` on capture checks, identify and grade. A repeat returns the stored result. In memory only, 15 minutes, 32 entries. |
| Capture checks | Works on generated photos | Framing, corners in frame, blur, resolution at card scale, glare, perspective, darkness, exposure, shadow, sleeve, top loader, slab. One correction with a region. |
| Centering | Measured with error bounds | From fitted outer and inner borders after perspective correction. Withheld for borderless art, for an unobserved cut edge and under a reflection. |
| Corners, edges | Classical detector, fixed band | Whitening length along the rim. The uncertainty is a fixed band (`heuristic-band`), not a calibrated one. Withheld on a pale table. |
| Surface | Withheld by default | The classical surface detector cannot tell printed lines from scratches. It runs in shadow mode. `SCANNER_SURFACE_MODE=active` is experimental. |
| Overall estimate | A range, no odds | `0.25 x mean + 0.75 x lowest` of the measured axes, lowered by flaws. No share per grade is stated (`overall.distribution` is withheld, `psaDistribution` is `[]`). |
| ONNX corners, edges, surface | Experimental, shadow | Trained on generated images only. Output is listed under `models` and changes nothing. |
| ONNX segmentation | Off | Not used. |
| Reference index | Built on demand | `build_reference.py` from the app's catalogue database or a JSONL export. Resumable, versioned, coverage per game and language. None ships. |
| OCR | Off | No engine installed. Identification reads typed or client-read hints, plus the artwork signature when the index has one. |
| Local LLM grader | Off | Separate route, off unless `SCANNER_ENABLE_LLM=1`. Never changes the photo grade. |

## Measured

Each number below comes from generated images or a synthetic catalogue. None of
it is evidence about real cards.

**Tests.** `python -m pytest tests`: 222 passed, 0 skipped (Python 3.13,
OpenCV 5.1, NumPy 2.5, onnxruntime 1.32). `grading-dataset`: 41 passed.

**Centering geometry**, generated card with a 3.0 mm left and 5.0 mm right
border (true ratio 62.5 / 37.5):

| Photo | Measured left-right | Stated interval |
| --- | --- | --- |
| Upright | 62.4 | 61.1 to 63.8 |
| Rotated 90, 180, 270 degrees | 62.5, 62.5, 62.4 | 61.1 to 63.8 |
| Tilted 12 and -15 degrees | 62.5 and 62.0 | 61.1 to 63.9 and 60.7 to 63.3 |
| Perspective 0.08 with a 4 degree tilt | 62.5 | 61.0 to 64.0 |

The true ratio is inside the stated interval in all 7 photos.

**Identification on typed evidence**, index built from the synthetic seed
catalogue (255 Pokemon prints in 4 sets, 144 One Piece prints in 2 sets). No
photo reading is involved. Command: `eval_identification.py --stride 1 --hold-out-every 2`.

| Game | Query | In the index | Result |
| --- | --- | --- | --- |
| Pokemon | number + name + set code | 255 | 255 matched correct |
| Pokemon | number + name | 255 | 255 ambiguous with the right print as the only candidate (nothing read fixes the set, so it waits for confirmation) |
| Pokemon | number only | 255 | 221 one candidate, 34 several with the right print among them |
| One Piece | number + name | 144 | 134 matched correct, 10 ambiguous with the right print among them (parallels sharing a code) |
| One Piece | number only | 144 | 126 one candidate, 18 several with the right print among them |

Cards from sets left out of the index (14 Pokemon queries from 2 sets, 18 One
Piece queries from 1 set), per query form:

| Game | number + name | number + name + set | number only | name only |
| --- | --- | --- | --- | --- |
| Pokemon | 14 unknown | 14 unknown | 14 ambiguous, none right | 13 unknown, 1 ambiguous |
| One Piece | 18 unknown | 18 unknown | 18 unknown | 5 unknown, 13 ambiguous |

Confident wrong matches: 0 of 1,596 closed-set queries and 0 of 128
out-of-index queries. An ambiguous answer always needs the collector to pick.
Re-run after the language rule below: same counts (the evaluation queries
carry no language).

A language read from the card now counts like a set code: One Piece prints the
same code in English and Japanese, and the index holds One Piece in English
only, so a card read as Japanese comes back `unknown` with the English print
as a near miss instead of `matched` to it.

**Latency.** 18 front and back gradings of generated 1200 x 1600 photos:
median 5.1 s, 95th percentile 7.5 s. Measured on a shared 4 core machine with
2 threads while other work was running, so treat it as an upper bound for that
machine, not a figure for a phone photo or a server.

**Same card, different table brightness.** 6 generated cards, 3 photos each:
the overall estimate did not change (spread 0.0). Generated light is not real
light. Repeatability across real lighting and devices is not measured.

## Not measured

- Exact grade, within-one agreement, MAE, weighted kappa, the 9-versus-10
  table and the false gem rate against real grades: **not measured**
  (`models/eval_report.json`).
- Interval coverage and width, error versus fraction graded, calibration:
  **not measured**.
- Repeatability of the same card under different real lighting and devices:
  **not measured**.
- Classical baseline versus ONNX specialists versus fusion on real cards:
  **not measured**. Fusion weight is 0 until a held-out evaluation is recorded.
- Identification from photos (OCR reading, artwork matching on real scans),
  top-1 and top-3 by language and finish, speed and memory on a full
  catalogue: **not measured**. The artwork path is tested end to end only on
  generated cards.
- Capture checks on real sleeves, top loaders, slabs, foil and phone
  processing: **not measured**. The checks pass on generated versions of each.
- Anything on the production catalogue or on real photos: no real data was
  available where this was built.

## Why the old numbers were withdrawn

The earlier `models/eval_report.json` reported within-one agreement of 1.0 and
an MAE of 0.006 to 0.022 on 200 crops per axis. Those 200 crops were the tail
of the same crop index the trainer drew from. `train_axis.py` shuffled all
crops and trained on a random 85% of them, so most of the evaluation crops had
been trained on, and the four corners of one image were spread over both
sides. The label was one grade per image, copied to every corner and edge
crop. `models/model_card.json` records the images as generated, not
photographed. The figure said nothing about cards and has been removed.

The public corpus described in `grading-dataset/reports/dataset_report.md` does
not fix this. All 1,086 records are slab photos from one source, with the grade
printed on the label in the image, no front and back pairs, and labels that
agree with a file name rather than a grading-company record. By the rule in
`ml/manifest.py` and `grading_dataset/schema.py` it holds 0 specimens that can
measure accuracy on raw card photos. It can exercise the pipeline. It cannot
validate a model.

What changed in the code:

- Splits are made per linked group (specimen, certificate, near-duplicate image
  family, capture session) before any cropping. The test split is never cropped
  into a training index and training code cannot read it.
- `ml/eval_report.py` reads only held-out rows with a grading-company grade on
  a raw photo with no grade visible, needs at least 50 such specimens, and
  otherwise writes "not measured" for every provider. It refuses a manifest
  that lets linked images cross splits.
- Training, evaluation and runtime share one crop and tensor definition
  (`crop_spec.py`). A regression output reports no confidence; the fixed 0.75
  is gone. Calibration files are ignored unless fitted on the validation
  split (`fittedOn: "validation"`); the test split is kept for the report.
- A model changes a score only with `SCANNER_ONNX_MODE=active` and a recorded
  real held-out evaluation for that exact model file (`models/model_card.json`).
- A rebuild of the manifest keeps the splits of the previous one
  (`prepare_crops` passes it to `ml.manifest.build_manifest`). A new photo that
  would link a held-out card to a training card is refused with the ids to fix,
  instead of quietly moving one of them.
- `ml/eval_report.py` scores the classical baseline even when an ONNX file is
  missing or broken; each provider reports its own count, and a provider with
  too few scored cards says not measured.
- Axis scores are combined and reported on half steps, and the overall estimate
  is computed from exactly those numbers, so a client can recompute it.

## Next sample-collection step

Collect "returned from grading" pairs from collectors who opt in. A personal
photo is never used without that permission.

For each card that is about to be sent to a grading company:

1. Before it is sent, photograph the raw card straight on, front and back, on a
   dark matte plain surface with the whole card and some background in frame.
   Use the app's capture flow so the capture checks pass and the grade response
   (its `id` and model versions) is saved unchanged as the pre-submission
   prediction.
2. When it comes back, record the certificate number and the grade from the
   grading company's own record. A listing title or a seller's claim does not
   count.
3. Add one row per photo to `ml/data/raw/manifest.json`:

   ```json
   {
     "file": "card-0001-front.jpg",
     "grade": 9,
     "specimen": "card-0001",
     "cert": "12345678",
     "session": "2026-12-18-desk-phone-a",
     "side": "front",
     "captureType": "raw",
     "gradeVisible": false,
     "labelSource": "grading-company-return"
   }
   ```

   `specimen` is one id per physical card. `session` is one id per sitting
   (same phone, light and surface). Photos of the slab are not needed and must
   not be added as raw photos.

How many: nothing is reported below 50 held-out specimens. The test split is
15% of specimens, so the first report needs about 334 graded cards in total.
For the 9-versus-10 table and the false gem rate to rest on more than a
handful, aim for at least 30 held-out cards at each of grades 9 and 10, which
is about 200 contributed cards at each. Use at least two phones and two
lighting setups, kept apart by `session`, so an unseen-device comparison is
possible. Cards that were photographed but never came back are kept with no
grade and reported as missing outcomes, not dropped.

Then:

```bash
python -m ml.datasets.prepare_crops --raw ml/data/raw --out ml/data/crops --seed 7
python -m ml.eval_report --manifest ml/data/crops/manifest.json --images ml/data/raw
```

The report then fills in, per axis, the classical baseline, the ONNX specialist
and their fusion against the real grade (error with a bootstrap interval,
exact, within one, weighted kappa, 9-versus-10, false gem rate), and for the
whole pipeline the estimate, interval coverage and width, error versus
fraction graded, withheld and rejected counts, and latency. Until it does,
every one of those stays "not measured" and the models stay in shadow mode.

## Known limits

- Two straight-on photos cannot show fine scratches, foil scratches, shallow
  dents, a gentle bend, faint print lines, wear on the thickness of the edge or
  an alteration. The response lists these under `cannotRuleOut`.
- The corner and edge bands are fixed widths chosen by hand. They are labelled
  `heuristic-band` and are not a measured error.
- The overall estimate is a hand-set blend of the axes. It is explainable from
  the response, and it is not calibrated against real grades.
- `requirements.txt` still lists `pokemon-card-recognizer` and `ollama`. Neither
  is imported at startup.
