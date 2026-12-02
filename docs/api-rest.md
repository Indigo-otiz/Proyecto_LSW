# API REST

Base: `http://127.0.0.1:3000` (puerto `PORT`, 3000 por defecto). Durante `npm run dev` la interfaz reenvía `/api` al API mediante el proxy de Vite. Los contratos de intercambio están en [docs/api](api/README.md) ([OpenAPI](api/openapi.json), [schemas](api/schemas.json), [ejemplos](api/contract-examples.json)); las peticiones de ejemplo, en [health.http](../projects/rest-api/options_api/requests/health.http).

## Convenciones

- Todas las respuestas llevan un `requestId` y una envoltura uniforme de éxito o error; los errores no exponen credenciales ni cadenas de conexión.
- Cuerpo JSON máximo: `JSON_PAYLOAD_MAX_BYTES` (1 MiB por defecto).
- **Almacén de datos:** las rutas que leen o escriben datos persistentes aceptan la cabecera `X-Datastore-Mode` con `POSTGRES_SUPABASE` o `MONGODB`; cada almacén es independiente.
- **Sesiones:** con `SESSION_SIGNING_KEY` configurada, las rutas de cuentas exigen un token firmado y vigente; sin ella el API opera en modo local no verificado ([configuración](configuracion.md)).
- `GET /api/v1/health` es un estado de **proceso**: `UP` no verifica bases de datos, proveedores ni brokers.
- Las capacidades sin implementar o sin datos responden como no disponibles, con su motivo, en lugar de valores inventados.

## Rutas existentes

Lista del router por defecto (84 rutas). Algunas se registran solo si la configuración aporta sus dependencias; que una ruta exista **no** acredita que la función completa opere: requiere sus credenciales y servicios externos.

### Estado

- `GET /api/v1/health`
- `GET /api/v2/health`

### Autenticación, sesiones y cuentas de broker

- `POST /api/v2/auth/register`, `POST /api/v2/auth/login`, `POST /api/v2/auth/bilateral`, `POST /api/v2/auth/verify`
- `GET /api/v2/auth/sessions/:id`, `DELETE /api/v2/auth/sessions/:id`
- `GET /api/v2/auth/accounts`, `POST /api/v2/auth/accounts`, `DELETE /api/v2/auth/accounts/:accountId`
- `POST /api/v2/auth/accounts/:accountId/verify`, `GET /api/v2/auth/accounts/:accountId/verification`, `GET /api/v2/auth/accounts/:accountId/analysis-evidence`
- `POST /api/v2/auth/accounts/clear-defaults`, `POST /api/v2/auth/seed-demo-accounts`

### Catálogos, proveedores y datos de mercado

- `GET /api/v2/catalogs`, `GET /api/v2/catalogs/:key`
- `GET /api/v2/market/providers`, `GET /api/v2/market/capabilities`, `POST /api/v2/market/capabilities/active`, `POST /api/v2/market/providers/:code/credentials`
- `GET /api/v2/market/catalogs`, `GET /api/v2/market/catalogs/:key`
- `GET /api/v2/market/quotes/:symbol`, `GET /api/v2/market/spot/:symbol`, `GET /api/v2/market/chain/:underlying`, `GET /api/v2/market/core-feeds/:symbol`
- `GET /api/v2/market-data/candles`, `GET /api/v2/core-feeds/:symbol`

### Estrategias, simulaciones y cores

- `POST /api/v2/csp/calculate`, `POST /api/v2/csp/snapshots`, `GET /api/v2/csp/snapshots/:id`
- `POST /api/v2/cc/calculate`, `POST /api/v2/cc/snapshots`, `GET /api/v2/cc/snapshots/:id`, `GET /api/v2/cc/snapshots/owner/:ownerRef`
- `GET /api/v2/simulations`, `GET /api/v2/simulations/:id`, `POST /api/v2/simulations`, `POST /api/v2/simulations/calculate`
- `GET /api/v2/backtests/contracts`, `POST /api/v2/backtests/run`, `POST /api/v2/backtests/auto`
- `POST /api/v2/cores/evaluate/ia`, `POST /api/v2/cores/ia/ask`, `POST /api/v2/cores/ia/evaluate`

### Órdenes y brokers (solo PAPER)

- Intenciones de orden: `POST /api/v2/orders/intents`, `GET /api/v2/orders/intents`, `GET /api/v2/orders/intents/:clientOrderId`, `GET /api/v2/orders/intents/by-id/:intentId`, `POST /api/v2/orders/intents/:intentId/confirm`, `POST /api/v2/orders/intents/:intentId/submit`, `POST /api/v2/orders/intents/:intentId/reconcile`, `POST /api/v2/orders/intents/:intentId/cancel`
- Órdenes CSP/CC: `GET /api/v2/orders`, `POST /api/v2/orders`, `POST /api/v2/orders/csp`, `GET /api/v2/orders/csp/:id`, `POST /api/v2/orders/cc/orders`, `POST /api/v2/orders/cc/orders/:intentId/reconcile`, `POST /api/v2/orders/cc/detect-account`
- Brokers: `GET /api/v2/brokers/alpaca/account`, `POST /api/v2/brokers/alpaca/orders`, `POST /api/v2/brokers/alpaca/orders/:intentId/reconcile`, `POST /api/v2/brokers/webull/detect-account`, `POST /api/v2/brokers/webull/orders`, `POST /api/v2/brokers/webull/orders/:intentId/reconcile`, `GET /api/v2/brokers/ibkr/status`, `POST /api/v2/brokers/ibkr/detect-account`, `POST /api/v2/brokers/ibkr/orders`, `POST /api/v2/brokers/ibkr/orders/:intentId/reconcile`
- `GET /api/v2/trading/summary/:accountId`, `POST /api/v2/trading/reconcile/:accountId`

La transmisión real de órdenes está **deshabilitada por defecto** y solo admite destinos PAPER/sandbox; se habilita únicamente con configuración expresa del servidor ([configuración](configuracion.md)). El estado de una orden persistida depende del almacén (limitación B2 en [persistencia](persistencia.md)).

### Cuenta, caja, posiciones y ciclo de vida (almacenamiento en memoria)

- `GET /api/v2/accounts/:accountId/balances`, `GET /api/v2/accounts/:accountId/cash`, `GET /api/v2/accounts/:accountId/ledger`
- `GET /api/v2/portfolio/summary/:accountId`, `GET /api/v2/portfolio/positions/:accountId`, `GET /api/v2/portfolio/ledger/:accountId`, `POST /api/v2/portfolio/deposit`
- `GET /api/v2/lifecycle/events`, `POST /api/v2/lifecycle/evaluate`, `POST /api/v2/lifecycle/assign`

Estas rutas usan un repositorio en memoria: sus datos no sobreviven a un reinicio y no residen en PostgreSQL ni MongoDB.
