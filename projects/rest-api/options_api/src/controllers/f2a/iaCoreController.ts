import type { Request, Response } from 'express';
import { evaluateIaCore } from '../../services/f2a/iaCoreService.js';
import { askIaConversation } from '../../services/f2a/iaConversationService.js';
import { GeminiClient } from '../../services/ai/geminiClient.js';
import {
  IaCoreEvaluationRequestSchema,
  IaConversationRequestSchema,
  type AnalyticalCoreId,
  type CoreResultDTO,
} from '@sixseven/contracts';

function normTimeframe(tf?: string): string | undefined {
  if (!tf) return tf;
  const upper = tf.toUpperCase();
  if (upper === '1D' || upper === '1DAY' || upper === 'DAY' || upper === 'D') return '1Day';
  if (upper === '1H' || upper === '1HOUR' || upper === 'HOUR' || upper === 'H') return '1Hour';
  return tf;
}

/**
 * Valida coherencia de identidad (símbolo, estrategia, corte asOf, timeframe, no recursión, unicidad).
 * Utilizado por evaluate y ask para garantizar que Gemini no reciba contextos contradictorios (C-10).
 */
export function validateCoreCoherence(
  target: {
    symbol: string;
    strategy: string;
    asOf: string;
    timeframe?: string | undefined;
    evaluatedAt?: string | undefined;
    activeCoreIds?: readonly string[] | undefined;
    coreWeights?: Record<string, number> | undefined;
  },
  coreResults: readonly CoreResultDTO[],
  iaResult?: CoreResultDTO,
): string | null {
  if (target.evaluatedAt && target.asOf && Date.parse(target.evaluatedAt) < Date.parse(target.asOf)) {
    return `Incoherencia temporal: evaluatedAt (${target.evaluatedAt}) no puede ser anterior a asOf (${target.asOf}).`;
  }

  const seenCores = new Set<string>();
  for (const r of coreResults) {
    if (r.coreId === 'IA') {
      return 'Inclusión circular no permitida: coreResults no puede contener el propio core "IA".';
    }

    if (seenCores.has(r.coreId)) {
      return `Core duplicado en coreResults: "${r.coreId}". Cada core analítico solo debe reportarse una vez.`;
    }
    seenCores.add(r.coreId);

    if (r.symbol.toUpperCase() !== target.symbol.toUpperCase()) {
      return `Discordancia de símbolo: coreResult para ${r.coreId} tiene símbolo "${r.symbol}", esperado "${target.symbol}".`;
    }

    if (r.strategy !== target.strategy) {
      return `Discordancia de estrategia: coreResult para ${r.coreId} tiene estrategia "${r.strategy}", esperado "${target.strategy}".`;
    }

    if (r.asOf !== target.asOf) {
      return `Discordancia de corte temporal asOf: coreResult para ${r.coreId} tiene asOf "${r.asOf}", esperado "${target.asOf}".`;
    }

    if (target.timeframe && normTimeframe(r.timeframe) !== normTimeframe(target.timeframe)) {
      return `Discordancia de temporalidad timeframe: coreResult para ${r.coreId} tiene timeframe "${r.timeframe}", esperado "${target.timeframe}".`;
    }
  }

  if (iaResult) {
    if (iaResult.coreId !== 'IA') {
      return `iaResult inválido: coreId es "${iaResult.coreId}", se esperaba "IA".`;
    }
    if (iaResult.symbol.toUpperCase() !== target.symbol.toUpperCase()) {
      return `Discordancia de símbolo en iaResult: "${iaResult.symbol}", esperado "${target.symbol}".`;
    }
    if (iaResult.strategy !== target.strategy) {
      return `Discordancia de estrategia en iaResult: "${iaResult.strategy}", esperado "${target.strategy}".`;
    }
    if (iaResult.asOf !== target.asOf) {
      return `Discordancia de asOf en iaResult: "${iaResult.asOf}", esperado "${target.asOf}".`;
    }
    if (target.timeframe && normTimeframe(iaResult.timeframe) !== normTimeframe(target.timeframe)) {
      return `Discordancia de timeframe en iaResult: "${iaResult.timeframe}", esperado "${target.timeframe}".`;
    }

    // Validar vigencia de configuración en iaResult (AI_APPLIED_CONFIG) de forma fail-closed
    const configEv = iaResult.evidence?.find((e) => e.metric === 'AI_APPLIED_CONFIG');
    if (!configEv || typeof configEv.observedValue !== 'string') {
      return 'Incoherencia de vigencia en iaResult: se requiere la evidencia AI_APPLIED_CONFIG en formato JSON para comprobar la vigencia de la síntesis.';
    }

    let parsed: { activeCoreIds?: unknown; coreWeights?: unknown };
    try {
      parsed = JSON.parse(configEv.observedValue);
      if (!parsed || typeof parsed !== 'object') {
        return 'Incoherencia en iaResult: la evidencia AI_APPLIED_CONFIG debe ser un objeto JSON válido.';
      }
    } catch {
      return 'Incoherencia en iaResult: la evidencia AI_APPLIED_CONFIG no tiene un formato JSON válido.';
    }

    if (!Array.isArray(parsed.activeCoreIds)) {
      return 'Incoherencia en iaResult: la evidencia AI_APPLIED_CONFIG debe contener un arreglo activeCoreIds.';
    }

    const appliedActive = (parsed.activeCoreIds as string[]).slice().sort().join(',');
    const expectedActive = (target.activeCoreIds ?? []).slice().sort().join(',');
    if (appliedActive !== expectedActive) {
      return `Incoherencia de configuración en iaResult: los activeCoreIds aplicados (${appliedActive || 'ninguno'}) no coinciden con la selección vigente (${expectedActive || 'ninguno'}).`;
    }

    const appliedWeights = (parsed.coreWeights && typeof parsed.coreWeights === 'object')
      ? (parsed.coreWeights as Record<string, unknown>)
      : {};

    const activeList = target.activeCoreIds ?? [];
    for (const coreId of activeList) {
      const expWeight = target.coreWeights && target.coreWeights[coreId] !== undefined
        ? target.coreWeights[coreId]
        : 1.0;
      const rawAppWeight = appliedWeights[coreId];
      const appWeight = typeof rawAppWeight === 'number'
        ? rawAppWeight
        : (typeof rawAppWeight === 'string' && !isNaN(Number(rawAppWeight)) ? Number(rawAppWeight) : 1.0);
      if (Math.abs(expWeight - appWeight) > 0.001) {
        return `Incoherencia de configuración en iaResult: el peso para "${coreId}" (${appWeight}) no coincide con el peso vigente (${expWeight}).`;
      }
    }
  }

  return null;
}

