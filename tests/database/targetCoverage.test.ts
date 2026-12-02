// Cobertura de brechas del mapa de equivalencia (N-1, N-2, N-3, N-7b, N-10): destino, directivas y validación de paquetes, sin almacenes.
// Reemplaza el comportamiento verificado por las pruebas del instalador histórico (unit.test.ts) sin depender de él.
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error módulos .mjs sin tipos
import { loadPackage, writeManifest } from '../../scripts/database/manifest.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { validateTarget } from '../../scripts/database/target.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { main } from '../../scripts/database/cli.mjs';
import type { Any } from './helpers.js';

const ROOT = path.resolve(__dirname, '..', '..');
const tmpCopy = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'sx-cov-')); cpSync(path.join(ROOT, 'database'), path.join(d, 'database'), { recursive: true }); return d; };
const mutateJson = (root: string, rel: string, fn: (j: Any) => void) => { const f = path.join(root, rel); const j = JSON.parse(readFileSync(f, 'utf8')); fn(j); writeFileSync(f, JSON.stringify(j, null, 2)); };
const run = async (argv: string[], env: Record<string, string> = {}) => { const out: string[] = []; const code = await main(argv, env, (s: string) => out.push(s)); return { code, text: out.join('\n') }; };

/** Servidor señuelo: cuenta las conexiones TCP que recibe y las cierra; sirve para probar que un destino rechazado nunca abre un socket. */
const decoy = () => new Promise<{ port: number; count: () => number; close: () => Promise<void> }>((resolve) => {
  let n = 0; const s = net.createServer((sock) => { n += 1; sock.destroy(); });
  s.listen(0, '127.0.0.1', () => resolve({ port: (s.address() as net.AddressInfo).port, count: () => n, close: () => new Promise<void>((r) => s.close(() => r())) }));
});
const settle = () => new Promise((r) => setTimeout(r, 250));

describe('N-1: un destino remoto autorizado se acepta como no local (control positivo)', () => {
  it('PostgreSQL remoto con sslmode=verify-full y --allow-remote', () => {
    const t = validateTarget({ store: 'postgres', url: 'postgres://u:p@db.example.com:5432/x?sslmode=verify-full', allowRemote: true });
    expect(t).toMatchObject({ store: 'postgres', host: 'db.example.com', port: 5432, database: 'x', local: false, disposableName: false });
    expect(t.connection.ssl).toBeTruthy();
  });
  it('MongoDB remoto con TLS y --allow-remote, incluido mongodb+srv', () => {
    expect(validateTarget({ store: 'mongo', url: 'mongodb://u:p@db.example.com:27017/?tls=true', database: 'x', allowRemote: true })).toMatchObject({ local: false, host: 'db.example.com' });
    expect(validateTarget({ store: 'mongo', url: 'mongodb+srv://u:p@c.example.com/?tls=true', database: 'x', allowRemote: true })).toMatchObject({ local: false, port: null });
  });
  it('el mismo destino remoto sin autorización se rechaza', () => {
    expect(() => validateTarget({ store: 'postgres', url: 'postgres://u:p@db.example.com:5432/x?sslmode=verify-full' })).toThrow(/--allow-remote/);
  });
});

describe('N-2: toda directiva de destino se rechaza, también en mayúsculas, mezclada o codificada', () => {
  const base = 'postgres://u:p@127.0.0.1:5432/inst_x';
  const pgBad = ['?HOST=otro.example.com', '?Host=otro.example.com', '?hostAddr=10.0.0.1', '?HOSTADDR=10.0.0.1', '?SSLMODE=disable', '?SslMode=disable', '?%68ost=otro.example.com', '?sslmode=disable&SSLMODE=require', '?port=1', '?dbname=otra', '?service=x', '?options=-c%20search_path%3Dx', '?target_session_attrs=any', '?sslrootcert=/etc/x'];
  for (const q of pgBad) it(`PostgreSQL rechaza ${q}`, () => { expect(() => validateTarget({ store: 'postgres', url: base + q })).toThrow(); });
  const mongoBad = ['?TLSINSECURE=true', '?tlsInsecure=true', '?replicaSet=rs0', '?tls=true&TLS=true', '?serverSelectionTimeoutMS=1&SERVERSELECTIONTIMEOUTMS=2', '?appName=x&APPNAME=y'];
  for (const q of mongoBad) it(`MongoDB rechaza ${q}`, () => { expect(() => validateTarget({ store: 'mongo', url: `mongodb://u:p@127.0.0.1:27017/${q}`, database: 'x' })).toThrow(); });
});

