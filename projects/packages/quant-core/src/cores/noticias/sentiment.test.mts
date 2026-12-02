import { describe, expect, it } from 'vitest';
import type { NewsArticle } from './input.js';
import { matchTerms, NEGATIVE_TERMS, NEUTRAL_TERMS, NOTICIAS_LEXICON_VERSION, POSITIVE_TERMS, splitClauses, tokenize } from './lexicon.js';
import { aggregateSentiment, normalizeSentiment, recencyWeight, scoreArticle } from './sentiment.js';
import { AS_OF, hoursBefore, TOLERANCE } from './fixtures.mjs';

function art(headline: string, summary?: string, ageHours = 0): NewsArticle {
  const base = { id: headline, source: 'ALPACA', headline, symbols: ['AAPL'], publishedAt: hoursBefore(AS_OF, ageHours) };
  return summary === undefined ? base : { ...base, summary };
}

describe('léxico: listas, tokenización y negación', () => {
  it('no tiene términos repetidos ni en ambas listas', () => {
    const all = [...POSITIVE_TERMS, ...NEGATIVE_TERMS, ...NEUTRAL_TERMS];
    expect(new Set(all).size).toBe(all.length);
  });
  it('tokeniza uniendo contracciones y separando por no alfanuméricos', () => {
    expect(tokenize("Apple didn't miss; EPS +5%")).toEqual(['apple', 'didnt', 'miss', 'eps', '5']);
    expect(tokenize('')).toEqual([]);
  });
  it('las reglas de cláusula tienen prioridad y consumen sus dos palabras', () => {
    const result = matchTerms('Company raises guidance and record profit');
    expect(result.matches.map(m => m.term)).toEqual(['guidance+raise', 'profit+up']);
    expect(result.positive).toBe(2);
  });
  it('NWS-04-A negación a 1 y 3 tokens invierte; a 4 tokens no', () => {
    expect(matchTerms('did not miss').positive).toBe(1);
    // "not" a 3 tokens del término: dentro de la ventana.
    expect(matchTerms('not a big miss')).toMatchObject({ positive: 1, negative: 0 });
    // "not" a 4 tokens: fuera de la ventana, el término conserva su polaridad.
    expect(matchTerms('not really a big miss')).toMatchObject({ positive: 0, negative: 1 });
    expect(matchTerms('avoids bankruptcy').positive).toBe(1);
  });
  it('no confunde "won a contract" con negación', () => {
    expect(matchTerms('Company won a partnership deal').positive).toBe(1);
  });
  it('S1: la negación no cruza un conector', () => {
    // "not" invierte "miss"; "but" corta la ventana, así que "warns" conserva su polaridad negativa. La barrera de
    // término también protege este caso; el corte por conector solo lo aísla "Investors avoid stock after downgrade".
    expect(matchTerms('did not miss but warns')).toMatchObject({ positive: 1, negative: 1 });
  });
  it('la negación no cruza un término ya reconocido, aunque no haya conector', () => {
    // "never" invierte "miss"; para "warns", la ventana se detiene en "miss" y no alcanza "never".
    expect(matchTerms('never miss warns')).toMatchObject({ positive: 1, negative: 1 });
  });
  it('un marcador concesivo descarta el resto de la cláusula', () => {
    // Lo que sigue a "despite" es el contraste, no el hecho: solo puntúa "fall".
    expect(matchTerms('Shares fall despite strong earnings')).toMatchObject({ positive: 0, negative: 1 });
  });
  it('un negador dentro de otra coincidencia no niega a la regla que la contiene', () => {
    // "not" pertenece a la regla interior revenue+rise; la regla exterior guidance+raise no se niega.
    // Limitación conocida: la regla interior tampoco se niega (ver verification.md).
    const outer = matchTerms('guidance revenue not rise raised').matches.find(m => m.term === 'guidance+raise');
    expect(outer).toMatchObject({ polarity: 1, negated: false });
  });
  it('S1: la negación no cruza signos de puntuación', () => {
    expect(matchTerms('without delay, approval granted')).toMatchObject({ positive: 2, negative: 0 });
    expect(matchTerms('No. 1 chipmaker beats estimates')).toMatchObject({ positive: 1, negative: 0 });
    expect(splitClauses('a, b. c')).toEqual(['a', ' b', ' c']);
  });
  it('N1: comillas y paréntesis no cortan la negación', () => {
    expect(matchTerms('never "beats" estimates')).toMatchObject({ positive: 0, negative: 1 });
    expect(matchTerms('never “beats” estimates')).toMatchObject({ positive: 0, negative: 1 });
    expect(matchTerms('Company (not) in bankruptcy')).toMatchObject({ positive: 1, negative: 0 });
    expect(splitClauses('a (b) "c"')).toEqual(['a (b) "c"']);
  });
});

