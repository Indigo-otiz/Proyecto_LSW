import {
  CoreResultDTOSchema,
  type CoreEvidence,
  type CoreResultDTO,
  type CoreStrategy,
  type CoreSignal,
  type CoreStatus,
  type AnalyticalCoreId,
} from '@sixseven/contracts';
import { synthesizeDeterministicIaFallback } from '@sixseven/quant-core/cores';
import { GeminiClient, GeminiClientError } from '../ai/geminiClient.js';

export interface TopSignalItem {
  core: string;
  indicador: string;
  senal: 'CALL' | 'PUT' | 'HOLD';
  score: number;
  detalle: string;
}

export interface ParsedAiDecision {
  decision: 'CALL' | 'PUT' | 'HOLD';
  confidence: number;
  justificacion: string;
  topSenales: TopSignalItem[];
}

export interface IaCoreEvaluationRequest {
  symbol: string;
  strategy: CoreStrategy;
  timeframe?: string | undefined;
  asOf: string;
  evaluatedAt: string;
  activeCoreIds?: readonly AnalyticalCoreId[] | undefined;
  coreWeights?: Partial<Record<AnalyticalCoreId, number | undefined>> | undefined;
  coreResults: readonly CoreResultDTO[];
  geminiClient?: GeminiClient | undefined;
  systemPromptOverride?: string | undefined;
}

export const IA_CORE_VERSION = '1.0.0';

export const BASE_IA_SYSTEM_PROMPT = `Eres un analista cuantitativo senior institucional y especialista en derivados y volatilidad (Senior Quant & Volatility Specialist) con 24 años de experiencia en mercados financieros. Conoces a la perfección análisis técnico, modelos matemáticos de opciones, flujos institucionales, análisis fundamental y sentimiento de mercado.

Recibirás las evaluaciones y evidencias de los cores analíticos ACTIVOS que el usuario ha seleccionado para un activo y estrategia determinada, junto con sus pesos configurados.

REGLAS DE EVALUACIÓN OBLIGATORIAS:

1. DECISIÓN (CALL / PUT / HOLD):
   Tu respuesta DEBE indicar UNA decisión inicial estricta:
   - CALL: Señal alcista / favorable para compra de calls o venta de Cash-Secured Puts en soporte.
   - PUT: Señal bajista / desfavorable para posiciones largas.
   - HOLD: No hacer nada / esperar / mantener posición actual o no abrir contrato.

   LIBERTAD TOTAL PARA HOLD: Tienes estricta libertad y autonomía para concluir HOLD si las señales entre los distintos cores son contradictorias, no concluyentes o el riesgo de cola es elevado. Los pesos configurados por el usuario indican su prioridad relativa, pero NO te obligan a emitir CALL o PUT.

2. CORES ACTIVOS Y CORES SIN DATOS:
   - Sintetiza ÚNICAMENTE los cores analíticos autorizados (activos). Los cores desactivados han sido excluidos.
   - Si un core activo reporta STATUS=UNAVAILABLE, significa que sus datos de mercado no están disponibles en la sesión. NO inventes cifras ni asumas hipótesis sobre ese core.

3. JUSTIFICACIÓN TÉCNICA ESTRUCTURADA:
   - Resumen general (1-2 líneas) de tu síntesis analítica.
   - Desglose CORE por CORE citando el impacto de cada core activo presente (Técnico, Indicadores, Fundamental, Institucional, Noticias, Monte Carlo, Estrategia). Sintetiza el impacto ponderado según los pesos.
   - Justificación de por qué la estrategia elegida es viable o no en las condiciones actuales.

4. IDENTIFICACIÓN DE TOP SEÑALES RELEVANTES (Máximo 10):
   Identifica y lista de forma explícita hasta 10 señales o métricas determinantes en el siguiente formato canónico en líneas individuales:
   TOP_SENALES:
   * CORE: [NombreCore] | INDICADOR: [Indicador/Métrica] | SEÑAL: [CALL/PUT/HOLD] | SCORE: [ScoreDecimal] | DETALLE: [Explicación en una frase]

5. FORMATO DE RESPUESTA REQUERIDO:
   Responde ÚNICAMENTE con la siguiente estructura de texto (sin formato markdown JSON ni bloques de código envolventes):
   DECISION: [CALL o PUT o HOLD]
   CONFIANZA: [Número decimal de 0.00 a 1.00]
   TOP_SENALES:
   * CORE: ...
   JUSTIFICACION:
   [Texto completo con el resumen y desglose core por core]`;

