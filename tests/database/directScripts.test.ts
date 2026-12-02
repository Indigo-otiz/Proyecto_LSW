// Scripts de preparacion directa: coherencia con el paquete canonico, seguridad estatica y distribucion. No requiere bases de datos.
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
// @ts-expect-error módulo .mjs sin tipos
import { buildAll, MONGO_FILE, OUT_DIR, POSTGRES_FILE } from '../../scripts/direct-scripts/generate.mjs';

const ROOT = process.cwd();
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const files = buildAll() as Record<string, string>;
const onDisk = (n: string) => fs.readFileSync(path.join(ROOT, OUT_DIR, n), 'utf8');
const sql = files[POSTGRES_FILE]!; const js = files[MONGO_FILE]!;

describe('scripts directos: coherencia con el paquete canónico', () => {
  it('los archivos de database/direct coinciden byte a byte con la generación (regenerar con --write)', () => {
    for (const [n, t] of Object.entries(files)) expect(onDisk(n), n).toBe(t);
  });
  it('release.json y SHA256SUMS.txt describen exactamente los dos scripts', () => {
    const rel = JSON.parse(onDisk('release.json'));
    expect(rel.files.map((f: { name: string }) => f.name)).toEqual([POSTGRES_FILE, MONGO_FILE]);
    for (const f of rel.files) { expect(f.sha256).toBe(sha(fs.readFileSync(path.join(ROOT, OUT_DIR, f.name)))); expect(onDisk('SHA256SUMS.txt')).toContain(`${f.sha256}  ${f.name}`); }
    expect(rel.packageVersion).toBe(JSON.parse(fs.readFileSync(path.join(ROOT, 'database/manifest.json'), 'utf8')).version);
  });
  it('--check pasa y detecta una alteración', () => {
    const run = () => execFileSync('node', ['scripts/direct-scripts/generate.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
    expect(run()).toMatch(/coherentes/);
  });
  it('--export copia los mismos bytes (repositorio y carpeta de distribución equivalen)', () => {
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'sixseven-direct-'));
    try {
      execFileSync('node', ['scripts/direct-scripts/generate.mjs', '--export', dest], { cwd: ROOT });
      for (const n of [...Object.keys(files), 'README.md']) expect(sha(fs.readFileSync(path.join(dest, n))), n).toBe(sha(fs.readFileSync(path.join(ROOT, OUT_DIR, n))));
    } finally { fs.rmSync(dest, { recursive: true, force: true }); }
  });
  it('el README de distribución es autocontenido: sin enlaces relativos', () => {
    const readme = onDisk('README.md');
    for (const m of readme.matchAll(/\]\(([^)\s]+)\)/g)) expect(m[1], 'enlace relativo en el README de distribución').toMatch(/^https:\/\//);
    expect(readme).toMatch(/copia/i);
    expect(readme).toMatch(/current_database\(\)[^.]*todos/i);
  });
  it('la generación es determinista', () => { expect(buildAll()).toEqual(files); });
});

describe('scripts directos: seguridad estática', () => {
  it('no contienen credenciales, cadenas de conexión ni claves', () => {
    for (const t of [sql, js]) {
      expect(t).not.toMatch(/(postgres(?:ql)?|mongodb(?:\+srv)?):\/\//i);
      expect(t).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[A-Za-z0-9_-]{20,}\.|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}/);
      expect(t.replace(/password_hash|"authType"[ :]+"API_KEY"/g, '')).not.toMatch(/password|passwd|api[_-]?key/i);
    }
  });
  it('no nombran infraestructura del equipo ni nombres obligatorios de usuarios o bases', () => {
    for (const t of [sql, js]) expect(t).not.toMatch(/Inversions|Cluster-Inversions|sixseven_install\b|sixseven_app\b|sixseven_entrega/i);
  });
  it('no usan operaciones destructivas ni debilitan RLS, permisos o TLS', () => {
    expect(sql).not.toMatch(/\bDROP\s+(TABLE|SCHEMA|DATABASE|ROLE|POLICY)\b|\bTRUNCATE\s+TABLE\b|\bDELETE\s+FROM\b|DISABLE ROW LEVEL SECURITY|GRANT\s+ALL[^;]*TO\s+(PUBLIC|anon|authenticated)\b|CREATE\s+(ROLE|USER)\b|CREATE\s+POLICY/i);
    expect(js).not.toMatch(/dropDatabase|\.drop\(|deleteMany|createUser|grantRolesToUser|tlsAllowInvalid|tls\s*[:=]\s*false/i);
  });
  it('exigen confirmación explícita del destino antes de escribir', () => {
    expect(sql.indexOf('Confirmacion de destino incorrecta')).toBeLessThan(sql.indexOf('CREATE SCHEMA sixseven_installation'));
    expect(sql).toContain('<BASE>');
    expect(js.indexOf('Confirmacion incorrecta')).toBeLessThan(js.indexOf('createCollection'));
    expect(js).toContain("const DATABASE_NAME = 'CAMBIE_POR_EL_NOMBRE_DE_SU_BASE'");
    expect(js).toContain("const CONFIRMACION = 'CAMBIE_ESTE_TEXTO'");
  });
  it('PostgreSQL: una sola transacción y COMPLETE solo después de la comprobación integral', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1); expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.indexOf("sixseven_check$;")).toBeLessThan(sql.indexOf("SET phase = 'COMPLETE'"));
    expect(sql).toContain("'SCHEMA');"); // el registro se crea en SCHEMA, nunca directamente en COMPLETE
  });
  it('MongoDB: COMPLETE solo después de comprobar estructura y semillas; el bloqueo se libera siempre', () => {
    expect(js.indexOf("phase: 'COMPLETE'")).toBeGreaterThan(js.indexOf('La comprobacion previa a COMPLETE fallo'));
    expect(js).toContain('finally');
    expect(js.match(/phase: 'COMPLETE'/g)).toHaveLength(1);
  });
  it('no incluyen datos operativos ni los SQL históricos', () => {
    expect(sql).not.toMatch(/INSERT INTO public\.f2a_(users|broker|order|sync)/);
    expect(sql).not.toMatch(/\b00[2-9]_|migrateMongoProviders/);
  });
});