describe('regresión: tabla de la segunda revisión (no es el criterio de aceptación; ver corpus.test)', () => {
  // Signo esperado del puntaje del artículo: +1 positivo, −1 negativo, 0 neutral.
  const cases: ReadonlyArray<readonly [string, -1 | 0 | 1]> = [
    ['Apple shares fall 8% after report', -1],
    ['Tesla stock drops on weak deliveries', -1],
    ['Apple stock sinks', -1],
    ['Apple stock slides', -1],
    ['Apple stock plummets after FDA rejection', -1],
    ['Apple slashes guidance', -1],
    ['Apple cuts outlook for the year', -1],
    ['Apple shares crash', -1],
    ['FDA rejects drug', -1],
    ['Apple shares fell sharply', -1],
    ['Apple pares gains', -1],
    ['Costs surge at Apple', -1],
    ['Growth slows at Apple', -1],
    ['Nvidia stock jumps to new high', 1],
    ['Apple shares rise after earnings', 1],
    ['Apple stock climbs', 1],
    ['Apple narrows quarterly loss', 1],
    ['Apple raises outlook', 1],
    ['Apple beats estimates', 1],
    ['Analyst upgrade lifts Apple', 1],
    ['Apple declines to comment on report', 0],
    ['Apple schedules developer event', 0],
    ['Apple hasn\'t missed estimates', 1],
    ['Apple don\'t miss this', 1],
    ['Apple won\'t face lawsuit', 1],
    ['Apple won a partnership deal', 1],
    ['Apple did not miss but warns', 0],
    ['Shares never rally', -1],
    ['Apple avoids bankruptcy', 1],
    ['Apple shares tumbled after fraud probe', -1],
  ];
  it.each(cases)('%s → %i', (headline, sign) => {
    expect(Math.sign(scoreArticle(art(headline)).score)).toBe(sign);
  });
  it.each([
    // Casos adversariales reportados por la tercera revisión (W1 y S2).
    ['Rivian narrows net loss, reaffirms outlook', 1],
    ['Snap posts smaller-than-expected loss', 1],
    ['Peloton loss shrinks', 1],
    ['Apple net loss narrows', 1],
    ['Uber narrows third-quarter loss as revenue rises', 1],
    ['Stocks erase gains', -1],
    ['Apple gives up gains', -1],
    ['Apple gives back gains', -1],
    ['Input costs surged', -1],
    ['Operating costs jump 20%', -1],
    ['Expenses rise sharply', -1],
    ['Apple isn\'t facing a probe', 1],
    ['Apple doesn’t expect a recall', 1],
    ['Apple not only beats estimates but raises guidance', 1],
    ['AT&T won T-Mobile approval', 1],
    ['Shares tumble', -1],
    ['Shares soar', 1],
    ['Apple sues rival', -1],
    ['Apple rallied', 1],
    ['Apple rebounds', 1],
    ['Apple disappoints', -1],
    ['Apple slips', -1],
  ] as const)('revisión 3: %s → %i', (headline, sign) => {
    expect(Math.sign(scoreArticle(art(headline)).score)).toBe(sign);
  });
  it('la versión del léxico es la 5', () => {
    expect(NOTICIAS_LEXICON_VERSION).toBe('noticias-lexicon/5');
  });
  it.each([
    // Revisión final, W1 (inversiones graves mala noticia → PASS/SELL), casos publicados por el revisor.
    ['Company suspends share buyback to preserve cash', -1],
    ['Apple ends partnership with chip supplier', -1],
    ['Revenue growth stalls at software maker', -1],
    ['Netflix subscriber growth stalls', -1],
    ['Company no longer expects to meet full-year targets', -1],
    ['Automaker unlikely to meet 2027 delivery goal', -1],
    ['Regulators block merger approval', -1],
    ['Hopes fade for drug approval', -1],
    ['Court refuses to dismiss shareholder lawsuit', -1],
    ['Costs up 15% in quarter', -1],
    ['Debt up 20%', -1],
    ['Short interest surges to record', -1],
    ['Loan delinquencies rise at card issuer', -1],
    ['Company less optimistic about second half', -1],
    ['Investors avoid stock after downgrade', -1],
    ['First-quarter profit plunges', -1],
    // Controles: lo que ya funcionaba sigue igual.
    ['Company raises share buyback', 1],
    ['Apple wins partnership with chip supplier', 1],
    ['Shares up 6% after upgrade', 1],
    ['Wine sales slump', -1],
    ['not really a big miss', -1],
  ] as const)('revisión final: %s → %i', (headline, sign) => {
    expect(Math.sign(scoreArticle(art(headline)).score)).toBe(sign);
  });
  it.each([
    // Cuarta revisión, W1: un conector separa hechos; la investigación no se "cierra" con la caída de la acción.
    ['Shares drop after DOJ opens probe', -1],
    ['Tesla stock drops as NHTSA probe expands', -1],
    ['Boeing shares drop after FAA investigation', -1],
    ['Bank stock drops after SEC charges', -1],
    ['Shares drop as lawsuit mounts', -1],
    ['Profit drops on $2 billion charges', -1],
    ['Higher costs weigh on stocks', -1],
    ['Margins narrow as costs climb', -1],
    ['Stock drops after SEC probe', -1],
    ['SEC drops probe into Apple', 1],
    ['DOJ closes antitrust probe into Visa', 1],
    // Cuarta revisión, W2: negación entre sujeto y verbo, con paridad.
    ['Revenue did not rise', -1],
    ['Sales failed to grow', -1],
    ['Revenue fails to rise', -1],
    ['Net loss did not narrow', -1],
    ['Sales did not fall', 1],
    ['Company fails to avoid bankruptcy', -1],
    // Cuarta revisión, S1–S3.
    ['Shares plunge 20% as sales come in flat', -1],
    ['Mixed quarter sends shares plunging', -1],
    ['Toyota shares end little changed after paring early losses', 0],
    ['Apple meets with regulators', 0],
    ['Strong dollar hurts exporters', -1],
    ['Fine-tuning the model', 0],
    ['Node operators expand network', 0],
    ['Palantir to join S&P 500 - shares pop 12%', 1],
    ['Airbnb stock up 8% on travel demand', 1],
    ['Why is Wolfspeed stock down 30% today?', -1],
    ['Hasbro won\'t hit its 2024 sales target', -1],
    ['Moody\'s cuts Intel to junk', -1],
    ['S&P cuts rating on Boeing', -1],
    ['Qualcomm wins appeal overturning fine', 1],
    ['Carnival refinances debt at lower rates, avoids share dilution', 1],
  ] as const)('revisión 4: %s → %i', (headline, sign) => {
    expect(Math.sign(scoreArticle(art(headline)).score)).toBe(sign);
  });
  it('las frases neutrales se consumen y bloquean la negación posterior', () => {
    expect(matchTerms('Apple declines to comment')).toMatchObject({ positive: 0, negative: 0, matches: [] });
  });
});