/**
 * Parsea la respuesta en texto devuelta por Gemini de manera estricta.
 * Si la respuesta está vacía o carece del formato canónico, lanza GeminiClientError
 * para que el servicio active el fallback determinista D05 en lugar de fingir éxito.
 */
export function parseAiDecision(rawText: string): ParsedAiDecision {
  if (!rawText || typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new GeminiClientError('La respuesta de Gemini está vacía.', { status: 200 });
  }

  const decisionLineMatch = rawText.match(/(?:DECISI[OÓ]N|DECISION):\s*([^\r\n]+)/i);
  if (!decisionLineMatch || !decisionLineMatch[1]) {
    throw new GeminiClientError(
      'La respuesta de Gemini no contiene el encabezado estructurado obligatorio DECISION: [CALL|PUT|HOLD].',
      { status: 200 }
    );
  }

  const rawDecisionVal = decisionLineMatch[1].trim().toUpperCase();
  if (!/^(CALL|PUT|HOLD|S[IÍ]|SI|NO|BUY|SELL)$/i.test(rawDecisionVal)) {
    throw new GeminiClientError(
      `El valor de DECISION devuelto por Gemini ('${rawDecisionVal}') no es válido.`,
      { status: 200 }
    );
  }

  let decision: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
  if (rawDecisionVal === 'CALL' || rawDecisionVal === 'SÍ' || rawDecisionVal === 'SI' || rawDecisionVal === 'BUY') {
    decision = 'CALL';
  } else if (rawDecisionVal === 'PUT' || rawDecisionVal === 'NO' || rawDecisionVal === 'SELL') {
    decision = 'PUT';
  } else {
    decision = 'HOLD';
  }

  const matchConfianza = rawText.match(/(?:CONFIANZA|CONFIDENCE):\s*([^\r\n]+)/i);
  if (!matchConfianza || !matchConfianza[1]) {
    throw new GeminiClientError(
      'La respuesta de Gemini no contiene el encabezado estructurado obligatorio CONFIANZA: [0-1].',
      { status: 200 }
    );
  }
  const rawConfVal = matchConfianza[1].trim();
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(rawConfVal)) {
    throw new GeminiClientError(
      `El valor de CONFIANZA devuelto por Gemini ('${rawConfVal}') no es un número válido.`,
      { status: 200 }
    );
  }
  const parsedConfidence = parseFloat(rawConfVal);
  if (!Number.isFinite(parsedConfidence) || parsedConfidence < 0 || parsedConfidence > 1) {
    throw new GeminiClientError(
      `El valor de CONFIANZA devuelto por Gemini (${rawConfVal}) está fuera del rango [0.0, 1.0].`,
      { status: 200 }
    );
  }
  const confidence = parsedConfidence;

  // Extraer TOP_SENALES
  const topSenales: TopSignalItem[] = [];
  const senalesBlockMatch = rawText.match(/TOP_SENALES:([\s\S]*?)(?:JUSTIFICACI[OÓ]N:|$)/i);
  if (senalesBlockMatch && senalesBlockMatch[1]) {
    const lines = senalesBlockMatch[1].split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('*')) continue;
      const coreMatch = trimmed.match(/CORE:\s*([^|]+)/i);
      const indMatch = trimmed.match(/INDICADOR:\s*([^|]+)/i);
      const senalMatch = trimmed.match(/SE[NÑ]AL:\s*([A-Z]+)/i);
      const scoreMatch = trimmed.match(/SCORE:\s*([0-9.]+)/i);
      const detalleMatch = trimmed.match(/DETALLE:\s*(.+)$/i);

      if (coreMatch && coreMatch[1] && indMatch && indMatch[1]) {
        let parsedSenal: 'CALL' | 'PUT' | 'HOLD' = 'HOLD';
        const rawSenal = senalMatch?.[1]?.toUpperCase();
        if (rawSenal === 'CALL' || rawSenal === 'BUY') parsedSenal = 'CALL';
        else if (rawSenal === 'PUT' || rawSenal === 'SELL') parsedSenal = 'PUT';

        const parsedScore = scoreMatch && scoreMatch[1] ? parseFloat(scoreMatch[1]) : 0.5;
        topSenales.push({
          core: coreMatch[1].trim(),
          indicador: indMatch[1].trim(),
          senal: parsedSenal,
          score: Number.isFinite(parsedScore) ? Math.min(1, Math.max(0, parsedScore)) : 0.5,
          detalle: detalleMatch && detalleMatch[1] ? detalleMatch[1].trim() : '',
        });
      }
    }
  }

  // Extraer JUSTIFICACION
  const justMatch = rawText.match(/JUSTIFICACI[OÓ]N:([\s\S]*)$/i);
  let justificacion = '';
  if (justMatch && justMatch[1]) {
    justificacion = justMatch[1].trim();
  } else {
    // Si no tiene el delimitador explícito pero tiene texto posterior
    const lines = rawText.split('\n');
    const startIdx = lines.findIndex((l) => /JUSTIFICACI/i.test(l));
    if (startIdx >= 0) {
      justificacion = lines.slice(startIdx + 1).join('\n').trim();
    }
  }

  if (!justificacion) {
    throw new GeminiClientError(
      'La respuesta de Gemini carece de la sección obligatoria JUSTIFICACION.',
      { status: 200 }
    );
  }

  return { decision, confidence, justificacion, topSenales };
}

