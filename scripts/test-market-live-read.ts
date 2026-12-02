import express from 'express';
import request from 'supertest';
import { createDefaultV2Router } from '../projects/rest-api/options_api/src/bootstrapV2.js';
import { parseConfiguration } from '../projects/rest-api/options_api/src/config/configuration.js';
import { LocalCoreEvaluationProvider } from '../projects/frontend/options-ui/src/features/confluence/coreProvider.js';
import { computeConfluence } from '../projects/frontend/options-ui/src/features/confluence/confluenceAdapter.js';
import { CORE_IDS } from '../projects/frontend/options-ui/src/features/confluence/confluenceTypes.js';

async function main() {
  console.log('================================================================');
  console.log('DEMOSTRACION DE LECTURA DE MERCADO EN SIXSEVEN V2');
  console.log('================================================================\n');

  const datastoreMode = process.env.DATASTORE_MODE || process.env.ACTIVE_DATASTORE || 'POSTGRES_SUPABASE';
  const app = express();
  app.use(express.json());
  
  // 1. Router real de la API V2 (sin rediseño de backend, consume process.env o vacío)
  const v2Router = createDefaultV2Router(parseConfiguration(process.env));
  app.use('/api/v2', v2Router);

  // --- RECORRIDO MINIMO DE LECTURA REAL ---
  console.log('1. RECORRIDO MINIMO DE LECTURA EN LA API EXISTENTE (CONSULTA REAL)');
  console.log(`   [Almacén de destino: ${datastoreMode}]`);
  console.log('------------------------------------------------------------------');

  // 1.1 Cotización
  console.log('-> Consulta 1: Cotización spot (GET /api/v2/market/quotes/AAPL?live=true)');
  const resQuote = await request(app)
    .get('/api/v2/market/quotes/AAPL?live=true')
    .set('x-datastore-mode', datastoreMode);
  console.log(`   Status HTTP: ${resQuote.status}`);
  console.log(`   Header X-Market-Provider: ${resQuote.headers['x-market-provider'] ?? 'no presente'}`);
  console.log(`   Cuerpo:`, JSON.stringify(resQuote.body));

  // 1.2 Velas recientes
  console.log('\n-> Consulta 2: Velas recientes (GET /api/v2/market-data/candles?symbol=AAPL&timeframe=1Day)');
  const resCandles = await request(app)
    .get('/api/v2/market-data/candles?symbol=AAPL&timeframe=1Day')
    .set('x-datastore-mode', datastoreMode);
  console.log(`   Status HTTP: ${resCandles.status}`);
  console.log(`   Header X-Market-Provider: ${resCandles.headers['x-market-provider'] ?? 'no presente'}`);
  console.log(`   Cuerpo:`, JSON.stringify(resCandles.body));

  // 1.3 Cadena de opciones
  console.log('\n-> Consulta 3: Cadena de opciones (GET /api/v2/market/chain/AAPL?live=true&spotCents=22500)');
  const resChain = await request(app)
    .get('/api/v2/market/chain/AAPL?live=true&spotCents=22500')
    .set('x-datastore-mode', datastoreMode);
  console.log(`   Status HTTP: ${resChain.status}`);
  console.log(`   Header X-Market-Provider: ${resChain.headers['x-market-provider'] ?? 'no presente'}`);
  console.log(`   Cuerpo:`, JSON.stringify(resChain.body));

  // 1.4 Feeds para Cores
  console.log('\n-> Consulta 4: Feeds externos para cores (GET /api/v2/core-feeds/AAPL)');
  const resFeeds = await request(app)
    .get('/api/v2/core-feeds/AAPL')
    .set('x-datastore-mode', datastoreMode);
  console.log(`   Status HTTP: ${resFeeds.status}`);
  console.log(`   Cuerpo:`, JSON.stringify(resFeeds.body));

  // --- COMPROBACION DE BLOQUEO Y REQUISITOS ---
  console.log('\n2. DIAGNOSTICO DE CREDENCIALES Y CONEXIONES AUTORIZADAS');
  console.log('--------------------------------------------------------');
  const hasPgPool = Boolean(process.env.SUPABASE_DB_URL || process.env.DATABASE_URL || process.env.PGURL);
  const hasSupabaseRest = Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
  const hasMongo = Boolean(process.env.MONGODB_URI);
  const hasAlpacaKeys = Boolean(process.env.ALPACA_API_KEY_ID && process.env.ALPACA_API_SECRET_KEY);
  const hasFinnhubKey = Boolean(process.env.FINNHUB_API_KEY);

  console.log('Conexión a almacén activo (Inversions_LSW):');
  console.log(`  - PostgREST (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY): ${hasSupabaseRest ? 'CONFIGURADO' : 'NO CONFIGURADO'}`);
  console.log(`  - Pool PostgreSQL nativo (SUPABASE_DB_URL / PGURL): ${hasPgPool ? 'CONFIGURADO' : 'NO CONFIGURADO'}`);
  console.log(`  - MongoDB (MONGODB_URI): ${hasMongo ? 'CONFIGURADO' : 'NO CONFIGURADO'}`);
  if (!hasPgPool && !hasSupabaseRest && !hasMongo) {
    console.log('  -> Estado: ALMACEN NO CONFIGURADO. La API falla cerrado con 503 STORE_UNAVAILABLE sin inventar datos.');
  } else {
    console.log('  -> Estado: Almacén detectado en entorno.');
  }

  console.log('\nCredenciales de proveedores de mercado:');
  console.log(`  - Alpaca Market Data (BARS, QUOTE, OPTION_CHAIN, NEWS): ${hasAlpacaKeys ? 'CONFIGURADAS EN ENTORNO' : 'NO DETECTADAS EN ENTORNO (requiere carga en BD o env)'}`);
  console.log(`  - Finnhub (FUNDAMENTALS): ${hasFinnhubKey ? 'CONFIGURADA EN ENTORNO' : 'NO DETECTADA EN ENTORNO (requiere carga en BD o env)'}`);
  if (!hasAlpacaKeys || !hasFinnhubKey) {
    console.log('  -> Estado: Faltan credenciales externas autorizadas. La API falla cerrado con 503 CREDENTIALS_MISSING (cero fallback silencioso).');
  }

  // --- VERIFICACION DE ALIMENTACION A LOS TRES MODOS Y SIETE CORES ---
  console.log('\n3. VERIFICACION DE ALIMENTACION A LOS TRES MODOS Y SIETE CORES');
  console.log('   (Evaluación analítica con modelo de datos representativo)');
  console.log('------------------------------------------------------------------');
  const provider = new LocalCoreEvaluationProvider();
  const asOf = '2026-11-19T18:00:00.000Z';
  const evaluatedAt = '2026-11-19T18:00:01.000Z';

  // 60 velas representativas
  const candlesList = [];
  const baseTime = Date.parse(asOf);
  for (let i = 59; i >= 0; i--) {
    const t = new Date(baseTime - i * 86400000);
    const close = 220 + (60 - i) * 0.12;
    candlesList.push({
      timestamp: t.toISOString(),
      time: Math.floor(t.getTime() / 1000),
      open: close - 0.5,
      high: close + 1.2,
      low: close - 1.0,
      close,
      volume: 45000000 + (60 - i) * 10000,
    });
  }

  // 3.1 Evaluación con datos de mercado provistos (cuando F1 y credenciales estén cargadas)
  console.log('3.1 Comportamiento esperado con datos de mercado recibidos (AAPL, corte 2026-11-19):');
  const reqAvailable = {
    symbol: 'AAPL',
    strategy: 'CASH_SECURED_PUT',
    asOf,
    evaluatedAt,
    candles: {
      bars: candlesList,
      timeframe: '1Day',
      source: 'ALPACA',
      asOf,
    },
    spot: {
      price: 227.5,
      source: 'ALPACA_LIVE_FEED',
      observedAt: asOf,
    },
    option: {
      symbol: 'AAPL261218P00225000',
      optionType: 'PUT',
      strike: 225,
      expirationDate: '2026-12-18',
      bid: 4.1,
      ask: 4.3,
      mid: 4.2,
      iv: 0.27,
      delta: -0.48,
      source: 'ALPACA_LIVE_FEED',
      observedAt: asOf,
    },
    supplementary: {
      FUNDAMENTAL: {
        provider: 'FINNHUB',
        asOf,
        peRatio: 28.5,
        debtToEquity: 1.2,
      },
    },
  };

  const resultsAvailable = await provider.evaluate(reqAvailable as any);
  const confluenceAvailable = computeConfluence(resultsAvailable, CORE_IDS, {}, { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf });

  console.log(`   -> Estado de confluencia: ${confluenceAvailable.state}`);
  console.log(`   -> Porcentaje de confluencia: ${confluenceAvailable.confluencePct ?? 'N/A'}% (${confluenceAvailable.label})`);
  console.log(`   -> Cores evaluados individualmente:`);
  for (const r of resultsAvailable) {
    console.log(`      * [${r.coreId}]: status=${r.status}, score=${r.score.toFixed(3)}, asOf=${r.asOf}`);
  }

  // 3.2 Degradación determinista cuando los datos de mercado no están disponibles (503 actual)
  console.log('\n3.2 Degradación determinista ante indisponibilidad (UNAVAILABLE / 503 STORE_UNAVAILABLE):');
  const reqUnavailable = {
    symbol: 'AAPL',
    strategy: 'CASH_SECURED_PUT',
    asOf,
    evaluatedAt,
    candles: {
      bars: candlesList,
      timeframe: '1Day',
      source: 'FALLBACK',
      asOf,
    },
    spot: null,
    option: null,
  };

  const resultsUnavailable = await provider.evaluate(reqUnavailable as any);
  const confluenceUnavailable = computeConfluence(resultsUnavailable, CORE_IDS, {}, { symbol: 'AAPL', strategy: 'CASH_SECURED_PUT', asOf });

  console.log(`   -> Estado de confluencia: ${confluenceUnavailable.state}`);
  console.log(`   -> Cores neutralizados sin datos: ${confluenceUnavailable.neutralizedCount} de 7`);
  for (const r of resultsUnavailable) {
    console.log(`      * [${r.coreId}]: status=${r.status}, score=${r.score.toFixed(3)}, limitations=${r.limitations?.join('; ') || 'ninguna'}`);
  }

  console.log('\n================================================================');
  console.log('DEMOSTRACION CONCLUIDA EXITOSAMENTE');
  console.log('================================================================');
}

main().catch(console.error);
