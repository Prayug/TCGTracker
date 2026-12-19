# Grading models

Specialist models for corners, edges and surface, plus an unused segmentation
model. The ONNX files in `models/` were trained on generated images only
(`models/model_card.json`). They run in shadow mode: their output is listed in
the grade response and never changes a score.

## What counts as an evaluation

`ml/manifest.py` groups source images by physical specimen, certificate,
near-duplicate image family and capture session, then splits whole groups into
train, validation and test from a hash of the seed and the group key. The split
is made before any cropping or augmentation.

`ml/eval_report.py` reads only the test split and only rows whose label is a
grading-company grade for a raw photographed card with no grade visible in the
image. Slab photos, listing-title labels and generated images are counted and
excluded. Below `ml.manifest.MIN_EVAL_SPECIMENS` (50) such specimens it writes
"not measured" for every provider. `models/eval_report.json` says "not measured"
today.

## Commands

```bash
# Training needs torch and torchvision, which the service does not install.
python -m ml.datasets.prepare_crops --raw ml/data/raw --out ml/data/crops --seed 7
python -m ml.train_axis --axis corners --data ml/data/crops --epochs 12
python -m ml.export_onnx --all
python -m ml.eval_report --manifest ml/data/crops/manifest.json --images ml/data/raw
```

`ml/data/raw/manifest.json` is a list of rows:

```json
{
  "file": "card-0001-front.jpg",
  "grade": 9,
  "specimen": "card-0001",
  "cert": "12345678",
  "session": "2026-12-18-desk",
  "side": "front",
  "captureType": "raw",
  "gradeVisible": false,
  "labelSource": "grading-company-return"
}
```

A row with no `captureType` is treated as a slab photo and is never used as
evaluation data. See `CURRENT_STATUS.md` for the next collection step.