const UNAUTHORIZED_METRIC_REGEX = /(?:account|portfolio|broker|token|secret|password|credential|auth|d1\.account|balance|cash|buying_power|buyingPower|deposit|withdraw|shares|cost_per_share|costpershare|position|order|fill|trade_id|tradeid|client_id|clientid|snapshot_id|snapshotid)/i;

/** Prefijos autorizados correspondientes exclusivamente a métricas analíticas de mercado */
const AUTHORIZED_METRIC_PREFIXES = [
  'TEC.',
  'IND.',
  'FND.',
  'FND-',
  'INS.',
  'INS-',
  'MC.',
  'NWS.',
  'news.',
  'STR.',
  'PROPIA.',
  'PCR_',
  'EMA_',
  'SMA_',
] as const;

/** Conjunto explícito de nombres de métricas de mercado analíticas autorizadas */
const AUTHORIZED_EXACT_METRICS = new Set([
  'RSI_14',
  'MACD',
  'SUPPORT_LEVEL',
  'RESISTANCE_LEVEL',
  'HISTORICAL_VOLATILITY',
  'IV_PERCENTILE',
  'MAX_PAIN',
  'PUT_CALL_RATIO',
  'PCR_VOLUME',
  'PCR_OPEN_INTEREST',
  'MONTE_CARLO_POP',
  'PROBABILITY_OF_PROFIT',
  'NEWS_SENTIMENT_SCORE',
  'PE_RATIO',
  'OPERATING_MARGIN',
  'CURRENT_RATIO',
  'QUICK_RATIO',
  'EARNINGS_DATE',
  'EMA_50_SUPPORT',
]);

/**
 * Valida si una métrica está autorizada para enviarse al LLM.
 * Aplica una ALLOWLIST estricta: únicamente métricas analíticas de mercado explícitamente autorizadas
 * y que no contengan ninguna referencia a cuentas, credenciales, saldos o brokers.
 */
