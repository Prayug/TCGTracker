import { GradingResultRow, rowToGradingResult } from '../gradingSchema';

function legacyRow(overrides: Partial<GradingResultRow> = {}): GradingResultRow {
  return {
    id: 'grade-legacy-1',
    user_id: null,
    card_id: 'sv1-1',
    card_name: 'Sprigatito',
    game: 'pokemon',
    centering_score: 9,
    corners_score: 0,
    edges_score: 8.5,
    surface_score: 0,
    total_score: 850,
    grade: 8.5,
    grade_label: 'NM-MT+ 8.5',
    defects: '{}',
    image_url: null,
    estimated_value: null,
    created_at: '2026-11-02T10:00:00.000Z',
    ...overrides,
  };
}

describe('rowToGradingResult (rows written before axis outcomes were stored)', () => {
  it('reads an axis the model withheld as unknown, not as the 0 the old writer stored', () => {
    const dto = rowToGradingResult(
      legacyRow({
        full_result: JSON.stringify({
          front: {
            centering: { score: 9, details: 'ok', defects: [] },
            corners: { score: null, withheld: true, withheldReason: 'Glare on two corners' },
            edges: { score: 8.5, details: 'ok', defects: [] },
            surface: { score: null, withheld: true, withheldReason: 'Foil glare' },
          },
        }),
      })
    );

    expect(dto.corners.score).toBeNull();
    expect(dto.corners.status).toBe('withheld');
    expect(dto.corners.reason).toBe('Glare on two corners');
    expect(dto.surface.score).toBeNull();
    expect(dto.surface.status).toBe('withheld');
    expect(dto.centering.score).toBe(9);
    expect(dto.centering.status).toBe('measured');
  });

  it('treats a stored 0 with no model output as not recorded: 0 is not on the 1-10 scale', () => {
    const dto = rowToGradingResult(legacyRow({ full_result: null }));
    expect(dto.corners.score).toBeNull();
    expect(dto.corners.status).toBe('withheld');
    expect(dto.edges.score).toBe(8.5);
  });
});
