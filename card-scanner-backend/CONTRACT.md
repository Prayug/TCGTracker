# Vision service contract (v1)

Source of truth for the Python vision service that the Node API proxies to.
The browser never talks to this service directly; the supported path is
browser -> Node API -> this service. Field names below are final unless this
file changes. `contractVersion` in `/readiness` is bumped on a breaking change.

Base URL: `CARD_SCANNER_URL` on the Node side (default `http://127.0.0.1:5001`).

## Conventions

- JSON in, JSON out. Images are base64 or `data:` URLs in JSON, or multipart files.
- Every response carries `success: boolean`.
- Unknown is `null`. A value that could not be measured is never `0`, never a
  default middle score and never a perfect score.
- Regions are `{ x, y, width, height }` as fractions (0..1) of the image named by
  `regionSpace` (`"original"` = the uploaded photo after EXIF orientation is
  applied, `"rectified"` = the perspective-corrected card).
- Scores are on a 1.0 to 10.0 scale in half steps where they are scores.

## Errors

Every non-2xx body is:

```json
{
  "success": false,
  "code": "image_too_large",
  "error": "Photo is 31.2 MB. The limit is 12 MB.",
  "detail": { "limit": "bytes", "maxBytes": 12582912, "actualBytes": 32715243 },
  "operationId": "…or null"
}
```

| code                       | HTTP | meaning                                                                                | extra fields                                                                                           |
| -------------------------- | ---- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `image_missing`            | 400  | no image in the request                                                                | `detail.field`                                                                                         |
| `image_undecodable`        | 400  | bytes are not a readable image (truncated, not an image, bad base64)                   |                                                                                                        |
| `image_format_unsupported` | 415  | readable container this build cannot decode (for example HEIC without the HEIF plugin) | `detail.format`                                                                                        |
| `image_too_large`          | 413  | over the byte cap or the decoded-pixel cap                                             | `detail.limit` is `"bytes"` or `"pixels"`, plus `maxBytes`/`actualBytes` or `maxPixels`/`actualPixels` |
| `quality_rejected`         | 422  | the photo cannot be graded as taken                                                    | `correction` (see below), `quality`, `retakeRecommended: true`, `acceptedSides`                        |
| `not_ready`                | 503  | a dependency for this endpoint is missing                                              | `missing: string[]`, `fallback`                                                                        |
| `operation_id_invalid`     | 400  | `X-Operation-Id` is not a UUID                                                         |                                                                                                        |
| `operation_id_conflict`    | 409  | the same operation id was used with a different request body                           |                                                                                                        |
| `operation_in_progress`    | 409  | the first request with this id is still running; retry later with the same id          | `retryAfterMs`                                                                                         |
| `invalid_request`          | 400  | malformed JSON or bad field                                                            | `detail.field`                                                                                         |
| `not_found`                | 404  | no such route                                                                          |                                                                                                        |
| `method_not_allowed`       | 405  | the route exists but not for this HTTP method                                          |                                                                                                        |
| `internal_error`           | 500  | unexpected failure; nothing was stored                                                 |                                                                                                        |

`acceptedSides` on `quality_rejected` lists the photos of the same request that
passed (`["front"]` when only the back failed), so the client keeps the front and
asks for a new back only.

`correction` is exactly one instruction the collector can act on:

```json
{
  "code": "glare",
  "side": "back",
  "message": "Glare covers the lower right corner. Tilt the light and retake the back.",
  "region": { "x": 0.61, "y": 0.66, "width": 0.3, "height": 0.25 },
  "regionSpace": "original",
  "blocking": true
}
```

Correction codes: `no_card`, `framing_clipped`, `framing_too_small`,
`corner_hidden`, `blur`, `resolution`, `glare`, `perspective`, `darkness`,
`shadow`, `sleeve`, `toploader`, `slab`, `overexposed`, `low_contrast`.

## Idempotency: `X-Operation-Id`

`POST /api/identify`, `POST /api/scan-card`, `POST /api/grade-card` and
`POST /api/capture-quality` accept an `X-Operation-Id` header holding a UUID.

- First request with an id: computed, stored, returned with `operationId` and
  `replayed: false`, and the header `X-Operation-Replayed: false`.
- Same id and same body again: the stored response is returned unchanged
  (including stored 4xx results) except that `replayed` is `true`, with
  `X-Operation-Replayed: true`. Nothing is recomputed and no photo is decoded a
  second time.
- "Same body" means the same raw bytes for a JSON body. A multipart body is
  compared by its fields and file contents, not its raw bytes, because a retry
  is re-encoded with a fresh boundary.
