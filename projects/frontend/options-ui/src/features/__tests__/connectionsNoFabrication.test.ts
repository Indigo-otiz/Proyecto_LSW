import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Lectura estática (como zeroTransmission): ninguna pantalla fabrica cuentas, saldos ni éxitos sin respuesta real.
const src = (p: string) => readFileSync(resolve(process.cwd(), 'src', p), 'utf8'); // vitest corre desde options-ui

describe('verificaciones visuales sin respuesta real (D0-10, W-PREFLIGHT-UI)', () => {
  it('IBKR ya no fabrica cuenta DU…, saldo de $1 000 000 ni «Modo Sandbox Verificado»', () => {
    const c = src('screens/ConnectionsView.tsx');
    expect(c).not.toMatch(/Math\.random\(\)[\s\S]{0,40}DU|DU\$\{Math/);
    expect(c).not.toMatch(/setNewCashUSD\('1000000'\)/);
    expect(c).not.toMatch(/Modo Sandbox Verificado/);
    expect(c).not.toMatch(/\$1M/);
  });

  it('Webull no inventa saldo ni número de cuenta de respaldo', () => {
    const c = src('screens/ConnectionsView.tsx');
    expect(c).not.toMatch(/totalCashUSD \|\| 100000/);
    expect(c).not.toMatch(/\|\| `WB-SANDBOX-/);
  });

  it('ConnectionsView invoca api.detectIbkrAccount y maneja fallo sin fabricar saldo', () => {
    const c = src('screens/ConnectionsView.tsx');
    expect(c).toMatch(/api\.detectIbkrAccount/);
    expect(c).toMatch(/handleDetectIbkr/);
    expect(c).toMatch(/Sincronizar Saldo IBKR/);
    expect(c).not.toMatch(/handleDetectIbkr[\s\S]{0,100}setNewCashUSD\(['"]\d+/);
  });

  it('ninguna pantalla sustituye la cuenta por la primera de la lista ni por un UUID de respaldo', () => {
    for (const f of ['components/PreflightModal.tsx', 'components/Header.tsx', 'screens/PortfolioView.tsx', 'context/AppContext.tsx', 'screens/AuthScreen.tsx']) {
      const c = src(f);
      expect(c, f).not.toMatch(/brokerAccounts\??\.\[0\]/);
      expect(c, f).not.toMatch(/PA3K4YPRARNW/);
      expect(c, f).not.toMatch(/a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11|b0eebc99-9c0b-4ef8-bb6d-6bb9bd380a22|c0eebc99-9c0b-4ef8-bb6d-6bb9bd380a33/);
    }
  });

  it('un pedido ACCEPTED no se muestra como «fill contabilizado»', () => {
    expect(src('services/api.ts')).not.toMatch(/o\.status === 'FILLED' \|\| o\.status === 'ACCEPTED'/);
  });
});
