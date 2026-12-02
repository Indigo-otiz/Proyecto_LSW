import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  askIaConversation,
  CONVERSATION_DISCLAIMER,
} from '../../projects/rest-api/options_api/src/services/f2a/iaConversationService.js';
import { buildConversationContext } from '../../projects/rest-api/options_api/src/services/f2a/iaContextBuilder.js';
import { GeminiClient, GeminiClientError } from '../../projects/rest-api/options_api/src/services/ai/geminiClient.js';
import type { IaConversationRequest, CoreResultDTO } from '@sixseven/contracts';

describe('IA Conversacional — Contexto y Servicio (Gemini C08)', () => {
  const sampleCoreResults: CoreResultDTO[] = [
    {
      coreId: 'TECNICO',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'ALPACA',
      freshnessSeconds: 60,
      status: 'PASS',
      signal: 'BUY',
      score: 0.85,
      confidence: 0.90,
      explanation: 'Soporte dinámico respetado en EMA 50.',
      limitations: [],
      evidence: [
        { metric: 'TEC.supportDistancePct', observedValue: 0.02, thresholdValue: '< 0.05', interpretation: 'Próximo a soporte' },
        { metric: 'averageCostPerShare', observedValue: 150.0, thresholdValue: 'N/A', interpretation: 'Dato de cuenta que debe excluirse' },
        { metric: 'D1.ACCOUNT', observedValue: 'ACC-1234', thresholdValue: 'N/A', interpretation: 'Cuenta privada' },
      ],
    },
    {
      coreId: 'INDICADORES',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'ALPACA',
      freshnessSeconds: 60,
      status: 'PASS',
      signal: 'BUY',
      score: 0.78,
      confidence: 0.85,
      explanation: 'RSI en zona favorable de momentum alcista.',
      limitations: [],
      evidence: [
        { metric: 'RSI_14', observedValue: 52.4, thresholdValue: '> 45', interpretation: 'Momentum neutral-alcista' },
      ],
    },
  ];

  const baseRequest: IaConversationRequest = {
    symbol: 'AAPL',
    strategy: 'CASH_SECURED_PUT',
    timeframe: '1Day',
    asOf: '2026-11-24T12:00:00.000Z',
    evaluatedAt: '2026-11-24T12:00:00.000Z',
    underlyingPrice: 228.5,
    contract: {
      strike: 220,
      expiration: '2026-12-18',
      type: 'PUT',
    },
    activeCoreIds: ['TECNICO', 'INDICADORES'],
    coreWeights: { TECNICO: 1.5, INDICADORES: 1.0 },
    coreResults: sampleCoreResults,
    iaResult: {
      coreId: 'IA',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1Day',
      evaluatedAt: '2026-11-24T12:00:00.000Z',
      asOf: '2026-11-24T12:00:00.000Z',
      source: 'GOOGLE_GEMINI:gemini-2.5-flash',
      freshnessSeconds: 15,
      status: 'PASS',
      signal: 'BUY',
      score: 0.88,
      confidence: 0.90,
      explanation: 'Síntesis analítica oficial con sesgo alcista.',
      limitations: [],
      evidence: [
        {
          metric: 'AI_APPLIED_CONFIG',
          observedValue: JSON.stringify({
            activeCoreIds: ['TECNICO', 'INDICADORES'],
            coreWeights: { TECNICO: 1.5, INDICADORES: 1.0 },
          }),
          thresholdValue: 'VALID',
          interpretation: 'Configuración aplicada vigente',
        },
      ],
    },
    confluenceScore: 0.82,
    history: [],
    question: '¿Por qué consideras viable la venta del Put en strike 220?',
  };

  it('buildConversationContext incluye métricas autorizadas y excluye datos sensibles de cuentas', () => {
    const context = buildConversationContext(baseRequest);

    // Debe contener datos analíticos de mercado
    expect(context).toContain('AAPL');
    expect(context).toContain('CASH_SECURED_PUT');
    expect(context).toContain('$228.50');
    expect(context).toContain('Strike $220.00');
    expect(context).toContain('82.0%');
    expect(context).toContain('TEC.supportDistancePct');
    expect(context).toContain('RSI_14');
    expect(context).toContain('PESO_USUARIO=1.5');

    // Debe EXCLUIR rigurosamente datos de cuentas
    expect(context).not.toContain('averageCostPerShare');
    expect(context).not.toContain('D1.ACCOUNT');
    expect(context).not.toContain('ACC-1234');
  });

  it('askIaConversation consulta a Gemini y devuelve la respuesta estructurada con disclaimer', async () => {
    const mockGeminiClient = {
      generateContent: vi.fn().mockResolvedValue(
        'El Put en strike 220 es viable porque cuenta con un margen de seguridad del 3.7% respecto al precio spot de $228.50 y el soporte en EMA 50 respalda la estabilidad del precio.'
      ),
    } as unknown as GeminiClient;

    const res = await askIaConversation({
      request: baseRequest,
      geminiClient: mockGeminiClient,
    });

    expect(res.answer).toContain('margen de seguridad');
    expect(res.disclaimer).toBe(CONVERSATION_DISCLAIMER);
    expect(res.status).toBe('SUCCESS');
    expect(res.suggestedQuestions.length).toBeGreaterThan(0);
    expect(mockGeminiClient.generateContent).toHaveBeenCalledOnce();
  });

  it('askIaConversation separa systemInstruction y pasa las instrucciones en options (W-23)', async () => {
    let capturedOptions: any = null;
    const mockGeminiClient = {
      generateContent: vi.fn().mockImplementation(async (_prompt: string, opts: any) => {
        capturedOptions = opts;
        return 'Respuesta con systemInstruction separada.';
      }),
    } as unknown as GeminiClient;

    await askIaConversation({
      request: baseRequest,
      geminiClient: mockGeminiClient,
    });

    expect(capturedOptions).toBeDefined();
    expect(capturedOptions.systemInstruction).toContain('asistente financiero conversacional');
    expect(capturedOptions.systemInstruction).toContain('CASH_SECURED_PUT');
  });

  it('askIaConversation incluye el historial previo en el prompt enviado a Gemini', async () => {
    let capturedPrompt = '';
    const mockGeminiClient = {
      generateContent: vi.fn().mockImplementation(async (prompt: string) => {
        capturedPrompt = prompt;
        return 'Entendido, los riesgos principales son la volatilidad.';
      }),
    } as unknown as GeminiClient;

    const requestWithHistory: IaConversationRequest = {
      ...baseRequest,
      history: [
        { role: 'user', content: '¿Qué opinas de AAPL?' },
        { role: 'model', content: 'El veredicto es favorable.' },
      ],
      question: '¿Y los riesgos?',
    };

    const res = await askIaConversation({
      request: requestWithHistory,
      geminiClient: mockGeminiClient,
    });

    expect(capturedPrompt).toContain('USUARIO: ¿Qué opinas de AAPL?');
    expect(capturedPrompt).toContain('ASISTENTE: El veredicto es favorable.');
    expect(capturedPrompt).toContain('NUEVA PREGUNTA DEL USUARIO:\n¿Y los riesgos?');
    expect(res.answer).toContain('volatilidad');
  });

  it('askIaConversation acota el historial a los últimos 10 mensajes y trunca a máx 2000 caracteres (W-18, W-19)', async () => {
    let capturedPrompt = '';
    const mockGeminiClient = {
      generateContent: vi.fn().mockImplementation(async (prompt: string) => {
        capturedPrompt = prompt;
        return 'Respuesta concisa.';
      }),
    } as unknown as GeminiClient;

    const longContent = 'A'.repeat(3000);
    const fifteenMessages = Array.from({ length: 15 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'model') as 'user' | 'model',
      content: `Mensaje #${i + 1}: ${longContent}`,
    }));

    await askIaConversation({
      request: {
        ...baseRequest,
        history: fifteenMessages,
        question: 'Pregunta sobre historial largo',
      },
      geminiClient: mockGeminiClient,
    });

    // Solo deben conservarse los últimos 10 (del mensaje 6 al 15)
    expect(capturedPrompt).not.toContain('Mensaje #1:');
    expect(capturedPrompt).not.toContain('Mensaje #5:');
    expect(capturedPrompt).toContain('Mensaje #6:');
    expect(capturedPrompt).toContain('Mensaje #15:');
    // Ningún mensaje individual debe exceder 2000 caracteres
    expect(capturedPrompt).not.toContain('A'.repeat(2500));
  });

  it('askIaConversation degrada transparentemente con mensaje informativo ante HTTP 429 de Gemini (W-22)', async () => {
    const mockGeminiClient = {
      generateContent: vi.fn().mockRejectedValue(
        new GeminiClientError('Resource exhausted', { status: 429, isRateLimit: true })
      ),
    } as unknown as GeminiClient;

    const res = await askIaConversation({
      request: baseRequest,
      geminiClient: mockGeminiClient,
    });

    expect(res.answer).toContain('límite de tasa (Rate Limit)');
    expect(res.disclaimer).toBe(CONVERSATION_DISCLAIMER);
    expect(res.status).toBe('DEGRADED');
    expect(res.errorCode).toBe('LLM_RATE_LIMITED');
  });

  it('askIaConversation degrada ante timeout global con isTimeout: true (W-21, W-22)', async () => {
    const mockGeminiClient = {
      generateContent: vi.fn().mockRejectedValue(
        new GeminiClientError('Timeout', { isTimeout: true })
      ),
    } as unknown as GeminiClient;

    const res = await askIaConversation({
      request: baseRequest,
      geminiClient: mockGeminiClient,
    });

    expect(res.answer).toContain('superó el tiempo límite global de 8 segundos');
    expect(res.disclaimer).toBe(CONVERSATION_DISCLAIMER);
    expect(res.status).toBe('DEGRADED');
    expect(res.errorCode).toBe('LLM_TIMEOUT');
  });

  describe('IaCoreController.ask endpoint', () => {
    const mockRes = () => {
      const res: any = {};
      res.status = vi.fn().mockReturnValue(res);
      res.json = vi.fn().mockReturnValue(res);
      return res;
    };

    it('responde 200 con respuesta estructurada ante solicitud válida', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const fakeClient = {
        generateContent: vi.fn().mockResolvedValue('Respuesta clara sobre la estrategia.'),
      } as unknown as GeminiClient;

      const controller = new IaCoreController(fakeClient);
      const req: any = { body: baseRequest };
      const res = mockRes();

      await controller.ask(req, res);
      expect(res.status).toHaveBeenCalledWith(200);
      const data = res.json.mock.calls[0][0].data;
      expect(data.answer).toContain('Respuesta clara');
      expect(data.disclaimer).toBe(CONVERSATION_DISCLAIMER);
      expect(data.status).toBe('SUCCESS');
    });

    it('responde 400 si la estructura de IaConversationRequestSchema es inválida', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const controller = new IaCoreController();
      const req: any = { body: { symbol: 'AAPL' } }; // falta question, strategy, etc.
      const res = mockRes();

      await controller.ask(req, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('Estructura inválida para la consulta conversacional');
    });

    it('responde 400 si hay discordancia de símbolo en coreResults (C-10)', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const controller = new IaCoreController();
      const invalidReq = {
        ...baseRequest,
        coreResults: [
          {
            ...sampleCoreResults[0],
            symbol: 'MSFT', // discordancia respecto a target AAPL
          },
        ],
      };
      const res = mockRes();

      await controller.ask({ body: invalidReq } as any, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('Discordancia de símbolo: coreResult para TECNICO tiene símbolo "MSFT", esperado "AAPL"');
    });

    it('responde 400 si coreResults contiene inclusión circular de IA (C-10)', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const controller = new IaCoreController();
      const invalidReq = {
        ...baseRequest,
        coreResults: [
          ...sampleCoreResults,
          {
            ...sampleCoreResults[0],
            coreId: 'IA',
          },
        ],
      };
      const res = mockRes();

      await controller.ask({ body: invalidReq } as any, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('Inclusión circular no permitida');
    });

    it('responde 400 si iaResult tiene una estrategia discordante (C-10)', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const controller = new IaCoreController();
      const invalidReq = {
        ...baseRequest,
        iaResult: {
          ...baseRequest.iaResult!,
          strategy: 'COVERED_CALL', // discordancia respecto a target CASH_SECURED_PUT
        },
      };
      const res = mockRes();

      await controller.ask({ body: invalidReq } as any, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('Discordancia de estrategia en iaResult');
    });

    it('responde 400 si iaResult tiene una configuración AI_APPLIED_CONFIG desactualizada respecto a activeCoreIds o coreWeights', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const controller = new IaCoreController();
      const invalidReq = {
        ...baseRequest,
        activeCoreIds: ['TECNICO', 'INDICADORES'],
        coreWeights: { TECNICO: 1, INDICADORES: 1 },
        iaResult: {
          ...baseRequest.iaResult!,
          evidence: [
            {
              metric: 'AI_APPLIED_CONFIG',
              observedValue: JSON.stringify({ activeCoreIds: ['TECNICO'], coreWeights: { TECNICO: 1 } }),
              thresholdValue: '{}',
              interpretation: 'Config previa',
            },
          ],
        },
      };
      const res = mockRes();

      await controller.ask({ body: invalidReq } as any, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('Incoherencia de configuración en iaResult');
    });

    it('responde 400 si se envía iaResult sin evidencia AI_APPLIED_CONFIG (fail-closed)', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const controller = new IaCoreController();
      const reqMissingConfig = {
        ...baseRequest,
        iaResult: {
          ...baseRequest.iaResult!,
          evidence: [],
        },
      };
      const res = mockRes();

      await controller.ask({ body: reqMissingConfig } as any, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('se requiere la evidencia AI_APPLIED_CONFIG');
    });

    it('responde 400 si la evidencia AI_APPLIED_CONFIG no tiene formato JSON válido o no es string', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const controller = new IaCoreController();
      const reqCorruptJson = {
        ...baseRequest,
        iaResult: {
          ...baseRequest.iaResult!,
          evidence: [
            {
              metric: 'AI_APPLIED_CONFIG',
              observedValue: '{"activeCoreIds": [invalid json',
              thresholdValue: '{}',
              interpretation: 'JSON roto',
            },
          ],
        },
      };
      const res = mockRes();

      await controller.ask({ body: reqCorruptJson } as any, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('no tiene un formato JSON válido');
    });

    it('responde 400 si se omite coreWeights pero la configuración de IA tiene pesos distintos de los default (1.0)', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const controller = new IaCoreController();
      const reqOmittedWeightsMismatch = {
        ...baseRequest,
        activeCoreIds: ['TECNICO', 'INDICADORES'],
        coreWeights: undefined, // pesos omitidos -> espera default 1.0 para cada core
        iaResult: {
          ...baseRequest.iaResult!,
          evidence: [
            {
              metric: 'AI_APPLIED_CONFIG',
              observedValue: JSON.stringify({
                activeCoreIds: ['TECNICO', 'INDICADORES'],
                coreWeights: { TECNICO: 2.5, INDICADORES: 1.0 }, // TECNICO es 2.5 !== 1.0
              }),
              thresholdValue: '{}',
              interpretation: 'Config con pesos personalizados',
            },
          ],
        },
      };
      const res = mockRes();

      await controller.ask({ body: reqOmittedWeightsMismatch } as any, res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json.mock.calls[0][0].error.message).toContain('Incoherencia de configuración en iaResult');
      expect(res.json.mock.calls[0][0].error.message).toContain('peso para "TECNICO" (2.5) no coincide con el peso vigente (1)');
    });

    it('valida activeCoreIds y acepta correctamente si se omite coreWeights y la configuración aplicada usa pesos default (1.0)', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const mockGeminiClient = {
        generateContent: vi.fn().mockResolvedValue('Síntesis conversacional válida.'),
      } as unknown as GeminiClient;
      const controller = new IaCoreController(mockGeminiClient);
      const reqOmittedWeightsValid = {
        ...baseRequest,
        activeCoreIds: ['TECNICO', 'INDICADORES'],
        coreWeights: undefined,
        iaResult: {
          ...baseRequest.iaResult!,
          evidence: [
            {
              metric: 'AI_APPLIED_CONFIG',
              observedValue: JSON.stringify({
                activeCoreIds: ['TECNICO', 'INDICADORES'],
                coreWeights: { TECNICO: 1.0, INDICADORES: 1.0 },
              }),
              thresholdValue: '{}',
              interpretation: 'Config con pesos default',
            },
          ],
        },
      };
      const res = mockRes();

      await controller.ask({ body: reqOmittedWeightsValid } as any, res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json.mock.calls[0][0].status).toBe('success');
    });

    it('acepta normalmente las solicitudes conversacionales que no incluyen iaResult', async () => {
      const { IaCoreController } = await import(
        '../../projects/rest-api/options_api/src/controllers/f2a/iaCoreController.js'
      );
      const mockGeminiClient = {
        generateContent: vi.fn().mockResolvedValue('Conversación directa sobre cores analíticos sin iaResult previo.'),
      } as unknown as GeminiClient;
      const controller = new IaCoreController(mockGeminiClient);
      const reqWithoutIa = {
        ...baseRequest,
        iaResult: undefined,
      };
      const res = mockRes();

      await controller.ask({ body: reqWithoutIa } as any, res);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json.mock.calls[0][0].status).toBe('success');
    });
  });

  it('askIaConversation clasifica como DEGRADED con LLM_EMPTY_RESPONSE si Gemini responde vacío', async () => {
    const mockGeminiClient = {
      generateContent: vi.fn().mockResolvedValue('   '),
    } as unknown as GeminiClient;

    const res = await askIaConversation({
      request: baseRequest,
      geminiClient: mockGeminiClient,
    });

    expect(res.status).toBe('DEGRADED');
    expect(res.errorCode).toBe('LLM_EMPTY_RESPONSE');
    expect(res.answer).toContain('No se obtuvo una respuesta válida');
  });

  it('buildConversationContext indica ausencia de síntesis vigente de IA cuando iaResult es undefined', () => {
    const reqWithoutIa = { ...baseRequest, iaResult: undefined };
    const context = buildConversationContext(reqWithoutIa);
    expect(context).toContain('No se dispone de una síntesis previa de IA vigente');
  });
});
