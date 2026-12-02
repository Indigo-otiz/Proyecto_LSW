import { normalizeText } from './text.js';

/**
 * Léxico financiero propio `noticias-lexicon/5`, en inglés porque los feeds lo están.
 * Listas y reglas escritas para C06; no copian diccionarios con licencia restrictiva.
 *
 * - Las contracciones se unen antes de tokenizar ("isn't" → `isnt`, "won't" → `wont`).
 * - Términos y texto se comparan por raíz (stem), así "narrow/narrows/narrowed" o "fall/fell" coinciden.
 * - Reglas de co-ocurrencia sujeto+verbo: "net loss narrows" es positivo, "erases gains" negativo, etc.
 *   Desde la versión 4 (cuarta revisión, W1) se elige el par más cercano de forma global y los conectores
 *   "after/as/amid/on/while/following/despite/but" cortan el segmento: en "Stock drops after SEC probe" la
 *   investigación no se empareja con "drops".
 * - La negación cuenta negadores antes del término y también entre sujeto y verbo de una regla, con
 *   paridad: dos negadores se cancelan (W2).
 * - "not only/just" no niega; lo que sigue a "despite" no puntúa; "flat/mixed/little changed" neutralizan
 *   la cláusula salvo que haya un movimiento fuerte de precio (S1).
 */
export const NOTICIAS_LEXICON_VERSION = 'noticias-lexicon/5';

export const POSITIVE_TERMS: readonly string[] = [
  'beat', 'beats', 'top estimates', 'tops estimates', 'topped estimates', 'tops expectations', 'top expectations',
  'tops forecasts', 'exceeds', 'exceeded', 'surpasses', 'surpassed', 'comes in ahead', 'ahead of estimates',
  'upgrade', 'upgrades', 'upgraded', 'outperform', 'outperforms', 'overweight', 'buy rating',
  'record revenue', 'record profit', 'record high', 'all time high', 'new high',
  'growth', 'strong demand', 'robust', 'bullish', 'optimistic', 'upbeat', 'accelerating',
  'buyback', 'share repurchase', 'approval', 'approves', 'approved', 'partnership', 'wins contract', 'win contract',
  'expansion', 'rebound', 'rebounds', 'rally', 'rallies', 'surge', 'surges', 'soar', 'soars', 'gain', 'gains',
  'jump', 'jumps', 'rise', 'rises', 'rose', 'climb', 'climbs', 'pop', 'pops', 'popped', 'win', 'wins', 'nod',
  'join s p 500', 'joins s p 500', 'added to s p 500',
];

export const NEGATIVE_TERMS: readonly string[] = [
  'miss', 'misses', 'missed', 'falls short', 'disappoint', 'disappoints', 'disappointing',
  'downgrade', 'downgrades', 'downgraded', 'underperform', 'underperforms', 'underweight', 'sell rating',
  'junk', 'warn', 'warns', 'warned', 'warning', 'lawsuit', 'lawsuits', 'sue', 'sues', 'sued', 'probe', 'probes',
  'investigation', 'recall', 'recalls', 'bankruptcy', 'chapter 11', 'default', 'layoff', 'layoffs',
  'job cuts', 'fraud', 'sec charges', 'dilution', 'dilute', 'dilutes', 'diluting', 'stock offering',
  'resign', 'resigns', 'resigned', 'ousted', 'steps down', 'step down', 'fine', 'fines', 'fined',
  'breach', 'outage', 'hurt', 'hurts',
  'plunge', 'plunges', 'plummet', 'plummets', 'tumble', 'tumbles', 'slump', 'slumps', 'fall', 'falls', 'fell',
  'drop', 'drops', 'sink', 'sinks', 'sank', 'slide', 'slides', 'slid', 'slip', 'slips', 'crash', 'crashes',
  'dive', 'dives', 'dived', 'skid', 'skids', 'skidded',
  'short interest surges', 'short interest rises', 'short interest jumps', 'short interest climbs',
  'reject', 'rejects', 'rejected', 'rejection', 'decline', 'declines', 'loss', 'losses',
  'weak', 'weaker', 'bearish', 'downbeat', 'delay', 'delays', 'delayed', 'halt', 'halts', 'halted',
  '52 week low', 'record low',
];

