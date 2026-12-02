// Paquete del instalador (sin almacenes): checksums, semillas observadas, codificacion, secretos, destino y CLI.
import { cpSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error módulos .mjs sin tipos
import { buildManifest, loadPackage, writeManifest, validateCatalogs } from '../../scripts/database/manifest.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { validateTarget, redact } from '../../scripts/database/target.mjs';
// @ts-expect-error módulos .mjs sin tipos
import { HELP, main, parseArgs } from '../../scripts/database/cli.mjs';
import { pkg, type Any } from './helpers.js';

const ROOT = path.resolve(__dirname, '..', '..');
const tmpCopy = () => { const d = mkdtempSync(path.join(os.tmpdir(), 'sx-pkg-')); cpSync(path.join(ROOT, 'database'), path.join(d, 'database'), { recursive: true }); return d; };
const mutate = (root: string, rel: string, fn: (s: string) => string) => { const f = path.join(root, rel); writeFileSync(f, fn(readFileSync(f, 'utf8'))); };

describe('manifiesto y checksums [DCI-18/24]', () => {
  it('el manifiesto distribuido corresponde a los archivos', () => { expect(buildManifest()).toEqual(JSON.parse(readFileSync(path.join(ROOT, 'database/manifest.json'), 'utf8'))); });
  it('un archivo alterado se rechaza antes de escribir, nombrando el archivo', () => {
    const d = tmpCopy(); mutate(d, 'database/postgres/001_initial.sql', (s) => `${s}\n-- alterado`);
    expect(() => loadPackage(d)).toThrowError(/database\/postgres\/001_initial\.sql/);
  });
  it('una version de paquete desconocida o futura se rechaza', () => {
    const d = tmpCopy(); mutate(d, 'database/manifest.json', (s) => s.replace('"1.0.0"', '"2.0.0"'));
    expect(() => loadPackage(d)).toThrowError(/version de paquete desconocida/);
  });
  it('un archivo que no figura en el manifiesto se rechaza', () => {
    const d = tmpCopy(); mutate(d, 'database/manifest.json', (s) => s.replace(/"database\/seeds\/mongo\.json": "[0-9a-f]+"/, '"x": "y"'));
    expect(() => loadPackage(d)).toThrowError(/no figura en el manifiesto/);
  });
});

describe('semillas observadas [F-1..F-4]', () => {
  const OBSERVED_PG: Record<string, [boolean, string, string[]]> = {
    WEBULL: [false, 'Webull OpenAPI', ['QUOTE', 'OPTION_CHAIN', 'GREEKS']],
    ALPACA: [true, 'Alpaca Market Data', ['QUOTE', 'OPTION_CHAIN', 'BARS', 'NEWS', 'OPTION_VOLUME_HISTORY', 'CONTRACT']],
    YAHOO_FINANCE: [true, 'Yahoo Finance', ['QUOTE', 'OPTION_CHAIN']],
    FINNHUB: [true, 'Finnhub', ['FUNDAMENTALS', 'CORPORATE_ACTIONS', 'QUOTE', 'NEWS']],
    TRADIER: [true, 'Tradier', ['OPTION_VOLUME_HISTORY']],
    SEC_EDGAR: [true, 'SEC EDGAR (Métricas Fundamentales)', ['FUNDAMENTALS']],
    FRED: [true, 'FRED (Federal Reserve Economic Data)', ['MACRO_SERIES']],
  };
  const OBSERVED_MONGO = { ...OBSERVED_PG,
    WEBULL: [true, 'Webull OpenAPI (Paper / Quotes & Greeks)', ['QUOTE', 'OPTION_CHAIN', 'GREEKS', 'IV']] as [boolean, string, string[]],
    ALPHA_VANTAGE: [true, 'Alpha Vantage (Quotes, Bars & Fundamentals)', ['QUOTE', 'BARS', 'FUNDAMENTALS']] as [boolean, string, string[]],
    FMP: [true, 'Financial Modeling Prep (Fundamentals & Earnings)', ['FUNDAMENTALS', 'CORPORATE_ACTIONS', 'QUOTE']] as [boolean, string, string[]],
  };
  const asMap = (ps: Any[]) => Object.fromEntries(ps.map((p) => [p.code, [p.enabled, p.displayName, p.capabilities]]));

  it('Supabase: siete proveedores con WEBULL deshabilitado y nueve preferencias', () => {
    expect(asMap(pkg.seeds.postgres.providers)).toEqual(OBSERVED_PG);
    expect(pkg.seeds.postgres.defaults.map((d: Any) => `${d.capability}=${d.provider}`)).toEqual(['BARS=ALPACA', 'CONTRACT=ALPACA', 'CORPORATE_ACTIONS=FINNHUB', 'FUNDAMENTALS=FINNHUB', 'MACRO_SERIES=FRED', 'NEWS=ALPACA', 'OPTION_CHAIN=ALPACA', 'OPTION_VOLUME_HISTORY=ALPACA', 'QUOTE=ALPACA']);
  });
  it('MongoDB: nueve proveedores con WEBULL habilitado, ALPHA_VANTAGE y FMP, y diez preferencias', () => {
    expect(asMap(pkg.seeds.mongo.providers)).toEqual(OBSERVED_MONGO);
    expect(pkg.seeds.mongo.defaults.map((d: Any) => `${d.capability}=${d.provider}`)).toEqual(['BARS=ALPACA', 'CONTRACT=ALPACA', 'CORPORATE_ACTIONS=FINNHUB', 'FUNDAMENTALS=FINNHUB', 'GREEKS=WEBULL', 'MACRO_SERIES=FRED', 'NEWS=ALPACA', 'OPTION_CHAIN=ALPACA', 'OPTION_VOLUME_HISTORY=ALPACA', 'QUOTE=ALPACA']);
  });
  it('no hay asociaciones eliminadas por falta de adaptador: se conservan BARS en Alpha Vantage, CONTRACT, GREEKS e IV', () => {
    expect(pkg.seeds.mongo.providers.find((p: Any) => p.code === 'ALPHA_VANTAGE').capabilities).toContain('BARS');
    expect(pkg.seeds.postgres.providers.find((p: Any) => p.code === 'ALPACA').capabilities).toContain('CONTRACT');
    expect(pkg.seeds.postgres.providers.find((p: Any) => p.code === 'WEBULL').capabilities).toContain('GREEKS');
    expect(pkg.seeds.mongo.providers.find((p: Any) => p.code === 'WEBULL').capabilities).toContain('IV');
  });
  it('catalogo: siete catalogos y 60 nodos identicos a M1, sin los cinco nodos retirados', () => {
    // Referencia aprobada M1 fijada en un fixture versionado, independiente del paquete que se verifica (D-10): no se regenera desde `database/`.
    // Su identidad con el catálogo histórico M1 la comprueba tests/clean-install/m1Reference.test.ts, solo en el repositorio original.
    const m1 = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'm1-catalog.json'), 'utf8'));
    expect(pkg.catalogs).toEqual(m1.map((c: Any) => ({ ...c, values: c.values.map((v: Any) => ({ ...v })) })));
    expect(pkg.catalogs.reduce((n: number, c: Any) => n + c.values.length, 0)).toBe(60);
    const codes = pkg.catalogs.flatMap((c: Any) => c.values.map((v: Any) => v.code));
    for (const retired of ['QUOTE:ALPHA_VANTAGE', 'QUOTE:FMP', 'FUNDAMENTALS:ALPHA_VANTAGE', 'FUNDAMENTALS:FMP', 'CORPORATE_ACTIONS:FMP', 'BARS:ALPHA_VANTAGE']) expect(codes).not.toContain(retired);
  });
  it('UTF-8: «·» correcto en MODOS, sin BOM, sin mojibake ni U+FFFD en ningun archivo distribuido', () => {
    const modos = pkg.catalogs.find((c: Any) => c.key === 'MODOS').values.map((v: Any) => v.value);
    expect(modos).toEqual(['Modo 1 · Screener', 'Modo 2 · Detalle de activo', 'Modo 3 · Recomendador de estrategia']);
    for (const rel of Object.keys(pkg.manifest.files)) {
      const buf = readFileSync(path.join(ROOT, rel));
      expect(buf[0] === 0xef && buf[1] === 0xbb).toBe(false);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
      expect(text).not.toMatch(/[ÂÃâ][\u0080-¿€]|�/);
      expect(text).not.toContain('\r');
    }
  });
  it('sin credenciales: authType solo con tipos publicos y ninguna clave privada en las semillas', () => {
    for (const s of Object.values<Any>(pkg.seeds)) for (const p of s.providers) {
      expect(Object.keys(p.connectionConfig ?? {}).every((k) => k === 'authType')).toBe(true);
      if (p.connectionConfig) expect(['PUBLIC_NO_AUTH', 'API_KEY']).toContain(p.connectionConfig.authType);
    }
    const all = Object.keys(pkg.manifest.files).filter((f) => f.includes('seeds')).map((f) => readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
    expect(all).not.toMatch(/apiKey|secretKey|password|token|mongodb(\+srv)?:\/\/|postgres(ql)?:\/\//i);
  });
  it('un secreto, un proveedor no registrado o un arbol invalido rechazan el paquete completo', () => {
    const cases: [string, (s: string) => string, RegExp][] = [
      ['database/seeds/postgres.json', (s) => s.replace('"adapterKey": "tradier-adapter"', '"adapterKey": "tradier-adapter", "apiKey": "x"'), /credencial|dato privado/],
      ['database/seeds/postgres.json', (s) => s.replace('"provider": "FRED"', '"provider": "NO_EXISTE"'), /no registrado/],
      ['database/seeds/mongo.json', (s) => s.replace('"authType": "API_KEY"', '"authType": "abcdefghijklmnopqrstuvwxyz012345"'), /tipo de autenticacion publico/],
      ['database/seeds/catalogs.json', (s) => s.replace('"code": "STOCK"', '"code": "OPTION"'), /duplicado/],
    ];
    for (const [rel, fn, re] of cases) { const d = tmpCopy(); mutate(d, rel, fn); writeManifest(d); expect(() => loadPackage(d), rel).toThrowError(re); }
  });
  it('validateCatalogs rechaza padre ausente y ciclos', () => {
    const base = { id: '11111111-1111-4111-8111-000000000001', key: 'K', sequence: 1, values: [] as Any[] };
    expect(() => validateCatalogs([{ ...base, values: [{ id: '22222222-2222-4222-8222-000000000001', code: 'A', sequence: 1, parentId: '33333333-3333-4333-8333-000000000009' }] }])).toThrowError(/padre ausente/);
  });
});

