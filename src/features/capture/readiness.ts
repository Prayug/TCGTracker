/**
 * What the scanner and the grading page say about service readiness.
 *
 * Both pages build their notice from this one function, so they cannot
 * disagree. The collector-facing words say what works and what to do instead;
 * anything a developer would need sits in `diagnostics`, shown on request.
 */
import type {
  Capability,
  ReadinessReport,
  ReadinessResult,
  VisionGame,
} from '../../services/cardScannerApi';

export type ReadinessTask = 'identify' | 'grade';

export type ReadinessCode =
  | 'checking'
  | 'ok'
  | 'api_offline'
  | 'vision_offline'
  | 'vision_not_ready'
  | 'no_reference_index'
  | 'reference_index_partial'
  | 'no_photo_reader'
  | 'no_provider';

export type FallbackId = 'manual-lookup' | 'typed-details' | 'local-checks' | 'resume-later';

export interface DiagnosticLine {
  label: string;
  value: string;
  /** null = unknown, because the part that would say did not answer. */
  ok: boolean | null;
}

export interface ReadinessView {
  code: ReadinessCode;
  /** ready: works. limited: works with a caveat. unavailable: photos cannot be sent now. */
  level: 'checking' | 'ready' | 'limited' | 'unavailable';
  title: string;
  body: string;
  /** A photo can be sent for this task right now. */
  canSend: boolean;
  /** Typed card details can be looked up right now (identify only). */
  canLookUpTyped: boolean;
  phoneCapture: boolean;
  fallbacks: FallbackId[];
  diagnostics: DiagnosticLine[];
  /** For someone running the app themselves. Never part of the main message. */
  operatorNote: string | null;
}

const GAME_LABEL: Record<VisionGame, string> = { pokemon: 'Pokémon', onepiece: 'One Piece' };

const count = (n: number | null): string => (n == null ? 'unknown' : n.toLocaleString('en-US'));

function diagnostics(report: ReadinessReport): DiagnosticLine[] {
  const lines: DiagnosticLine[] = [
    { label: 'App server', value: 'Answering', ok: true },
    {
      label: 'Vision service',
      value: report.vision.ready
        ? `Ready${report.vision.version ? ` (version ${report.vision.version})` : ''}`
        : (report.vision.reason ?? report.vision.code.replace(/_/g, ' ')),
      ok: report.vision.ready,
    },
  ];
  for (const game of ['pokemon', 'onepiece'] as const) {
    const index = report.referenceIndex ? report.referenceIndex[game] : undefined;
    lines.push({
      label: `${GAME_LABEL[game]} reference index`,
      value:
        index === undefined
          ? 'Unknown while the vision service is not answering'
          : index === null
            ? 'Not built'
            : `${count(index.cards)} cards${index.complete === false ? ', partial' : ''}${
                index.version ? `, ${index.version}` : ''
              }`,
      ok: index === undefined ? null : index !== null && index.ready,
    });
  }
  if (report.inference) {
    for (const provider of report.inference.providers) {
      lines.push({
        label: `Scoring: ${provider.id}`,
        value: provider.ready
          ? `Ready${provider.mode ? `, ${provider.mode}` : ''}`
          : (provider.reason ?? 'Not available'),
        ok: provider.ready,
      });
    }
  } else {
    lines.push({
      label: 'Scoring',
      value: 'Unknown while the vision service is not answering',
      ok: null,
    });
  }
  if (report.photoReader) {
    lines.push({
      label: 'Text reader',
      value: report.photoReader.ready ? 'Ready' : (report.photoReader.reason ?? 'Not available'),
      ok: report.photoReader.ready,
    });
  }
  lines.push({
    label: 'Phone capture',
    value: report.phoneCapture.ready
      ? `Ready, codes last ${Math.round(report.phoneCapture.ttlSeconds / 60)} minutes`
      : (report.phoneCapture.reason ?? 'Not available'),
    ok: report.phoneCapture.ready,
  });
  return lines;
}

function operatorNote(report: ReadinessReport): string | null {
  if (report.vision.ready) return null;
  if (report.vision.code === 'not_ready') {
    return 'The vision service answers but reports that its image pipeline is not ready. Its own readiness report, on the machine that runs it, says what is missing.';
  }
  switch (report.diagnostics.visionAddress) {
    case 'not-configured':
      return 'No vision service address is set. Set CARD_SCANNER_URL on the API server.';
    case 'default-local':
      return 'The API looks for the vision service on its own machine. Start it there (cd card-scanner-backend, then python app.py) or set CARD_SCANNER_URL on the API server.';
    default:
      return 'The API could not use the vision service at its configured address. Check that service and CARD_SCANNER_URL on the API server.';
  }
}