/** Frases neutrales con precedencia: se consumen sin puntuar. */
export const NEUTRAL_TERMS: readonly string[] = [
  'declines to comment', 'declined to comment', 'settles lawsuit', 'settled lawsuit', 'settle lawsuit',
  'fine tuning', 'fine tune', 'fine tunes', 'fine tuned',
];

/** Negadores (tras unir contracciones). Un negador seguido de "only/just/merely" no niega. */
export const NEGATORS: readonly string[] = [
  'not', 'no', 'never', 'without', 'nor', 'cannot', 'cant',
  'isnt', 'arent', 'wasnt', 'werent', 'doesnt', 'dont', 'didnt', 'hasnt', 'havent', 'hadnt',
  'couldnt', 'wouldnt', 'shouldnt', 'wont', 'fail', 'fails', 'failed', 'avoid', 'avoids', 'avoided',
  // Versión 5 (revisión final, W1): expectativas negadas y rechazos de un tribunal o regulador.
  'unlikely', 'unable', 'less', 'refuse', 'refuses', 'refused',
];

/**
 * Palabras de relleno que no ocupan la ventana de negación ("no longer expects to meet targets"):
 * así un negador separado por verbos auxiliares sigue alcanzando al término.
 */
export const NEGATION_FILLERS: readonly string[] = [
  'longer', 'expects', 'expect', 'expected', 'expecting', 'to', 'be', 'is', 'are', 'was', 'were', 'will', 'would',
  'likely', 'set', 'seen', 'going', 'able', 'still', 'yet',
];

/** Palabras que abren una subordinada concesiva: lo que sigue en la cláusula no puntúa. */
export const CONCESSIVE_MARKERS: readonly string[] = ['despite'];

/** Conectores que separan hechos dentro de una cláusula: las reglas sujeto+verbo no los cruzan. */
export const RULE_SEGMENT_BREAKERS: readonly string[] = ['after', 'as', 'amid', 'on', 'while', 'following', 'despite', 'but'];

/** Expresiones de movimiento nulo: neutralizan la cláusula salvo que haya un movimiento fuerte de precio. */
export const CLAUSE_NEUTRALIZERS: readonly string[] = ['little changed', 'unchanged', 'flat', 'mixed'];

/** Movimientos fuertes que impiden neutralizar ("shares plunge 20% as sales come in flat"). */
export const STRONG_MOVES: readonly string[] = [
  'plunge', 'plummet', 'crash', 'tumble', 'sink', 'dive', 'skid', 'soar', 'surge', 'jump', 'pop', 'rally', 'slump',
];

/** Palabras que, tras un negador, anulan la negación: "not only", "isn't just", "not merely". */
export const NEGATION_CANCELLERS: readonly string[] = ['only', 'just', 'merely'];

export const NEGATION_WINDOW = 3;
export const RULE_DISTANCE = 4;

interface RuleDefinition {
  readonly name: string;
  readonly subjects: readonly string[];
  readonly verbs: readonly string[];
  readonly polarity: 1 | -1 | 0;
}

const UP = ['rise', 'rises', 'rose', 'surge', 'surges', 'surged', 'jump', 'jumps', 'jumped', 'soar', 'soars', 'soared',
  'climb', 'climbs', 'climbed', 'spike', 'spikes', 'spiked', 'increase', 'increases', 'increased', 'balloon', 'higher',
  'double', 'doubles', 'doubled'];
const RAISE = ['raise', 'raises', 'raised', 'boost', 'boosts', 'boosted', 'lift', 'lifts', 'lifted', 'hike', 'hikes', 'hiked',
  'increase', 'increases', 'increased', 'ups'];
const LOWER = ['cut', 'cuts', 'lower', 'lowers', 'lowered', 'slash', 'slashes', 'slashed', 'reduce', 'reduces', 'reduced',
  'trim', 'trims', 'trimmed'];