export class IaCoreController {
  constructor(private readonly geminiClient?: GeminiClient) {}

  public evaluate = async (req: Request, res: Response): Promise<void> => {
    try {
      // 1. Validación estricta del esquema de entrada con Zod (W-02)
      const parseResult = IaCoreEvaluationRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        res.status(400).json({
          status: 'error',
          error: {
            message: 'Estructura inválida para la evaluación del Core de IA (IaCoreEvaluationRequestSchema).',
            issues: parseResult.error.issues,
          },
        });
        return;
      }

      const evalRequest = parseResult.data;

      // 2. Validación de coherencia de identidad (símbolo, estrategia, asOf, timeframe, recursividad y duplicados)
      const coherenceError = validateCoreCoherence(
        evalRequest,
        evalRequest.coreResults,
      );
      if (coherenceError) {
        res.status(400).json({
          status: 'error',
          error: { message: coherenceError },
        });
        return;
      }

      // 3. Ejecutar servicio de evaluación de IA pasando activeCoreIds y coreWeights
      const result = await evaluateIaCore({
        symbol: evalRequest.symbol,
        strategy: evalRequest.strategy,
        timeframe: evalRequest.timeframe,
        asOf: evalRequest.asOf,
        evaluatedAt: evalRequest.evaluatedAt,
        activeCoreIds: evalRequest.activeCoreIds as readonly AnalyticalCoreId[],
        coreWeights: evalRequest.coreWeights,
        coreResults: evalRequest.coreResults,
        geminiClient: this.geminiClient,
      });

      res.status(200).json({ status: 'success', data: result });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      res.status(500).json({ status: 'error', error: { message } });
    }
  };

  public ask = async (req: Request, res: Response): Promise<void> => {
    try {
      // 1. Validación del esquema de conversación
      const parseResult = IaConversationRequestSchema.safeParse(req.body);
      if (!parseResult.success) {
        res.status(400).json({
          status: 'error',
          error: {
            message: 'Estructura inválida para la consulta conversacional de IA (IaConversationRequestSchema).',
            issues: parseResult.error.issues,
          },
        });
        return;
      }

      const convRequest = parseResult.data;

      // 2. Validación de coherencia de identidad (C-10) y vigencia de iaResult
      const coherenceError = validateCoreCoherence(
        {
          symbol: convRequest.symbol,
          strategy: convRequest.strategy,
          asOf: convRequest.asOf,
          timeframe: convRequest.timeframe,
          activeCoreIds: convRequest.activeCoreIds,
          coreWeights: convRequest.coreWeights,
        },
        convRequest.coreResults,
        convRequest.iaResult,
      );
      if (coherenceError) {
        res.status(400).json({
          status: 'error',
          error: { message: coherenceError },
        });
        return;
      }

      // 3. Ejecutar servicio de conversación con Gemini
      const response = await askIaConversation({
        request: convRequest,
        ...(this.geminiClient ? { geminiClient: this.geminiClient } : {}),
      });

      res.status(200).json({ status: 'success', data: response });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      res.status(500).json({ status: 'error', error: { message } });
    }
  };
}

export const iaCoreController = new IaCoreController();
