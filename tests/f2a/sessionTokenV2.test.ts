import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { createHmac } from 'node:crypto';
import {
  issueAccessToken,
  issueAccessTokenV2,
  verifyAccessToken,
  verifyOperationalSession,
} from '../../projects/rest-api/options_api/src/security/accessToken.js';
import { BilateralAuthController } from '../../projects/rest-api/options_api/src/controllers/f2a/bilateralAuthController.js';
import { createAuthRouter } from '../../projects/rest-api/options_api/src/routes/f2a/authRouter.js';

// STV-01…STV-03 (v2-sesion-token-v2). Dobles: el servicio de login es simulado; ninguna base, broker ni red reales.
const KEY = 'synthetic-session-signing-key-001';
const NOW = Date.UTC(2026, 10, 18, 12, 0, 0);
const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64url');
const forge = (version: string, claims: object, key = KEY) => {
  const body = b64(JSON.stringify(claims));
  return `${version}.${body}.${b64(createHmac('sha256', key).update(`${version}.${body}`).digest())}`;
};
const exp = Math.floor(NOW / 1000) + 3600;
const goodClaims = { sub: 'a@x.com', ds: 'MONGODB', sid: 'A'.repeat(22), exp };

describe('STV-01: token v2 firmado con almacén e identificador de sesión', () => {
  it('emite v2 con sub, ds, sid y exp, y se verifica sin estado', () => {
    const t = issueAccessTokenV2('A@X.com', 'MONGODB', KEY, 3600, NOW);
    expect(t.startsWith('v2.')).toBe(true);
    expect(verifyAccessToken(t, KEY, NOW)).toMatchObject({ email: 'a@x.com', version: 'v2', datastore: 'MONGODB' });
    expect(verifyOperationalSession(t, KEY, NOW)).toMatchObject({ email: 'a@x.com', datastore: 'MONGODB' });
  });

  it('dos inicios del mismo correo en el mismo segundo y almacén: sid distintos y de al menos 128 bits', () => {
    const a = issueAccessTokenV2('a@x.com', 'POSTGRES_SUPABASE', KEY, 3600, NOW);
    const b = issueAccessTokenV2('a@x.com', 'POSTGRES_SUPABASE', KEY, 3600, NOW);
    expect(a).not.toBe(b);
    const sa = verifyOperationalSession(a, KEY, NOW)!.sid;
    const sb = verifyOperationalSession(b, KEY, NOW)!.sid;
    expect(sa).not.toBe(sb);
    expect(Buffer.from(sa, 'base64url').length).toBeGreaterThanOrEqual(16);
  });

  it('rechaza firma alterada, clave distinta, vencido y versión desconocida', () => {
    const t = issueAccessTokenV2('a@x.com', 'MONGODB', KEY, 3600, NOW);
    const [v, body, sig] = t.split('.');
    const corruptedSig = sig!.endsWith('AA') ? `${sig!.slice(0, -2)}BB` : `${sig!.slice(0, -2)}AA`;
    expect(verifyAccessToken(`${v}.${body}.${corruptedSig}`, KEY, NOW)).toBeNull();
    expect(verifyAccessToken(t, 'otra-clave-de-firma-distinta-0000', NOW)).toBeNull();
    expect(verifyAccessToken(t, KEY, NOW + 2 * 3600 * 1000)).toBeNull();
    expect(verifyAccessToken(forge('v3', goodClaims), KEY, NOW)).toBeNull();
  });

  it('rechaza claims ausentes o inválidos aunque la firma sea correcta', () => {
    const cases: object[] = [
      { ...goodClaims, ds: undefined },
      { ...goodClaims, ds: 'MYSQL' },
      { ...goodClaims, ds: 'postgres_supabase' },
      { ...goodClaims, sid: undefined },
      { ...goodClaims, sid: 'corto' },
      { ...goodClaims, sid: 123 },
      { ...goodClaims, sub: undefined },
      { ...goodClaims, sub: 5 },
      { ...goodClaims, exp: undefined },
      { ...goodClaims, exp: 'mañana' },
    ];
    for (const c of cases) {
      expect(verifyAccessToken(forge('v2', c), KEY, NOW), JSON.stringify(c)).toBeNull();
      expect(verifyOperationalSession(forge('v2', c), KEY, NOW), JSON.stringify(c)).toBeNull();
    }
    expect(verifyAccessToken(forge('v2', goodClaims), KEY, NOW)).not.toBeNull(); // control positivo de forge
  });

  it('sid no canónico o con menos de 128 bits decodificados se rechaza aunque la firma sea correcta', () => {
    const sids = [
      'A'.repeat(21) + 'B', // 22 caracteres pero los bits sobrantes no son cero: no es la codificación canónica de 16 bytes
      'A'.repeat(20), // 15 bytes decodificados
      'A'.repeat(22) + '=', // relleno no admitido
      'A'.repeat(21) + '*', // carácter fuera del alfabeto
      'A'.repeat(11) + ' ' + 'A'.repeat(10),
    ];
    for (const sid of sids) expect(verifyAccessToken(forge('v2', { ...goodClaims, sid }), KEY, NOW), sid).toBeNull();
    expect(verifyAccessToken(forge('v2', { ...goodClaims, sid: Buffer.alloc(16, 7).toString('base64url') }), KEY, NOW)).not.toBeNull();
    expect(verifyAccessToken(forge('v2', { ...goodClaims, sid: Buffer.alloc(24, 9).toString('base64url') }), KEY, NOW)).not.toBeNull(); // más de 128 bits, canónico
  });

  it('sin clave de firma no se emite ni se acepta nada', () => {
    expect(() => issueAccessTokenV2('a@x.com', 'MONGODB', '', 3600, NOW)).toThrow();
    const t = issueAccessTokenV2('a@x.com', 'MONGODB', KEY, 3600, NOW);
    expect(verifyAccessToken(t, '', NOW)).toBeNull();
    expect(verifyOperationalSession(t, '', NOW)).toBeNull();
  });

  it('el ds firmado no se puede reescribir sin la clave', () => {
    const t = issueAccessTokenV2('a@x.com', 'MONGODB', KEY, 3600, NOW);
    const [v, , sig] = t.split('.');
    const swapped = `${v}.${b64(JSON.stringify({ ...goodClaims, ds: 'POSTGRES_SUPABASE' }))}.${sig}`;
    expect(verifyAccessToken(swapped, KEY, NOW)).toBeNull();
  });
});