const GUIDANCE = ['guidance', 'outlook', 'forecast', 'forecasts', 'target', 'targets', 'view'];
const TARGETS = ['estimates', 'estimate', 'expectations', 'forecast', 'forecasts', 'consensus', 'views', 'target', 'targets', 'goal', 'goals'];
// Magnitudes cuya subida es mala noticia: costos, deuda, morosidad, cargos, inventarios.
const COSTS = ['cost', 'costs', 'expense', 'expenses', 'spending', 'debt', 'debts', 'delinquency', 'delinquencies',
  'default', 'defaults', 'charge', 'charges', 'inventory', 'inventories'];
const DIVIDEND = ['dividend', 'dividends', 'payout'];
const DOWN = ['fall', 'falls', 'fell', 'drop', 'drops', 'dropped', 'decline', 'declines', 'declined', 'slip', 'slips',
  'slipped', 'slump', 'slumps', 'slumped', 'shrink', 'shrinks', 'shrank', 'lower', 'weaken', 'weakens', 'weakened',
  'cool', 'cools', 'cooled', 'slow', 'slows', 'slowed', 'soften', 'softens', 'softened', 'miss', 'misses', 'missed',
  'halve', 'halves', 'halved', 'stall', 'stalls', 'stalled', 'decelerate', 'decelerates', 'decelerated',
  'plunge', 'plunges', 'plunged', 'plummet', 'plummets', 'plummeted', 'tumble', 'tumbles', 'tumbled', 'sink', 'sinks',
  'sank', 'slide', 'slides', 'slid', 'crash', 'crashes', 'crashed', 'collapse', 'collapses', 'collapsed'];
const PROBES = ['probe', 'probes', 'investigation', 'investigations', 'inquiry', 'case', 'lawsuit', 'lawsuits', 'suit',
  'charges', 'appeal', 'appeals', 'fine', 'fines', 'penalty', 'ruling'];