- Same id, different body: `409 operation_id_conflict`.
- Same id while the first is still running: the second request waits up to
  `SCANNER_OPERATION_WAIT_MS` (default 20000) for the first, then gets
  `409 operation_in_progress`.
- 5xx results are never stored, so a retry with the same id recomputes.
- Stored results live in memory only for `SCANNER_OPERATION_TTL_SECONDS`
  (default 900) and at most `SCANNER_OPERATION_MAX_ENTRIES` (default 32)
  entries. A restart clears them. Requests without the header are not stored.

## GET /health

Liveness only. Never loads a model, never touches the network.

```json
{ "status": "ok", "service": "card-scanner", "version": "2.0.0" }
```

## GET /readiness

```json
{
  "api": true,
  "version": "2.0.0",
  "contractVersion": 1,
  "vision": { "ready": true, "reason": null },
  "referenceIndex": {
    "pokemon": {
      "ready": true,
      "cards": 18234,
      "version": "idx-1-3f9a2c41d0aa",
      "builtAt": "2026-12-18T10:02:11Z",
      "complete": true,
      "sets": 164,
      "languages": { "en": 15012, "ja": 3222 },
      "withImageSignature": 0
    },
    "onepiece": null
  },
  "inference": {
    "providers": [
      {
        "id": "classical-cv",
        "kind": "classical",
        "ready": true,
        "version": "cv-2.0.0",
        "reason": null,
        "experimental": false,
        "mode": "active",
        "covers": ["capture", "centering", "corners", "edges"]
      },
      {
        "id": "onnx-corners",
        "kind": "onnx",
        "ready": false,
        "version": "sha256:1a2b3c4d5e6f",
        "reason": "Experimental: no evaluation on real held-out graded cards. Runs in shadow mode and does not change scores.",
        "experimental": true,
        "mode": "shadow",
        "loaded": true,
        "training": "synthetic-bootstrap"
      },
      {
        "id": "ollama-llm",
        "kind": "llm",
        "ready": false,
        "version": null,
        "reason": "Disabled. Set SCANNER_ENABLE_LLM=1 to allow the local Ollama grader.",
        "experimental": true,
        "mode": "off"
      }
    ]
  },
  "identification": {
    "ocr": {
      "ready": false,
      "engine": null,
      "reason": "OCR is off. Identification uses typed or client-read hints. Set SCANNER_ENABLE_OCR=1 to use a local engine."
    }
  },
  "limits": { "maxBytes": 12582912, "maxPixels": 40000000, "maxRequestBytes": 67108864 },
  "storage": { "persistsPhotos": false, "operationTtlSeconds": 900 }
}
```

- `vision.ready` is true when the classical pipeline (OpenCV, NumPy, Pillow) can
  grade. It does not require any reference index, ONNX model or LLM.
- `referenceIndex.<game>` is `null` when no index has been built for that game.
  `ready` is false with `complete: false` while a build is partial; a partial
  index is still searchable and reports its real `cards` count.
- `inference.providers[].kind` is one of `classical`, `onnx`, `llm`.
  `mode` is `active` (changes scores), `shadow` (runs, logged in the response
  under `models`, does not change scores) or `off`.
  `ready` is true only for providers allowed to change a score.
- Provider ids today: `classical-cv` (capture, centering, corners, edges),
  `classical-surface` (experimental, shadow by default, so the surface axis is
  withheld), `onnx-corners`, `onnx-edges`, `onnx-surface` (experimental,
  shadow), `onnx-segmentation` (off, unused) and `ollama-llm` (off). A provider
  may also carry `covers` (what it measures), `loaded` (the model file opened)
  and `training` (where its training data came from). Treat unknown ids and
  extra fields as informational.
- Phone capture pairing is owned by the Node API and is not reported here.

## POST /api/capture-quality

Capture checks only, no grade. Body: `{ "image": "<base64>", "side": "front" | "back" }`
or multipart `image` plus form field `side`.

```json
{
  "success": true,
  "operationId": "…",
  "replayed": false,
  "quality": { "…": "CaptureQuality, see below" }
}
```

`CaptureQuality`:

```json
{
  "ok": false,
  "side": "back",
  "checks": [
    {
      "id": "framing",
      "status": "pass",
      "message": "The whole card is in frame.",
      "value": 0.41,
      "region": null
    },
    {
      "id": "glare",
      "status": "fail",
      "message": "Glare covers the lower right corner.",
      "value": 0.07,
      "region": { "x": 0.61, "y": 0.66, "width": 0.3, "height": 0.25 }
    }
  ],
  "correction": { "…": "one correction as above, or null when nothing needs fixing" },
  "localization": {
    "found": true,
    "method": "edge-fit",
    "confidence": 0.93,
    "corners": [
      [0.21, 0.13],
      [0.86, 0.16],
      [0.81, 0.87],
      [0.13, 0.84]
    ],
    "uncertaintyPx": 0.8,
    "uncertaintyMm": 0.07,
    "sideSupport": { "top": 0.97, "right": 0.95, "bottom": 0.96, "left": 0.98 },
    "edgeObserved": true,
    "tiltDeg": 3.0,
    "keystone": 0.0001,
    "aspect": 0.7161,
    "reason": null
  },
  "resolution": { "pxPerMm": 12.4, "cardShortSidePx": 781 },
  "surfaceUsable": false,
  "surfaceReason": "Glare covers the lower right corner.",
  "finishHint": "non-holo",
  "original": "data:image/jpeg;base64,…",
  "rectified": "data:image/jpeg;base64,… or null when no card was found",
  "originalSize": [1200, 1600],
  "rectifiedSize": [1002, 1400]
}
```

Check ids: `framing`, `corners_visible`, `blur`, `resolution`, `glare`,
`perspective`, `darkness`, `exposure`, `shadow`, `sleeve`, `toploader`, `slab`.
Status is `pass`, `warn`, `fail` or `unknown` (the check could not run, for
example sleeve detection when no card was found).

`corners` are TL, TR, BR, BL as fractions of the original photo, or `null`
when no card was found (`found: false`, with `reason` saying why).
`method` names how the outline was found (`edge-fit:<variant>`, or `frame` when
the card fills the photo); treat it as informational. `edgeObserved` is false
when a cut edge of the card was not seen, which withholds centering.
`finishHint` is a coarse, uncalibrated guess: `non-holo`, `reverse-holo`,
`standard-holo`, `textured`, or `unknown` when no card was found. Do not show
it as an identification of the print's finish.
`uncertaintyPx` is the robust residual of the fitted card edges in original
pixels; `uncertaintyMm` converts it with the measured card scale.
`original` and `rectified` carry no EXIF, GPS or other metadata. `rectified` is
a plain perspective warp: no denoising, smoothing or contrast change.

## POST /api/identify (alias: POST /api/scan-card)

Body:

```json
{
  "image": "<base64 or data URL, optional when hints are given>",
  "game": "pokemon",
  "hints": {
    "number": "4",
    "denominator": "102",
    "setCode": "base1",
    "name": "Charizard",
    "language": "en"
  },
  "limit": 5
}
```

Response:

```json
{
  "success": true,
  "operationId": "…",
  "replayed": false,
  "identification": {
    "status": "matched",
    "reason": null,
    "requiresConfirmation": true,
    "game": "pokemon",
    "read": {
      "source": "hints",
      "number": "4",
      "denominator": "102",
      "setCode": "base1",
      "name": "Charizard",
      "language": "en",
      "imageSignature": true,
      "cardLocated": true
    },
    "candidates": [
      {
        "cardId": "base1-4",
        "game": "pokemon",
        "name": "Charizard",
        "setCode": "base1",
        "setName": "Base",
        "number": "4",
        "denominator": "102",
        "language": "en",
        "rarity": "Rare Holo",
        "variant": null,
        "score": 0.97,
        "evidence": [
          { "kind": "collector_number", "matched": true, "detail": "Collector number 4 matches." },
          { "kind": "denominator", "matched": true, "detail": "Set size 102 matches." },
          { "kind": "name", "matched": true, "detail": "Name matches Charizard (similarity 1.00)." }
        ]
      }
    ],
    "index": { "version": "idx-1-3f9a2c41d0aa", "cards": 18234, "complete": true }
  },
  "card": { "…": "legacy shape, present only when status is matched" }
}
```

- `status` is `matched` (one candidate clearly ahead), `ambiguous` (several
  plausible prints; show `candidates` and let the collector pick) or `unknown`
  (nothing in the index is supported by the evidence, or nothing could be read).
  `unknown` returns `candidates: []` unless weak candidates are worth showing,
  in which case each has `score` below the match threshold and the status still
  says `unknown`.
- `requiresConfirmation` is always true. The service never assigns a price.
- A set code or a language read from the card is part of the print. When no
  fitting print in the index has that set or that language (for example a
  Japanese One Piece card whose code is indexed only in English), the status is
  `unknown`, the reason says what is missing, and the near misses are listed
  only to pick from.
- `read.cardLocated` is `true` or `false` when a photo was sent (whether a card
  outline was found in it) and `null` for a hints-only request. `language`
  accepts `en` and `ja` (also `jp`, `japanese`, `english`).
- `variant` names a parallel or alternate printing that shares the collector
  number (`null` for the regular print).