const UNAVAILABLE_FALLBACKS: Record<ReadinessTask, FallbackId[]> = {
  identify: ['manual-lookup', 'local-checks', 'resume-later'],
  grade: ['local-checks', 'resume-later'],
};

export function describeReadiness(
  result: ReadinessResult | null,
  task: ReadinessTask,
  game: VisionGame
): ReadinessView {
  if (!result) {
    return {
      code: 'checking',
      level: 'checking',
      title: 'Checking the photo service',
      body: 'You can start taking photos now.',
      canSend: false,
      canLookUpTyped: false,
      phoneCapture: false,
      fallbacks: [],
      diagnostics: [],
      operatorNote: null,
    };
  }

  if (result.api === 'unreachable') {
    return {
      code: 'api_offline',
      level: 'unavailable',
      title: 'The app server is not answering',
      body: 'Nothing can be sent until the connection is back.',
      canSend: false,
      canLookUpTyped: false,
      phoneCapture: false,
      fallbacks: ['local-checks', 'resume-later'],
      diagnostics: [
        {
          label: 'App server',
          value: result.status ? `Answered with status ${result.status}` : 'No answer',
          ok: false,
        },
      ],
      operatorNote:
        'The page could not reach /api on its own origin. Check that the API is running and that the site routes /api to it.',
    };
  }

  const { report } = result;
  const capability: Capability =
    task === 'grade' ? report.capabilities.grade : report.capabilities.identify[game];
  const shared = {
    phoneCapture: report.phoneCapture.ready,
    diagnostics: diagnostics(report),
    operatorNote: operatorNote(report),
  };
  const what = task === 'grade' ? 'Photo grading' : 'Photo recognition';

  if (capability.ready && capability.code === 'ok') {
    return {
      code: 'ok',
      level: 'ready',
      title: `${what} is ready`,
      body: '',
      canSend: true,
      canLookUpTyped: task === 'identify',
      fallbacks: [],
      ...shared,
    };
  }

  switch (capability.code) {
    case 'reference_index_partial':
      return {
        code: 'reference_index_partial',
        level: 'limited',
        title: `Recognition covers part of the ${GAME_LABEL[game]} catalog`,
        body: `${capability.reason ?? 'The reference index is still being built.'} A card outside it will come back as not found; look it up by name instead.`,
        canSend: true,
        canLookUpTyped: true,
        fallbacks: ['manual-lookup'],
        ...shared,
      };
    case 'no_photo_reader':
      return {
        code: 'no_photo_reader',
        level: 'limited',
        title: 'Recognition from a photo alone is off',
        body: 'Type the collector number or the name from the card and the match is made from that. Your photo is still used to tell prints apart.',
        canSend: false,
        canLookUpTyped: true,
        fallbacks: ['typed-details', 'manual-lookup'],
        ...shared,
      };
    case 'no_reference_index':
      return {
        code: 'no_reference_index',
        level: 'unavailable',
        title: `Photo recognition is not set up for ${GAME_LABEL[game]}`,
        body: 'Look the card up by name instead. Photos you add here can still go to a condition estimate.',
        canSend: false,
        canLookUpTyped: false,
        fallbacks: ['manual-lookup', 'local-checks'],
        ...shared,
      };
    case 'no_provider':
    case 'vision_not_ready':
      return {
        code: capability.code,
        level: 'unavailable',
        title: `${what} is not ready`,
        body:
          task === 'grade'
            ? 'The photo service is running but cannot measure photos yet.'
            : 'The photo service is running but cannot read photos yet. Look the card up by name to carry on.',
        canSend: false,
        canLookUpTyped: false,
        fallbacks: UNAVAILABLE_FALLBACKS[task],
        ...shared,
      };
    default:
      return {
        code: 'vision_offline',
        level: 'unavailable',
        title: `${what} is offline`,
        body:
          task === 'grade'
            ? 'Send your photos for an estimate once it is back.'
            : 'Look the card up by name to carry on, or send your photos once it is back.',
        canSend: false,
        canLookUpTyped: false,
        fallbacks: UNAVAILABLE_FALLBACKS[task],
        ...shared,
      };
  }
}

