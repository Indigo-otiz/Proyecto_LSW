import { z } from 'zod';

export const AnalyticalCoreIdSchema = z.enum([
  'ESTRATEGIA_PROPIA',
  'TECNICO',
  'INDICADORES',
  'FUNDAMENTAL',
  'INSTITUCIONAL',
  'NOTICIAS',
  'MONTE_CARLO',
]);
export type AnalyticalCoreId = z.infer<typeof AnalyticalCoreIdSchema>;

export const CoreIdSchema = z.enum([
  ...AnalyticalCoreIdSchema.options,
  'IA',
]);
export type CoreId = z.infer<typeof CoreIdSchema>;

export const CoreStrategySchema = z.enum(['COVERED_CALL', 'CASH_SECURED_PUT']);
export type CoreStrategy = z.infer<typeof CoreStrategySchema>;

export const CoreSignalSchema = z.enum(['BUY', 'SELL', 'HOLD', 'NONE']);
export type CoreSignal = z.infer<typeof CoreSignalSchema>;

export const CoreStatusSchema = z.enum(['PASS', 'FAIL', 'UNAVAILABLE', 'DEGRADED']);
export type CoreStatus = z.infer<typeof CoreStatusSchema>;

export const CoreEvidenceOutcomeSchema = z.enum([
  'PASS',
  'FAIL',
  'UNAVAILABLE',
  'NOT_APPLICABLE',
]);
export type CoreEvidenceOutcome = z.infer<typeof CoreEvidenceOutcomeSchema>;

export const CoreEvidenceSchema = z.strictObject({
  metric: z.string().min(1),
  observedValue: z.union([z.number(), z.string()]),
  thresholdValue: z.union([z.number(), z.string()]),
  interpretation: z.string(),
  outcome: CoreEvidenceOutcomeSchema.optional(),
});
export type CoreEvidence = z.infer<typeof CoreEvidenceSchema>;

export const CoreResultDTOSchema = z.strictObject({
  coreId: CoreIdSchema,
  version: z.string().min(1),
  symbol: z.string().trim().min(1).toUpperCase(),
  strategy: CoreStrategySchema,
  timeframe: z.string().min(1),
  evaluatedAt: z.string().datetime({ offset: true }),
  asOf: z.string().datetime({ offset: true }),
  source: z.string().min(1),
  freshnessSeconds: z.number().nonnegative(),
  status: CoreStatusSchema,
  signal: CoreSignalSchema,
  score: z.number().min(0.0).max(1.0),
  confidence: z.number().min(0.0).max(1.0),
  explanation: z.string(),
  limitations: z.array(z.string()),
  evidence: z.array(CoreEvidenceSchema),
});
export type CoreResultDTO = z.infer<typeof CoreResultDTOSchema>;

export const CoreEvaluationContextSchema = z.object({
  symbol: z.string().trim().min(1).toUpperCase(),
  strategy: CoreStrategySchema,
  timeframe: z.string().min(1).default('1D'),
  asOf: z.string().datetime({ offset: true }).optional(),
}).passthrough();
export type CoreEvaluationContext = z.infer<typeof CoreEvaluationContextSchema>;

export const IaCoreEvaluationRequestSchema = z.strictObject({
  symbol: z.string().trim().min(1).toUpperCase(),
  strategy: CoreStrategySchema,
  timeframe: z.string().min(1).default('1Day'),
  asOf: z.string().datetime({ offset: true }),
  evaluatedAt: z.string().datetime({ offset: true }),
  activeCoreIds: z.array(AnalyticalCoreIdSchema),
  coreWeights: z.record(z.string(), z.number().min(0).max(10)).optional(),
  coreResults: z.array(CoreResultDTOSchema),
});
export type IaCoreEvaluationRequest = z.infer<typeof IaCoreEvaluationRequestSchema>;

export const IaConversationMessageSchema = z.strictObject({
  role: z.enum(['user', 'model']),
  content: z.string().trim().min(1).max(2000),
});
export type IaConversationMessage = z.infer<typeof IaConversationMessageSchema>;

export const IaConversationRequestSchema = z.strictObject({
  symbol: z.string().trim().min(1).toUpperCase(),
  strategy: CoreStrategySchema,
  timeframe: z.string().min(1).default('1Day'),
  asOf: z.string().datetime({ offset: true }),
  evaluatedAt: z.string().datetime({ offset: true }).optional(),
  underlyingPrice: z.number().positive().optional(),
  contract: z.strictObject({
    strike: z.number().positive(),
    expiration: z.string(),
    type: z.enum(['CALL', 'PUT']),
  }).optional(),
  activeCoreIds: z.array(AnalyticalCoreIdSchema),
  coreWeights: z.record(z.string(), z.number().min(0).max(10)).optional(),
  coreResults: z.array(CoreResultDTOSchema),
  iaResult: CoreResultDTOSchema.optional(),
  confluenceScore: z.number().min(0.0).max(1.0).optional(),
  history: z.array(IaConversationMessageSchema).max(20).default([]),
  question: z.string().trim().min(1).max(1000),
});
export type IaConversationRequest = z.infer<typeof IaConversationRequestSchema>;

export const IaConversationResponseSchema = z.strictObject({
  answer: z.string().max(2500),
  suggestedQuestions: z.array(z.string()).default([]),
  tokensUsed: z.number().optional(),
  disclaimer: z.string(),
  status: z.enum(['SUCCESS', 'DEGRADED', 'ERROR']).default('SUCCESS'),
  errorCode: z.string().optional(),
});
export type IaConversationResponse = z.infer<typeof IaConversationResponseSchema>;