/** Reglas sujeto+verbo; ante empate de distancia gana la que aparece antes en esta lista. */
export const CLAUSE_RULES: readonly RuleDefinition[] = [
  { name: 'estimates+beat', subjects: TARGETS, verbs: ['beat', 'beats', 'beating', 'top', 'tops', 'topped', 'exceed', 'exceeds', 'exceeded', 'surpass', 'surpasses', 'surpassed', 'ahead', 'meet', 'meets', 'met', 'hit', 'hits'], polarity: 1 },
  { name: 'estimates+miss', subjects: TARGETS, verbs: ['miss', 'misses', 'missed', 'short', 'below', 'trail', 'trails', 'trailed', 'lag', 'lags', 'lagged'], polarity: -1 },
  { name: 'close+lower', subjects: ['close', 'closes', 'closed', 'end', 'ends', 'ended', 'trade', 'trades', 'traded', 'shares', 'stock', 'stocks', 'open', 'opens', 'opened'], verbs: ['lower'], polarity: -1 },
  { name: 'close+higher', subjects: ['close', 'closes', 'closed', 'end', 'ends', 'ended', 'trade', 'trades', 'traded', 'shares', 'stock', 'stocks', 'open', 'opens', 'opened'], verbs: ['higher'], polarity: 1 },
  { name: 'losses+pared', subjects: ['loss', 'losses'], verbs: ['pare', 'pares', 'pared', 'paring', 'erase', 'erases', 'erased', 'recoup', 'recoups', 'recouped', 'recover', 'recovers', 'recovered'], polarity: 1 },
  { name: 'probe+closed', subjects: PROBES, verbs: ['close', 'closes', 'closed', 'end', 'ends', 'ended', 'drop', 'drops', 'dropped', 'dismiss', 'dismisses', 'dismissed', 'conclude', 'concludes', 'concluded', 'clear', 'clears', 'cleared', 'win', 'wins', 'won', 'overturn', 'overturns', 'overturning', 'overturned', 'vacate', 'vacated'], polarity: 1 },
  { name: 'rating+cut', subjects: ['rating', 'ratings'], verbs: [...LOWER, 'downgrade', 'downgrades', 'downgraded'], polarity: -1 },
  { name: 'rating+raise', subjects: ['rating', 'ratings'], verbs: [...RAISE, 'upgrade', 'upgrades', 'upgraded'], polarity: 1 },
  { name: 'profit+down', subjects: ['profit', 'profits', 'earnings', 'revenue', 'sales', 'demand', 'growth'], verbs: DOWN, polarity: -1 },
  { name: 'profit+up', subjects: ['profit', 'profits', 'earnings', 'revenue', 'sales', 'demand'], verbs: [...UP, 'grow', 'grows', 'grew', 'strong', 'record'], polarity: 1 },
  { name: 'profit+posted', subjects: ['profit', 'profits'], verbs: ['post', 'posts', 'posted', 'report', 'reports', 'reported', 'swing', 'swings', 'swung', 'turn', 'turns', 'turned', 'return', 'returns', 'returned'], polarity: 1 },
  // Versión 5 (revisión final, W1): sustantivos positivos cuya acción los vuelve malas noticias.
  { name: 'buyback+stop', subjects: ['buyback', 'buybacks', 'repurchase', 'repurchases'], verbs: ['suspend', 'suspends', 'suspended', 'halt', 'halts', 'halted', 'pause', 'pauses', 'paused', 'end', 'ends', 'ended', 'cancel', 'cancels', 'canceled', 'cancelled', 'scrap', 'scraps', 'scrapped'], polarity: -1 },
  { name: 'approval+blocked', subjects: ['approval', 'approvals'], verbs: ['block', 'blocks', 'blocked', 'delay', 'delays', 'delayed', 'fade', 'fades', 'faded', 'deny', 'denies', 'denied', 'reject', 'rejects', 'rejected', 'withhold', 'withholds', 'withheld'], polarity: -1 },
  { name: 'deal+ended', subjects: ['partnership', 'partnerships', 'deal', 'deals', 'contract', 'contracts', 'agreement', 'agreements', 'merger', 'acquisition', 'alliance'], verbs: ['end', 'ends', 'ended', 'terminate', 'terminates', 'terminated', 'cancel', 'cancels', 'canceled', 'cancelled', 'collapse', 'collapses', 'collapsed', 'scrap', 'scraps', 'scrapped', 'lose', 'loses', 'lost', 'abandon', 'abandons', 'abandoned'], polarity: -1 },
  { name: 'workforce+cut', subjects: ['workforce', 'jobs', 'staff', 'employees', 'workers', 'headcount', 'positions'], verbs: [...LOWER, 'eliminate', 'eliminates', 'eliminated', 'lay', 'lays', 'laid', 'shed', 'sheds', 'axe', 'axes'], polarity: -1 },
  { name: 'margin+up', subjects: ['margin', 'margins'], verbs: ['expand', 'expands', 'expanded', 'widen', 'widens', 'widened', 'improve', 'improves', 'improved', ...UP], polarity: 1 },
  { name: 'margin+down', subjects: ['margin', 'margins'], verbs: ['contract', 'contracts', 'shrink', 'shrinks', 'shrank', 'narrow', 'narrows', 'narrowed', 'squeeze', 'squeezed', 'compress', 'compressed', 'fall', 'falls', 'fell', 'decline', 'declines', 'erode', 'erodes'], polarity: -1 },
  { name: 'loss+narrow', subjects: ['loss', 'losses'], verbs: ['narrow', 'narrows', 'narrowed', 'narrower', 'shrink', 'shrinks', 'shrank', 'smaller', ...LOWER], polarity: 1 },
  { name: 'loss+widen', subjects: ['loss', 'losses'], verbs: ['widen', 'widens', 'widened', 'wider', 'deepen', 'deepens', 'deepened', 'bigger', 'larger', 'double', 'doubles', 'doubled'], polarity: -1 },
  { name: 'gains+erase', subjects: ['gain', 'gains', 'rally', 'rallies', 'advance', 'advances', 'rise'], verbs: ['erase', 'erases', 'erased', 'pare', 'pares', 'pared', 'trim', 'trims', 'trimmed', 'give', 'gives', 'gave', 'surrender', 'surrenders', 'wipe', 'wipes', 'wiped', 'reverse', 'reverses', 'reversed', 'fade', 'fades', 'faded', 'lose', 'loses'], polarity: -1 },
  { name: 'costs+up', subjects: COSTS, verbs: UP, polarity: -1 },
  { name: 'costs+down', subjects: COSTS, verbs: [...LOWER, 'fall', 'falls', 'fell', 'drop', 'drops', 'dropped', 'decline', 'declines', 'declined'], polarity: 1 },
  { name: 'guidance+raise', subjects: GUIDANCE, verbs: RAISE, polarity: 1 },
  { name: 'guidance+cut', subjects: GUIDANCE, verbs: [...LOWER, 'withdraw', 'withdraws', 'withdrew', 'pull', 'pulls', 'pulled', 'suspend', 'suspends', 'suspended', 'below'], polarity: -1 },
  { name: 'guidance+reaffirm', subjects: GUIDANCE, verbs: ['reaffirm', 'reaffirms', 'reaffirmed', 'reiterate', 'reiterates', 'reiterated', 'maintain', 'maintains', 'maintained', 'affirm', 'affirms'], polarity: 0 },
  { name: 'dividend+raise', subjects: DIVIDEND, verbs: RAISE, polarity: 1 },
  { name: 'dividend+cut', subjects: DIVIDEND, verbs: [...LOWER, 'suspend', 'suspends', 'suspended', 'eliminate', 'eliminates', 'eliminated', 'halt', 'halts', 'halted'], polarity: -1 },
];

