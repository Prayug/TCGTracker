/**
 * One answer from the vision service (card-scanner-backend 2.0.0, contract v1)
 * to POST /api/grade-card, recorded on 2026-12-18 for a drawn, invented card
 * front and back. Photos, crops, the capture report and the per-detection
 * detail of the older flat fields are left out, and the list of defects two
 * photos cannot rule out is cut to two; what remains is as the service sent
 * it. The service scores surface only in shadow mode, so the surface axis is
 * withheld while its shadow models still report numbers under `models`: those
 * must never be read as a score.
 */
export const RECORDED_GRADE_ANSWER: { success: boolean; grading: Record<string, unknown> } = {
  success: true,
  grading: {
    id: 'grade-recorded0001',
    grade: 10,
    gradeLabel: 'Gem Mint',
    totalScore: 1000,
    game: 'pokemon',
    cardId: '',
    cardName: 'Unknown Card',
    timestamp: '2026-12-18T15:33:05Z',
    scanMode: 'quick',
    psaRange: {
      high: 10,
      low: 8,
    },
    estimatedGradedValue: null,
    axes: {
      centering: {
        reason: null,
        score: 10,
        sides: {
          back: {
            measurement: {
              bordersMm: {
                bottom: 3.13,
                left: 3.2,
                right: 3.13,
                top: 3.21,
              },
              boundSigmas: 2,
              layout: 'back',
              leftRight: {
                high: 52.1,
                low: 50,
                ratio: 50.6,
              },
              sigmaMm: {
                bottom: 0.049,
                left: 0.049,
                right: 0.049,
                top: 0.049,
              },
              topBottom: {
                high: 52.2,
                low: 50,
                ratio: 50.6,
              },
            },
            reason: null,
            score: 10,
            status: 'measured',
            uncertainty: {
              basis: 'border-fit',
              high: 10,
              low: 10,
            },
          },
          front: {
            measurement: {
              bordersMm: {
                bottom: 3.17,
                left: 3.24,
                right: 3.18,
                top: 3.21,
              },
              boundSigmas: 2,
              layout: 'bordered',
              leftRight: {
                high: 52,
                low: 50,
                ratio: 50.5,
              },
              sigmaMm: {
                bottom: 0.049,
                left: 0.049,
                right: 0.049,
                top: 0.049,
              },
              topBottom: {
                high: 51.8,
                low: 50,
                ratio: 50.3,
              },
            },
            reason: null,
            score: 10,
            status: 'measured',
            uncertainty: {
              basis: 'border-fit',
              high: 10,
              low: 10,
            },
          },
        },
        sources: ['classical'],
        status: 'measured',
        uncertainty: {
          basis: 'border-fit',
          high: 10,
          low: 10,
        },
      },
      corners: {
        reason: null,
        score: 10,
        sides: {
          back: {
            reason: null,
            score: 10,
            status: 'measured',
            uncertainty: {
              basis: 'heuristic-band',
              high: 10,
              low: 9,
            },
          },
          front: {
            reason: null,
            score: 10,
            status: 'measured',
            uncertainty: {
              basis: 'heuristic-band',
              high: 10,
              low: 9,
            },
          },
        },
        sources: ['classical'],
        status: 'measured',
        uncertainty: {
          basis: 'heuristic-band',
          high: 10,
          low: 9,
        },
      },
      edges: {
        reason: null,
        score: 10,
        sides: {
          back: {
            reason: null,
            score: 10,
            status: 'measured',
            uncertainty: {
              basis: 'heuristic-band',
              high: 10,
              low: 9,
            },
          },
          front: {
            reason: null,
            score: 10,
            status: 'measured',
            uncertainty: {
              basis: 'heuristic-band',
              high: 10,
              low: 9,
            },
          },
        },
        sources: ['classical'],
        status: 'measured',
        uncertainty: {
          basis: 'heuristic-band',
          high: 10,
          low: 9,
        },
      },
      surface: {
        reason:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        score: null,
        sides: {
          back: {
            reason:
              'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
            score: null,
            status: 'withheld',
            uncertainty: null,
          },
          front: {
            reason:
              'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
            score: null,
            status: 'withheld',
            uncertainty: null,
          },
        },
        sources: [],
        status: 'withheld',
        uncertainty: null,
      },
    },
    overall: {
      axesUsed: ['centering', 'corners', 'edges'],
      axesWithheld: [
        {
          axis: 'surface',
          reason:
            'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        },
      ],
      certification: 'This is an estimate from photos. It is not a grade from a grading company.',
      estimate: 10,
      high: 10,
      low: 8,
      method: 'bottleneck',
      reason: null,
      sidesUsed: ['front', 'back'],
      status: 'measured',
    },
    centering: {
      confidenceBand: 'high',
      defects: [],
      details: 'L/R 50.5 / 49.5, T/B 50.3 / 49.7 (3.24 / 3.18 mm, 3.21 / 3.17 mm)',
      score: 10,
      scoreHigh: 10,
      scoreLow: 10,
      withheld: false,
    },
    corners: {
      confidenceBand: 'moderate',
      defects: [],
      details:
        'No pale wear found along the corner rim. Wear thinner than 0.26 mm or shorter than 1 mm is not seen.',
      score: 10,
      withheld: false,
    },
    edges: {
      confidenceBand: 'moderate',
      defects: [],
      details:
        'No pale wear found along the edge rim. Wear thinner than 0.26 mm or shorter than 1 mm is not seen.',
      score: 10,
      withheld: false,
    },
    surface: {
      confidenceBand: 'low',
      defects: [],
      details:
        'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
      score: null,
      withheld: true,
      withheldReason:
        'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
    },
    front: {
      centering: {
        confidenceBand: 'high',
        defects: [],
        details: 'L/R 50.5 / 49.5, T/B 50.3 / 49.7 (3.24 / 3.18 mm, 3.21 / 3.17 mm)',
        score: 10,
        scoreHigh: 10,
        scoreLow: 10,
        withheld: false,
      },
      corners: {
        confidenceBand: 'moderate',
        defects: [],
        details:
          'No pale wear found along the corner rim. Wear thinner than 0.26 mm or shorter than 1 mm is not seen.',
        score: 10,
        withheld: false,
      },
      edges: {
        confidenceBand: 'moderate',
        defects: [],
        details:
          'No pale wear found along the edge rim. Wear thinner than 0.26 mm or shorter than 1 mm is not seen.',
        score: 10,
        withheld: false,
      },
      surface: {
        confidenceBand: 'low',
        defects: [],
        details:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        score: null,
        withheld: true,
        withheldReason:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
      },
    },
    back: {
      centering: {
        confidenceBand: 'high',
        defects: [],
        details: 'L/R 50.6 / 49.4, T/B 50.6 / 49.4 (3.20 / 3.13 mm, 3.21 / 3.13 mm)',
        score: 10,
        scoreHigh: 10,
        scoreLow: 10,
        withheld: false,
      },
      corners: {
        confidenceBand: 'moderate',
        defects: [],
        details:
          'No pale wear found along the corner rim. Wear thinner than 0.27 mm or shorter than 1 mm is not seen.',
        score: 10,
        withheld: false,
      },
      edges: {
        confidenceBand: 'moderate',
        defects: [],
        details:
          'No pale wear found along the edge rim. Wear thinner than 0.27 mm or shorter than 1 mm is not seen.',
        score: 10,
        withheld: false,
      },
      surface: {
        confidenceBand: 'low',
        defects: [],
        details:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        score: null,
        withheld: true,
        withheldReason:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
      },
    },
    claims: [],
    reflections: [],
    cannotRuleOut: [
      {
        kind: 'surface_not_measured',
        reason:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
      },
      {
        kind: 'light_scratches',
        reason:
          'Fine surface scratches only show when light rakes across the card. Straight-on photos can miss them.',
      },
    ],
    models: [
      {
        id: 'classical-cv',
        kind: 'classical',
        mode: 'active',
        version: 'cv-2.0.0',
      },
      {
        id: 'classical-surface',
        kind: 'classical',
        mode: 'shadow',
        output: {
          back: 2,
          front: 4,
        },
        version: 'cv-2.0.0',
      },
      {
        id: 'onnx-corners',
        kind: 'onnx',
        mode: 'shadow',
        output: {
          back: 7,
          front: 7,
        },
        version: 'sha256:21b40f463d86',
      },
      {
        id: 'onnx-edges',
        kind: 'onnx',
        mode: 'shadow',
        output: {
          back: 7,
          front: 7,
        },
        version: 'sha256:508d713c82ad',
      },
      {
        id: 'onnx-surface',
        kind: 'onnx',
        mode: 'shadow',
        output: {
          back: null,
          front: null,
        },
        version: 'sha256:a34982214314',
      },
    ],
  },
};
