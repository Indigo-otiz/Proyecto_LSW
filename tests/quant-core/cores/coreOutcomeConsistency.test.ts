import { describe, expect, it } from 'vitest';
import { CoreResultDTOSchema, type CoreEvidence, type CoreResultDTO } from '@sixseven/contracts';
import { evaluateFundamental } from '../../../projects/packages/quant-core/src/cores/fundamental/index.js';
import { evaluateInstitucional } from '../../../projects/packages/quant-core/src/cores/institucional/index.js';
import { evaluateStrategyPropia } from '../../../projects/packages/quant-core/src/cores/strategyPropia/index.js';
import { evaluateTechnical } from '../../../projects/packages/quant-core/src/cores/tecnico/index.js';
import { evaluateIndicadores } from '../../../projects/packages/quant-core/src/cores/indicadores/index.js';
import { evaluateNoticias } from '../../../projects/packages/quant-core/src/cores/noticias/index.js';
import { evaluateMonteCarlo } from '../../../projects/packages/quant-core/src/cores/monteCarlo/index.js';
import { fundamentalFixture } from './fundamental/fixtures.js';
import { institutionalFixture } from './institucional/fixtures.js';
import { ccFixture, cspFixture, fixtureValue } from './strategyPropia/fixtures.js';
import { fixture as tecnicoFixture } from './tecnico/fixtures.js';
import { context as indicadoresContext, SERIES as INDICADORES_SERIES } from '../../../projects/packages/quant-core/src/cores/indicadores/testSeries.mjs';
import { article, baseContext as noticiasContext, EVALUATED_AT as NWS_EVALUATED_AT, hoursBefore, OBSERVED_AT as NWS_OBSERVED_AT } from '../../../projects/packages/quant-core/src/cores/noticias/fixtures.mjs';
import { fixture as mcFixture } from '../../../projects/packages/quant-core/src/cores/monteCarlo/fixtures.mjs';

function assertRuleAndInformativeOutcomes(
  dto: CoreResultDTO,
  expectedRuleMetrics: readonly string[],
  expectedInformativeMetrics: readonly string[],
): void {
  expect(CoreResultDTOSchema.safeParse(dto).success).toBe(true);
  const byMetric = new Map<string, CoreEvidence>(dto.evidence.map((item) => [item.metric, item]));

  for (const metric of expectedRuleMetrics) {
    const entry = byMetric.get(metric);
    expect(entry, `Falta evidencia de regla ${metric} en ${dto.coreId}`).toBeDefined();
    expect(entry!.outcome, `Falta outcome en regla ${metric} de ${dto.coreId}`).toBeDefined();
  }

  for (const metric of expectedInformativeMetrics) {
    const entry = byMetric.get(metric);
    expect(entry, `Falta evidencia informativa ${metric} en ${dto.coreId}`).toBeDefined();
    expect('outcome' in entry!, `Evidencia informativa ${metric} en ${dto.coreId} no debe tener outcome`).toBe(false);
  }
}