describe('STV-02: la verificación operacional acepta solo v2', () => {
  it('un v1 válido lo acepta la verificación general (compatibilidad) pero no la operacional', () => {
    const v1 = issueAccessToken('a@x.com', KEY, 3600, NOW);
    expect(verifyAccessToken(v1, KEY, NOW)).toMatchObject({ email: 'a@x.com' });
    expect(verifyAccessToken(v1, KEY, NOW)?.version).toBe('v1');
    expect(verifyOperationalSession(v1, KEY, NOW)).toBeNull();
  });

  it('un v1 no verifica como v2 ni un v2 como v1 (el prefijo entra en la firma)', () => {
    const v1 = issueAccessToken('a@x.com', KEY, 3600, NOW);
    const v2 = issueAccessTokenV2('a@x.com', 'MONGODB', KEY, 3600, NOW);
    expect(verifyAccessToken(v1.replace(/^v1\./, 'v2.'), KEY, NOW)).toBeNull();
    expect(verifyAccessToken(v2.replace(/^v2\./, 'v1.'), KEY, NOW)).toBeNull();
  });
});

function loginApp(opts: { key?: string | undefined; success?: boolean } = {}) {
  const loginUser = vi.fn(async () => (opts.success === false
    ? { success: false, message: 'credenciales inválidas' }
    : { success: true, message: 'ok', user: { globalUserId: 'g', displayName: 'A', accounts: [] } }));
  const service = { loginUser } as any;
  const app = express();
  app.use(express.json());
  app.use('/auth', createAuthRouter(new BilateralAuthController(service, 'key' in opts ? opts.key : KEY), 'key' in opts ? opts.key : KEY));
  return { app, loginUser };
}
const body = (extra: object = {}) => ({ email: 'A@x.com', password: 'pw', ...extra });

describe('STV-03: el inicio de sesión no inventa el almacén', () => {
  it('chosenDatastore inválido: 400, no se valida ninguna credencial y no se emite token', async () => {
    const { app, loginUser } = loginApp();
    for (const bad of ['MYSQL', 'mongodb', 5, {}, ['MONGODB']]) {
      const r = await request(app).post('/auth/login').send(body({ chosenDatastore: bad }));
      expect(r.status, JSON.stringify(bad)).toBe(400);
      expect(r.body.data?.accessToken).toBeUndefined();
    }
    expect(loginUser).not.toHaveBeenCalled();
  });

  it('chosenDatastore ausente: v1 legado (nunca un v2 con PostgreSQL inventado)', async () => {
    const { app, loginUser } = loginApp();
    const r = await request(app).post('/auth/login').send(body());
    expect(r.status).toBe(200);
    expect(r.body.data.accessToken.startsWith('v1.')).toBe(true);
    expect(verifyOperationalSession(r.body.data.accessToken, KEY)).toBeNull();
    expect(loginUser).toHaveBeenCalledWith('A@x.com', 'pw', 'POSTGRES_SUPABASE', 'ALPACA_PAPER'); // comportamiento legado
  });

  it('chosenDatastore válido: v2 con ese ds y credenciales validadas en ese mismo almacén', async () => {
    for (const ds of ['MONGODB', 'POSTGRES_SUPABASE'] as const) {
      const { app, loginUser } = loginApp();
      const r = await request(app).post('/auth/login').send(body({ chosenDatastore: ds }));
      expect(r.status).toBe(200);
      expect(verifyOperationalSession(r.body.data.accessToken, KEY)).toMatchObject({ email: 'a@x.com', datastore: ds });
      expect(loginUser).toHaveBeenCalledWith('A@x.com', 'pw', ds, 'ALPACA_PAPER');
    }
  });

  it('login fallido: sin token (aunque el almacén sea válido)', async () => {
    const { app } = loginApp({ success: false });
    const r = await request(app).post('/auth/login').send(body({ chosenDatastore: 'MONGODB' }));
    expect(r.status).toBe(401);
    expect(JSON.stringify(r.body)).not.toMatch(/accessToken/);
  });

  it('sin SESSION_SIGNING_KEY no se emite ningún token, ni v1 ni v2', async () => {
    const { app } = loginApp({ key: undefined });
    for (const extra of [{}, { chosenDatastore: 'MONGODB' }]) {
      const r = await request(app).post('/auth/login').send(body(extra));
      expect(r.status).toBe(200);
      expect(r.body.data.accessToken).toBeUndefined();
    }
  });

  it('un chosenDatastore explícito de login de dos almacenes distintos produce sid distintos', async () => {
    const { app } = loginApp();
    const a = await request(app).post('/auth/login').send(body({ chosenDatastore: 'MONGODB' }));
    const b = await request(app).post('/auth/login').send(body({ chosenDatastore: 'MONGODB' }));
    expect(verifyOperationalSession(a.body.data.accessToken, KEY)!.sid).not.toBe(verifyOperationalSession(b.body.data.accessToken, KEY)!.sid);
  });
});
