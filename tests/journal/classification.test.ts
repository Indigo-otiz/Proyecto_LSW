// OJP-08 / D9: toda cadena del esquema de estados tiene una clasificación; un estado nuevo hace fallar esta prueba.
import { describe, expect, it } from 'vitest';
import { OrderIntentStatusSchema } from '@sixseven/contracts';
import { NON_TERMINAL_STATUSES, TERMINAL_STATUSES, isTerminalStatus, isUnresolvedStatus } from '../../projects/rest-api/options_api/src/journal/index.js';

describe('clasificación de estados del journal', () => {
  it('cada estado del contrato está clasificado exactamente una vez', () => {
    const all = [...TERMINAL_STATUSES, ...NON_TERMINAL_STATUSES];
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual([...OrderIntentStatusSchema.options].sort());
  });
  it('los terminales son FILLED, REJECTED y CANCELLED; ACCEPTED no es terminal', () => {
    expect([...TERMINAL_STATUSES].sort()).toEqual(['CANCELLED', 'FILLED', 'REJECTED']);
    expect(isTerminalStatus('ACCEPTED')).toBe(false);
    expect(isUnresolvedStatus('ACCEPTED')).toBe(true);
  });
  it('un estado sin clasificar se trata como no terminal', () => {
    expect(isUnresolvedStatus('PARTIALLY_FILLED')).toBe(true);
    expect(isTerminalStatus('PARTIALLY_FILLED')).toBe(false);
  });
});
