# Card scanner backend (vision service)

Python service behind the scanner and the photo grader: capture checks, card
identification against a local reference index, and a photo grade estimate with
measured geometry. The browser never calls it directly. The supported path is
browser -> Node API -> this service.

- `CONTRACT.md` is the wire contract (field names, error codes, idempotency).
- `CURRENT_STATUS.md` says what is measured, what is not, and what to collect next.
- `SETUP_REFERENCE.md` covers the reference index for identification.

## Run it locally

```bash
python3 -m venv .venv
.venv/bin/pip install flask==3.0.0 flask-cors==4.0.0 pillow numpy opencv-python-headless onnxruntime
.venv/bin/python app.py            # http://127.0.0.1:5001
curl http://127.0.0.1:5001/readiness
```

Nothing is downloaded at startup and no other process is needed. The classical
pipeline needs OpenCV, NumPy and Pillow. `onnxruntime` is optional (the ONNX
models run in shadow mode and never change a score). `pokemon-card-recognizer`
and `ollama` in `requirements.txt` are not needed to start or to grade.

Point the Node API at it with `CARD_SCANNER_URL` (default `http://127.0.0.1:5001`).

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT`, `HOST` | `5001`, `127.0.0.1` | Bind address. Loopback unless `HOST` is set. |
| `SCANNER_MAX_IMAGE_BYTES` | 12 MB | One image after base64 decoding. |
| `SCANNER_MAX_IMAGE_PIXELS` | 40,000,000 | Width x height after decoding. |
| `SCANNER_MAX_REQUEST_BYTES` | 64 MB | Whole request body. |
| `SCANNER_OPERATION_TTL_SECONDS` | 900 | How long an `X-Operation-Id` result is replayed. |
| `SCANNER_OPERATION_MAX_ENTRIES` | 32 | Stored operation results, in memory only. |
| `SCANNER_OPERATION_WAIT_MS` | 20000 | How long a duplicate waits for the first request. |
| `SCANNER_TEMP_DIR`, `SCANNER_TEMP_MAX_AGE_SECONDS` | `temp_uploads/`, 300 | Scratch files, purged at startup. |
| `SCANNER_INDEX_DIR` | `index_data/` | Reference index location. |
| `SCANNER_FEEDBACK_DIR` | `data/` | Text-only feedback rows. |
| `SCANNER_ALLOWED_ORIGINS` | empty | CORS is off unless origins are listed here. |
| `SCANNER_ONNX_MODE` | `shadow` | `shadow`, `active` or `off`. `active` only takes effect for a model with a recorded real held-out evaluation. |
| `SCANNER_SURFACE_MODE` | `shadow` | `active` scores the surface axis with the classical detector. Experimental. |
| `SCANNER_ENABLE_OCR` | off | Use EasyOCR when its package and weights are already installed. |
| `SCANNER_ENABLE_LLM` | off | Enables the separate `/api/grade-card-llm` route (local Ollama). |

## Tests

```bash
.venv/bin/pip install pytest
.venv/bin/python -m pytest tests
```

Every test image is generated. No photo of a real card is in the repository.

## Privacy

Uploaded photos are decoded in memory, re-encoded without EXIF or GPS before
anything is returned, and not written to disk. Graded photos are not kept by
this service. Feedback rows are text only and are never used for training.