- Evidence kinds: `collector_number`, `denominator`, `set_code`, `name`,
  `language`, `image`. Each lists whether it matched and a plain sentence.
- With no index for the game: `503 not_ready` with `missing: ["referenceIndex.pokemon"]`
  and `fallback: "manual_lookup"`.

## POST /api/grade-card

Body (unchanged fields kept):

```json
{
  "image": "<front, required>",
  "backImage": "<back, optional>",
  "cardId": "optional",
  "cardName": "optional",
  "game": "pokemon",
  "extraFrames": [{ "role": "front-raking", "image": "<base64>" }],
  "scanMode": "quick"
}
```

`rawPrice` is still accepted and ignored: the service no longer returns
`estimatedGradedValue` (a fixed multiplier table was not evidence). It is
always `null`.

Response `grading` keeps the legacy fields (`grade`, `centering`, `corners`,
`edges`, `surface`, `front`, `back`, `defectRegions`, `psaRange`, …) and adds
the fields below. New consumers should read only the new fields.

```json
{
  "success": true,
  "operationId": "…",
  "replayed": false,
  "grading": {
    "id": "grade-1f0c…",
    "axes": {
      "centering": {
        "score": 9.0,
        "status": "measured",
        "reason": null,
        "uncertainty": { "low": 8.0, "high": 10.0, "basis": "border-fit" },
        "sources": ["classical"],
        "sides": {
          "front": {
            "score": 9.0,
            "status": "measured",
            "reason": null,
            "uncertainty": { "low": 8.0, "high": 10.0, "basis": "border-fit" },
            "measurement": {
              "layout": "bordered",
              "leftRight": { "ratio": 52.4, "low": 50.9, "high": 53.9 },
              "topBottom": { "ratio": 55.1, "low": 53.0, "high": 57.2 },
              "bordersMm": { "left": 3.1, "right": 2.8, "top": 3.4, "bottom": 2.8 },
              "sigmaMm": { "left": 0.08, "right": 0.07, "top": 0.1, "bottom": 0.09 },
              "boundSigmas": 2.0
            }
          },
          "back": null
        }
      },
      "corners": {
        "score": 8.5,
        "status": "measured",
        "reason": null,
        "uncertainty": { "low": 7.5, "high": 9.5, "basis": "heuristic-band" },
        "sources": ["classical"],
        "sides": { "front": { "…": "…" }, "back": null }
      },
      "edges": { "…": "same shape" },
      "surface": {
        "score": null,
        "status": "withheld",
        "reason": "Glare covers the lower right corner.",
        "uncertainty": null,
        "sources": [],
        "sides": {
          "front": { "score": null, "status": "withheld", "reason": "…", "uncertainty": null },
          "back": null
        }
      }
    },
    "overall": {
      "estimate": 8.5,
      "status": "measured",
      "reason": null,
      "low": 7,
      "high": 9,
      "axesUsed": ["centering", "corners", "edges"],
      "axesWithheld": [{ "axis": "surface", "reason": "Glare covers the lower right corner." }],
      "sidesUsed": ["front"],
      "method": "bottleneck",
      "certification": "This is an estimate from photos. It is not a grade from a grading company.",
      "distribution": {
        "status": "withheld",
        "reason": "No odds per grade are stated: there is no calibration on real graded cards to base them on. Use the low to high range.",
        "bins": []
      }
    },
    "claims": [
      {
        "id": "front-corners-1",
        "kind": "whitening",
        "category": "corners",
        "side": "front",
        "severity": "moderate",
        "confidence": 0.74,
        "label": "Whitening on the top left corner",
        "region": { "x": 0.0, "y": 0.0, "width": 0.14, "height": 0.14 },
        "regionSpace": "rectified",
        "localized": true,
        "crop": "data:image/jpeg;base64,…",
        "mergedFrom": 2,
        "affectsScore": true
      }
    ],
    "reflections": [
      {
        "side": "front",
        "region": { "x": 0.6, "y": 0.66, "width": 0.3, "height": 0.25 },
        "regionSpace": "rectified",
        "coverage": 0.07,
        "note": "Reflection, not a defect. Nothing under it was scored."
      }
    ],
    "cannotRuleOut": [
      {
        "kind": "light_scratches",
        "reason": "Fine scratches only show under raking light. Two straight-on photos can miss them."
      }
    ],
    "capture": {
      "front": { "…": "CaptureQuality without the original/rectified images" },
      "back": null
    },
    "rectified": { "front": "data:image/jpeg;base64,…", "back": null },
    "models": [
      { "id": "classical-cv", "kind": "classical", "mode": "active", "version": "cv-2.0.0" },
      {
        "id": "classical-surface",
        "kind": "classical",
        "mode": "shadow",
        "version": "cv-2.0.0",
        "output": { "front": 4.0, "back": null }
      },
      {
        "id": "onnx-corners",
        "kind": "onnx",
        "mode": "shadow",
        "version": "sha256:1a2b3c4d5e6f",
        "output": { "front": 7.0, "back": null }
      },
      { "id": "onnx-surface", "kind": "onnx", "mode": "off", "version": null }
    ],
    "estimatedGradedValue": null
  }
}
```

