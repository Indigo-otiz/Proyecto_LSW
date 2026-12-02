import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { InMemoryF2ARepository } from '../../projects/rest-api/options_api/src/repositories/f2a/inMemoryF2aRepository.js';
import { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import { createMarketRouter } from '../../projects/rest-api/options_api/src/routes/f2a/marketRouter.js';
import {
  upcomingExpirations, defaultExpiration, thirdFriday, daysToExpiration, compactExpiration, isIsoDate,
} from '../../projects/rest-api/options_api/src/services/f2a/expirations.js';
import { expirationOptions } from '../../projects/frontend/options-ui/src/screens/chainExpirations.js';

/** Frente C: la cadena de opciones ya no usa un vencimiento fijo (antes `2026-11-20`). L0: sin red ni credenciales. */
describe('calendario de vencimientos', () => {
  it('tercer viernes de noviembre 2026, diciembre 2026 y enero 2027', () => {
    expect(thirdFriday(2026, 10).toISOString().slice(0, 10)).toBe('2026-11-20');
    expect(thirdFriday(2026, 11).toISOString().slice(0, 10)).toBe('2026-12-18');
    expect(thirdFriday(2027, 0).toISOString().slice(0, 10)).toBe('2027-01-15');
  });
  it('el vencimiento por defecto depende de la fecha (no es fijo)', () => {
    expect(defaultExpiration(new Date('2026-11-10T12:00:00Z'))).toBe('2026-11-20');
    expect(defaultExpiration(new Date('2026-11-16T12:00:00Z'))).toBe('2026-12-18'); // faltan < 7 días
    expect(defaultExpiration(new Date('2027-03-01T12:00:00Z'))).toBe('2027-03-19');
  });
  it('próximos vencimientos: viernes semanales + mensuales, ordenados, futuros y sin duplicados', () => {
    const now = new Date('2026-11-10T12:00:00Z');
    const list = upcomingExpirations(now);
    expect(list.slice(0, 4)).toEqual(['2026-11-13', '2026-11-20', '2026-11-27', '2026-12-04']);
    expect(list).toContain('2026-12-18');
    expect(list).toContain('2027-01-15');
    expect(new Set(list).size).toBe(list.length);
    expect([...list].sort()).toEqual(list);
    expect(list.every((d) => Date.parse(`${d}T00:00:00Z`) > Date.parse('2026-11-10T00:00:00Z'))).toBe(true);
  });
  it('DTE real y formato OCC compacto', () => {
    expect(daysToExpiration('2026-11-20', new Date('2026-11-10T12:00:00Z'))).toBe(10);
    expect(compactExpiration('2026-12-18')).toBe('261218');
    expect(isIsoDate('2026-12-18')).toBe(true);
    for (const bad of ['2026-13-01', '2026-02-30', 'mañana', '20261218']) expect(isIsoDate(bad)).toBe(false);
  });
  it('frontend: opciones con DTE calculado, sin pasadas ni duplicadas', () => {
    const opts = expirationOptions(['2026-12-18', '2026-11-20', '2026-11-20', '2026-11-01', 'x'], new Date('2026-11-10T12:00:00Z'));
    expect(opts).toEqual([{ date: '2026-11-20', dte: 10 }, { date: '2026-12-18', dte: 38 }]);
  });
});

describe('cadena de opciones sin vencimiento fijo', () => {
  const service = new CspMarketService(new InMemoryF2ARepository());
  it('el modelo de referencia usa el vencimiento solicitado en filas y símbolos OCC', async () => {
    const out = await service.getOptionChain('AAPL', 22400, false, 'ALPACA', 'POSTGRES_SUPABASE', undefined, '2027-02-19');
    expect(out.strikes.length).toBeGreaterThan(0);
    for (const r of out.strikes) {
      expect(r.call.expirationDate).toBe('2027-02-19');
      expect(r.put.symbol).toContain('270219P');
    }
    expect(out.source).toBe('BENCHMARK_MODEL');
  });
  it('sin vencimiento solicitado usa el calculado, y lista vencimientos', async () => {
    const out = await service.getOptionChain('AAPL', 22400, false);
    expect(out.strikes[0]?.call.expirationDate).toBe(defaultExpiration());
    expect(out.expirations?.length).toBeGreaterThan(0);
  });
  it('el endpoint valida el formato y devuelve la lista de vencimientos', async () => {
    const app = express();
    app.use('/market', createMarketRouter(new CspMarketController(service, 'test')));
    expect((await request(app).get('/market/chain/AAPL?live=false&expiration=mañana')).status).toBe(400);
    const ok = await request(app).get('/market/chain/AAPL?live=false&provider=ALPACA&expiration=2027-02-19');
    expect(ok.status).toBe(200);
    expect(ok.body.expirations).toBeInstanceOf(Array);
    expect(ok.body.data[0].call.expirationDate).toBe('2027-02-19');
  });
  it('ningún archivo de la cadena conserva la fecha fija 2026-11-20 como valor', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (p: string) => readFileSync(new URL(`../../projects/${p}`, import.meta.url), 'utf8').replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
    for (const f of ['rest-api/options_api/src/services/f2a/cspMarketService.ts', 'frontend/options-ui/src/screens/ChainView.tsx', 'frontend/options-ui/src/screens/AnalysisView.tsx'])
      expect(read(f)).not.toMatch(/2026-11-20|261120/);
  });
});
