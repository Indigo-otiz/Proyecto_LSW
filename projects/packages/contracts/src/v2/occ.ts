import { z } from 'zod';

export const OccOptionTypeSchema = z.enum(['CALL', 'PUT']);
export type OccOptionType = z.infer<typeof OccOptionTypeSchema>;

export interface FormatOccParams {
  underlyingSymbol: string;
  expirationDate: string; // 'YYYY-MM-DD' or 'YYMMDD'
  optionType: OccOptionType | 'C' | 'P';
  strikePrice: number;
}

export interface ParsedOccSymbol {
  underlyingSymbol: string;
  expirationDate: string; // 'YYYY-MM-DD'
  optionType: OccOptionType;
  strikePrice: number;
}

const OCC_REGEX = /^([A-Z]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/;

export function formatOccSymbol(params: FormatOccParams): string {
  const root = params.underlyingSymbol.trim().toUpperCase();
  if (!root || root.length > 6) {
    throw new Error(`Invalid underlying symbol for OCC: ${params.underlyingSymbol}`);
  }

  let yymmdd = '';
  if (params.expirationDate.includes('-')) {
    const parts = params.expirationDate.split('-');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new Error(`Invalid expiration date format (expected YYYY-MM-DD): ${params.expirationDate}`);
    }
    const yy = parts[0].slice(-2);
    const mm = parts[1].padStart(2, '0');
    const dd = parts[2].padStart(2, '0');
    yymmdd = `${yy}${mm}${dd}`;
  } else if (params.expirationDate.length === 6) {
    yymmdd = params.expirationDate;
  } else {
    throw new Error(`Invalid expiration date for OCC: ${params.expirationDate}`);
  }

  const typeChar =
    params.optionType === 'CALL' || params.optionType === 'C' ? 'C' : 'P';

  const strikeMillis = Math.round(params.strikePrice * 1000);
  if (strikeMillis <= 0 || strikeMillis > 99999999) {
    throw new Error(`Invalid strike price for OCC: ${params.strikePrice}`);
  }
  const strikePadded = String(strikeMillis).padStart(8, '0');

  return `${root}${yymmdd}${typeChar}${strikePadded}`;
}

export function parseOccSymbol(symbol: string): ParsedOccSymbol | null {
  const match = OCC_REGEX.exec(symbol.trim().toUpperCase());
  if (!match) return null;

  const root = match[1]!;
  const yy = match[2]!;
  const mm = match[3]!;
  const dd = match[4]!;
  const right = match[5]! as 'C' | 'P';
  const strikeDigits = match[6]!;

  const strikePrice = Number(strikeDigits) / 1000;
  const expirationDate = `20${yy}-${mm}-${dd}`;
  const optionType: OccOptionType = right === 'C' ? 'CALL' : 'PUT';

  return {
    underlyingSymbol: root,
    expirationDate,
    optionType,
    strikePrice,
  };
}
