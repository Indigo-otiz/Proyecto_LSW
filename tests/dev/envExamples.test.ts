// Ejemplos de entorno (C4): solo documentación de configuración; sin secretos y sin cambiar las variables activas existentes.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..', '..');
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const SECRET = /(?:eyJ[A-Za-z0-9_-]{10,}|postgres(?:ql)?:\/\/[^\s:@]+:[^\s@]+@|mongodb(?:\+srv)?:\/\/[^\s:@]+:[^\s@]+@|sk-[A-Za-z0-9]{10,}|AKIA[A-Z0-9]{8,})/;
const active = (text: string) => text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));

describe('ejemplos de entorno', () => {
  it('options_api/.env.example: variables activas bien formadas, documentación de perfiles y de credenciales, sin secretos', () => {
    const text = read('projects/rest-api/options_api/.env.example');
    expect(active(text).every((l) => /^[A-Z][A-Z0-9_]*=/.test(l))).toBe(true);
    expect(text).not.toMatch(SECRET);
    for (const word of ['F2A_PERSISTENCE', 'CONTRACT_ONLY', 'SESSION_SIGNING_KEY', 'CREDENTIAL_ENCRYPTION_KEY', 'INSTALL_PG_URL', 'INSTALL_MONGO_URI', 'SUPABASE_ENABLED', 'MONGODB_ENABLED', 'ALPACA_ENABLED', 'IBKR_ENABLED', 'WEBULL_ENABLED']) expect(text).toContain(word);
    expect(text).not.toMatch(/^SIXSEVEN_INSTALL/m);
  });
  it('options_api/.env.example conserva el perfil CONTRACT_ONLY y los valores actuales', () => {
    const lines = active(read('projects/rest-api/options_api/.env.example'));
    for (const l of ['NODE_ENV=development', 'PORT=3000', 'HOST=127.0.0.1', 'INTEGRATION_PROFILE=CONTRACT_ONLY', 'SUPABASE_ENABLED=false', 'MONGODB_ENABLED=false', 'ALPACA_ENABLED=false', 'IBKR_ENABLED=false', 'WEBULL_ENABLED=false', 'JSON_PAYLOAD_MAX_BYTES=1048576']) expect(lines).toContain(l);
  });
  it('options-ui/.env.example no tiene variables activas ni secretos y documenta el proxy', () => {
    const text = read('projects/frontend/options-ui/.env.example');
    expect(active(text)).toEqual([]);
    expect(text).not.toMatch(SECRET);
    expect(text).toContain('SIXSEVEN_API_PROXY'); expect(text).toContain('VITE_API_URL'); expect(text).toContain('SOLO en este archivo');
  });
});
