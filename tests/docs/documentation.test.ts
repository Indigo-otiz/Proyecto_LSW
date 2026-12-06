// Validación de la documentación distribuida: enlaces y anclas, comandos npm, instalador, variables, rutas, secretos y referencias internas.
// Incluye controles negativos: cada regla debe detectar un documento sintético defectuoso.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DELIVERY_DOCS = [
  'README.md', 'INSTALLATION.md',
  'docs/arquitectura.md', 'docs/api-rest.md', 'docs/estrategias-y-cores.md', 'docs/frontend.md',
  'docs/persistencia.md', 'docs/configuracion.md', 'docs/pruebas-y-despliegue.md', 'docs/guia-brokers-ibkr-webull.md', 'database/direct/README.md',
];

function walk(dir: string, accept: (f: string) => boolean, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.git') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, accept, out); else if (accept(full)) out.push(full);
  }
  return out;
}
const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/');
const WORKSPACE_READMES = walk(path.join(ROOT, 'projects'), (f) => path.basename(f) === 'README.md').map(rel).concat(
  ['docs/api/README.md', 'tests/e2e/demo/README.md'].filter((f) => fs.existsSync(path.join(ROOT, f))));

// Referencias válidas del repositorio
const scriptsOf = (file: string): string[] => Object.keys(JSON.parse(fs.readFileSync(file, 'utf8')).scripts ?? {});
const ROOT_SCRIPTS = new Set(scriptsOf(path.join(ROOT, 'package.json')));
const ALL_SCRIPTS = new Set([...ROOT_SCRIPTS, ...walk(path.join(ROOT, 'projects'), (f) => path.basename(f) === 'package.json').flatMap(scriptsOf)]);
const CLI_SOURCE = fs.readFileSync(path.join(ROOT, 'scripts/database/cli.mjs'), 'utf8');
const CLI_FLAGS = new Set([...CLI_SOURCE.matchAll(/(?:VALUE_FLAGS|BOOL_FLAGS) = \[([^\]]*)\]/g)].flatMap((m) => [...m[1]!.matchAll(/'(--[a-z-]+)'/g)].map((x) => x[1]!)));
// --port y --strictPort son los argumentos que dev entrega a Vite.
const DEV_FLAGS = new Set(['--ui-port', '--port', '--strictPort']);
// Nombres que el operador elige libremente al invocar el instalador (se sugieren en INSTALLATION.md).
const OPERATOR_CHOSEN = new Set([
  'INSTALL_PG_URL', 'INSTALL_MONGO_URI', 'VERIFY_PG_URL', 'VERIFY_MONGO_URI',
  // Variables de herramientas externas citadas en la prueba local con contenedores (PostgREST) y en la nota de TLS (Node.js).
  'PGRST_DB_SCHEMAS', 'PGRST_DB_ANON_ROLE', 'PGRST_JWT_SECRET', 'NODE_EXTRA_CA_CERTS',
]);
const CLI_COMMANDS = new Set(['plan', 'install', 'resume', 'verify', 'status']);
const SURFACE = new Set((JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/surface/runtime-surface.fixture.json'), 'utf8')).routes as string[]).map((r) => r.replace(/(.)\/$/, '$1')));
const CORPUS = [
  ...walk(path.join(ROOT, 'projects'), (f) => /\.(ts|tsx|mjs|js|json|example|yaml|yml)$/.test(f) && !f.includes(`${path.sep}__tests__`)),
  ...walk(path.join(ROOT, 'scripts'), (f) => /\.(mjs|js|ts)$/.test(f)),
  ...walk(path.join(ROOT, 'database'), (f) => /\.(mjs|js|ts|json)$/.test(f)),
].map((f) => fs.readFileSync(f, 'utf8')).join('\n') + '\n' + fs.readFileSync(path.join(ROOT, 'render.yaml'), 'utf8');
const knownName = (name: string) => new RegExp(`(?<![A-Z0-9_])${name}(?![A-Z0-9_])`).test(CORPUS);

const slug = (h: string) => h.trim().toLowerCase().replace(/`/g, '').replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
function anchorsOf(text: string): Set<string> {
  const seen = new Map<string, number>(); const out = new Set<string>(); let fence = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    const m = !fence && /^#{1,6}\s+(.*)$/.exec(line); if (!m) continue;
    const base = slug(m[1]!); const n = seen.get(base) ?? 0; seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}
const stripFences = (t: string) => t.replace(/```[\s\S]*?```/g, '');

/** Devuelve la lista de problemas de un documento; `baseDir` resuelve enlaces relativos. */
export function analyze(text: string, baseDir: string, opts: { workspace?: boolean } = {}): string[] {
  const problems: string[] = [];
  const prose = stripFences(text);
  // enlaces
  for (const m of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = m[1]!;
    if (/^(https?:|mailto:)/.test(target)) continue;
    const [p, frag] = target.split('#');
    const file = p ? path.resolve(baseDir, p) : null;
    if (file && !fs.existsSync(file)) { problems.push(`enlace roto: ${target}`); continue; }
    if (frag) {
      const t = file ?? null;
      const content = t ? (fs.statSync(t).isFile() && /\.md$/.test(t) ? fs.readFileSync(t, 'utf8') : '') : text;
      if (!anchorsOf(content).has(decodeURIComponent(frag))) problems.push(`ancla inexistente: ${target}`);
    }
  }
  // comandos npm
  const scripts = opts.workspace ? ALL_SCRIPTS : ROOT_SCRIPTS;
  for (const m of text.matchAll(/npm run ([A-Za-z0-9:_-]+)/g)) if (!scripts.has(m[1]!)) problems.push(`script npm inexistente: ${m[1]}`);
  // instalador y dev: subcomandos y opciones
  // Solo se examinan las opciones que siguen al comando, hasta el cierre del código en línea o el fin de la línea.
  for (const m of text.matchAll(/scripts\/database\/cli\.mjs\s+([a-z]+)/g)) if (!CLI_COMMANDS.has(m[1]!)) problems.push(`subcomando inexistente: ${m[1]}`);
  for (const m of text.matchAll(/(?:scripts\/database\/cli\.mjs|npm run db:[a-z]+)([^`\n]*)/g)) for (const f of m[1]!.matchAll(/(?<![\w-])(--[a-z][a-z-]*)/g)) if (!CLI_FLAGS.has(f[1]!)) problems.push(`opción del instalador inexistente: ${f[1]}`);
  for (const m of text.matchAll(/npm run dev\b([^`\n]*)/g)) for (const f of m[1]!.matchAll(/(?<![\w-])(--[A-Za-z][A-Za-z-]*)/g)) if (!DEV_FLAGS.has(f[1]!)) problems.push(`opción de dev inexistente: ${f[1]}`);
  // variables de entorno en código en línea
  for (const m of text.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)(?:=[^`]*)?`/g)) if (m[1]!.length >= 5 && !OPERATOR_CHOSEN.has(m[1]!) && !knownName(m[1]!)) problems.push(`variable desconocida: ${m[1]}`);
  // rutas
  for (const m of text.matchAll(/`(GET|POST|PUT|PATCH|DELETE) (\/[^`\s]*)`/g)) {
    const r = `${m[1]} ${m[2]!.replace(/(.)\/$/, '$1')}`;
    if (!SURFACE.has(r)) problems.push(`ruta inexistente: ${m[1]} ${m[2]}`);
  }
  // secretos
  for (const m of text.matchAll(/(?:postgres(?:ql)?|mongodb(?:\+srv)?):\/\/[^\s:/@<>]+:([^\s@<>]+)@/g)) {
    if (!/^(contrase(?:ñ|n)a|password|clave|pass|x{3,}|\*+|\.{3})$/i.test(m[1]!)) problems.push('cadena de conexión con contraseña real');
  }
  if (/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/.test(text)) problems.push('token JWT');
  if (/\b(sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})\b/.test(text)) problems.push('clave de API');
  // referencias internas
  const internal = /openspec|AGENTS\.md|CONTRIBUTING|estado-proyecto|dependencias-cambios|coordinaci[oó]n|acreditaci[oó]n|\bCodex\b|\bClaude\b|\bPR #?\d+|\bChanges?\b|\bAPPLY\b|Draft PR|\bC0[0-9]\b/i;
  const hit = internal.exec(text); if (hit) problems.push(`referencia interna: ${hit[0]}`);
  return problems;
}

