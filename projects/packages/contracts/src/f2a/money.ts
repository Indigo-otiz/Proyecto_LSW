import { z } from 'zod';
import { CurrencySchema } from '../common/currency.js';
import { NonNegativeSafeIntegerSchema, SafeIntegerSchema } from '../common/numbers.js';

export const MoneyCentsSchema = NonNegativeSafeIntegerSchema;
export type MoneyCents = z.infer<typeof MoneyCentsSchema>;

export const SignedMoneyCentsSchema = SafeIntegerSchema;
export type SignedMoneyCents = z.infer<typeof SignedMoneyCentsSchema>;

export const ExactMoneySchema = z.strictObject({
  cents: MoneyCentsSchema,
  currency: CurrencySchema,
});
export type ExactMoney = z.infer<typeof ExactMoneySchema>;

export const SignedExactMoneySchema = z.strictObject({
  cents: SignedMoneyCentsSchema,
  currency: CurrencySchema,
});
export type SignedExactMoney = z.infer<typeof SignedExactMoneySchema>;

export const DecimalStringSchema = z.string().trim().regex(
  /^\d+(\.\d{1,4})?$/,
  'Debe ser una representación decimal válida no negativa con hasta 4 decimales'
);
export type DecimalString = z.infer<typeof DecimalStringSchema>;

/**
 * Convierte una cadena decimal (ej: "150.25") a centavos enteros (ej: 15025).
 * Maneja redondeo bancario exacto al centavo más cercano.
 */
export function decimalStringToCents(val: string): number {
  const parsed = DecimalStringSchema.parse(val);
  const parts = parsed.split('.');
  const integerPart = BigInt(parts[0] ?? '0');
  let fractionPart = parts[1] ?? '';
  
  // Normalizar a 4 dígitos para cálculo de redondeo
  while (fractionPart.length < 4) fractionPart += '0';
  const frac4 = parseInt(fractionPart.slice(0, 4), 10);
  
  // centavos = frac4 / 100 con redondeo
  const centsFrac = Math.round(frac4 / 100);
  const totalCents = Number(integerPart * 100n + BigInt(centsFrac));
  
  if (!Number.isSafeInteger(totalCents) || totalCents < 0) {
    throw new RangeError('El importe en centavos excede el rango de enteros seguros');
  }
  return totalCents;
}

/**
 * Convierte centavos enteros a cadena decimal con 2 decimales fijos (ej: 15025 -> "150.25").
 */
export function centsToDecimalString(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new RangeError('Los centavos deben ser un entero seguro no negativo');
  }
  const dollars = Math.floor(cents / 100);
  const remainder = cents % 100;
  return `${dollars}.${remainder.toString().padStart(2, '0')}`;
}
