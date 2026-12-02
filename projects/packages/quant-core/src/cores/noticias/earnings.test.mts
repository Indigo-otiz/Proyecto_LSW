import { describe, expect, it } from 'vitest';
import { assessEarnings } from './earnings.js';
import type { EarningsSnapshot } from './input.js';
import { AS_OF, EVALUATED_AT, OBSERVED_AT } from './fixtures.mjs';

const EXPIRATION = '2026-12-18';

function snapshot(partial: Partial<EarningsSnapshot>): EarningsSnapshot {
  return { status: 'SCHEDULED', dates: [], source: 'FINNHUB', coverageEnd: '2027-03-31', observedAt: OBSERVED_AT, ...partial };
}

function assess(partial: Partial<EarningsSnapshot>, limit = 3600) {
  return assessEarnings(snapshot(partial), AS_OF, EXPIRATION, EVALUATED_AT, limit);
}

describe('NWS-06 detección de earnings', () => {
  it('ventana inclusiva desde la fecha UTC del corte', () => {
    const result = assess({ dates: [{ date: '2026-11-02', timing: 'BMO' }] });
    expect(result.windowStart).toBe('2026-11-02');
    expect(result.classification).toBe('IN_WINDOW');
    expect(result.daysToNext).toBe(0);
  });
  it('NWS-06-A reporte AMC el día del vencimiento está en ventana', () => {
    const result = assess({ dates: [{ date: EXPIRATION, timing: 'AMC' }] });
    expect(result.classification).toBe('IN_WINDOW');
    expect(result.inWindow.map(d => d.date)).toEqual([EXPIRATION]);
  });
  it('NWS-06-B reporte el día siguiente al vencimiento no está en ventana', () => {
    const result = assess({ dates: [{ date: '2026-12-19', timing: 'BMO' }] });
    expect(result.classification).toBe('CLEAR');
    expect(result.next?.date).toBe('2026-12-19');
    expect(result.daysToNext).toBe(47);
    expect(result.warnSoon).toBe(false);
  });
  it('ignora fechas pasadas y ordena las futuras', () => {
    const result = assess({ dates: [{ date: '2027-02-01', timing: 'AMC' }, { date: '2026-10-30', timing: 'AMC' }, { date: '2027-01-20', timing: 'BMO' }] });
    expect(result.classification).toBe('CLEAR');
    expect(result.next?.date).toBe('2027-01-20');
  });
  it('advierte con reporte a menos de 15 días aunque esté fuera de ventana', () => {
    const near = assessEarnings(snapshot({ dates: [{ date: '2026-11-16', timing: 'BMO' }] }), AS_OF, '2026-11-13', EVALUATED_AT, 3600);
    expect(near.classification).toBe('CLEAR');
    expect(near.daysToNext).toBe(14);
    expect(near.warnSoon).toBe(true);
    const far = assessEarnings(snapshot({ dates: [{ date: '2026-11-17', timing: 'BMO' }] }), AS_OF, '2026-11-13', EVALUATED_AT, 3600);
    expect(far.warnSoon).toBe(false);
  });
  it('NONE_SCHEDULED certifica ausencia', () => {
    const result = assess({ status: 'NONE_SCHEDULED' });
    expect(result.classification).toBe('CLEAR');
    expect(result.next).toBeUndefined();
  });
  it('NWS-06-C UNKNOWN y snapshot vencido no certifican ausencia', () => {
    expect(assess({ status: 'UNKNOWN' }).classification).toBe('UNCERTIFIABLE');
    // Observado 4 min antes de evaluar: 240 s; límite 239 → vencido; 240 → vigente.
    expect(assess({ status: 'NONE_SCHEDULED' }, 239).classification).toBe('UNCERTIFIABLE');
    expect(assess({ status: 'NONE_SCHEDULED' }, 240).classification).toBe('CLEAR');
  });
});
