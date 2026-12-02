import { z } from 'zod';
import { FiniteNumberSchema, NonNegativeNumberSchema } from './numbers.js';
export const SUPPORTED_CURRENCIES = ['USD'] as const;
export const CurrencySchema = z.enum(SUPPORTED_CURRENCIES);
export const MoneySchema = z.strictObject({ amount: FiniteNumberSchema, currency: CurrencySchema });
export const NonNegativeMoneySchema = z.strictObject({ amount: NonNegativeNumberSchema, currency: CurrencySchema });
export type Currency = z.infer<typeof CurrencySchema>;
export type Money = z.infer<typeof MoneySchema>;