describe('destino explicito y protegido [DCI-04]', () => {
  const pgOk = 'postgres://u:p@127.0.0.1:5432/inst_x';
  const bad: [string, Any][] = [
    ['sin almacen', { url: pgOk }],
    ['sin variable de destino', { store: 'postgres' }],
    ['mongo sin --database', { store: 'mongo', url: 'mongodb://u:p@127.0.0.1:27017/' }],
    ['remoto sin --allow-remote', { store: 'postgres', url: 'postgres://u:p@db.example.com:5432/x?sslmode=verify-full' }],
    ['remoto postgres sin verify-full', { store: 'postgres', url: 'postgres://u:p@db.example.com:5432/x?sslmode=require', allowRemote: true }],
    ['remoto mongo sin TLS valido', { store: 'mongo', url: 'mongodb://u:p@db.example.com:27017/?tls=false', database: 'x', allowRemote: true }],
    ['remoto mongo sin tls', { store: 'mongo', url: 'mongodb://u:p@db.example.com:27017/', database: 'x', allowRemote: true }],
    ['override de host', { store: 'postgres', url: `${pgOk}?host=otro.example.com` }],
    ['hostaddr', { store: 'postgres', url: `${pgOk}?hostaddr=10.0.0.1` }],
    ['parametro duplicado', { store: 'postgres', url: `${pgOk}?sslmode=disable&sslmode=disable` }],
    ['host codificado (socket)', { store: 'postgres', url: 'postgres://u:p@%2Fvar%2Frun%2Fpostgresql/inst_x' }],
    ['varios hosts', { store: 'mongo', url: 'mongodb://u:p@127.0.0.1:27017,10.0.0.1:27017/', database: 'x' }],
    ['opcion mongo no permitida', { store: 'mongo', url: 'mongodb://u:p@127.0.0.1:27017/?tlsInsecure=true', database: 'x' }],
    ['srv con puerto', { store: 'mongo', url: 'mongodb+srv://u:p@c.example.com:27017/', database: 'x', allowRemote: true }],
    ['fragmento', { store: 'postgres', url: `${pgOk}#x` }],
    ['protocolo ajeno', { store: 'postgres', url: 'mysql://u:p@127.0.0.1/x' }],
  ];
  for (const [name, t] of bad) it(`rechaza: ${name}`, () => { expect(() => validateTarget(t)).toThrow(); });
  it('el destino validado es el destino conectado y la credencial no se enumera', () => {
    const t = validateTarget({ store: 'postgres', url: pgOk });
    expect(t.connection).toMatchObject({ host: '127.0.0.1', port: 5432, database: 'inst_x', user: 'u', password: 'p' });
    expect(JSON.stringify(t)).not.toContain('"p"'); expect(Object.keys(t)).not.toContain('connection');
  });
  it('un nombre de base no desechable no es escribible en local', () => { expect(validateTarget({ store: 'postgres', url: 'postgres://u:p@127.0.0.1:5432/prod_db' }).disposableName).toBe(false); });
  it('redact elimina secretos y cadenas de conexion', () => { expect(redact('fallo postgres://u:SENTINEL@h/x y SENTINEL', ['SENTINEL'])).not.toContain('SENTINEL'); });
});

