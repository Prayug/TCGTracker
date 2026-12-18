import type { pricing } from "@tcgtracker/shared";

/**
 * A resolved receipt for an invented print, in the shape GET /api/quotes/card/:id returns.
 * Every figure is synthetic. Five of the left-out readings are kept.
 */
export const receiptFixture: pricing.QuoteReceipt = {
  "traceRef": "qt1-10f6c16dd669cd583610945b",
  "status": "resolved",
  "purpose": "market_mark",
  "purposeLabel": "Market mark",
  "purposeSummary": "What this exact print is marked at: the TCGplayer market price for a Near Mint raw copy, the Cardmarket trend (every condition, labelled) where TCGplayer has none, or the sold guide for a slab. A slab whose guide is missing or withheld shows its last sale, labelled as a sale.",
  "line": {
    "amount": "$1,482.00",
    "finish": "Holofoil",
    "condition": "Near Mint",
    "day": "2026-12-18",
    "date": "Dec 18, 2026",
    "stale": false,
    "text": "$1,482.00 · Holofoil · Near Mint · Dec 18, 2026"
  },
  "source": {
    "marketplace": "tcgplayer",
    "marketplaceLabel": "TCGplayer",
    "feed": "tcgcsv",
    "feedLabel": "TCGplayer daily export",
    "feedClass": "direct",
    "kind": "market_mark",
    "kindLabel": "Market price",
    "kindNote": "Published by the marketplace from its recent sales of this printing.",
    "sample": null
  },
  "print": {
    "game": "pokemon",
    "language": "en",
    "setId": "swsh7",
    "setName": "Evolving Skies",
    "cardId": "swsh7-215",
    "name": "Umbreon VMAX",
    "number": "215",
    "edition": "unlimited",
    "editionLabel": "Unlimited",
    "finish": "holofoil",
    "finishLabel": "Holofoil",
    "art": null,
    "stamp": null,
    "signed": false,
    "requestedAsset": {
      "kind": "raw",
      "condition": "near_mint"
    },
    "requestedAssetLabel": "Near Mint",
    "pricedAsset": {
      "kind": "raw",
      "condition": "near_mint"
    },
    "pricedAssetLabel": "Near Mint"
  },
  "observation": {
    "freshness": "fresh",
    "ageDays": 0,
    "observedDay": "2026-12-18",
    "observedLabel": "Dec 18, 2026",
    "refreshDay": "2026-12-18",
    "refreshLabel": "Dec 18, 2026",
    "lastChangedDay": "2026-12-18",
    "lastChangedLabel": "Dec 18, 2026",
    "carriedForward": false
  },
  "lastSale": null,
  "amounts": {
    "normalized": {
      "minor": 148200,
      "currency": "USD",
      "scale": 2,
      "decimal": "1482.00",
      "formatted": "$1,482.00"
    },
    "native": {
      "minor": 148200,
      "currency": "USD",
      "scale": 2,
      "decimal": "1482.00",
      "formatted": "$1,482.00"
    },
    "fx": null
  },
  "spread": null,
  "coverage": {
    "observations": 380,
    "series": 20,
    "candidates": 20,
    "eligible": 2,
    "historyRows": 360,
    "afterCutoffRows": 0,
    "feedsSeen": [
      "catalog_json",
      "pricecharting",
      "tcgcsv"
    ],
    "feedsEligible": [
      "catalog_json",
      "tcgcsv"
    ]
  },
  "why": [
    {
      "code": "most_direct_feed",
      "text": "It comes from the most direct feed available."
    }
  ],
  "excluded": [
    {
      "observationId": "catalog_cards:swsh7-215:holofoil:2026-12-18:listing_high",
      "feed": "catalog_json",
      "feedLabel": "Catalog card record",
      "kind": "listing_high",
      "kindLabel": "Highest listing",
      "amount": {
        "minor": 200070,
        "currency": "USD",
        "scale": 2,
        "decimal": "2000.70",
        "formatted": "$2,000.70"
      },
      "day": "2026-12-18",
      "dayLabel": "Dec 18, 2026",
      "reason": "kind_not_allowed_for_purpose",
      "detail": "listing_high",
      "text": "An asking price, not a completed sale or market price."
    },
    {
      "observationId": "catalog_cards:swsh7-215:holofoil:2026-12-18:listing_low",
      "feed": "catalog_json",
      "feedLabel": "Catalog card record",
      "kind": "listing_low",
      "kindLabel": "Lowest listing",
      "amount": {
        "minor": 130416,
        "currency": "USD",
        "scale": 2,
        "decimal": "1304.16",
        "formatted": "$1,304.16"
      },
      "day": "2026-12-18",
      "dayLabel": "Dec 18, 2026",
      "reason": "kind_not_allowed_for_purpose",
      "detail": "listing_low",
      "text": "An asking price, not a completed sale or market price."
    },
    {
      "observationId": "catalog_cards:swsh7-215:holofoil:2026-12-18:listing_mid",
      "feed": "catalog_json",
      "feedLabel": "Catalog card record",
      "kind": "listing_mid",
      "kindLabel": "Median listing",
      "amount": {
        "minor": 160056,
        "currency": "USD",
        "scale": 2,
        "decimal": "1600.56",
        "formatted": "$1,600.56"
      },
      "day": "2026-12-18",
      "dayLabel": "Dec 18, 2026",
      "reason": "kind_not_allowed_for_purpose",
      "detail": "listing_mid",
      "text": "An asking price, not a completed sale or market price."
    },
    {
      "observationId": "catalog_cards:swsh7-215:holofoil:2026-12-18:market_mark",
      "feed": "catalog_json",
      "feedLabel": "Catalog card record",
      "kind": "market_mark",
      "kindLabel": "Market price",
      "amount": {
        "minor": 148200,
        "currency": "USD",
        "scale": 2,
        "decimal": "1482.00",
        "formatted": "$1,482.00"
      },
      "day": "2026-12-18",
      "dayLabel": "Dec 18, 2026",
      "reason": "lower_priority_than_selected",
      "detail": "feed_class",
      "text": "A less direct feed than the selected one."
    },
    {
      "observationId": "graded_prices:swsh7-215:holofoil:bgs:9.5:2026-12-18:graded_guide",
      "feed": "pricecharting",
      "feedLabel": "PriceCharting",
      "kind": "graded_guide",
      "kindLabel": "Graded sold guide",
      "amount": {
        "minor": 249374,
        "currency": "USD",
        "scale": 2,
        "decimal": "2493.74",
        "formatted": "$2,493.74"
      },
      "day": "2026-12-18",
      "dayLabel": "Dec 18, 2026",
      "reason": "different_asset_kind",
      "detail": "different_asset_kind",
      "text": "Prices a graded slab where a raw card was asked for, or the reverse."
    }
  ],
  "unknown": null
};
