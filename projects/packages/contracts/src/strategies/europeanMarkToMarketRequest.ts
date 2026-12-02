import { z } from 'zod';
import { PnlRequestSchema } from './pnlRequest.js';

export const EuropeanMarkToMarketRequestSchema = PnlRequestSchema.superRefine((request, ctx) => {
  const ids = new Set<string>();
  request.scenarios.forEach((scenario, index) => {
    const issue = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: ['scenarios', index, field], message });
    if (scenario.valuationMode !== 'MARK_TO_MARKET') issue('valuationMode', 'Se requiere MARK_TO_MARKET');
    if (scenario.assumptions.availability !== 'AVAILABLE') issue('assumptions', 'Supuestos explícitos requeridos');
    if (scenario.underlyingPrice <= 0) issue('underlyingPrice', 'Spot debe ser positivo');
    if (ids.has(scenario.scenarioId)) issue('scenarioId', 'scenarioId duplicado');
    ids.add(scenario.scenarioId);
    if (Date.parse(scenario.scenarioAt) < Date.parse(request.valuationAt) || Date.parse(scenario.scenarioAt) > Date.parse(scenario.expirationAt))
      issue('scenarioAt', 'Escenario fuera del horizonte');
    if (request.composition.legs.some(leg => leg.contract.expirationAt !== scenario.expirationAt)) issue('expirationAt', 'Vencimiento incompatible');
  });
  if (request.fees.currency !== request.composition.currency) ctx.addIssue({ code: 'custom', path: ['fees', 'currency'], message: 'Moneda incompatible' });
});
export type EuropeanMarkToMarketRequest = z.infer<typeof EuropeanMarkToMarketRequestSchema>;
