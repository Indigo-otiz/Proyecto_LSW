import { describe, expect, it, vi, beforeEach } from 'vitest';
import { CoreResultDTOSchema, type CoreResultDTO } from '@sixseven/contracts';
import { GeminiClient, GeminiClientError } from '../../projects/rest-api/options_api/src/services/ai/geminiClient.js';
import {
  evaluateIaCore,
  parseAiDecision,
  buildDeterministicIaCoreFallback,
  buildPromptContext,
  scrubSensitiveData,
  filterAuthorizedEvidence,
  isAuthorizedMetric,
  type IaCoreEvaluationRequest,
} from '../../projects/rest-api/options_api/src/services/f2a/iaCoreService.js';
import { IaCoreController } from '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js';
import { createIaRateLimiter } from '../../projects/rest-api/options_api/src/routes/v2/index.js';

describe('Core de Inteligencia Artificial (Gemini) — Paso 2 Refinado', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  const mockCoreResults: CoreResultDTO[] = [
    {
      coreId: 'TECNICO',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1D',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'ALPACA',
      freshnessSeconds: 60,
      status: 'PASS',
      signal: 'BUY',
      score: 0.85,
      confidence: 0.90,
      explanation: 'Soporte dinámico respetado en EMA 50 periodos.',
      limitations: [],
      evidence: [
        {
          metric: 'EMA_50_SUPPORT',
          observedValue: 224.5,
          thresholdValue: 220.0,
          interpretation: 'Rebote alcista confirmado con volumen.',
        },
      ],
    },
    {
      coreId: 'INDICADORES',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1D',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'TA_ENGINE',
      freshnessSeconds: 60,
      status: 'PASS',
      signal: 'BUY',
      score: 0.78,
      confidence: 0.85,
      explanation: 'RSI saliendo de sobreventa y cruce alcista de MACD.',
      limitations: [],
      evidence: [
        {
          metric: 'RSI_14',
          observedValue: 54.2,
          thresholdValue: 40.0,
          interpretation: 'Momento alcista en desarrollo.',
        },
      ],
    },
    {
      coreId: 'FUNDAMENTAL',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1D',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'SEC_EDGAR',
      freshnessSeconds: 3600,
      status: 'PASS',
      signal: 'HOLD',
      score: 0.70,
      confidence: 0.80,
      explanation: 'Márgenes operativos estables y ratio de deuda manejable.',
      limitations: [],
      evidence: [
        {
          metric: 'DEBT_TO_EQUITY',
          observedValue: 1.45,
          thresholdValue: 2.0,
          interpretation: 'Solvencia adecuada para underwriting de opciones.',
        },
      ],
    },
    {
      coreId: 'NOTICIAS',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1D',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'NEWS_API',
      freshnessSeconds: 3600,
      status: 'UNAVAILABLE',
      signal: 'NONE',
      score: 0.0,
      confidence: 0.0,
      explanation: 'Sin noticias recientes de earnings en los últimos 7 días.',
      limitations: ['Datos de noticias no disponibles'],
      evidence: [],
    },
  ];

  describe('1. Parser Estricto de Respuestas IA (parseAiDecision) — W-01', () => {
    it('extrae correctamente veredicto CALL con confianza y señales estructuradas', () => {
      const sampleText = `
DECISION: CALL
CONFIANZA: 0.92

TOP_SENALES:
* CORE: TECNICO | INDICADOR: EMA 50 | SEÑAL: CALL | SCORE: 0.88 | DETALLE: Rebote en media móvil
* CORE: INDICADORES | INDICADOR: RSI | SEÑAL: CALL | SCORE: 0.75 | DETALLE: Salida de sobreventa

JUSTIFICACION:
El activo presenta una estructura alcista sólida en soporte mayor.
      `.trim();

      const parsed = parseAiDecision(sampleText);
      expect(parsed.decision).toBe('CALL');
      expect(parsed.confidence).toBe(0.92);
      expect(parsed.topSenales).toHaveLength(2);
      expect(parsed.topSenales[0]?.core).toBe('TECNICO');
      expect(parsed.justificacion).toContain('estructura alcista');
    });

    it('extrae veredicto HOLD autónomo ante señales mixtas', () => {
      const sampleText = `
DECISION: HOLD
CONFIANZA: 0.65

JUSTIFICACION:
Señales contradictorias entre técnico y fundamental; alta incertidumbre.
      `.trim();

      const parsed = parseAiDecision(sampleText);
      expect(parsed.decision).toBe('HOLD');
      expect(parsed.confidence).toBe(0.65);
      expect(parsed.justificacion).toContain('Señales contradictorias');
    });

    it('rechaza respuestas vacías o sin formato requerido lanzando GeminiClientError (W-01)', () => {
      expect(() => parseAiDecision('')).toThrow(GeminiClientError);
      expect(() => parseAiDecision('   ')).toThrow(GeminiClientError);
      expect(() => parseAiDecision('Texto arbitrario sin encabezados estructurados.')).toThrow(GeminiClientError);
      expect(() => parseAiDecision('DECISION: CALL\nSin confianza ni justificación')).toThrow(GeminiClientError);
    });
  });

  describe('2. Fallback Determinista Neutralizador — W-03, W-11 & C-03', () => {
    it('neutraliza cores UNAVAILABLE (no los incluye en el divisor del promedio)', () => {
      const req: IaCoreEvaluationRequest = {
        symbol: 'AAPL',
        strategy: 'CASH_SECURED_PUT',
        asOf: '2026-11-24T12:00:00.000Z',
        evaluatedAt: '2026-11-24T12:00:00.000Z',
        activeCoreIds: ['TECNICO', 'INDICADORES', 'FUNDAMENTAL', 'NOTICIAS'],
        coreResults: mockCoreResults, // NOTICIAS es UNAVAILABLE con score 0
      };

      const fallback = buildDeterministicIaCoreFallback({
        request: req,
        errorMessage: 'Quota exceeded',
        reasonCode: 'LLM_RATE_LIMITED',
      });

      expect(fallback.status).toBe('DEGRADED');
      expect(fallback.source).toBe('GEMINI_FALLBACK_LLM_RATE_LIMITED');
      // Cores evaluables: TECNICO(0.85), INDICADORES(0.78), FUNDAMENTAL(0.70) => promedio = 0.777
      // Si NOTICIAS (score 0) se hubiera promediado, daría (0.85+0.78+0.70+0)/4 = 0.5825.
      expect(fallback.score).toBeGreaterThan(0.70);
      expect(fallback.explanation).toContain('3 cores activos evaluables');
    });

    it('respeta los pesos configurados por el usuario en el promedio ponderado', () => {
      const req: IaCoreEvaluationRequest = {
        symbol: 'AAPL',
        strategy: 'CASH_SECURED_PUT',
        asOf: '2026-11-24T12:00:00.000Z',
        evaluatedAt: '2026-11-24T12:00:00.000Z',
        activeCoreIds: ['TECNICO', 'FUNDAMENTAL'],
        coreWeights: {
          TECNICO: 4.0, // score 0.85
          FUNDAMENTAL: 1.0, // score 0.70
        },
        coreResults: mockCoreResults,
      };

      const fallback = buildDeterministicIaCoreFallback({
        request: req,
        errorMessage: 'Timeout',
        reasonCode: 'LLM_TIMEOUT',
      });

      // Promedio ponderado: (0.85*4 + 0.70*1) / 5 = (3.40 + 0.70)/5 = 4.10/5 = 0.82
      expect(fallback.score).toBeCloseTo(0.82, 2);
    });

    it('emite UNAVAILABLE si no hay ningún core analítico activo con datos evaluables', () => {
      const req: IaCoreEvaluationRequest = {
        symbol: 'AAPL',
        strategy: 'CASH_SECURED_PUT',
        asOf: '2026-11-24T12:00:00.000Z',
        evaluatedAt: '2026-11-24T12:00:00.000Z',
        activeCoreIds: ['NOTICIAS'], // NOTICIAS es UNAVAILABLE
        coreResults: mockCoreResults,
      };

      const fallback = buildDeterministicIaCoreFallback({
        request: req,
        errorMessage: 'Sin clave',
        reasonCode: 'LLM_UNAVAILABLE',
      });

      expect(fallback.status).toBe('UNAVAILABLE');
      expect(fallback.score).toBe(0);
      expect(fallback.explanation).toContain('sin cores analíticos activos con datos evaluables');
    });
  });

  describe('3. Orquestador evaluateIaCore y Resiliencia', () => {
    it('retorna UNAVAILABLE si activeCoreIds está vacío (W-11)', async () => {
      const result = await evaluateIaCore({
        symbol: 'AAPL',
        strategy: 'CASH_SECURED_PUT',
        asOf: '2026-11-24T12:00:00.000Z',
        evaluatedAt: '2026-11-24T12:00:00.000Z',
        activeCoreIds: [],
        coreResults: mockCoreResults,
      });

      expect(result.status).toBe('UNAVAILABLE');
      expect(result.score).toBe(0);
      expect(result.explanation).toContain('requiere al menos un core analítico activo');
    });

    it('activa fallback LLM_INVALID_RESPONSE si Gemini responde algo no parseable', async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'Lo siento, no puedo procesar la solicitud en este formato.' }] } }],
        }),
      });

      const fakeClient = new GeminiClient({
        apiKey: 'fake-api-key',
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      const result = await evaluateIaCore({
        symbol: 'AAPL',
        strategy: 'CASH_SECURED_PUT',
        asOf: '2026-11-24T12:00:00.000Z',
        evaluatedAt: '2026-11-24T12:00:00.000Z',
        activeCoreIds: ['TECNICO', 'INDICADORES'],
        coreResults: mockCoreResults,
        geminiClient: fakeClient,
      });

      expect(result.status).toBe('DEGRADED');
      expect(result.source).toBe('GEMINI_FALLBACK_LLM_INVALID_RESPONSE');
      expect(result.limitations.length).toBeGreaterThan(0);
    });

    it('evalúa con éxito cuando Gemini responde con formato canónico', async () => {
      const validResponse = `
DECISION: CALL
CONFIANZA: 0.95

TOP_SENALES:
* CORE: TECNICO | INDICADOR: EMA_50 | SEÑAL: CALL | SCORE: 0.90 | DETALLE: Rebote confirmado en soporte

JUSTIFICACION:
Confluencia sólida entre medias móviles y soporte institucional.
      `.trim();

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: validResponse }] } }],
        }),
      });

      const fakeClient = new GeminiClient({
        apiKey: 'fake-api-key',
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      const result = await evaluateIaCore({
        symbol: 'AAPL',
        strategy: 'CASH_SECURED_PUT',
        asOf: '2026-11-24T12:00:00.000Z',
        evaluatedAt: '2026-11-24T12:00:00.000Z',
        activeCoreIds: ['TECNICO', 'INDICADORES'],
        coreResults: mockCoreResults,
        geminiClient: fakeClient,
      });

      expect(result.status).toBe('PASS');
      expect(result.signal).toBe('BUY');
      expect(result.source).toContain('GOOGLE_GEMINI');
      expect(result.confidence).toBe(0.95);
      expect(result.evidence.some((e) => e.metric === 'AI_VERDICT')).toBe(true);
      expect(() => CoreResultDTOSchema.parse(result)).not.toThrow();
    });
  });

  describe('4. Controlador REST iaCoreController y Validación — W-02', () => {
    const controller = new IaCoreController(new GeminiClient({ apiKey: '' }));

    const mockRes = () => {
      const res: any = {};
      res.status = vi.fn().mockReturnValue(res);
      res.json = vi.fn().mockReturnValue(res);
      return res;
    };

    it('rechaza inclusión circular del core IA (W-02)', async () => {
      const req: any = {
        body: {
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          asOf: '2026-11-24T12:00:00.000Z',
          evaluatedAt: '2026-11-24T12:00:00.000Z',
          activeCoreIds: ['TECNICO'],
          coreResults: [
            ...mockCoreResults.slice(0, 1),
            {
              ...mockCoreResults[0],
              coreId: 'IA', // Inclusión recursiva
            },
          ],
        },
      };

      const res = mockRes();
      await controller.evaluate(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('Inclusión circular no permitida');
    });

    it('rechaza discordancia de símbolo en coreResults (W-02)', async () => {
      const req: any = {
        body: {
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          asOf: '2026-11-24T12:00:00.000Z',
          evaluatedAt: '2026-11-24T12:00:00.000Z',
          activeCoreIds: ['TECNICO'],
          coreResults: [
            {
              ...mockCoreResults[0],
              symbol: 'MSFT', // discordante
            },
          ],
        },
      };

      const res = mockRes();
      await controller.evaluate(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('Discordancia de símbolo');
    });

    it('rechaza coreResults duplicados para el mismo coreId (W-02)', async () => {
      const req: any = {
        body: {
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          asOf: '2026-11-24T12:00:00.000Z',
          evaluatedAt: '2026-11-24T12:00:00.000Z',
          activeCoreIds: ['TECNICO'],
          coreResults: [mockCoreResults[0], mockCoreResults[0]], // duplicado
        },
      };

      const res = mockRes();
      await controller.evaluate(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('Core duplicado');
    });

    it('acepta solicitud válida y responde status 200 con DTO validado', async () => {
      const req: any = {
        body: {
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          timeframe: '1Day',
          asOf: '2026-11-24T12:00:00.000Z',
          evaluatedAt: '2026-11-24T12:00:00.000Z',
          activeCoreIds: ['TECNICO', 'INDICADORES'],
          coreWeights: { TECNICO: 2.0, INDICADORES: 1.0 },
          coreResults: [mockCoreResults[0], mockCoreResults[1]],
        },
      };

      const res = mockRes();
      await controller.evaluate(req, res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json.mock.calls[0][0].status).toBe('success');
      expect(res.json.mock.calls[0][0].data.coreId).toBe('IA');
    });

    it('rechaza discordancia de asOf o discordancia de temporalidad timeframe', async () => {
      const controller = new IaCoreController();
      const req: any = {
        body: {
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          timeframe: '1Day',
          asOf: '2026-11-24T12:00:00.000Z',
          evaluatedAt: '2026-11-24T12:00:00.000Z',
          activeCoreIds: ['TECNICO'],
          coreResults: [{ ...mockCoreResults[0], asOf: '2026-11-20T12:00:00.000Z' }],
        },
      };

      const res = mockRes();
      await controller.evaluate(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('Discordancia de corte temporal asOf');
    });
  });

  describe('5. Robustez adicional: Privacidad, regex de confianza, pesos 0 y Rate Limiting', () => {
    it('regex de confianza rechaza valores > 1.0 como 1.5 sin truncar a 1 (W-01)', () => {
      const invalidResponse = `DECISIÓN: CALL\nCONFIANZA: 1.5\nTOP_SENALES:\n* CORE: TECNICO | INDICADOR: RSI | SEÑAL: CALL | SCORE: 0.8 | DETALLE: OK\nJUSTIFICACIÓN: Prueba de confianza fuera de rango.`;
      expect(() => parseAiDecision(invalidResponse)).toThrow(GeminiClientError);
      expect(() => parseAiDecision(invalidResponse)).toThrow(/fuera del rango/);
    });

    it('scrubSensitiveData ofusca números de cuenta, tokens y emails', () => {
      const raw = 'Account number: accountId="ACC-987654321", secretToken="xyz-12345678", email: user@example.com';
      const scrubbed = scrubSensitiveData(raw);
      expect(scrubbed).not.toContain('ACC-987654321');
      expect(scrubbed).not.toContain('xyz-12345678');
      expect(scrubbed).not.toContain('user@example.com');
      expect(scrubbed).toContain('[REDACTED]');
      expect(scrubbed).toContain('[REDACTED_EMAIL]');
    });

    it('fallback cuantitativo ignora cores con peso 0 (no votan ni afectan favorableCount)', () => {
      const result = buildDeterministicIaCoreFallback({
        request: {
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          asOf: '2026-11-24T12:00:00.000Z',
          evaluatedAt: '2026-11-24T12:00:00.000Z',
          activeCoreIds: ['TECNICO', 'INDICADORES'],
          coreWeights: { TECNICO: 1.0, INDICADORES: 0 },
          coreResults: [
            mockCoreResults[0], // TECNICO PASS BUY score 0.85
            { ...mockCoreResults[1], status: 'FAIL', signal: 'SELL', score: 0.20 }, // INDICADORES weight 0
          ],
        },
        errorMessage: 'Network timeout',
        reasonCode: 'LLM_TIMEOUT',
      });

      // El resultado debe guiarse solo por TECNICO (favorableCount: 1, unfavorableCount: 0)
      expect(result.status).toBe('DEGRADED');
      expect(result.signal).toBe('BUY');
      expect(result.score).toBe(0.85);
      expect(result.explanation).toContain('1 favorables, 0 desfavorables');
    });

    it('fallback cuantitativo emite UNAVAILABLE si todos los pesos son 0', () => {
      const result = buildDeterministicIaCoreFallback({
        request: {
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          asOf: '2026-11-24T12:00:00.000Z',
          evaluatedAt: '2026-11-24T12:00:00.000Z',
          activeCoreIds: ['TECNICO'],
          coreWeights: { TECNICO: 0 },
          coreResults: [mockCoreResults[0]],
        },
        errorMessage: 'LLM unavailable',
        reasonCode: 'LLM_UNAVAILABLE',
      });

      expect(result.status).toBe('UNAVAILABLE');
      expect(result.score).toBe(0);
      expect(result.confidence).toBe(0);
    });

    it('neutraliza cores con confidence === 0 incluso si su status no es UNAVAILABLE', () => {
      const result = buildDeterministicIaCoreFallback({
        request: {
          symbol: 'AAPL',
          strategy: 'CASH_SECURED_PUT',
          asOf: '2026-11-24T12:00:00.000Z',
          evaluatedAt: '2026-11-24T12:00:00.000Z',
          activeCoreIds: ['TECNICO'],
          coreWeights: { TECNICO: 1.0 },
          coreResults: [{ ...mockCoreResults[0], confidence: 0 }],
        },
        errorMessage: 'Timeout',
        reasonCode: 'LLM_TIMEOUT',
      });

      expect(result.status).toBe('UNAVAILABLE');
      expect(result.score).toBe(0);
    });

    it('rate limiter bloquea solicitudes excesivas con HTTP 429 y Retry-After', () => {
      const limiter = createIaRateLimiter({ maxRequestsPerWindow: 2, windowMs: 10_000 });
      const req: any = { ip: '127.0.0.1' };
      const res: any = {
        set: vi.fn(),
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      };
      const next = vi.fn();

      limiter(req, res, next);
      expect(next).toHaveBeenCalledTimes(1);

      limiter(req, res, next);
      expect(next).toHaveBeenCalledTimes(2);

      limiter(req, res, next);
      expect(res.status).toHaveBeenCalledWith(429);
      expect(res.set).toHaveBeenCalledWith('Retry-After', expect.any(String));
      expect(res.json.mock.calls[0][0].error.code).toBe('RATE_LIMIT_EXCEEDED');
    });

    it('regex estricto rechaza CONFIANZA o DECISION con sufijos o caracteres inválidos', () => {
      const invalidConf = `DECISIÓN: CALL\nCONFIANZA: 0.8texto\nTOP_SENALES:\n* CORE: TECNICO | INDICADOR: RSI | SEÑAL: CALL | SCORE: 0.8 | DETALLE: OK\nJUSTIFICACIÓN: Ok.`;
      expect(() => parseAiDecision(invalidConf)).toThrow(GeminiClientError);
      expect(() => parseAiDecision(invalidConf)).toThrow(/no es un número válido/);

      const invalidDec = `DECISIÓN: CALLalgo\nCONFIANZA: 0.8\nTOP_SENALES:\n* CORE: TECNICO | INDICADOR: RSI | SEÑAL: CALL | SCORE: 0.8 | DETALLE: OK\nJUSTIFICACIÓN: Ok.`;
      expect(() => parseAiDecision(invalidDec)).toThrow(GeminiClientError);
      expect(() => parseAiDecision(invalidDec)).toThrow(/no es válido/);
    });

    it('filterAuthorizedEvidence e isAuthorizedMetric aplican una ALLOWLIST estricta excluyendo datos de cuenta, saldo y posiciones', () => {
      // Métricas analíticas autorizadas por prefijo o nombre exacto
      expect(isAuthorizedMetric('RSI_14')).toBe(true);
      expect(isAuthorizedMetric('TEC.supportDistancePct')).toBe(true);
      expect(isAuthorizedMetric('MC.probabilityOfProfit')).toBe(true);
      expect(isAuthorizedMetric('FND-02.eps')).toBe(true);
      expect(isAuthorizedMetric('news.sentimentScore')).toBe(true);
      expect(isAuthorizedMetric('INS-03.maxPainStrike')).toBe(true);
      expect(isAuthorizedMetric('[TECNICO] TEC.trendSlope')).toBe(true);

      // Métricas y campos fuera de la allowlist o con información privada/cuentas
      expect(isAuthorizedMetric('D1.ACCOUNT')).toBe(false);
      expect(isAuthorizedMetric('accountId')).toBe(false);
      expect(isAuthorizedMetric('availableCash')).toBe(false);
      expect(isAuthorizedMetric('brokerToken')).toBe(false);
      expect(isAuthorizedMetric('averageCostPerShare')).toBe(false);
      expect(isAuthorizedMetric('availableShares')).toBe(false);
      expect(isAuthorizedMetric('snapshotId')).toBe(false);
      expect(isAuthorizedMetric('customUnknownMetric')).toBe(false);

      const rawEvidence = [
        {
          metric: 'RSI_14',
          observedValue: 54.2,
          thresholdValue: 40.0,
          interpretation: 'Momento alcista en desarrollo.',
        },
        {
          metric: 'TEC.supportDistancePct',
          observedValue: 0.035,
          thresholdValue: '< 0.05',
          interpretation: 'Próximo a soporte clave.',
        },
        {
          metric: 'averageCostPerShare',
          observedValue: 150.25,
          thresholdValue: 'N/A',
          interpretation: 'Costo promedio por acción del usuario.',
        },
        {
          metric: 'availableShares',
          observedValue: 100,
          thresholdValue: '>= 100',
          interpretation: 'Acciones disponibles para Covered Call.',
        },
        {
          metric: 'snapshotId',
          observedValue: 'snap-987654',
          thresholdValue: 'N/A',
          interpretation: 'Identificador interno de snapshot.',
        },
        {
          metric: 'D1.ACCOUNT',
          observedValue: JSON.stringify({ accountId: 'ACC-123456', cash: 50000, buyingPower: 100000 }),
          thresholdValue: 'Cash requirement',
          interpretation: 'Suficiente efectivo en cuenta para colateral.',
        },
        {
          metric: 'portfolio_balance',
          observedValue: 125000,
          thresholdValue: 100000,
          interpretation: 'Valor neto del portafolio',
        },
      ];

      const safe = filterAuthorizedEvidence(rawEvidence);
      expect(safe).toHaveLength(2);
      expect(safe.map((s) => s.metric)).toEqual(['RSI_14', 'TEC.supportDistancePct']);
    });

    it('buildPromptContext no envía evidencias ni votos de cores con peso 0', () => {
      const prompt = buildPromptContext({
        symbol: 'AAPL',
        strategy: 'CASH_SECURED_PUT',
        asOf: '2026-11-24T12:00:00.000Z',
        evaluatedAt: '2026-11-24T12:00:00.000Z',
        activeCoreIds: ['TECNICO', 'INDICADORES'],
        coreWeights: { TECNICO: 1.0, INDICADORES: 0 },
        coreResults: [mockCoreResults[0], mockCoreResults[1]],
      });

      expect(prompt).toContain('CORES ACTIVOS CON DATOS EVALUABLES (1)');
      expect(prompt).toContain('CORES EXCLUIDOS POR PESO CERO (1)');
      expect(prompt).toContain('[INDICADORES] | PESO_USUARIO=0.0 (Excluido deliberadamente');
      // No debe contener la métrica del core con peso 0
      expect(prompt).not.toContain('RSI_14');
      // Sí debe contener la del core con peso > 0
      expect(prompt).toContain('EMA_50_SUPPORT');
    });

    it('evaluateIaCore emite UNAVAILABLE con evidencia AI_APPLIED_CONFIG si todos los pesos son 0', async () => {
      const result = await evaluateIaCore({
        symbol: 'AAPL',
        strategy: 'CASH_SECURED_PUT',
        asOf: '2026-11-24T12:00:00.000Z',
        evaluatedAt: '2026-11-24T12:00:00.000Z',
        activeCoreIds: ['TECNICO', 'INDICADORES'],
        coreWeights: { TECNICO: 0, INDICADORES: 0 },
        coreResults: [mockCoreResults[0], mockCoreResults[1]],
      });

      expect(result.status).toBe('UNAVAILABLE');
      expect(result.confidence).toBe(0);
      const configEv = result.evidence.find((e) => e.metric === 'AI_APPLIED_CONFIG');
      expect(configEv).toBeDefined();
      expect(JSON.parse(configEv!.observedValue as string).coreWeights).toEqual({ TECNICO: 0, INDICADORES: 0 });
    });

    it('calcula freshnessSeconds usando únicamente cores activos evaluables', async () => {
      const staleResult: CoreResultDTO = {
        ...mockCoreResults[0],
        coreId: 'INDICADORES',
        freshnessSeconds: 999999, // Antigüedad gigante pero core desactivado
      };

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: 'DECISION: CALL\nCONFIANZA: 0.8\nJUSTIFICACION:\nOK' }] } }],
        }),
      });
      const fakeClient = new GeminiClient({
        apiKey: 'fake-api-key',
        fetchFn: mockFetch as unknown as typeof fetch,
      });

      const result = await evaluateIaCore({
        symbol: 'AAPL',
        strategy: 'CASH_SECURED_PUT',
        asOf: '2026-11-24T12:00:00.000Z',
        evaluatedAt: '2026-11-24T12:00:00.000Z',
        activeCoreIds: ['TECNICO'], // Solo TECNICO activo (freshnessSeconds: 60)
        coreWeights: { TECNICO: 1.0 },
        coreResults: [mockCoreResults[0], staleResult],
        geminiClient: fakeClient,
      });

      expect(result.freshnessSeconds).toBe(60);
      expect(result.freshnessSeconds).not.toBe(999999);
    });
  });
});
