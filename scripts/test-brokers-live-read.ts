/**
 * SIXSEVEN V2 - Verificación y Diagnóstico de Conexión a Brokers Reales
 * 
 * Evalúa la conectividad en vivo con los tres brokers configurables:
 * 1. Alpaca Paper REST API (https://paper-api.alpaca.markets)
 * 2. Webull OpenAPI Sandbox (https://api.sandbox.webull.com)
 * 3. Interactive Brokers (TWS Socket 7497 / Client Portal Gateway 5000)
 * 
 * Ejecución:
 *   npx tsx scripts/test-brokers-live-read.ts
 */

import net from 'node:net';

interface BrokerCheckResult {
  broker: string;
  status: 'ONLINE' | 'OFFLINE' | 'UNCONFIGURED' | 'AUTH_ERROR';
  accountNumber?: string;
  totalCashUSD?: number;
  buyingPowerUSD?: number;
  currency?: string;
  message: string;
}

async function checkAlpaca(): Promise<BrokerCheckResult> {
  const keyId = process.env.APCA_API_KEY_ID || process.env.ALPACA_API_KEY_ID;
  const secretKey = process.env.APCA_API_SECRET_KEY || process.env.ALPACA_API_SECRET_KEY;

  if (!keyId || !secretKey) {
    return {
      broker: 'Alpaca Paper (REST)',
      status: 'UNCONFIGURED',
      message: 'Faltan variables APCA_API_KEY_ID / APCA_API_SECRET_KEY en el entorno.',
    };
  }

  try {
    const res = await fetch('https://paper-api.alpaca.markets/v2/account', {
      headers: {
        'APCA-API-KEY-ID': keyId,
        'APCA-API-SECRET-KEY': secretKey,
      },
    });

    if (res.ok) {
      const data = await res.json() as any;
      const cash = parseFloat(data.cash);
      const buyingPower = parseFloat(data.buying_power);
      return {
        broker: 'Alpaca Paper (REST)',
        status: 'ONLINE',
        accountNumber: data.account_number,
        totalCashUSD: Number.isFinite(cash) ? cash : undefined,
        buyingPowerUSD: Number.isFinite(buyingPower) ? buyingPower : undefined,
        currency: data.currency || 'USD',
        message: `Conectado exitosamente a Alpaca Paper (${data.status}).`,
      };
    } else {
      const errText = await res.text().catch(() => '');
      return {
        broker: 'Alpaca Paper (REST)',
        status: 'AUTH_ERROR',
        message: `Alpaca rechazó las credenciales (HTTP ${res.status}): ${errText}`,
      };
    }
  } catch (err: any) {
    return {
      broker: 'Alpaca Paper (REST)',
      status: 'OFFLINE',
      message: `Error de red al consultar Alpaca: ${err.message}`,
    };
  }
}

async function checkWebull(): Promise<BrokerCheckResult> {
  const appKey = process.env.WEBULL_APP_KEY;
  const appSecret = process.env.WEBULL_APP_SECRET;

  if (!appKey || !appSecret) {
    return {
      broker: 'Webull Financial (OpenAPI Sandbox)',
      status: 'UNCONFIGURED',
      message: 'Faltan variables WEBULL_APP_KEY / WEBULL_APP_SECRET en el entorno.',
    };
  }

  try {
    const { WebullSandboxService } = await import(
      '../projects/rest-api/options_api/src/adapters/brokers/webull/webullSandboxService.js'
    );
    const service = WebullSandboxService.getInstance();
    const result = await service.detectAccount(appKey, appSecret);

    return {
      broker: 'Webull Financial (OpenAPI Sandbox)',
      status: 'ONLINE',
      accountNumber: result.accountNumber,
      totalCashUSD: result.totalCashUSD,
      buyingPowerUSD: result.buyingPowerUSD,
      currency: result.currency || 'USD',
      message: 'Conectado exitosamente a Webull OpenAPI Sandbox.',
    };
  } catch (err: any) {
    return {
      broker: 'Webull Financial (OpenAPI Sandbox)',
      status: 'AUTH_ERROR',
      message: `Fallo de validación en Webull Sandbox: ${err.message}`,
    };
  }
}

function probeTcpPort(host: string, port: number, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let resolved = false;

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => {
      resolved = true;
      socket.destroy();
      resolve(true);
    });
    socket.once('timeout', () => {
      if (!resolved) {
        resolved = true;
        socket.destroy();
        resolve(false);
      }
    });
    socket.once('error', () => {
      if (!resolved) {
        resolved = true;
        resolve(false);
      }
    });
    socket.connect(port, host);
  });
}