describe('[COR-05] consistencia transversal de outcome en los siete cores analíticos', () => {
  it('FUNDAMENTAL: reglas con outcome coherente, informativas sin outcome y status/score/signal preservados', () => {
    const pass = evaluateFundamental(fundamentalFixture());
    expect({ status: pass.status, score: pass.score, signal: pass.signal }).toEqual({ status: 'PASS', score: 1, signal: 'HOLD' });
    assertRuleAndInformativeOutcomes(
      pass,
      ['FND-01.ageSeconds', 'FND-02.eps', 'FND-02.operatingMargin', 'FND-03.debtToEquity', 'FND-04.currentRatio', 'FND-04.quickRatio', 'FND-04.liquidityZone'],
      ['FND-01.asOf', 'FND-01.source', 'FND-01.policyId', 'FND-02.revenueGrowthYoY', 'FND-03.peRatio'],
    );
    expect(pass.evidence.filter((e) => e.outcome === 'FAIL')).toHaveLength(0);

    const fail = evaluateFundamental(fundamentalFixture({ metrics: { eps: -1 } }));
    expect({ status: fail.status, signal: fail.signal }).toEqual({ status: 'FAIL', signal: 'NONE' });
    expect(fail.score).toBeLessThanOrEqual(0.49);
    expect(fail.evidence.some((e) => e.metric === 'FND-02.eps' && e.outcome === 'FAIL')).toBe(true);
  });

  it('INSTITUCIONAL: reglas con outcome coherente, informativas sin outcome y status/score/signal preservados', () => {
    const pass = evaluateInstitucional(institutionalFixture());
    expect({ status: pass.status, score: pass.score, signal: pass.signal }).toEqual({ status: 'PASS', score: 1, signal: 'BUY' });
    assertRuleAndInformativeOutcomes(
      pass,
      ['INS-01.ageSeconds', 'PCR_VOLUME', 'PCR_OPEN_INTEREST', 'INS-05.selectedStrikeVsMaxPain', 'INS-05.pcrVolume', 'INS-04.unusualVolumeRatio'],
      ['INS-01.asOf', 'INS-01.source', 'INS-03.maxPainStrike', 'INS-08.oiCoverage', 'INS-12.completeness'],
    );
    expect(pass.evidence.some((e) => e.metric === 'INS-05.selectedStrikeVsMaxPain' && e.outcome === 'PASS')).toBe(true);

    const fail = evaluateInstitucional(institutionalFixture({ market: { selectedStrike: 105 } }));
    expect({ status: fail.status, signal: fail.signal }).toEqual({ status: 'FAIL', signal: 'NONE' });
    expect(fail.evidence.some((e) => e.metric === 'INS-05.selectedStrikeVsMaxPain' && e.outcome === 'FAIL')).toBe(true);
  });

  it('ESTRATEGIA_PROPIA: checks con outcome coherente, informativas sin outcome y status/score/signal preservados', () => {
    const pass = evaluateStrategyPropia(cspFixture());
    expect({ status: pass.status, score: pass.score, signal: pass.signal }).toEqual({ status: 'PASS', score: 1, signal: 'SELL' });
    assertRuleAndInformativeOutcomes(
      pass,
      ['EP-04.dte', 'EP-05.deltaUnitLong', 'EP-06.otm', 'EP-08.netPremium', 'EP-09.annualizedReturn', 'EP-07.availableCash', 'EP-10.eligibleToOwn', 'EP-10.supportTestCount', 'EP-10.majorSupport'],
      // v2-integridad-estrategia-propia-cartera rev. 6: la aceptación CSP es condición de la orden, informativa ([EP-10]).
      ['EP-12.inputId', 'EP-12.contractId', 'EP-02.currency', 'EP-08.referenceBasis', 'EP-10.willingToOwn'],
    );

    const failFx = ccFixture();
    fixtureValue(failFx.strategyInput.account).availableShares = 99;
    const fail = evaluateStrategyPropia(failFx);
    expect({ status: fail.status, score: fail.score, signal: fail.signal }).toEqual({ status: 'FAIL', score: 0, signal: 'NONE' });
    expect(fail.evidence.some((e) => e.metric === 'EP-07.availableShares' && e.outcome === 'FAIL')).toBe(true);
  });

  it('TECNICO: regla y antigüedades con outcome, informativas sin outcome y status/score/signal preservados', () => {
    const pass = evaluateTechnical(tecnicoFixture());
    expect({ status: pass.status, score: pass.score, signal: pass.signal }).toEqual({ status: 'PASS', score: 1, signal: 'SELL' });
    assertRuleAndInformativeOutcomes(
      pass,
      ['TEC.rule.CSP_STRICT_SUPPORT', 'TEC.historyAgeSeconds', 'TEC.quoteAgeSeconds'],
      ['TEC.inputId', 'TEC.currency', 'TEC.history', 'TEC.quote', 'TEC.selection', 'TEC.channel'],
    );

    const failFx = tecnicoFixture();
    failFx.technicalInput.strike = 100;
    const fail = evaluateTechnical(failFx);
    expect({ status: fail.status, score: fail.score, signal: fail.signal }).toEqual({ status: 'FAIL', score: 0, signal: 'NONE' });
    expect(fail.evidence.some((e) => e.metric === 'TEC.rule.CSP_STRICT_SUPPORT' && e.outcome === 'FAIL')).toBe(true);
  });

  it('INDICADORES: votos, familias, score, veto, histórico y frescura con outcome; informativas sin outcome', () => {
    const cc = evaluateIndicadores(indicadoresContext('COVERED_CALL', INDICADORES_SERIES.seriesA(260)));
    expect(['PASS', 'FAIL']).toContain(cc.status);
    assertRuleAndInformativeOutcomes(
      cc,
      ['rsi14', 'ema20', 'macdHistogram', 'adx14', 'bollingerUpper', 'rawScore', 'veto', 'closedCandles', 'freshnessSeconds', 'vote.rsi', 'vote.macd', 'vote.ema', 'vote.adx', 'vote.bollinger'],
      ['close', 'ema50', 'ema200', 'macd', 'macdSignal', 'bollingerLower', 'bollingerMiddle', 'policy', 'source'],
    );

    const csp = evaluateIndicadores(indicadoresContext('CASH_SECURED_PUT', INDICADORES_SERIES.seriesA(260)));
    assertRuleAndInformativeOutcomes(
      csp,
      ['bollingerLower'],
      ['bollingerUpper'],
    );
  });

  it('NOTICIAS: sentimiento, earnings y frescura con outcome; informativas y avisos sin outcome', () => {
    const pass = evaluateNoticias(noticiasContext({ articles: [article({ headline: 'Apple beats estimates', ageHours: 1 })] }));
    expect(pass.status).toBe('PASS');
    expect(pass.signal).toBe('SELL');
    assertRuleAndInformativeOutcomes(
      pass,
      ['sentiment.aggregate', 'earnings.status', 'freshness.ageSeconds'],
      ['articles.unique', 'policy.rule', 'news.link.1', 'news.listed', 'earnings.provenance'],
    );

    const fail = evaluateNoticias(noticiasContext({ articles: [article({ headline: 'Fraud probe hits Apple' })] }));
    expect({ status: fail.status, signal: fail.signal }).toEqual({ status: 'FAIL', signal: 'HOLD' });
    expect(fail.evidence.some((e) => e.metric === 'sentiment.aggregate' && e.outcome === 'FAIL')).toBe(true);
    const risk = fail.evidence.find((e) => e.metric === 'csp.assignmentRisk');
    expect(risk).toBeDefined();
    expect('outcome' in risk!).toBe(false);

    const degraded = evaluateNoticias(noticiasContext({
      sources: [{ source: 'ALPACA', status: 'OK', observedAt: hoursBefore(NWS_EVALUATED_AT, 2) }],
      earnings: { status: 'SCHEDULED', dates: [{ date: '2027-01-28', timing: 'AMC' }], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: NWS_OBSERVED_AT },
    }));
    expect(degraded.status).toBe('DEGRADED');
    expect(degraded.evidence.some((e) => e.metric === 'freshness.ageSeconds' && e.outcome === 'FAIL')).toBe(true);
  });

  it('MONTE_CARLO: PoP y antigüedades con outcome; informativas sin outcome y status/score/signal preservados', () => {
    const pass = evaluateMonteCarlo(mcFixture());
    expect({ status: pass.status, signal: pass.signal }).toEqual({ status: 'PASS', signal: 'SELL' });
    assertRuleAndInformativeOutcomes(
      pass,
      ['MC.probabilityOfProfit', 'MC.market.ageSeconds', 'MC.volatility.ageSeconds', 'MC.drift.ageSeconds', 'MC.maximumObservedAgeSeconds'],
      ['MC.inputId', 'MC.seed', 'MC.pnl.mean', 'MC.ccBasis'],
    );

    const failFx = mcFixture();
    failFx.monteCarloInput.policy.minPoP = pass.score + 0.01;
    const fail = evaluateMonteCarlo(failFx);
    expect({ status: fail.status, score: fail.score, signal: fail.signal }).toEqual({ status: 'FAIL', score: pass.score, signal: 'HOLD' });
    expect(fail.evidence.some((e) => e.metric === 'MC.probabilityOfProfit' && e.outcome === 'FAIL')).toBe(true);
  });
});
