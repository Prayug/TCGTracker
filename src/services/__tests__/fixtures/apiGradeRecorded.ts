/**
 * What this app's API returned from POST /api/grading/analyze on 2026-12-18
 * when the vision service behind it was the real one (card-scanner-backend
 * 2.0.0, contract v1) and the photos were a drawn, invented card front and
 * back. Photos, crops, the capture report and per-detection detail are left
 * out, and the list of defects two photos cannot rule out is cut to two; ids
 * and the timestamp are replaced. The service scores surface in shadow mode
 * only: the axis is withheld while `models` still carries shadow numbers.
 */
export const RECORDED_API_GRADE: { grading: Record<string, unknown> } = {
  grading: {
    id: 'grade-recorded0001',
    operationId: '00000000-0000-4000-8000-0000000000aa',
    cardId: '',
    cardName: 'Unknown Card',
    cardConfirmed: false,
    game: 'pokemon',
    grade: 10,
    gradeLabel: 'Gem Mint',
    totalScore: 1000,
    axes: {
      centering: {
        score: 10,
        status: 'measured',
        reason: null,
        uncertainty: {
          low: 10,
          high: 10,
          basis: 'border-fit',
        },
        sources: ['classical'],
        sides: {
          front: {
            score: 10,
            status: 'measured',
            reason: null,
            uncertainty: {
              low: 10,
              high: 10,
              basis: 'border-fit',
            },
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
          },
          back: {
            score: 10,
            status: 'measured',
            reason: null,
            uncertainty: {
              low: 10,
              high: 10,
              basis: 'border-fit',
            },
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
          },
        },
      },
      corners: {
        score: 10,
        status: 'measured',
        reason: null,
        uncertainty: {
          low: 9,
          high: 10,
          basis: 'heuristic-band',
        },
        sources: ['classical'],
        sides: {
          front: {
            score: 10,
            status: 'measured',
            reason: null,
            uncertainty: {
              low: 9,
              high: 10,
              basis: 'heuristic-band',
            },
          },
          back: {
            score: 10,
            status: 'measured',
            reason: null,
            uncertainty: {
              low: 9,
              high: 10,
              basis: 'heuristic-band',
            },
          },
        },
      },
      edges: {
        score: 10,
        status: 'measured',
        reason: null,
        uncertainty: {
          low: 9,
          high: 10,
          basis: 'heuristic-band',
        },
        sources: ['classical'],
        sides: {
          front: {
            score: 10,
            status: 'measured',
            reason: null,
            uncertainty: {
              low: 9,
              high: 10,
              basis: 'heuristic-band',
            },
          },
          back: {
            score: 10,
            status: 'measured',
            reason: null,
            uncertainty: {
              low: 9,
              high: 10,
              basis: 'heuristic-band',
            },
          },
        },
      },
      surface: {
        score: null,
        status: 'withheld',
        reason:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        uncertainty: null,
        sources: [],
        sides: {
          front: {
            score: null,
            status: 'withheld',
            reason:
              'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
            uncertainty: null,
          },
          back: {
            score: null,
            status: 'withheld',
            reason:
              'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
            uncertainty: null,
          },
        },
      },
    },
    overall: {
      estimate: 10,
      status: 'measured',
      reason: null,
      low: 8,
      high: 10,
      axesUsed: ['centering', 'corners', 'edges'],
      axesWithheld: [
        {
          axis: 'surface',
          reason:
            'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        },
      ],
      sidesUsed: ['front', 'back'],
      method: 'bottleneck',
      certification: 'This is an estimate from photos. It is not a grade from a grading company.',
    },
    centering: {
      score: 10,
      status: 'measured',
      reason: null,
      withheld: false,
      details: 'L/R 50.5 / 49.5, T/B 50.3 / 49.7 (3.24 / 3.18 mm, 3.21 / 3.17 mm)',
      defects: [],
      confidenceBand: 'high',
      scoreLow: 10,
      scoreHigh: 10,
    },
    corners: {
      score: 10,
      status: 'measured',
      reason: null,
      withheld: false,
      details:
        'No pale wear found along the corner rim. Wear thinner than 0.26 mm or shorter than 1 mm is not seen.',
      defects: [],
      confidenceBand: 'moderate',
      scoreLow: 9,
      scoreHigh: 10,
    },
    edges: {
      score: 10,
      status: 'measured',
      reason: null,
      withheld: false,
      details:
        'No pale wear found along the edge rim. Wear thinner than 0.26 mm or shorter than 1 mm is not seen.',
      defects: [],
      confidenceBand: 'moderate',
      scoreLow: 9,
      scoreHigh: 10,
    },
    surface: {
      score: null,
      status: 'withheld',
      reason:
        'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
      withheld: true,
      withheldReason:
        'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
      details:
        'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
      defects: [],
      confidenceBand: 'low',
    },
    front: {
      centering: {
        score: 10,
        status: 'measured',
        reason: null,
        withheld: false,
        details: 'L/R 50.5 / 49.5, T/B 50.3 / 49.7 (3.24 / 3.18 mm, 3.21 / 3.17 mm)',
        defects: [],
        confidenceBand: 'high',
        scoreLow: 10,
        scoreHigh: 10,
      },
      corners: {
        score: 10,
        status: 'measured',
        reason: null,
        withheld: false,
        details:
          'No pale wear found along the corner rim. Wear thinner than 0.26 mm or shorter than 1 mm is not seen.',
        defects: [],
        confidenceBand: 'moderate',
        scoreLow: 9,
        scoreHigh: 10,
      },
      edges: {
        score: 10,
        status: 'measured',
        reason: null,
        withheld: false,
        details:
          'No pale wear found along the edge rim. Wear thinner than 0.26 mm or shorter than 1 mm is not seen.',
        defects: [],
        confidenceBand: 'moderate',
        scoreLow: 9,
        scoreHigh: 10,
      },
      surface: {
        score: null,
        status: 'withheld',
        reason:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        withheld: true,
        withheldReason:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        details:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        defects: [],
        confidenceBand: 'low',
      },
    },
    back: {
      centering: {
        score: 10,
        status: 'measured',
        reason: null,
        withheld: false,
        details: 'L/R 50.6 / 49.4, T/B 50.6 / 49.4 (3.20 / 3.13 mm, 3.21 / 3.13 mm)',
        defects: [],
        confidenceBand: 'high',
        scoreLow: 10,
        scoreHigh: 10,
      },
      corners: {
        score: 10,
        status: 'measured',
        reason: null,
        withheld: false,
        details:
          'No pale wear found along the corner rim. Wear thinner than 0.27 mm or shorter than 1 mm is not seen.',
        defects: [],
        confidenceBand: 'moderate',
        scoreLow: 9,
        scoreHigh: 10,
      },
      edges: {
        score: 10,
        status: 'measured',
        reason: null,
        withheld: false,
        details:
          'No pale wear found along the edge rim. Wear thinner than 0.27 mm or shorter than 1 mm is not seen.',
        defects: [],
        confidenceBand: 'moderate',
        scoreLow: 9,
        scoreHigh: 10,
      },
      surface: {
        score: null,
        status: 'withheld',
        reason:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        withheld: true,
        withheldReason:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        details:
          'Surface wear was not scored. From one straight-on photo per side, scratches and creases cannot be told apart from printed lines and artwork.',
        defects: [],
        confidenceBand: 'low',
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
    imageUrl: 'data:image/jpeg;base64,AAAA',
    backImageUrl: 'data:image/jpeg;base64,AAAB',
    timestamp: '2026-12-18T15:35:40.000Z',
    estimatedGradedValue: null,
    review: {
      entries: [],
      overrides: {},
      disputes: [],
      identity: null,
    },
  },
};
