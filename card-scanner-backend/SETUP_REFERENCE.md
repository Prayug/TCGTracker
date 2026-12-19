# Reference index for identification

Identification compares what was read from a card (collector number, set size,
set code, name, language, and optionally an image signature) with a local
index of known prints. Without an index for a game, `POST /api/identify`
answers `503 not_ready` with `missing: ["referenceIndex.<game>"]` and
`fallback: "manual_lookup"`, and `/readiness` reports `referenceIndex.<game>: null`.
Grading and capture checks do not need the index.

## Build it

Sources are local. Nothing is downloaded and no API key is used.

```bash
# From the app's own catalogue database (opened read-only):
python build_reference.py --from-app-db /path/to/app.db --game pokemon --game onepiece

# From a JSONL export, one card per line
# ({"cardId", "name", "setCode", "setName", "number", "language", "variant"}):
python build_reference.py --from-jsonl cards.jsonl --game pokemon

# Optional: add image signatures from card images you already hold,
# named <cardId>.jpg or .png:
python build_reference.py --from-app-db /path/to/app.db --game pokemon --images-dir /path/to/images

# Coverage per game:
python build_reference.py --status
```

The build is resumable. Progress is committed every 500 cards with a cursor, so
a stopped build continues after the last committed card when the same command
is run again. `--max-records N` builds in slices. `--restart` discards a partial
index or one built from another source.

A partial index is searchable but is reported as `ready: false, complete: false`
with its real card count. A finished index gets a version (`idx-1-<hash of its
contents>`) and a `builtAt` time, both shown by `/readiness`.

## What the index can and cannot do

- A match needs the collector number or the artwork to agree, at least two
  kinds of evidence, and something that fixes the set. The same name and number
  recur across reprints and languages, so name plus number alone is `ambiguous`.
- A collector number or set code that no indexed print carries is `unknown`,
  not the nearest neighbour.
- One Piece parallels share a printed code. Without an image signature in the
  index they come back as `ambiguous` with every print listed.
- Reading text off a photo needs an OCR engine. None is installed by default,
  so the read comes from typed or client-read hints.

Measure it on your own index (typed evidence only, no photo reading):

```bash
python eval_identification.py --index-dir index_data --game pokemon --scratch ./ident-scratch
```