describe('N-3: ninguna URL rechazada abre un socket y una válida conecta exactamente al host y puerto validados', () => {
  it('PostgreSQL: las URL con directivas, varios hosts o sockets nunca llegan al señuelo; la válida solo al señuelo A', async () => {
    const a = await decoy(), b = await decoy();
    try {
      const rejected = [`?host=127.0.0.1&port=${b.port}`, '?host=127.0.0.1', '?hostaddr=127.0.0.1', '?HOST=127.0.0.1', '?sslmode=disable&sslmode=disable', '?SSLMODE=disable', `?port=${b.port}`]
        .map((q) => `postgres://u:p@127.0.0.1:${a.port}/inst_x${q}`);
      rejected.push(`postgres://u:p@127.0.0.1:${a.port},127.0.0.1:${b.port}/inst_x`, `postgres://u:p@%2Ftmp:${a.port}/inst_x`, `postgres://u:p@127.0.0.1:${a.port}/inst_x#frag`);
      for (const url of rejected) {
        for (const cmd of ['plan', 'verify']) { const r = await run([cmd, '--store', 'postgres', '--url-env', 'U'], { U: url }); expect(r.code, `${cmd} ${url}`).toBe(3); expect(r.text).not.toContain('CONNECTION_FAILED'); }
      }
      // con escritura solicitada: el rechazo también precede a cualquier conexión
      const w = await run(['install', '--store', 'postgres', '--url-env', 'U', '--write', '--confirm-target', 'x'], { U: rejected[0] }); expect(w.code).toBe(3);
      await settle(); expect(a.count() + b.count()).toBe(0);
      // control positivo: la URL válida conecta al host y puerto validados (y solo a ellos)
      const ok = await run(['plan', '--store', 'postgres', '--url-env', 'U'], { U: `postgres://u:p@127.0.0.1:${a.port}/inst_x` });
      expect(ok.code).toBe(3); expect(ok.text).toContain('CONNECTION_FAILED');
      await settle(); expect(a.count()).toBeGreaterThanOrEqual(1); expect(b.count()).toBe(0);
    } finally { await a.close(); await b.close(); }
  }, 60000);
  it('MongoDB: las URL con opciones no permitidas o varios hosts nunca llegan al señuelo; la válida solo al señuelo A', async () => {
    const a = await decoy(), b = await decoy();
    try {
      const rejected = ['?tlsInsecure=true', '?replicaSet=rs0', '?directConnection=false', '?TLS=true&tls=true'].map((q) => `mongodb://u:p@127.0.0.1:${a.port}/${q}`);
      rejected.push(`mongodb://u:p@127.0.0.1:${a.port},127.0.0.1:${b.port}/`, `mongodb://u:p@127.0.0.1:${a.port}/#f`);
      for (const url of rejected) { const r = await run(['plan', '--store', 'mongo', '--uri-env', 'U', '--database', 'inst_x'], { U: url }); expect(r.code, url).toBe(3); expect(r.text).not.toContain('CONNECTION_FAILED'); }
      await settle(); expect(a.count() + b.count()).toBe(0);
      const ok = await run(['plan', '--store', 'mongo', '--uri-env', 'U', '--database', 'inst_x'], { U: `mongodb://u:p@127.0.0.1:${a.port}/` });
      expect(ok.code).toBe(3); expect(ok.text).toContain('CONNECTION_FAILED');
      await settle(); expect(a.count()).toBeGreaterThanOrEqual(1); expect(b.count()).toBe(0);
    } finally { await a.close(); await b.close(); }
  }, 60000);
});

describe('N-7b: un almacén no conecta con el otro', () => {
  it('con --store postgres, un destino MongoDB presente en el entorno nunca recibe una conexión', async () => {
    const mongoDecoy = await decoy();
    try {
      const r = await run(['plan', '--store', 'postgres', '--url-env', 'P'], { P: 'postgres://u:p@127.0.0.1:1/inst_x', M: `mongodb://u:p@127.0.0.1:${mongoDecoy.port}/` });
      expect(r.code).toBe(3); await settle(); expect(mongoDecoy.count()).toBe(0);
    } finally { await mongoDecoy.close(); }
  });
  it('con --store mongo, un destino PostgreSQL presente en el entorno nunca recibe una conexión', async () => {
    const pgDecoy = await decoy();
    try {
      const r = await run(['plan', '--store', 'mongo', '--uri-env', 'M', '--database', 'inst_x'], { M: 'mongodb://u:p@127.0.0.1:1/', P: `postgres://u:p@127.0.0.1:${pgDecoy.port}/inst_x` });
      expect(r.code).toBe(3); await settle(); expect(pgDecoy.count()).toBe(0);
    } finally { await pgDecoy.close(); }
  }, 60000);
});

describe('N-10: el paquete completo se rechaza ante cada violación de las semillas y el catálogo', () => {
  const cases: [string, string, (j: Any) => void, RegExp][] = [
    ['proveedor duplicado', 'database/seeds/postgres.json', (j) => { j.providers[2].code = j.providers[1].code; }, /duplicad|repetid/i],
    ['capacidades repetidas de un proveedor', 'database/seeds/postgres.json', (j) => { const p = j.providers.find((x: Any) => x.code === 'TRADIER'); p.capabilities = [...p.capabilities, p.capabilities[0]]; }, /duplicad|repetid/i],
    ['preferencia duplicada', 'database/seeds/postgres.json', (j) => { j.defaults.push({ ...j.defaults[0] }); }, /duplicad|repetid/i],
    ['preferencia duplicada en Mongo', 'database/seeds/mongo.json', (j) => { j.defaults.push({ ...j.defaults[0] }); }, /duplicad|repetid/i],
    ['secuencia hermana repetida', 'database/seeds/catalogs.json', (j) => { const v = j.catalogs[0].values; const sib = v.filter((x: Any) => x.parentId === v[0].parentId); sib[1].sequence = sib[0].sequence; }, /secuencia hermana duplicada/],
    ['padre en otro catálogo', 'database/seeds/catalogs.json', (j) => { j.catalogs[0].values[1].parentId = j.catalogs[1].values[0].id; }, /padre ausente/],
  ];
  for (const [name, rel, fn, re] of cases) {
    it(`rechaza ${name}`, () => { const d = tmpCopy(); mutateJson(d, rel, fn); writeManifest(d); expect(() => loadPackage(d)).toThrowError(re); });
  }
});