export function isAuthorizedMetric(metric: string): boolean {
  if (!metric || typeof metric !== 'string') return false;
  const trimmed = metric.trim();
  if (trimmed.length === 0) return false;

  // Defensa en profundidad: denylist estricta
  if (UNAUTHORIZED_METRIC_REGEX.test(trimmed)) return false;

  // Normalizar prefijos auxiliares como [TECNICO] o [INDICADORES]
  const cleanMetric = trimmed.replace(/^\[[A-Z_]+\]\s*/, '');

  // Comprobar si coincide con la allowlist de nombres exactos
  if (AUTHORIZED_EXACT_METRICS.has(cleanMetric.toUpperCase())) return true;

  // Comprobar si coincide con alguno de los prefijos analíticos autorizados
  for (const prefix of AUTHORIZED_METRIC_PREFIXES) {
    if (cleanMetric.startsWith(prefix) || cleanMetric.toUpperCase().startsWith(prefix.toUpperCase())) {
      return true;
    }
  }

  return false;
}

/**
 * Filtra y sanitiza las evidencias analíticas aplicando la ALLOWLIST estricta
 * contra datos financieros privados, credenciales y tokens.
 */
export function filterAuthorizedEvidence(evidence: readonly CoreEvidence[]): CoreEvidence[] {
  if (!Array.isArray(evidence)) return [];
  const filtered: CoreEvidence[] = [];

  for (const item of evidence) {
    if (!item || !isAuthorizedMetric(item.metric)) continue;

    const interp = item.interpretation ?? '';
    const obsStr = typeof item.observedValue === 'string' ? item.observedValue : JSON.stringify(item.observedValue);
    if (UNAUTHORIZED_METRIC_REGEX.test(interp) || UNAUTHORIZED_METRIC_REGEX.test(obsStr)) {
      continue;
    }

    filtered.push({
      metric: scrubSensitiveData(item.metric),
      observedValue: typeof item.observedValue === 'string' ? scrubSensitiveData(item.observedValue) : item.observedValue,
      thresholdValue: scrubSensitiveData(String(item.thresholdValue)),
      interpretation: scrubSensitiveData(interp),
    });
  }

  return filtered;
}