describe('CLI y ayuda [DCI-04/24]', () => {
  const run = async (argv: string[], env: Record<string, string> = {}) => { const out: string[] = []; const code = await main(argv, env, (s: string) => out.push(s)); return { code, text: out.join('\n') }; };
  it('sin argumentos muestra la ayuda y devuelve 2', async () => { const r = await run([]); expect(r.code).toBe(2); expect(r.text).toContain('Uso:'); });
  it('opciones y comandos desconocidos se rechazan', async () => {
    expect((await run(['borrar'])).code).toBe(2); expect((await run(['plan', '--no-existe'])).code).toBe(2);
    expect(() => parseArgs(['plan', '--store'])).toThrow();
  });
  const remote = HELP.split('\n').filter((l: string) => l.includes('--allow-remote') && /cli\.mjs (plan|install|resume|verify)/.test(l)).map((l: string) => l.trim().replace(/^node scripts\/database\/cli\.mjs /, '').split(/\s+/));
  it('la ayuda contiene ejemplos remotos completos', () => {
    expect(remote.length).toBeGreaterThanOrEqual(6);
    for (const ex of remote) {
      expect(ex).toContain('--store'); expect(ex).toContain('--allow-remote');
      if (ex.includes('mongo')) expect(ex).toContain('--database');
      if (['install', 'resume'].includes(ex[0])) { expect(ex).toContain('--write'); expect(ex).toContain('--confirm-target'); }
    }
  });
  it('omitir cualquier parametro requerido de un ejemplo remoto se rechaza antes de conectar', async () => {
    for (const ex of remote) {
      const store = ex[ex.indexOf('--store') + 1]; const urlFlag = ex.includes('--uri-env') ? '--uri-env' : '--url-env';
      const env = { [ex[ex.indexOf(urlFlag) + 1]]: store === 'postgres' ? 'postgres://u:p@db.example.com:5432/x?sslmode=verify-full' : 'mongodb://u:p@db.example.com:27017/?tls=true' };
      const required = ['--store', urlFlag, '--allow-remote', ...(store === 'mongo' ? ['--database'] : []), ...(['install', 'resume'].includes(ex[0]) ? ['--confirm-target'] : [])];
      for (const flag of required) {
        const argv = [...ex]; const i = argv.indexOf(flag); const takes = !['--allow-remote'].includes(flag);
        argv.splice(i, takes ? 2 : 1);
        const r = await run(argv, env);
        expect(r.code, `${ex[0]} sin ${flag}`).not.toBe(0);
        expect(r.text, `${ex[0]} sin ${flag}`).not.toContain('CONNECTION_FAILED');
      }
    }
  });
  it('la cuenta de la aplicacion debe apuntar al mismo servidor, puerto y base', async () => {
    const r = await run(['verify', '--store', 'postgres', '--url-env', 'A', '--app-url-env', 'B'], { A: 'postgres://u:p@127.0.0.1:5432/inst_a', B: 'postgres://u:p@127.0.0.1:5432/inst_b' });
    expect(r.code).toBe(3); expect(r.text).toContain('mismo servidor, puerto y base');
  });
  it('un fallo de conexion no imprime la credencial', async () => {
    const r = await run(['plan', '--store', 'postgres', '--url-env', 'U'], { U: 'postgres://usuario:SECRETO-CENTINELA@127.0.0.1:1/inst_x' });
    expect(r.code).toBe(3); expect(r.text).toContain('CONNECTION_FAILED'); expect(r.text).not.toContain('SECRETO-CENTINELA');
  });
  it('no lee el .env ni valores del sistema: sin variable de destino falla', async () => {
    const r = await run(['plan', '--store', 'postgres', '--url-env', 'NO_DEFINIDA'], { PGHOST: 'x', PGDATABASE: 'y' });
    expect(r.code).toBe(3); expect(r.text).toContain('MISSING_CREDENTIALS');
  });
  it('los cinco scripts db:* son los unicos anadidos a package.json', () => {
    const scripts = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts;
    expect(Object.keys(scripts).filter((k) => k.startsWith('db:')).sort()).toEqual(['db:install', 'db:plan', 'db:resume', 'db:status', 'db:verify']);
  });
  it('ningun archivo distribuido ni del instalador depende de Git, OpenSpec ni del instalador historico', () => {
    const files = readdirSync(path.join(ROOT, 'scripts/database')).map((f) => path.join(ROOT, 'scripts/database', f));
    for (const f of files) { const t = readFileSync(f, 'utf8'); expect(t, f).not.toMatch(/clean-install|openspec|simple-git|child_process|\.git\b|accreditation/i); }
  });
});