const IRREGULAR: Readonly<Record<string, string>> = {
  fell: 'fall', fallen: 'fall', sank: 'sink', sunk: 'sink', slid: 'slide', rose: 'rise', risen: 'rise',
  sued: 'sue', gave: 'give', given: 'give', shrank: 'shrink', shrunk: 'shrink', withdrew: 'withdraw',
  wider: 'widen', narrower: 'narrow', smaller: 'small', bigger: 'big', larger: 'large', higher: 'high', met: 'meet',
};

/** Palabras cuya raíz chocaría con un término del léxico ("meeting" ≠ "meet", "node" ≠ "nod"): se conservan. */
const PROTECTED: ReadonlySet<string> = new Set([
  'meeting', 'meetings', 'finding', 'findings', 'financing', 'refinancing', 'node', 'nodes', 'rating', 'ratings',
  'wine', 'wines', 'pope', 'popes',
]);

/** Raíz aproximada y consistente: se aplica igual a términos y texto, así que basta con que coincidan. */
export function stem(word: string): string {
  if (PROTECTED.has(word)) return word;
  let w = IRREGULAR[word] ?? word;
  if (w.length > 4 && w.endsWith('ies')) {
    w = `${w.slice(0, -3)}i`;
  } else {
    for (const suffix of ['ing', 'ed', 'es', 's']) {
      if (w.endsWith(suffix) && w.length - suffix.length >= 3 && !(suffix === 's' && /(ss|us|is)$/.test(w))) {
        w = w.slice(0, -suffix.length);
        break;
      }
    }
  }
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  if (/([b-df-hj-km-np-tv-z])\1$/.test(w) && !/(ll|ss|zz|ff)$/.test(w)) w = w.slice(0, -1);
  if (w.length > 2 && w.endsWith('y')) w = `${w.slice(0, -1)}i`;
  return w;
}