export function scrubSensitiveData(text: string): string {
  if (!text || typeof text !== 'string') return text;
  return text
    .replace(/(["']?(?:account(?:_id|Id|Number|No)?|portfolio|broker|token|secret|password|key|auth|availableCash|cash|buyingPower|portfolioValue|equity)["']?\s*[:=]\s*["']?)([^"',\s}{\]]+)(["']?)/gi, '$1[REDACTED]$3')
    .replace(/[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/g, '[REDACTED_EMAIL]');
}

/**
 * Serializa los cores evaluados respetando la selección activa y sus pesos para el prompt de Gemini.
 */
export function buildPromptContext(request: IaCoreEvaluationRequest): string {
  const activeSet = request.activeCoreIds ? new Set(request.activeCoreIds) : null;
  const weights = request.coreWeights ?? {};

  // Filtrar solo los cores autorizados/activos
  const relevantResults = request.coreResults.filter((r) => {
    if (r.coreId === 'IA') return false; // Exclusión recursiva
    if (activeSet && !activeSet.has(r.coreId as AnalyticalCoreId)) return false; // Excluir cores desactivados
    return true;
  });

  const evaluableCores = relevantResults.filter((r) => {
    const rawWeight = weights[r.coreId as AnalyticalCoreId];
    const weight = rawWeight !== undefined && Number.isFinite(rawWeight) ? Math.max(0, rawWeight) : 1.0;
    return r.status !== 'UNAVAILABLE' && r.confidence > 0 && weight > 0;
  });

  const zeroWeightCores = relevantResults.filter((r) => {
    const rawWeight = weights[r.coreId as AnalyticalCoreId];
    const weight = rawWeight !== undefined && Number.isFinite(rawWeight) ? Math.max(0, rawWeight) : 1.0;
    return weight <= 0;
  });

  const unavailableCores = relevantResults.filter((r) => {
    const rawWeight = weights[r.coreId as AnalyticalCoreId];
    const weight = rawWeight !== undefined && Number.isFinite(rawWeight) ? Math.max(0, rawWeight) : 1.0;
    return (r.status === 'UNAVAILABLE' || r.confidence === 0) && weight > 0;
  });

  const evaluableSummary = evaluableCores.map((r, i) => {
    const rawWeight = weights[r.coreId as AnalyticalCoreId];
    const weight = rawWeight !== undefined && Number.isFinite(rawWeight) ? Math.max(0, rawWeight) : 1.0;
    const safeEvidence = filterAuthorizedEvidence(r.evidence);
    const evidenceItems = safeEvidence.map(
      (e) => `${e.metric}=${e.observedValue} (umbral: ${e.thresholdValue}, interp: ${e.interpretation})`
    ).join('; ');

    const evidenceStr = evidenceItems.length > 0 ? ` | EVIDENCIAS=[${evidenceItems}]` : '';
    const limStr = r.limitations.length > 0 ? ` | LIMITACIONES=[${scrubSensitiveData(r.limitations.join(', '))}]` : '';

    return `Core #${i + 1}: [${r.coreId}] | PESO_USUARIO=${weight} | STATUS=${r.status} | SIGNAL=${r.signal} | SCORE=${r.score.toFixed(3)} | CONFIANZA=${r.confidence.toFixed(3)} | FUENTE=${r.source} | EXPLICACIÓN=${scrubSensitiveData(r.explanation)}${evidenceStr}${limStr}`;
  }).join('\n');

  const zeroWeightSummary = zeroWeightCores.map((r) => {
    return `Core [${r.coreId}] | PESO_USUARIO=0.0 (Excluido deliberadamente por el usuario; sus señales y evidencias no participan en la síntesis)`;
  }).join('\n');

  const unavailableSummary = unavailableCores.map((r) => {
    const rawWeight = weights[r.coreId as AnalyticalCoreId];
    const weight = rawWeight !== undefined && Number.isFinite(rawWeight) ? Math.max(0, rawWeight) : 1.0;
    return `Core [${r.coreId}] | PESO_USUARIO=${weight} | STATUS=${r.status === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'DEGRADED_CONFIDENCE_0'} (Sin datos de mercado suficientes)`;
  }).join('\n');

  const weightsSummary = Object.entries(weights)
    .filter(([id]) => !activeSet || activeSet.has(id as AnalyticalCoreId))
    .map(([id, w]) => `${id}: ${w}`)
    .join(', ');

  return `DATOS DE ENTRADA CONSOLIDADOS DE CORES ANALÍTICOS:
- Activo (Símbolo): ${request.symbol.toUpperCase()}
- Estrategia: ${request.strategy}
- Temporalidad: ${request.timeframe ?? '1Day'}
- Fecha de corte (asOf): ${request.asOf}
- Pesos configurados por el usuario: ${weightsSummary || 'Todos con peso 1.0 por defecto'}

CORES ACTIVOS CON DATOS EVALUABLES (${evaluableCores.length}):
${evaluableSummary.length > 0 ? evaluableSummary : 'Ninguno.'}

CORES EXCLUIDOS POR PESO CERO (${zeroWeightCores.length}):
${zeroWeightSummary.length > 0 ? zeroWeightSummary : 'Ninguno.'}

CORES ACTIVOS SIN DATOS DISPONIBLES (${unavailableCores.length}):
${unavailableSummary.length > 0 ? unavailableSummary : 'Ninguno.'}

INSTRUCCIONES CLAVE DE CONFLUENCIA:
- Pondera según los pesos configurados para determinar el consenso de los cores activos.
- Los cores con peso cero o sin datos (UNAVAILABLE) NO deben influir en tu veredicto.
- Eres libre de emitir HOLD si detectas señales contradictorias entre los cores o riesgo excesivo.`;
}

/**
 * Fallback cuantitativo determinista conforme a la política D05.
 * Respeta la selección de cores activos y sus pesos, neutraliza cores UNAVAILABLE (no dividiendo entre ellos)
 * y emite DEGRADED o UNAVAILABLE con explicaciones transparentes sin inventar datos.
 */
export function buildDeterministicIaCoreFallback(params: {
  request: IaCoreEvaluationRequest;
  errorMessage: string;
  reasonCode: 'LLM_RATE_LIMITED' | 'LLM_UNAVAILABLE' | 'LLM_TIMEOUT' | 'LLM_ERROR' | 'LLM_INVALID_RESPONSE';
}): CoreResultDTO {
  const { request, errorMessage, reasonCode } = params;
  const synth = synthesizeDeterministicIaFallback({
    symbol: request.symbol,
    strategy: request.strategy,
    timeframe: request.timeframe,
    asOf: request.asOf,
    evaluatedAt: request.evaluatedAt,
    activeCoreIds: request.activeCoreIds,
    coreWeights: request.coreWeights as Record<string, number>,
    coreResults: request.coreResults,
    sourcePrefix: `GEMINI_FALLBACK_${reasonCode}`,
  });

  const fallbackResult: CoreResultDTO = {
    ...synth,
    version: IA_CORE_VERSION,
    source: `GEMINI_FALLBACK_${reasonCode}`,
    explanation: `[Modo de Respaldo Cuantitativo - ${reasonCode}] Gemini no estuvo disponible (${errorMessage}). ${synth.explanation}`,
    limitations: [
      `Fallo o respuesta inválida de Google Gemini (${reasonCode}): ${errorMessage}`,
      ...synth.limitations,
    ],
  };

  return CoreResultDTOSchema.parse(fallbackResult);
}

/**
 * Servicio del Core de Inteligencia Artificial.
 * Sintetiza los cores analíticos autorizados con Google Gemini o activa el fallback determinista D05.
 */
export async function evaluateIaCore(request: IaCoreEvaluationRequest): Promise<CoreResultDTO> {
  const evaluatedAt = request.evaluatedAt;
  const asOf = request.asOf;

  // 1. Validar que existan cores analíticos activos y resultados
  if ((request.activeCoreIds && request.activeCoreIds.length === 0) || request.coreResults.length === 0) {
    const unavResult: CoreResultDTO = {
      coreId: 'IA',
      version: IA_CORE_VERSION,
      symbol: request.symbol.toUpperCase(),
      strategy: request.strategy,
      timeframe: request.timeframe ?? '1Day',
      evaluatedAt,
      asOf,
      source: 'AI_VALIDATION',
      freshnessSeconds: Math.max(0, Math.round((Date.parse(evaluatedAt) - Date.parse(asOf)) / 1000)),
      status: 'UNAVAILABLE',
      signal: 'NONE',
      score: 0,
      confidence: 0,
      explanation: 'El Core de Inteligencia Artificial requiere al menos un core analítico activo con resultados para sintetizar.',
      limitations: ['Sin cores analíticos activos o resultados en la configuración.'],
      evidence: [
        {
          metric: 'AI_APPLIED_CONFIG',
          observedValue: JSON.stringify({
            activeCoreIds: request.activeCoreIds ?? [],
            coreWeights: request.coreWeights ?? {},
          }),
          thresholdValue: 'Configuración aplicada',
          interpretation: 'Cores activos y ponderaciones configuradas',
        },
      ],
    };
    return CoreResultDTOSchema.parse(unavResult);
  }

  // 2. Comprobar si todos los cores activos están UNAVAILABLE o tienen confianza 0
  const activeSet = request.activeCoreIds ? new Set(request.activeCoreIds) : null;
  const weights = request.coreWeights ?? {};
  const relevantResults = request.coreResults.filter((r) => {
    if (r.coreId === 'IA') return false;
    if (activeSet && !activeSet.has(r.coreId as AnalyticalCoreId)) return false;
    return true;
  });

  const evaluableResults = relevantResults.filter(
    (r) => (r.status === 'PASS' || r.status === 'FAIL' || r.status === 'DEGRADED') && r.confidence > 0
  );

  const freshnessSeconds = Math.max(
    0,
    Math.round((Date.parse(evaluatedAt) - Date.parse(asOf)) / 1000),
    ...evaluableResults.map((r) => r.freshnessSeconds ?? 0)
  );

  if (relevantResults.length === 0 || evaluableResults.length === 0) {
    const unavResult: CoreResultDTO = {
      coreId: 'IA',
      version: IA_CORE_VERSION,
      symbol: request.symbol.toUpperCase(),
      strategy: request.strategy,
      timeframe: request.timeframe ?? '1Day',
      evaluatedAt,
      asOf,
      source: 'AI_VALIDATION',
      freshnessSeconds,
      status: 'UNAVAILABLE',
      signal: 'NONE',
      score: 0,
      confidence: 0,
      explanation: relevantResults.length === 0
        ? 'El Core de Inteligencia Artificial requiere al menos un core analítico activo con resultados para sintetizar.'
        : 'Todos los cores analíticos activos están sin datos disponibles (UNAVAILABLE o confianza 0); no es posible realizar la síntesis.',
      limitations: ['Cores analíticos activos carecen de datos de mercado suficientes o tienen confianza 0.'],
      evidence: [
        {
          metric: 'AI_APPLIED_CONFIG',
          observedValue: JSON.stringify({
            activeCoreIds: request.activeCoreIds ?? [],
            coreWeights: request.coreWeights ?? {},
          }),
          thresholdValue: 'Configuración aplicada',
          interpretation: 'Cores activos y ponderaciones configuradas',
        },
      ],
    };
    return CoreResultDTOSchema.parse(unavResult);
  }

  // 3. Verificar si la ponderación total efectiva de los cores evaluables es > 0
  let totalEffectiveWeight = 0;
  for (const r of evaluableResults) {
    const rawWeight = weights[r.coreId as AnalyticalCoreId];
    const weight = rawWeight !== undefined && Number.isFinite(rawWeight) ? Math.max(0, rawWeight) : 1.0;
    totalEffectiveWeight += weight;
  }

  if (totalEffectiveWeight <= 0) {
    const unavResult: CoreResultDTO = {
      coreId: 'IA',
      version: IA_CORE_VERSION,
      symbol: request.symbol.toUpperCase(),
      strategy: request.strategy,
      timeframe: request.timeframe ?? '1Day',
      evaluatedAt,
      asOf,
      source: 'AI_VALIDATION',
      freshnessSeconds,
      status: 'UNAVAILABLE',
      signal: 'NONE',
      score: 0,
      confidence: 0,
      explanation: 'Ponderación total efectiva de cores evaluables es cero; no es posible sintetizar consenso.',
      limitations: ['Todos los cores analíticos evaluables tienen peso 0 asignado por el usuario.'],
      evidence: [
        {
          metric: 'AI_APPLIED_CONFIG',
          observedValue: JSON.stringify({
            activeCoreIds: request.activeCoreIds ?? [],
            coreWeights: request.coreWeights ?? {},
          }),
          thresholdValue: 'Configuración aplicada',
          interpretation: 'Cores activos y ponderaciones configuradas',
        },
      ],
    };
    return CoreResultDTOSchema.parse(unavResult);
  }

  // 4. Si Gemini no está configurado, invocar de inmediato el fallback determinista
  const client = request.geminiClient ?? new GeminiClient();
  if (!client.isConfigured()) {
    return buildDeterministicIaCoreFallback({
      request,
      errorMessage: 'GEMINI_API_KEY no configurada',
      reasonCode: 'LLM_UNAVAILABLE',
    });
  }

  const promptText = buildPromptContext(request);
  const systemInstruction = request.systemPromptOverride ?? BASE_IA_SYSTEM_PROMPT;

  try {
    // 5. Invocar cliente Gemini con timeout global estricto
    const result = await client.generateContent(promptText, {
      systemInstruction,
      temperature: 0.2,
      maxOutputTokens: 8192,
    });

    // 6. Parsear decisión, confianza y top 10 señales
    const parsed = parseAiDecision(result.text);

    // 7. Mapear veredicto a CoreResultDTO
    let signal: CoreSignal = 'HOLD';
    let status: CoreStatus = 'PASS';

    if (parsed.decision === 'CALL') {
      signal = 'BUY';
      status = 'PASS';
    } else if (parsed.decision === 'PUT') {
      signal = 'SELL';
      status = 'FAIL';
    } else {
      signal = 'HOLD';
      status = 'PASS';
    }

    const evidenceList: CoreEvidence[] = parsed.topSenales.slice(0, 10).map((s, idx) => ({
      metric: `#${idx + 1} [${s.core}] ${s.indicador}`,
      observedValue: s.score,
      thresholdValue: s.senal,
      interpretation: s.detalle,
    }));

    evidenceList.unshift({
      metric: 'AI_VERDICT',
      observedValue: parsed.decision,
      thresholdValue: 'CALL/HOLD',
      interpretation: `Decisión emitida por ${result.model}: ${parsed.decision} con confianza ${(parsed.confidence * 100).toFixed(0)}%`,
    });

    evidenceList.push({
      metric: 'AI_APPLIED_CONFIG',
      observedValue: JSON.stringify({
        activeCoreIds: request.activeCoreIds ?? [],
        coreWeights: request.coreWeights ?? {},
      }),
      thresholdValue: 'Configuración aplicada',
      interpretation: 'Cores activos y ponderaciones configuradas',
    });

    let finalScore = 0.50;
    if (parsed.decision === 'CALL') {
      finalScore = Math.max(0.50, parsed.confidence);
    } else if (parsed.decision === 'PUT') {
      finalScore = Math.max(0.0, 1.0 - parsed.confidence);
    } else {
      finalScore = 0.50;
    }

    const dto: CoreResultDTO = {
      coreId: 'IA',
      version: IA_CORE_VERSION,
      symbol: request.symbol.toUpperCase(),
      strategy: request.strategy,
      timeframe: request.timeframe ?? '1Day',
      evaluatedAt,
      asOf,
      source: `GOOGLE_GEMINI:${result.model}`,
      freshnessSeconds,
      status,
      signal,
      score: Number(finalScore.toFixed(3)),
      confidence: Number(parsed.confidence.toFixed(3)),
      explanation: parsed.justificacion,
      limitations: [
        'Análisis cualitativo y cuantitativo asistido por LLM; no constituye asesoría financiera ni garantía de rentabilidad.',
      ],
      evidence: evidenceList,
    };

    return CoreResultDTOSchema.parse(dto);
  } catch (err: unknown) {
    const error = err instanceof GeminiClientError ? err : new GeminiClientError(
      err instanceof Error ? err.message : String(err),
      { cause: err }
    );

    let reasonCode: 'LLM_RATE_LIMITED' | 'LLM_TIMEOUT' | 'LLM_INVALID_RESPONSE' | 'LLM_ERROR' = 'LLM_ERROR';
    if (error.isRateLimit) {
      reasonCode = 'LLM_RATE_LIMITED';
    } else if (error.isTimeout) {
      reasonCode = 'LLM_TIMEOUT';
    } else if (error.message.includes('encabezado') || error.message.includes('CONFIANZA') || error.message.includes('vacía')) {
      reasonCode = 'LLM_INVALID_RESPONSE';
    }

    return buildDeterministicIaCoreFallback({
      request,
      errorMessage: error.message,
      reasonCode,
    });
  }
}