async function checkIbkr(): Promise<BrokerCheckResult[]> {
  const results: BrokerCheckResult[] = [];
  const twsHost = process.env.IBKR_TWS_HOST || '127.0.0.1';
  const twsPort = parseInt(process.env.IBKR_TWS_PORT || '7497', 10);
  const gatewayUrl = process.env.IBKR_GATEWAY_URL || 'http://localhost:5000';

  // 1. Probar canal TWS Socket
  const twsReachable = await probeTcpPort(twsHost, twsPort);
  if (twsReachable) {
    results.push({
      broker: `IBKR TWS Socket (${twsHost}:${twsPort})`,
      status: 'ONLINE',
      message: `Puerto TCP ${twsPort} activo. TWS o IB Gateway está escuchando conexiones de socket.`,
    });
  } else {
    results.push({
      broker: `IBKR TWS Socket (${twsHost}:${twsPort})`,
      status: 'OFFLINE',
      message: `Puerto ${twsPort} cerrado. Asegúrate de tener abierta la aplicación TWS con API Socket habilitado.`,
    });
  }

  // 2. Probar canal Client Portal Gateway
  try {
    let gatewayPort = 5000;
    let gatewayHost = '127.0.0.1';
    try {
      const parsed = new URL(gatewayUrl);
      gatewayHost = parsed.hostname;
      gatewayPort = parseInt(parsed.port || (parsed.protocol === 'https:' ? '443' : '80'), 10);
    } catch {}

    const gatewayPortOpen = await probeTcpPort(gatewayHost, gatewayPort);
    if (gatewayPortOpen) {
      results.push({
        broker: `IBKR Client Portal Gateway (${gatewayUrl})`,
        status: 'ONLINE',
        message: `Gateway HTTP activo en ${gatewayHost}:${gatewayPort}. Sesión disponible para verificación.`,
      });
    } else {
      results.push({
        broker: `IBKR Client Portal Gateway (${gatewayUrl})`,
        status: 'OFFLINE',
        message: `Gateway no detectado en ${gatewayHost}:${gatewayPort}. Inicia el gateway con scripts/iniciar-ibkr-gateway.bat si usas este canal.`,
      });
    }
  } catch (err: any) {
    results.push({
      broker: `IBKR Client Portal Gateway (${gatewayUrl})`,
      status: 'OFFLINE',
      message: `Error sondeando Gateway: ${err.message}`,
    });
  }

  return results;
}

async function main() {
  console.log('=================================================================');
  console.log('   SIXSEVEN V2 - Verificación de Conectividad con Brokers Reales');
  console.log('=================================================================\n');

  console.log('1. Verificando Alpaca Paper...');
  const alpaca = await checkAlpaca();
  printResult(alpaca);

  console.log('2. Verificando Webull OpenAPI Sandbox...');
  const webull = await checkWebull();
  printResult(webull);

  console.log('3. Verificando Interactive Brokers (TWS y Gateway)...');
  const ibkrChecks = await checkIbkr();
  for (const check of ibkrChecks) {
    printResult(check);
  }

  console.log('=================================================================');
  console.log('Diagnóstico finalizado. Para sincronizar tu saldo en la UI, abre:');
  console.log('  -> Pestaña "Conexiones Brokers"');
  console.log('  -> Usa el botón ⚡ Sincronizar Saldo correspondiente a tu broker.');
  console.log('=================================================================');
}

function printResult(res: BrokerCheckResult) {
  const icon = res.status === 'ONLINE' ? '🟢' : res.status === 'AUTH_ERROR' ? '🔴' : res.status === 'OFFLINE' ? '⚪' : '🟡';
  console.log(`  ${icon} [${res.status}] ${res.broker}`);
  console.log(`     Detalle: ${res.message}`);
  if (res.accountNumber) {
    console.log(`     Cuenta detectada: ${res.accountNumber}`);
  }
  if (res.totalCashUSD !== undefined) {
    console.log(`     Saldo efectivo: $${res.totalCashUSD.toLocaleString('en-US', { minimumFractionDigits: 2 })} ${res.currency || 'USD'}`);
  }
  if (res.buyingPowerUSD !== undefined) {
    console.log(`     Poder de compra: $${res.buyingPowerUSD.toLocaleString('en-US', { minimumFractionDigits: 2 })} ${res.currency || 'USD'}`);
  }
  console.log('');
}

main().catch((err) => {
  console.error('Error general en el diagnóstico de brokers:', err);
  process.exit(1);
});
