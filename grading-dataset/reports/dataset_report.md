# Graded Pokémon card dataset report

Total records: **1086**

## Grade table

| Grade | Valid examples | Front+Back | Front only | Rejected | Weak holdout |
| ----: | -------------: | ---------: | ---------: | -------: | -----------: |
|     1 |             42 |          0 |         42 |        0 |            0 |
|     2 |             17 |          0 |         17 |        0 |            0 |
|     3 |            100 |          0 |        100 |        2 |            0 |
|     4 |             86 |          0 |         86 |        4 |            0 |
|     5 |            100 |          0 |        100 |        2 |            0 |
|     6 |            100 |          0 |        100 |        0 |            0 |
|     7 |            100 |          0 |        100 |        0 |            0 |
|     8 |            100 |          0 |        100 |        1 |            0 |
|     9 |            100 |          0 |        100 |        0 |            0 |
|    10 |            100 |          0 |        100 |        2 |            0 |

- Rejected images: 11
- Duplicates removed: 230
- Average shortest side (px): 422.4
- Grade imbalance (max/min valid): 5.88

## Capture type

```
{'slab': 1086}
```

## Samples by source

```
{'hf_pacoalberola_psa_images': 1086}
```

## Source error rate (rejected / all)

```
{'hf_pacoalberola_psa_images': 0.010128913443830571}
```

## Year / set / language / identity (top)

- years: {}
- sets: {}
- languages: {}
- identities: {}

## Held-out evaluation

Added from the counts above. It was not regenerated, because the image corpus is not checked in.

- Slab photos: 1086 of 1086 records, so the grade is visible on the label in every image.
- Labels: `strong` (the source's grade agrees with its file name), not verified against the grading company's record.
- Front and back pairs: 0
- Specimens that can measure accuracy on raw card photos: 0

Grading accuracy on raw card photos: **not measured**. No record is a raw photo with a grade verified against the grading company's record.