describe('NWS-04 puntaje por artículo', () => {
  it('titular peso 2 y resumen peso 1: (P−N)/(P+N)', () => {
    // Titular: 1 positivo ×2 = 2; resumen: 1 negativo ×1 = 1 → (2−1)/3.
    const scored = scoreArticle(art('Apple beats estimates', 'but margins are weak'));
    expect(scored.positive).toBe(2);
    expect(scored.negative).toBe(1);
    expect(scored.score).toBeCloseTo(1 / 3, 12);
  });
  it('NWS-04-A frase exacta de la spec: "company did not miss estimates" puntúa positivo', () => {
    const scored = scoreArticle(art('company did not miss estimates'));
    expect(scored).toMatchObject({ positive: 2, negative: 0, score: 1 });
    // "miss … estimates" es una regla de cláusula (estimates+miss); "not" la invierte.
    expect(scored.matches).toEqual([{ term: 'estimates+miss', polarity: 1, negated: true }]);
  });
  it('NWS-04-B sin términos puntúa 0 y se marca', () => {
    const scored = scoreArticle(art('Apple schedules annual meeting'));
    expect(scored.score).toBe(0);
    expect(scored.hasTerms).toBe(false);
  });
  it('extremos +1 y −1', () => {
    expect(scoreArticle(art('Shares surge after upgrade')).score).toBe(1);
    expect(scoreArticle(art('Fraud probe triggers lawsuit')).score).toBe(-1);
  });
});

