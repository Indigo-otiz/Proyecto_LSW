/**
 * Fixtures locales para DATOS_DE_MERCADO estructurando las 10 capacidades.
 * Utilizado para pruebas sintéticas de persistencia local en PostgreSQL y MongoDB.
 */

export const TEN_CAPABILITIES_CONFIG: Record<string, { label: string; defaultProvider: string; supported: string[] }> = {
  OPTION_CHAIN: {
    label: 'Cadena de Opciones',
    defaultProvider: 'ALPACA',
    supported: ['ALPACA', 'WEBULL'],
  },
  QUOTE: {
    label: 'Cotización Spot Subyacente',
    defaultProvider: 'ALPACA',
    supported: ['ALPACA', 'FINNHUB', 'WEBULL'],
  },
  GREEKS: {
    label: 'Griegas y Volatilidad Implícita (IV)',
    defaultProvider: 'ALPACA',
    supported: ['ALPACA', 'WEBULL'],
  },
  BARS: {
    label: 'Velas Históricas OHLCV (gráficos)',
    defaultProvider: 'ALPACA',
    supported: ['ALPACA'],
  },
  CORPORATE_ACTIONS: {
    label: 'Eventos Corporativos (Dividendos / Earnings)',
    defaultProvider: 'FINNHUB',
    supported: ['FINNHUB'],
  },
  CONTRACT: {
    label: 'Especificaciones de Contrato OCC',
    defaultProvider: 'ALPACA',
    supported: ['ALPACA'],
  },
  FUNDAMENTALS: {
    label: 'Métricas Fundamentales',
    defaultProvider: 'SEC_EDGAR',
    supported: ['SEC_EDGAR', 'FINNHUB'],
  },
  NEWS: {
    label: 'Noticias',
    defaultProvider: 'ALPACA',
    supported: ['ALPACA', 'FINNHUB'],
  },
  OPTION_VOLUME_HISTORY: {
    label: 'Volumen Histórico por Contrato de Opciones',
    defaultProvider: 'ALPACA',
    supported: ['ALPACA'],
  },
  MACRO_SERIES: {
    label: 'Series Macroeconómicas (FRED)',
    defaultProvider: 'FRED',
    supported: ['FRED'],
  },
};

export const SEED_MARKET_PROVIDERS_MONGO = [
  {
    code: 'ALPACA',
    displayName: 'Alpaca Market Data',
    enabled: true,
    adapterKey: 'alpaca-adapter',
    capabilities: ['OPTION_CHAIN', 'QUOTE', 'GREEKS', 'BARS', 'CONTRACT', 'NEWS', 'OPTION_VOLUME_HISTORY'],
    connectionConfig: {
      apiKey: 'SYNTHETIC_ALPACA_KEY',
      secretKey: 'SYNTHETIC_ALPACA_SECRET',
      baseUrl: 'https://data.alpaca.markets',
    },
  },
  {
    code: 'WEBULL',
    displayName: 'Webull OpenAPI Sandbox',
    enabled: true,
    adapterKey: 'webull-adapter',
    capabilities: ['OPTION_CHAIN', 'QUOTE', 'GREEKS'],
    connectionConfig: {
      apiKey: 'SYNTHETIC_WEBULL_KEY',
      secretKey: 'SYNTHETIC_WEBULL_SECRET',
      baseUrl: 'https://openapi-paper.webull.com',
    },
  },
  {
    code: 'FINNHUB',
    displayName: 'Finnhub Market Data',
    enabled: true,
    adapterKey: 'finnhub-adapter',
    capabilities: ['QUOTE', 'FUNDAMENTALS', 'CORPORATE_ACTIONS', 'NEWS'],
    connectionConfig: {
      apiKey: 'SYNTHETIC_FINNHUB_KEY',
      baseUrl: 'https://finnhub.io/api/v1',
    },
  },
  {
    code: 'SEC_EDGAR',
    displayName: 'SEC EDGAR (Métricas Fundamentales)',
    enabled: true,
    adapterKey: 'sec-edgar-adapter',
    capabilities: ['FUNDAMENTALS'],
    connectionConfig: {
      authType: 'PUBLIC_NO_AUTH',
      contact: '<contacto-autorizado-pendiente>',
    },
  },
  {
    code: 'FRED',
    displayName: 'FRED (Federal Reserve Economic Data)',
    enabled: true,
    adapterKey: 'fred-adapter',
    capabilities: ['MACRO_SERIES'],
    connectionConfig: {
      apiKey: 'SYNTHETIC_FRED_KEY',
      baseUrl: 'https://api.stlouisfed.org/fred',
    },
  },
];