export type CapabilityKey = 'detect' | 'identify' | 'grade' | 'models' | 'phone';

export interface CapabilityLine {
  key: CapabilityKey;
  label: string;
  /** ready: works. limited: works with a caveat. off: not now. unknown: the part that would say did not answer. */
  state: 'ready' | 'limited' | 'off' | 'unknown';
  detail: string;
}

const CAPABILITY_LABEL: Record<CapabilityKey, string> = {
  detect: 'Finding the card in a photo',
  identify: 'Matching the exact print',
  grade: 'Condition estimate',
  models: 'Model files',
  phone: 'Phone camera link',
};

/**
 * One line per capability, so "recognition is offline" can never stand in for
 * the whole service: detection, identification for the active game, grading,
 * the model files behind it and the phone link each say for themselves.
 */
export function capabilityLines(
  result: ReadinessResult | null,
  game: VisionGame
): CapabilityLine[] {
  if (!result) return [];
  const line = (key: CapabilityKey, state: CapabilityLine['state'], detail: string) => ({
    key,
    label: CAPABILITY_LABEL[key],
    state,
    detail,
  });
  if (result.api === 'unreachable') {
    const unknown = 'Unknown while the app server is not answering';
    return (['detect', 'identify', 'grade', 'models', 'phone'] as const).map((key) =>
      line(key, 'unknown', unknown)
    );
  }
  const report = result.report;
  const visionDown =
    report.vision.code === 'not_ready'
      ? 'The photo service is answering but its image pipeline is not ready'
      : 'The photo service is not answering';

  const detect = report.vision.ready
    ? line('detect', 'ready', 'Finds the card edges and straightens the photo')
    : line('detect', 'off', visionDown);

  const id = report.capabilities.identify[game];
  const index = report.referenceIndex ? report.referenceIndex[game] : undefined;
  let identify: CapabilityLine;
  if (id.ready) {
    identify = line(
      'identify',
      'ready',
      index ? `${count(index.cards)} ${GAME_LABEL[game]} cards in the reference index` : 'Ready'
    );
  } else if (id.code === 'reference_index_partial') {
    identify = line(
      'identify',
      'limited',
      `The ${GAME_LABEL[game]} reference index is partial, so some prints may not be found`
    );
  } else if (id.code === 'no_photo_reader') {
    identify = line('identify', 'limited', 'Typed numbers and names only; photos are not read');
  } else if (id.code === 'no_reference_index') {
    identify = line(
      'identify',
      'off',
      `No ${GAME_LABEL[game]} reference index yet. Type the number, or look the card up by name`
    );
  } else {
    identify = line(
      'identify',
      'off',
      report.vision.ready ? (id.reason ?? 'Not available') : visionDown
    );
  }

  const grade = report.capabilities.grade.ready
    ? line('grade', 'ready', 'Measures centering, corners and edges; surface when the photo allows')
    : line(
        'grade',
        'off',
        report.vision.ready ? (report.capabilities.grade.reason ?? 'Not available') : visionDown
      );

  let models: CapabilityLine;
  if (!report.inference) {
    models = line('models', 'unknown', 'Unknown while the photo service is not answering');
  } else {
    const providers = report.inference.providers;
    const active = providers.filter((p) => p.ready && p.mode !== 'shadow' && p.mode !== 'off');
    const shadow = providers.filter((p) => p.mode === 'shadow');
    const missing = providers.filter((p) => !p.ready && p.mode !== 'shadow');
    const parts: string[] = [];
    if (active.length > 0) parts.push(`${active.map((p) => p.id).join(', ')} in use`);
    if (shadow.length > 0) {
      parts.push(
        `${shadow.length} experimental model${shadow.length === 1 ? '' : 's'} run in shadow and do not change scores`
      );
    }
    if (missing.length > 0) {
      parts.push(`${missing.length} not loaded`);
    }
    models = line(
      'models',
      active.length === 0 ? 'off' : missing.length > 0 ? 'limited' : 'ready',
      parts.length > 0 ? parts.join('; ') : 'No scoring models reported'
    );
  }

  const phone = report.phoneCapture.ready
    ? line(
        'phone',
        'ready',
        `Pair a phone with a code that lasts ${Math.round(report.phoneCapture.ttlSeconds / 60)} minutes`
      )
    : line('phone', 'off', report.phoneCapture.reason ?? 'Not available right now');

  return [detect, identify, grade, models, phone];
}