describe('NWS-05 agregado por recencia', () => {
  it('pesos exactos a 0, 24 y 48 horas', () => {
    expect(recencyWeight(AS_OF, AS_OF)).toBe(1);
    expect(recencyWeight(hoursBefore(AS_OF, 24), AS_OF)).toBe(0.5);
    expect(recencyWeight(hoursBefore(AS_OF, 48), AS_OF)).toBe(0.25);
  });
  it('NWS-05-A oráculo: +1 a 0 h y −1 a 24 h → 1/3', () => {
    const scored = [scoreArticle(art('Stock rallies', undefined, 0)), scoreArticle(art('Stock tumbles', undefined, 24))];
    const result = aggregateSentiment(scored, AS_OF);
    expect(Math.abs(result.value - 1 / 3)).toBeLessThanOrEqual(TOLERANCE(1 / 3));
    expect(result.weightSum).toBe(1.5);
  });
  it('tres artículos: +1 (0 h), 0 (24 h), −1 (48 h) → (1 − 0.25)/1.75 = 3/7', () => {
    const scored = [
      scoreArticle(art('Stock rallies', undefined, 0)),
      scoreArticle(art('Annual meeting', undefined, 24)),
      scoreArticle(art('Stock tumbles', undefined, 48)),
    ];
    expect(aggregateSentiment(scored, AS_OF).value).toBeCloseTo(3 / 7, 12);
  });
  it('W1: −0.2 exacto a 30 h no se convierte en −0.20000000000000004', () => {
    // Titular "beats" ×2 = 2; resumen lawsuit, probe, recall ×1 = 3 → s = (2 − 3)/5 = −0.2.
    const scored = [scoreArticle(art('Apple beats', 'lawsuit probe recall', 30))];
    expect(scored[0]!.score).toBe(-0.2);
    expect(aggregateSentiment(scored, AS_OF).value).toBe(-0.2);
  });
  it('normalizeSentiment redondea a 12 decimales, acota y elimina −0', () => {
    expect(normalizeSentiment(-0.20000000000000004)).toBe(-0.2);
    expect(normalizeSentiment(1.0000000000000002)).toBe(1);
    expect(Object.is(normalizeSentiment(-1e-15), 0)).toBe(true);
    expect(normalizeSentiment(1 / 3)).toBe(0.333333333333);
  });
  it('sin artículos S = 0', () => {
    expect(aggregateSentiment([], AS_OF).value).toBe(0);
  });
  it('se mantiene en [-1, 1] con 500 artículos extremos', () => {
    const scored = Array.from({ length: 500 }, (_, i) => scoreArticle(art(`Stock surges ${i}`, undefined, i % 72)));
    expect(aggregateSentiment(scored, AS_OF).value).toBe(1);
  });
});