Rules the Node and TypeScript sides must preserve:

- `axes.<axis>.status` is `"measured"` or `"withheld"`. When withheld, `score`
  is `null`, `uncertainty` is `null` and `reason` is a plain sentence. Persist
  it as unknown. Never coerce to `0`, `5` or `10`.
- A combined axis is `measured` when at least one side measured it. `sides`
  shows which. `sides.back` is `null` when no back photo was sent.
- `uncertainty.low`/`high` bound the axis score. `basis` says where the bound
  came from: `border-fit` (propagated from measured border spread and edge
  localization), `heuristic-band` (a fixed band for a classical detector that
  has no held-out calibration) or `calibration` (a calibration file fitted on
  the validation split of real labelled cards, never on the test split; none
  ships today).
- `overall.status` is `withheld` with `estimate: null` when fewer than two axes
  were measured or when centering, corners and edges are all withheld.
  `axesUsed` lists exactly the axes that fed `estimate`.
- `models` lists every scoring model with its `mode` for this run: always
  `classical-cv` (active) and `classical-surface`, then `onnx-corners`,
  `onnx-edges` and `onnx-surface`. `output` maps each side to that model's raw
  score for it (`null` for a side not photographed or not scored by the model);
  it is absent for a model whose `mode` is `off`. Only `active` models changed a
  score; a `shadow` output is for the record and must not be shown as a grade.
- Axis scores and per-side scores are on half steps. A one-sided axis equals
  its side's score. A two-sided axis is `0.7 x worse + 0.3 x better` of the two
  side scores, snapped to the nearest half step. `overall.estimate` is not:
  with `method: "bottleneck"` it is `0.25 x mean + 0.75 x lowest` of the axes in
  `axesUsed`, then lowered (never raised) by the flaws in `claims` that have
  `affectsScore: true`, clamped to 1..10 and rounded to one decimal.
  `overall.low` and `overall.high` are whole grades and widen when the surface
  is withheld; both are `null` when `overall.status` is `withheld`. Applying the
  blend to the axis scores in the response reproduces `estimate` exactly unless
  a claim with `severity` of `moderate` or worse lowered it.
- `overall.distribution` is `{ status: "withheld", reason, bins: [] }` until a
  calibration fitted on real graded cards exists. The service states no chance
  of a 10 or of any other grade, and the legacy `psaDistribution` is always
  `[]`. Do not derive percentages from `estimate` on the client.
- Legacy mirrors: `grading.grade` equals `overall.estimate` (so it can be
  `null`), and legacy `centering/corners/edges/surface.score` equal the axis
  scores, with `withheld: true` and `withheldReason` set when withheld.
- `claims[].crop` is cut from the rectified card with no smoothing. Overlapping
  detections of the same kind are merged before they reach `claims`
  (`mergedFrom` counts them), so one flaw is penalised once.
- Pixels inside a `reflections` region are excluded from defect detection.

## POST /api/grading-feedback

Body: `{ "predictedDefect": "…", "verdict": "confirm" | "reject", "category": "…", "side": "…", "gradingId": "…", "note": "…" }`.
Images are rejected (`400 invalid_request`): feedback rows are text only and
are never used for training without a separate, explicit opt-in.

## Removed or changed from the previous service

- `/health` no longer reports features, providers or Ollama. Use `/readiness`.
- `/api/reference-status` remains for old clients and now mirrors
  `/readiness.referenceIndex.pokemon` (`{ success, ready, cards, version }`).
- `grading.psaDistribution` is always `[]`. It used to carry hand-shaped
  percentages per grade (for example 48% for a 10) that no data supported.
- `/api/grading-history/<cardId>` returns an empty list. The service no longer
  keeps graded photos in memory; history lives in the Node database.
- `/api/grade-card-llm` returns `503 not_ready` unless `SCANNER_ENABLE_LLM=1`.
- CORS is off by default. Set `SCANNER_ALLOWED_ORIGINS` (comma separated) only
  for local development of a browser talking straight to this service.
- The service binds to `127.0.0.1` unless `HOST` is set.
