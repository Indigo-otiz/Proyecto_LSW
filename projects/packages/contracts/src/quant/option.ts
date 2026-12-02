import { z } from 'zod';
import { UuidSchema,UtcInstantSchema,UnderlyingSymbolSchema,PositiveSafeIntegerSchema,PositiveNumberSchema,CurrencySchema } from '../common/index.js';
export const OptionTypeSchema=z.enum(['CALL','PUT']);
export const PositionSideSchema=z.enum(['LONG','SHORT']);
export const ExerciseStyleSchema=z.enum(['EUROPEAN','AMERICAN']);
export const OptionContractSchema=z.strictObject({contractId:UuidSchema,underlyingSymbol:UnderlyingSymbolSchema,optionType:OptionTypeSchema,exerciseStyle:ExerciseStyleSchema,strike:PositiveNumberSchema,expirationAt:UtcInstantSchema,multiplier:PositiveSafeIntegerSchema,currency:CurrencySchema});
export type OptionContract=z.infer<typeof OptionContractSchema>;
export type PositionSide=z.infer<typeof PositionSideSchema>;
