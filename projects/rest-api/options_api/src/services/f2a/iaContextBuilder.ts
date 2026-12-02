import type {
  AnalyticalCoreId,
  IaConversationRequest,
} from '@sixseven/contracts';
import { filterAuthorizedEvidence, scrubSensitiveData } from './iaCoreService.js';

/**
 * Construye el contexto analítico seguro y estructurado para la conversación con Gemini.
 * Aplica la ALLOWLIST estricta: ninguna información de cuenta, balances o credenciales
 * se incluye en el contexto conversacional.
 */
export function buildConversationContext(request: IaConversationRequest): string {
  const activeSet = new Set(request.activeCoreIds);
  const weights = request.coreWeights ?? {};

  // Filtrar exclusivamente cores analíticos activos excluyendo auto-referencia de IA
  const relevantResults = request.coreResults.filter((r) => {
    if (r.coreId === 'IA') return false;
    return activeSet.has(r.coreId as AnalyticalCoreId);
  });

  const evaluableCores = relevantResults.filter((r) => {
    const rawW = weights[r.coreId as AnalyticalCoreId];
    const w = rawW !== undefined && Number.isFinite(rawW) ? Math.max(0, rawW) : 1.0;
    return w > 0 && (r.status === 'PASS' || r.status === 'FAIL' || r.status === 'DEGRADED') && r.confidence > 0;
  });

  const evaluableSummary = evaluableCores.map((r, idx) => {
    const rawW = weights[r.coreId as AnalyticalCoreId];
    const w = rawW !== undefined && Number.isFinite(rawW) ? Math.max(0, rawW) : 1.0;
    // Se acota a las primeras 6 evidencias autorizadas por core para balancear exhaustividad
    // y presupuesto de tokens acotado en el prompt de contexto (W-24).
    const safeEvidence = filterAuthorizedEvidence(r.evidence).slice(0, 6);
    const evidenceStr = safeEvidence.length > 0
      ? safeEvidence.map((e) => `[${e.metric}=${e.observedValue} (umbral: ${e.thresholdValue}) -> ${e.interpretation}]`).join('; ')
      : 'Sin métricas analíticas detalladas.';

    return `Core #${idx + 1}: [${r.coreId}] | PESO_USUARIO=${w.toFixed(1)} | STATUS=${r.status} | SIGNAL=${r.signal} | SCORE=${r.score.toFixed(3)} | CONFIANZA=${r.confidence.toFixed(3)} | EXPLICACIÓN=${scrubSensitiveData(r.explanation)}\n   Evidencias autorizadas: ${evidenceStr}`;
  }).join('\n\n');

  const zeroWeightCores = relevantResults.filter((r) => {
    const rawW = weights[r.coreId as AnalyticalCoreId];
    return rawW !== undefined && Number.isFinite(rawW) && rawW <= 0;
  });

  const unavailableCores = relevantResults.filter((r) => {
    const rawW = weights[r.coreId as AnalyticalCoreId];
    const w = rawW !== undefined && Number.isFinite(rawW) ? Math.max(0, rawW) : 1.0;
    return w > 0 && (r.status === 'UNAVAILABLE' || r.confidence === 0);
  });

  const underlyingStr = request.underlyingPrice !== undefined
    ? `$${request.underlyingPrice.toFixed(2)}`
    : 'No proporcionado en la solicitud';

  const contractStr = request.contract
    ? `${request.contract.type} Strike $${request.contract.strike.toFixed(2)} (Vencimiento: ${request.contract.expiration})`
    : 'Evaluación general del activo subyacente (sin contrato específico seleccionado)';

  const confluenceStr = request.confluenceScore !== undefined
    ? `${(request.confluenceScore * 100).toFixed(1)}%`
    : 'No reportada';

  const iaResultStr = request.iaResult
    ? `VEREDICTO: ${request.iaResult.signal} | SCORE: ${request.iaResult.score.toFixed(2)} | CONFIANZA: ${(request.iaResult.confidence * 100).toFixed(0)}% | STATUS: ${request.iaResult.status}\nJUSTIFICACIÓN OFICIAL: ${scrubSensitiveData(request.iaResult.explanation)}`
    : 'No se dispone de una síntesis previa de IA vigente (pendiente de evaluación o desactualizada). El análisis conversacional se fundamenta directamente en los cores analíticos vigentes.';

  return `CONTEXTO FINANCIERO Y ANALÍTICO DE LA PLATAFORMA SIXSEVEN:
- Activo (Símbolo): ${request.symbol.toUpperCase()}
- Estrategia analizada: ${request.strategy}
- Precio subyacente: ${underlyingStr}
- Contrato analizado: ${contractStr}
- Confluencia cuantitativa global: ${confluenceStr}
- Temporalidad: ${request.timeframe}
- Fecha de corte de datos (asOf): ${request.asOf}

EVALUACIÓN CUANTITATIVA OFICIAL DEL CORE IA:
${iaResultStr}

CORES ANALÍTICOS ACTIVOS Y EVALUABLES (${evaluableCores.length}):
${evaluableSummary.length > 0 ? evaluableSummary : 'Ninguno.'}

CORES CON PESO CERO (${zeroWeightCores.length}):
${zeroWeightCores.length > 0 ? zeroWeightCores.map((c) => c.coreId).join(', ') : 'Ninguno.'}

CORES ACTIVOS SIN DATOS DISPONIBLES (${unavailableCores.length}):
${unavailableCores.length > 0 ? unavailableCores.map((c) => c.coreId).join(', ') : 'Ninguno.'}

DIRECTRICES PARA TUS RESPUESTAS:
1. Actúa como el Asistente de Análisis Cuantitativo de SIXSEVEN. Responde de forma técnica, fundamentada y concisa.
2. Argumenta las razones del veredicto oficial, los factores de confluencia y los principales riesgos analíticos observados.
3. Si el usuario pregunta por información ausente (por ejemplo, métricas de cores desactivados o datos de cartera inexistentes), aclara explícitamente esa limitación en vez de especular.
4. Las respuestas son de carácter educativo y explicativo: NUNCA sugieren órdenes directas ni modifican los cálculos oficiales de confluencia.`;
}