describe('documentación distribuida', () => {
  for (const f of DELIVERY_DOCS) {
    it(`${f} existe y es válido`, () => {
      expect(fs.existsSync(path.join(ROOT, f))).toBe(true);
      expect(analyze(fs.readFileSync(path.join(ROOT, f), 'utf8'), path.dirname(path.join(ROOT, f)))).toEqual([]);
    });
  }
  for (const f of WORKSPACE_READMES) {
    it(`${f} (README de workspace) es válido`, () => {
      expect(analyze(fs.readFileSync(path.join(ROOT, f), 'utf8'), path.dirname(path.join(ROOT, f)), { workspace: true })).toEqual([]);
    });
  }
  it('README.md enlaza todos los documentos entregados', () => {
    const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
    for (const f of DELIVERY_DOCS.filter((d) => d !== 'README.md')) expect(readme, f).toContain(`(${f})`);
  });
});

describe('controles negativos de la validación documental', () => {
  const base = ROOT;
  const has = (text: string, expected: RegExp) => expect(analyze(text, base).join('\n')).toMatch(expected);
  it('detecta un enlace roto', () => has('[x](docs/no-existe.md)', /enlace roto/));
  it('detecta una ancla inexistente', () => has('[x](INSTALLATION.md#no-existe-esta-ancla)', /ancla inexistente/));
  it('detecta un script npm inexistente', () => has('`npm run inexistente`\n', /script npm inexistente/));
  it('detecta un subcomando del instalador inexistente', () => has('node scripts/database/cli.mjs borrar --store postgres\n', /subcomando inexistente/));
  it('detecta una opción inválida del instalador', () => has('npm run db:plan -- --opcion-falsa x\n', /opción del instalador inexistente/));
  it('detecta una opción inválida de dev', () => has('npm run dev -- --puerto 1\n', /opción de dev inexistente/));
  it('detecta una variable desconocida', () => has('Defina `VARIABLE_INVENTADA_XYZ`.', /variable desconocida/));
  it('detecta una ruta inexistente', () => has('`GET /api/v2/no-existe`', /ruta inexistente/));
  it('detecta una cadena de conexión con contraseña real', () => has('postgres://admin:S3cretoReal@host:5432/db', /contraseña real/));
  it('detecta códigos de proceso en los README técnicos', () => has('El core C05 evalúa', /referencia interna/));
  it('detecta una clave de API', () => has('clave sk-abcdefghijklmnopqrstuvwxyz0123', /clave de API/));
  it('detecta referencias internas', () => { has('Ver openspec/changes', /referencia interna/); has('Se integró en PR #194', /referencia interna/); });
  it('acepta marcadores de posición y rutas con barra final', () => {
    expect(analyze('postgres://usuario:<contraseña>@host/db y `POST /api/v2/orders/`', base)).toEqual([]);
  });
});
