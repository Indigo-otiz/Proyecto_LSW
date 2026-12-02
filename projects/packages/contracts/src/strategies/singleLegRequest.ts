import { z } from 'zod';
import { PnlRequestSchema } from './pnlRequest.js';
import { ReadyCompositionSchema } from './readiness.js';
import { FundingContextSchema } from './positions.js';

export const SingleLegRequestSchema = PnlRequestSchema.safeExtend({
  composition: ReadyCompositionSchema.safeExtend({
    kind: z.enum(['LONG_CALL', 'SHORT_CALL', 'LONG_PUT', 'SHORT_PUT']),
  }),
  fundingContext: FundingContextSchema.optional(),
}).superRefine((input, ctx) => {
  const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });

  if (input.composition.legs.length !== 1) {
    issue(['composition', 'legs'], 'Single Leg requiere exactamente una leg');
    return;
  }

  const leg = input.composition.legs[0];
  if (leg) {
    const [side, type] = input.composition.kind.split('_');
    if (leg.side !== side) {
      issue(['composition', 'legs', 0, 'side'], 'Lado incompatible con patrón');
    }
    if (leg.contract.optionType !== type) {
      issue(['composition', 'legs', 0, 'contract', 'optionType'], 'Tipo incompatible con patrón');
    }
    if (Date.parse(input.valuationAt) > Date.parse(leg.contract.expirationAt)) {
      issue(['valuationAt'], 'Valuation cannot follow expiration');
    }
  }

  if (
    input.composition.underlyingPosition.availability !== 'UNAVAILABLE' ||
    input.composition.underlyingPosition.reason.code !== 'NOT_APPLICABLE'
  ) {
    issue(['composition', 'underlyingPosition'], 'Subyacente no aplica a composición Single Leg');
  }

  if (input.fees.currency !== input.composition.currency) {
    issue(['fees', 'currency'], 'Moneda incompatible');
  }

  const ids = new Set<string>();
  input.scenarios.forEach((scenario, index) => {
    if (ids.has(scenario.scenarioId)) {
      issue(['scenarios', index, 'scenarioId'], 'scenarioId duplicado');
    }
    ids.add(scenario.scenarioId);

    if (leg && scenario.expirationAt !== leg.contract.expirationAt) {
      issue(['scenarios', index, 'expirationAt'], 'Vencimiento incompatible con la opción');
    }

    if (scenario.valuationMode === 'EXPIRY_PAYOFF') {
      if (scenario.assumptions.availability !== 'UNAVAILABLE' || scenario.assumptions.reason.code !== 'NOT_APPLICABLE') {
        issue(['scenarios', index, 'assumptions'], 'Terminal scenarios require NOT_APPLICABLE assumptions');
      }
    } else if (scenario.valuationMode === 'MARK_TO_MARKET') {
      if (scenario.assumptions.availability !== 'AVAILABLE') {
        issue(['scenarios', index, 'assumptions'], 'Supuestos explícitos requeridos para MARK_TO_MARKET');
      }
      if (scenario.underlyingPrice <= 0) {
        issue(['scenarios', index, 'underlyingPrice'], 'Spot debe ser positivo para MARK_TO_MARKET');
      }
      if (Date.parse(scenario.scenarioAt) < Date.parse(input.valuationAt) || Date.parse(scenario.scenarioAt) > Date.parse(scenario.expirationAt)) {
        issue(['scenarios', index, 'scenarioAt'], 'Escenario fuera del horizonte');
      }
    }
  });
});

export type SingleLegRequest = z.infer<typeof SingleLegRequestSchema>;