/** Une contracciones ("isn't" → "isnt", "Apple's" → "Apples") antes de normalizar. */
export function joinContractions(text: string): string {
  return text.normalize('NFKC').replace(/(\p{L})['’](t|s|re|ve|ll|d|m)(?![\p{L}\p{N}])/giu, '$1$2');
}

export function tokenize(text: string): string[] {
  const normalized = normalizeText(joinContractions(text));
  return normalized.length === 0 ? [] : normalized.split(' ');
}

/**
 * Signos que cierran una cláusula: la negación y las reglas no cruzan "No. 1", "without delay, approval", etc.
 * Comillas y paréntesis no cortan: en `never "beats"` o `(not) in bankruptcy` la negación sigue aplicando.
 */
const CLAUSE_BOUNDARY = /[.,;:!?]+/u;

export function splitClauses(text: string): string[] {
  return joinContractions(text).split(CLAUSE_BOUNDARY);
}

type Polarity = 1 | -1 | 0;

interface Term {
  readonly stems: readonly string[];
  readonly polarity: Polarity;
  readonly text: string;
}

const toStems = (text: string): string[] => tokenize(text).map(stem);

/** Más tokens primero: las frases tienen precedencia sobre los términos que contienen. */
const TERMS: readonly Term[] = [
  ...NEUTRAL_TERMS.map(text => ({ stems: toStems(text), polarity: 0 as const, text })),
  ...POSITIVE_TERMS.map(text => ({ stems: toStems(text), polarity: 1 as const, text })),
  ...NEGATIVE_TERMS.map(text => ({ stems: toStems(text), polarity: -1 as const, text })),
].sort((a, b) => b.stems.length - a.stems.length);

const RULES = CLAUSE_RULES.map((rule, priority) => ({
  ...rule,
  priority,
  subjectStems: new Set(rule.subjects.map(stem)),
  verbStems: new Set(rule.verbs.map(stem)),
}));

const NEGATOR_SET = new Set(NEGATORS);
const CONCESSIVE_SET = new Set(CONCESSIVE_MARKERS);
const BREAKER_SET = new Set(RULE_SEGMENT_BREAKERS);
const CANCELLER_SET = new Set(NEGATION_CANCELLERS);
const FILLER_SET = new Set(NEGATION_FILLERS);
const COST_STEMS = new Set(COSTS.map(stem));
const NEUTRALIZER_STEMS = CLAUSE_NEUTRALIZERS.map(toStems);
const STRONG_STEMS = new Set(STRONG_MOVES.map(stem));
const PRICE_SUBJECTS = new Set(['shares', 'stock', 'stocks'].map(stem));

export interface TermMatch {
  readonly term: string;
  readonly polarity: 1 | -1;
  readonly negated: boolean;
}

export interface TextMatches {
  readonly positive: number;
  readonly negative: number;
  readonly matches: readonly TermMatch[];
}

interface RawMatch {
  readonly start: number;
  readonly end: number;
  readonly polarity: Polarity;
  readonly term: string;
}

function isNegator(tokens: readonly string[], index: number): boolean {
  return NEGATOR_SET.has(tokens[index]!) && !CANCELLER_SET.has(tokens[index + 1] ?? '');
}

function isNeutralClause(stems: readonly string[]): boolean {
  if (stems.some(s => STRONG_STEMS.has(s))) return false;
  return NEUTRALIZER_STEMS.some(phrase =>
    stems.some((_, start) => phrase.every((s, offset) => stems[start + offset] === s)));
}

/** Segmento de cada token: los conectores cortan, de modo que una regla no empareja hechos distintos. */
function segmentsOf(tokens: readonly string[]): number[] {
  let segment = 0;
  return tokens.map(token => (BREAKER_SET.has(token) ? (segment += 1) : segment));
}

function matchClause(tokens: readonly string[]): RawMatch[] {
  const stems = tokens.map(stem);
  const segments = segmentsOf(tokens);
  const used = tokens.map(() => false);
  const raw: RawMatch[] = [];

  // Reglas: todos los pares candidatos, aceptados del más cercano al más lejano (empate: prioridad de la regla).
  const candidates: { i: number; j: number; distance: number; rule: (typeof RULES)[number] }[] = [];
  for (const rule of RULES) {
    for (let i = 0; i < stems.length; i += 1) {
      if (!rule.subjectStems.has(stems[i]!)) continue;
      for (let j = Math.max(0, i - RULE_DISTANCE); j <= Math.min(stems.length - 1, i + RULE_DISTANCE); j += 1) {
        if (j === i || segments[j] !== segments[i] || !rule.verbStems.has(stems[j]!)) continue;
        // Un verbo de precio cuyo sujeto son las acciones no cierra una investigación ("shares drop … probe").
        if (rule.name === 'probe+closed' && j > 0 && PRICE_SUBJECTS.has(stems[j - 1]!)) continue;
        candidates.push({ i, j, distance: Math.abs(i - j), rule });
      }
    }
  }
  candidates.sort((a, b) => a.distance - b.distance || a.rule.priority - b.rule.priority || Math.min(a.i, a.j) - Math.min(b.i, b.j));
  for (const { i, j, rule } of candidates) {
    if (used[i] || used[j]) continue;
    used[i] = true;
    used[j] = true;
    raw.push({ start: Math.min(i, j), end: Math.max(i, j) + 1, polarity: rule.polarity, term: rule.name });
  }

  let i = 0;
  while (i < stems.length) {
    if (used[i]) {
      i += 1;
      continue;
    }
    // "up 8%" / "down 30%": movimiento explícito (el % se pierde al normalizar). Si la magnitud que sube es un
    // costo, deuda o morosidad ("Costs up 15%", "Debt up 20%"), el signo se invierte (revisión final, W1).
    if ((tokens[i] === 'up' || tokens[i] === 'down') && /^\d/.test(tokens[i + 1] ?? '')) {
      used[i] = true;
      const costLike = stems.slice(Math.max(0, i - 3), i).some(s => COST_STEMS.has(s));
      const direction = tokens[i] === 'up' ? 1 : -1;
      raw.push({ start: i, end: i + 1, polarity: (costLike ? -direction : direction) as 1 | -1, term: `${tokens[i]} N%${costLike ? ' (costo)' : ''}` });
      i += 1;
      continue;
    }
    const term = TERMS.find(candidate =>
      candidate.stems.every((s, offset) => stems[i + offset] === s && !used[i + offset]));
    if (term === undefined) {
      i += 1;
      continue;
    }
    for (let k = i; k < i + term.stems.length; k += 1) used[k] = true;
    raw.push({ start: i, end: i + term.stems.length, polarity: term.polarity, term: term.text });
    i += term.stems.length;
  }
  return raw.sort((a, b) => a.start - b.start);
}

/**
 * Reconoce reglas sujeto+verbo y términos (frase más larga primero) y aplica la negación:
 * se cuentan los negadores en los 3 tokens previos (misma cláusula, sin cruzar otro término reconocido)
 * y los que quedan entre sujeto y verbo de una regla; un número impar invierte la polaridad.
 * Las frases neutrales se consumen sin puntuar.
 */
export function matchTerms(text: string): TextMatches {
  const matches: TermMatch[] = [];
  let positive = 0;
  let negative = 0;
  for (const clause of splitClauses(text)) {
    const all = tokenize(clause);
    const cut = all.findIndex(token => CONCESSIVE_SET.has(token));
    const tokens = cut >= 0 ? all.slice(0, cut) : all;
    if (isNeutralClause(tokens.map(stem))) continue;
    const clauseMatches = matchClause(tokens);
    let lastEnd = 0;
    for (const match of clauseMatches) {
      if (match.polarity !== 0) {
        let negators = 0;
        // Hacia atrás: hasta 3 tokens con contenido (los de relleno no cuentan), sin cruzar otro término
        // reconocido ni un conector ("Investors avoid stock after downgrade": "avoid" no niega "downgrade").
        let seen = 0;
        for (let k = match.start - 1; k >= lastEnd && seen < NEGATION_WINDOW; k -= 1) {
          if (BREAKER_SET.has(tokens[k]!)) break;
          if (FILLER_SET.has(tokens[k]!)) continue;
          seen += 1;
          if (isNegator(tokens, k)) negators += 1;
        }
        // Negadores entre sujeto y verbo de una regla ("revenue did not rise"), sin contar tokens de otras coincidencias.
        for (let k = match.start + 1; k < match.end - 1; k += 1) {
          if (isNegator(tokens, k) && !clauseMatches.some(other => other !== match && k >= other.start && k < other.end)) {
            negators += 1;
          }
        }
        const negated = negators % 2 === 1;
        const polarity = negated ? (-match.polarity as 1 | -1) : match.polarity;
        if (polarity > 0) positive += 1;
        else negative += 1;
        matches.push({ term: match.term, polarity, negated });
      }
      lastEnd = Math.max(lastEnd, match.end);
    }
  }
  return { positive, negative, matches };
}
