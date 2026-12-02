import { describe, it, expect, beforeEach } from 'vitest';
import {
  CoreIdSchema,
  CoreStrategySchema,
  CoreSignalSchema,
  CoreStatusSchema,
  CoreEvidenceOutcomeSchema,
  CoreEvidenceSchema,
  CoreResultDTOSchema,
  type CoreResultDTO,
} from '@sixseven/contracts';
import {
  coreRegistry,
  CoreRegistry,
  calculateConfluenceScore,
  type CorePlugin,
} from '@sixseven/quant-core';

describe('v2-c00-contracts-core-registry', () => {
  describe('Requirement [COR-01]: Contrato unificado CoreResultDTO', () => {
    const validSample: CoreResultDTO = {
      coreId: 'ESTRATEGIA_PROPIA',
      version: '2.0.0',
      symbol: 'AAPL',
      strategy: 'COVERED_CALL',
      timeframe: '1D',
      evaluatedAt: '2026-11-06T22:00:00Z',
      asOf: '2026-11-06T21:59:00Z',
      source: 'LocalEngine',
      freshnessSeconds: 60,
      status: 'PASS',
      signal: 'BUY',
      score: 0.85,
      confidence: 0.9,
      explanation: 'Strike con delta 0.28 y RoC superior al umbral anualizado.',
      limitations: ['Liquidez moderada en strikes lejanos'],
      evidence: [
        {
          metric: 'Delta',
          observedValue: 0.28,
          thresholdValue: '0.20-0.35',
          interpretation: 'Dentro de rango objetivo conservador',
        },
      ],
    };

    it('Scenario COR-01-A: valida exitosamente cuando los campos son válidos y score está en [0.0, 1.0]', () => {
      const parsed = CoreResultDTOSchema.parse(validSample);
      expect(parsed.coreId).toBe('ESTRATEGIA_PROPIA');
      expect(parsed.score).toBe(0.85);
      expect(parsed.status).toBe('PASS');
      expect(parsed.evidence).toHaveLength(1);
    });

    it('Scenario COR-01-B: falla si el score está fuera de [0.0, 1.0] o status es inválido', () => {
      // Score > 1.0
      expect(() =>
        CoreResultDTOSchema.parse({
          ...validSample,
          score: 1.05,
        })
      ).toThrow();

      // Score < 0.0
      expect(() =>
        CoreResultDTOSchema.parse({
          ...validSample,
          score: -0.1,
        })
      ).toThrow();

      // Status no reconocido
      expect(() =>
        CoreResultDTOSchema.parse({
          ...validSample,
          status: 'SUPER_PASS' as any,
        })
      ).toThrow();
    });

    it('valida todos los 7 CoreId canónicos y rechaza identificadores no registrados', () => {
      const validCores = [
        'ESTRATEGIA_PROPIA',
        'TECNICO',
        'INDICADORES',
        'FUNDAMENTAL',
        'INSTITUCIONAL',
        'NOTICIAS',
        'MONTE_CARLO',
      ] as const;

      for (const coreId of validCores) {
        expect(CoreIdSchema.parse(coreId)).toBe(coreId);
        expect(
          CoreResultDTOSchema.parse({
            ...validSample,
            coreId,
          }).coreId
        ).toBe(coreId);
      }

      expect(() => CoreIdSchema.parse('CORE_INEXISTENTE')).toThrow();
      expect(() => CoreIdSchema.parse('IA_EXPLAINER')).toThrow(); // IA_EXPLAINER es transversal, no vota en cores
    });

    it('valida CoreEvidenceSchema y sus tipos unión', () => {
      const validEvidence = {
        metric: 'RSI(14)',
        observedValue: 48.5,
        thresholdValue: 50,
        interpretation: 'Zona neutral',
      };
      expect(CoreEvidenceSchema.parse(validEvidence)).toEqual(validEvidence);

      // metric vacía
      expect(() =>
        CoreEvidenceSchema.parse({
          ...validEvidence,
          metric: '',
        })
      ).toThrow();
    });

    it('valida CoreSignalSchema y CoreStatusSchema', () => {
      expect(CoreSignalSchema.parse('BUY')).toBe('BUY');
      expect(CoreSignalSchema.parse('SELL')).toBe('SELL');
      expect(CoreSignalSchema.parse('HOLD')).toBe('HOLD');
      expect(CoreSignalSchema.parse('NONE')).toBe('NONE');
      expect(() => CoreSignalSchema.parse('STRONG_BUY')).toThrow();

      expect(CoreStatusSchema.parse('PASS')).toBe('PASS');
      expect(CoreStatusSchema.parse('FAIL')).toBe('FAIL');
      expect(CoreStatusSchema.parse('UNAVAILABLE')).toBe('UNAVAILABLE');
      expect(CoreStatusSchema.parse('DEGRADED')).toBe('DEGRADED');
      expect(() => CoreStatusSchema.parse('UNKNOWN')).toThrow();
    });

    it('valida CoreStrategySchema para COVERED_CALL y CASH_SECURED_PUT', () => {
      expect(CoreStrategySchema.parse('COVERED_CALL')).toBe('COVERED_CALL');
      expect(CoreStrategySchema.parse('CASH_SECURED_PUT')).toBe('CASH_SECURED_PUT');
      expect(() => CoreStrategySchema.parse('IRON_CONDOR')).toThrow();
    });
  });

  describe('Requirement [COR-04]: Resultado explícito de cumplimiento en CoreEvidence', () => {
    const baseDto: CoreResultDTO = {
      coreId: 'INSTITUCIONAL',
      version: '1.0.0',
      symbol: 'AAPL',
      strategy: 'COVERED_CALL',
      timeframe: '1D',
      evaluatedAt: '2026-11-06T22:00:00Z',
      asOf: '2026-11-06T21:59:00Z',
      source: 'test',
      freshnessSeconds: 0,
      status: 'FAIL',
      signal: 'NONE',
      score: 0,
      confidence: 1,
      explanation: 'Prueba de contrato de evidencia',
      limitations: [],
      evidence: [],
    };

    it('Scenario COR-04-A: CoreResultDTOSchema acepta evidencia con outcome y lo conserva', () => {
      for (const outcome of ['PASS', 'FAIL', 'UNAVAILABLE', 'NOT_APPLICABLE'] as const) {
        expect(CoreEvidenceOutcomeSchema.parse(outcome)).toBe(outcome);
      }

      const dto = CoreResultDTOSchema.parse({
        ...baseDto,
        evidence: [
          {
            metric: 'INS-05.selectedStrikeVsMaxPain',
            observedValue: 180,
            thresholdValue: '>= 190',
            interpretation: 'Regla reprobada',
            outcome: 'FAIL',
          },
        ],
      });

      expect(dto.evidence[0]?.outcome).toBe('FAIL');
    });

    it('Scenario COR-04-B: CoreResultDTOSchema acepta evidencia sin outcome', () => {
      const dto = CoreResultDTOSchema.parse({
        ...baseDto,
        evidence: [
          {
            metric: 'Delta',
            observedValue: 0.28,
            thresholdValue: '0.20-0.35',
            interpretation: 'Dentro de rango',
          },
        ],
      });

      expect(dto.evidence[0]?.outcome).toBeUndefined();
    });

    it('Scenario COR-04-C: CoreResultDTOSchema rechaza valores de outcome no reconocidos', () => {
      expect(() =>
        CoreResultDTOSchema.parse({
          ...baseDto,
          evidence: [
            {
              metric: 'Delta',
              observedValue: 0.28,
              thresholdValue: '0.20-0.35',
              interpretation: 'Valor inválido',
              outcome: 'MAYBE',
            },
          ],
        })
      ).toThrow();
    });
  });

  describe('Requirement [COR-02]: Registro central declarativo de cores', () => {
    let testRegistry: CoreRegistry;

    const mockPlugin: CorePlugin = {
      id: 'INDICADORES',
      name: 'Indicadores Técnicos Cuantitativos',
      version: '1.0.0',
      defaultWeight: 1.5,
      evaluate: (ctx) => ({
        coreId: 'INDICADORES',
        version: '1.0.0',
        symbol: ctx.symbol,
        strategy: ctx.strategy,
        timeframe: ctx.timeframe || '1D',
        evaluatedAt: new Date().toISOString(),
        asOf: new Date().toISOString(),
        source: 'MockIndicator',
        freshnessSeconds: 10,
        status: 'PASS',
        signal: 'BUY',
        score: 0.82,
        confidence: 0.9,
        explanation: 'RSI y MACD en confluencia alcista',
        limitations: [],
        evidence: [],
      }),
    };

    beforeEach(() => {
      testRegistry = new CoreRegistry();
      coreRegistry.clear();
    });

    it('Scenario COR-02-A: retorna la colección de evaluadores registrados cumpliendo la interfaz CorePlugin', () => {
      testRegistry.register(mockPlugin);

      expect(testRegistry.has('INDICADORES')).toBe(true);
      expect(testRegistry.get('INDICADORES')).toBe(mockPlugin);

      const all = testRegistry.getAll();
      expect(all).toHaveLength(1);
      expect(all[0]?.id).toBe('INDICADORES');
      expect(all[0]?.name).toBe('Indicadores Técnicos Cuantitativos');

      // Iterabilidad
      const iterated = [...testRegistry];
      expect(iterated).toHaveLength(1);
      expect(iterated[0]?.id).toBe('INDICADORES');
    });

    it('permite registrar en el singleton global coreRegistry y desregistrar limpiamente', () => {
      coreRegistry.register(mockPlugin);
      expect(coreRegistry.has('INDICADORES')).toBe(true);

      const removed = coreRegistry.unregister('INDICADORES');
      expect(removed).toBe(true);
      expect(coreRegistry.has('INDICADORES')).toBe(false);
      expect(coreRegistry.getAll()).toHaveLength(0);
    });

    it('lanza error al intentar registrar un plugin sin id', () => {
      expect(() => testRegistry.register({} as any)).toThrow('CorePlugin must have a valid id');
    });
  });

  describe('Requirement [COR-03]: Motor de confluencia dinámica ponderada', () => {
    const createResult = (
      coreId: any,
      score: number,
      status: 'PASS' | 'FAIL' | 'UNAVAILABLE' | 'DEGRADED' = 'PASS'
    ): CoreResultDTO => ({
      coreId,
      version: '2.0.0',
      symbol: 'MSFT',
      strategy: 'CASH_SECURED_PUT',
      timeframe: '1D',
      evaluatedAt: '2026-11-06T22:00:00Z',
      asOf: '2026-11-06T22:00:00Z',
      source: 'TestEngine',
      freshnessSeconds: 15,
      status,
      signal: 'BUY',
      score,
      confidence: 0.95,
      explanation: 'Evaluación de prueba',
      limitations: [],
      evidence: [],
    });

    it('Scenario COR-03-A: calcula confluencia exacta de 80.0% con 3 cores activos de peso 1.0 (scores 0.8, 0.9, 0.7)', () => {
      const results: CoreResultDTO[] = [
        createResult('ESTRATEGIA_PROPIA', 0.8),
        createResult('TECNICO', 0.9),
        createResult('INDICADORES', 0.7),
      ];

      const activeIds = ['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES'] as const;
      const confluence = calculateConfluenceScore(results, activeIds, {
        ESTRATEGIA_PROPIA: 1.0,
        TECNICO: 1.0,
        INDICADORES: 1.0,
      });

      expect(confluence.confluencePct).toBe(80.0);
      expect(confluence.score).toBeCloseTo(0.8, 5);
      expect(confluence.activeCount).toBe(3);
      expect(confluence.passCount).toBe(3);
    });

    it('ignora cores inactivos presentes en results y no diluye el puntaje', () => {
      const results: CoreResultDTO[] = [
        createResult('ESTRATEGIA_PROPIA', 0.8, 'PASS'),
        createResult('TECNICO', 0.9, 'PASS'),
        createResult('INDICADORES', 0.7, 'PASS'),
        // Inactivos con puntajes extremos
        createResult('NOTICIAS', 0.0, 'FAIL'),
        createResult('MONTE_CARLO', 1.0, 'PASS'),
      ];

      // Solo 3 activos
      const activeIds = new Set(['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES']);
      const confluence = calculateConfluenceScore(results, activeIds);

      expect(confluence.activeCount).toBe(3);
      expect(confluence.passCount).toBe(3);
      expect(confluence.confluencePct).toBe(80.0);
      expect(confluence.evaluatedCoreIds).toEqual(['ESTRATEGIA_PROPIA', 'TECNICO', 'INDICADORES']);
    });

    it('soporta pesos diferenciados personalizados', () => {
      const results: CoreResultDTO[] = [
        createResult('ESTRATEGIA_PROPIA', 1.0), // peso 2.0 -> weighted = 2.0
        createResult('TECNICO', 0.5),          // peso 1.0 -> weighted = 0.5
      ];

      // totalWeight = 3.0, totalWeighted = 2.5 -> score = 2.5 / 3 = 0.8333... -> 83.33%
      const confluence = calculateConfluenceScore(
        results,
        ['ESTRATEGIA_PROPIA', 'TECNICO'],
        {
          ESTRATEGIA_PROPIA: 2.0,
          TECNICO: 1.0,
        }
      );

      expect(confluence.activeCount).toBe(2);
      expect(confluence.confluencePct).toBe(83.33);
      expect(confluence.score).toBeCloseTo(0.8333, 4);
      expect(confluence.breakdown['ESTRATEGIA_PROPIA']?.weightedScore).toBe(2.0);
    });

    it('maneja conjuntos vacíos de resultados o cores activos retornando 0%', () => {
      const emptyResults = calculateConfluenceScore([], ['ESTRATEGIA_PROPIA']);
      expect(emptyResults.confluencePct).toBe(0);
      expect(emptyResults.activeCount).toBe(0);
      expect(emptyResults.passCount).toBe(0);

      const results = [createResult('ESTRATEGIA_PROPIA', 0.9)];
      const emptyActive = calculateConfluenceScore(results, []);
      expect(emptyActive.confluencePct).toBe(0);
      expect(emptyActive.activeCount).toBe(0);
    });

    it('registra correctamente passCount diferenciando PASS de FAIL/DEGRADED', () => {
      const results: CoreResultDTO[] = [
        createResult('ESTRATEGIA_PROPIA', 0.8, 'PASS'),
        createResult('TECNICO', 0.4, 'FAIL'),
        createResult('INDICADORES', 0.5, 'DEGRADED'),
      ];

      const confluence = calculateConfluenceScore(results, [
        'ESTRATEGIA_PROPIA',
        'TECNICO',
        'INDICADORES',
      ]);

      expect(confluence.activeCount).toBe(3);
      expect(confluence.passCount).toBe(1);
    });
  });
});
