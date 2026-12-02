import type {
  AnalyticalCoreId,
  CoreEvidence,
  CoreResultDTO,
  CoreSignal,
  CoreStrategy,
} from '@sixseven/contracts';

export interface DeterministicIaFallbackParams {
  symbol: string;
  strategy: CoreStrategy;
  timeframe?: string | undefined;
  asOf: string;
  evaluatedAt: string;
  activeCoreIds?: readonly AnalyticalCoreId[] | readonly string[] | undefined;
  coreWeights?: Record<string, number> | undefined;
  coreResults: readonly CoreResultDTO[];
  sourcePrefix?: string | undefined;
  customExplanation?: string | undefined;
}

/**
 * Síntesis cuantitativa determinista compartida para el Core de Inteligencia Artificial (C08).
 * Cumple estrictamente la política D05 (fail-closed, sin mocks ni alucinaciones):
 * - Neutraliza cores UNAVAILABLE o con confianza 0 (no dividiendo entre ellos).
 * - Excluye cores con peso <= 0 del consenso de votos.
 * - Retorna UNAVAILABLE si no hay cores analíticos evaluables activos o el peso total es cero.
 * - Registra la evidencia estructurada AI_APPLIED_CONFIG para auditar la vigencia de la síntesis.
 */
export function synthesizeDeterministicIaFallback(params: DeterministicIaFallbackParams): CoreResultDTO {
  const {
    symbol,
    strategy,
    timeframe = '1Day',
    asOf,
    evaluatedAt,
    activeCoreIds,
    coreWeights = {},
    coreResults,
    sourcePrefix = 'LOCAL_DETERMINISTIC_SYNTHESIS',
    customExplanation,
  } = params;

  const activeSet = activeCoreIds ? new Set(activeCoreIds) : null;

  // Filtrar exclusivamente cores analíticos activos (excluyendo IA para evitar auto-referencia)
  const activeResults = coreResults.filter((r) => {
    if (r.coreId === 'IA') return false;
    if (activeSet && !activeSet.has(r.coreId as AnalyticalCoreId)) return false;
    return true;
  });

  // Neutralizar cores sin datos o con confianza 0 (W-03)
  const evaluableResults = activeResults.filter(
    (r) => (r.status === 'PASS' || r.status === 'FAIL' || r.status === 'DEGRADED') && r.confidence > 0
  );

  const freshnessSeconds = Math.max(
    0,
    Math.round((Date.parse(evaluatedAt) - Date.parse(asOf)) / 1000),
    ...evaluableResults.map((r) => r.freshnessSeconds ?? 0)
  );

  const appliedConfigEvidence: CoreEvidence = {
    metric: 'AI_APPLIED_CONFIG',
    observedValue: JSON.stringify({
      activeCoreIds: activeCoreIds ? Array.from(activeCoreIds) : [],
      coreWeights,
    }),
    thresholdValue: 'Configuración aplicada',
    interpretation: 'Cores activos y ponderaciones configuradas',
  };

  if (evaluableResults.length === 0) {
    return {
      coreId: 'IA',
      version: '1.0.0',
      symbol: symbol.toUpperCase(),
      strategy,
      timeframe,
      evaluatedAt,
      asOf,
      source: sourcePrefix,
      freshnessSeconds,
      status: 'UNAVAILABLE',
      signal: 'NONE',
      score: 0,
      confidence: 0,
      explanation: customExplanation ?? (activeResults.length === 0
        ? 'El Core de Inteligencia Artificial requiere al menos un core analítico activo para sintetizar.'
        : 'sin cores analíticos activos con datos evaluables (UNAVAILABLE o confianza 0).'),
      limitations: ['Sin datos analíticos evaluables activos en la selección actual.'],
      evidence: [appliedConfigEvidence],
    };
  }

  let favorableCount = 0;
  let unfavorableCount = 0;
  let weightedScoreSum = 0;
  let weightedConfSum = 0;
  let totalWeight = 0;
  const fallbackSignals: CoreEvidence[] = [];

  for (const r of evaluableResults) {
    const rawWeight = coreWeights[r.coreId];
    const weight = rawWeight !== undefined && Number.isFinite(rawWeight) ? Math.max(0, rawWeight) : 1.0;
    if (weight <= 0) continue; // Si el peso es <= 0, el core queda excluido del voto

    if (r.status === 'PASS') favorableCount++;
    else if (r.status === 'FAIL') unfavorableCount++;

    weightedScoreSum += r.score * weight;
    weightedConfSum += r.confidence * weight;
    totalWeight += weight;

    for (const ev of r.evidence.slice(0, 2)) {
      if (fallbackSignals.length < 10) {
        fallbackSignals.push({
          metric: `[${r.coreId}] ${ev.metric}`,
          observedValue: ev.observedValue,
          thresholdValue: ev.thresholdValue,
          interpretation: ev.interpretation,
        });
      }
    }
  }

  if (totalWeight <= 0) {
    return {
      coreId: 'IA',
      version: '1.0.0',
      symbol: symbol.toUpperCase(),
      strategy,
      timeframe,
      evaluatedAt,
      asOf,
      source: sourcePrefix,
      freshnessSeconds,
      status: 'UNAVAILABLE',
      signal: 'NONE',
      score: 0,
      confidence: 0,
      explanation: customExplanation ?? 'Ponderación total efectiva de cores evaluables es cero; no es posible sintetizar consenso.',
      limitations: ['Todos los cores analíticos evaluables tienen peso 0 asignado por el usuario.'],
      evidence: [appliedConfigEvidence],
    };
  }

  const effectiveWeight = totalWeight;
  const avgScore = weightedScoreSum / effectiveWeight;
  const avgConf = weightedConfSum / effectiveWeight;

  let decision: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  let signal: CoreSignal = 'HOLD';

  if (favorableCount > unfavorableCount && avgScore >= 0.6) {
    decision = 'CALL';
    signal = 'BUY';
  } else if (unfavorableCount > favorableCount && avgScore <= 0.4) {
    decision = 'PUT';
    signal = 'SELL';
  } else {
    decision = 'HOLD';
    signal = 'HOLD';
  }

  const roundedScore = Math.round(avgScore * 100) / 100;
  const roundedConfidence = Math.min(0.95, Math.round(avgConf * 0.85 * 100) / 100);

  return {
    coreId: 'IA',
    version: '1.0.0',
    symbol: symbol.toUpperCase(),
    strategy,
    timeframe,
    evaluatedAt,
    asOf,
    source: sourcePrefix,
    freshnessSeconds,
    status: 'DEGRADED',
    signal,
    score: roundedScore,
    confidence: roundedConfidence,
    explanation: customExplanation ?? `Consenso Cuantitativo Local: Síntesis determinista ponderada sobre ${evaluableResults.length} cores activos evaluables (${favorableCount} favorables, ${unfavorableCount} desfavorables). Veredicto cuantitativo: ${decision}.`,
    limitations: [
      `Síntesis determinista basada en el consenso matemático de ${evaluableResults.length} cores analíticos evaluables.`,
    ],
    evidence: [
      {
        metric: 'AI_VERDICT',
        observedValue: decision,
        thresholdValue: 'CALL/PUT/HOLD',
        interpretation: `Decisión de consenso cuantitativo: ${decision}`,
      },
      {
        metric: 'CONSENSUS_SCORE',
        observedValue: roundedScore,
        thresholdValue: '0.0 - 1.0',
        interpretation: 'Promedio ponderado normalizado de scores de cores analíticos evaluables',
      },
      {
        metric: 'CONSENSUS_CONFIDENCE',
        observedValue: roundedConfidence,
        thresholdValue: '0.0 - 1.0',
        interpretation: 'Confianza agregada ponderada degradada',
      },
      {
        metric: 'ACTIVE_CORES_EVALUATED',
        observedValue: evaluableResults.length,
        thresholdValue: '>= 1',
        interpretation: 'Número de cores analíticos con señales evaluables',
      },
      appliedConfigEvidence,
      ...fallbackSignals,
    ],
  };
}
