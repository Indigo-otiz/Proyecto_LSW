# Configuración

## Dónde se configura

| Archivo | Quién lo lee | Plantilla |
|---|---|---|
| `projects/rest-api/options_api/.env` | El API (único lector del entorno) | [`.env.example`](../projects/rest-api/options_api/.env.example) |
| `projects/frontend/options-ui/.env` | Vite (solo `SIXSEVEN_API_PROXY` en `vite.config.ts` y las variables `VITE_*` del cliente) | [`.env.example`](../projects/frontend/options-ui/.env.example) |

No hay `.env` en la raíz. Ambos `.env` están ignorados por Git; los `.env.example` solo contienen valores vacíos o ficticios. **Nunca versione credenciales.**

**Precedencia del API:** variables del proceso > `options_api/.env` > valores predeterminados. El archivo se ancla a la carpeta del API (no al directorio de trabajo), se lee una vez y no modifica el entorno global. Una variable propia desconocida (con prefijo `SIXSEVEN_`, `SUPABASE_`, `MONGODB_`, `ALPACA_`, `IBKR_`, `WEBULL_`, `INTEGRATION_`, `JSON_PAYLOAD_`, `PORT_`, `HOST_` o `LOG_LEVEL_`) hace fallar el arranque con `CONFIG_INVALID`. Los mensajes de error nombran las variables, nunca sus valores. **Precedencia de la interfaz** (Vite, modo development): proceso > `.env.development.local` > `.env.development` > `.env.local` > `.env`, todos en `projects/frontend/options-ui/`.

## Perfiles (`INTEGRATION_PROFILE`) y los cinco flags

| Flag | `CONTRACT_ONLY` | `MARKET_DATA_READ_ONLY` | `F2A_PERSISTENCE` |
|---|---|---|---|
| `SUPABASE_ENABLED` | false | false | **true** |
| `MONGODB_ENABLED` | false | false | **true** |
| `ALPACA_ENABLED` | false | true | false |
| `IBKR_ENABLED` | false | false | false |
| `WEBULL_ENABLED` | false | false | false |

Un valor distinto del exigido por el perfil hace fallar el arranque nombrando el flag. **`F2A_PERSISTENCE` es el perfil funcional** (ambas bases preparadas, [INSTALLATION.md](../INSTALLATION.md)). `CONTRACT_ONLY` (valores del `.env.example`) arranca sin integraciones ni bases de datos y sirve para comprobar el arranque. `MARKET_DATA_READ_ONLY` habilita solo la lectura de datos de Alpaca desde el entorno (`ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`, `ALPACA_STOCK_FEED` y `ALPACA_OPTIONS_FEED` obligatorias) y **excluye** la persistencia: ambos perfiles no se combinan.

## Variables del API por clase

| Clase | Variables |
|---|---|
| **Obligatorias para arrancar** | Ninguna: sin `.env` arranca con `CONTRACT_ONLY`, `PORT=3000`, `HOST=0.0.0.0`, `LOG_LEVEL=info` |
| **Obligatorias para la persistencia** (`F2A_PERSISTENCE`) | `SUPABASE_ENABLED=true`, `MONGODB_ENABLED=true`, `SUPABASE_URL` (`https://<ref>.supabase.co`; también se acepta un PostgREST local `http://127.0.0.1:<puerto>`), `SUPABASE_DB_URL` (`postgres://…`, obligatoria con esas URL), `SUPABASE_SERVICE_ROLE_KEY`, `MONGODB_URI`, `MONGODB_DATABASE` |
| **Necesarias para funciones específicas** | `SESSION_SIGNING_KEY` (firma de sesiones; sin ella, modo local no verificado; obligatoria con `ORDER_JOURNAL_MODE=isolated`), `CREDENTIAL_ENCRYPTION_KEY` (cifrado de credenciales de broker; sin ella no se guardan), `GEMINI_API_KEY`, `GEMINI_MODEL`, `GEMINI_TIMEOUT_MS` (IA explicativa), `FINNHUB_API_KEY`, `TRADIER_API_TOKEN` (datos generales de los cores), `WEBULL_APP_KEY`, `WEBULL_APP_SECRET`, `WEBULL_TRADING_ACCOUNT_ID`, `IBKR_*` (gateway, puerto TWS, cuenta PAPER), `SEC_EDGAR_DESIGNATED_CONTACT` |
| **Opcionales** | `NODE_ENV`, `PORT`, `HOST`, `LOG_LEVEL`, `JSON_PAYLOAD_MAX_BYTES`, `ALPACA_HTTP_TIMEOUT_MS`, `ALPACA_HTTP_MAX_RESPONSE_BYTES`, `WEBULL_HTTP_*`, `SUPABASE_DB_POOL_MAX`, `DB_CONNECT_TIMEOUT_MS`, `DB_TRANSACTION_MAX_RETRIES`, `AUTH_SESSION_TTL_SECONDS`, `AUTH_COOKIE_ORIGIN`, `AUTH_TRUST_PROXY_LOOPBACK`, `ORDER_JOURNAL_MODE`, `*_ENVIRONMENT` |
| **Exclusivas del instalador** | No van en el `.env` (los nombres son sugeridos y los elige usted): las nombra usted con `--url-env`/`--uri-env`/`--app-url-env`/`--app-uri-env` (sugeridas: `INSTALL_PG_URL`, `INSTALL_MONGO_URI`, `VERIFY_PG_URL`, `VERIFY_MONGO_URI`) |
| **De Node.js (no del API)** | `NODE_EXTRA_CA_CERTS` (ruta de un certificado raíz adicional): necesaria con Supabase remoto y `sslmode=verify-full`; se define en la terminal que ejecuta el instalador y `npm run dev`, no en el `.env` ([INSTALLATION.md](../INSTALLATION.md), P2). `psql` y otros clientes usan `sslrootcert`/`PGSSLROOTCERT` |
| **Exclusivas de pruebas** | `REAL_*`, `JOURNAL_*`, `INSTALLER_*`, `CATALOG_TEST_*`, `DCC_*`, `CI_*_IMAGE` y similares de los scripts de verificación; no se incluyen en ningún `.env.example` |

`SESSION_SIGNING_KEY` y `CREDENTIAL_ENCRYPTION_KEY` deben ser cadenas aleatorias largas y secretas, distintas entre sí y por entorno. Las credenciales de proveedores de datos de mercado y de brokers (cuentas) se registran desde la aplicación y se guardan en las bases (las de broker, cifradas); en `F2A_PERSISTENCE` el API no usa las claves de Alpaca del entorno para esas credenciales.

## Advertencias

- **Transmisión de órdenes:** solo se admiten destinos PAPER/sandbox. Está deshabilitada por defecto; `ENABLE_ORDER_TRANSMISSION=true` o `TRANSMISSION_GATE_OPEN=true` (en el proceso o en `options_api/.env`) abren la compuerta general. Defínalas solo con cuentas PAPER.
- **Compuerta general y órdenes de opciones:** abrir la compuerta general no basta para transmitir CC/CSP por las intenciones de orden (`/api/v2/orders/intents`): el broker debe estar en `LOCAL_OPTIONS_BROKERS`. La compuerta abierta sí deja pasar las rutas heredadas, que no aplican confirmación, preflight ni lista de brokers. Véanse los [riesgos conocidos](guia-brokers-ibkr-webull.md#riesgos-conocidos).
- **Credenciales:** no las pegue en el chat, en capturas ni en archivos versionados; el `.env` debe tener permisos restringidos.
- **`HOST`:** sin `.env` vale `0.0.0.0` (escucha en todas las interfaces); el ejemplo fija `127.0.0.1`. `npm run dev` avisa si el valor efectivo no es loopback y no lo cambia.

## Brokers habilitados para opciones

`LOCAL_OPTIONS_BROKERS` (por ejemplo `ALPACA,WEBULL,IBKR`) se lee **solo del entorno del proceso**; escrita en `.env` se ignora. Vacía por omisión (con `npm start`): ningún broker, tampoco Alpaca, transmite CC/CSP por intenciones con la compuerta general abierta. **`npm run dev` la define para el API como `ALPACA,WEBULL,IBKR`** si usted no la define (vacía = ninguno); allí solo falta abrir la compuerta con `ENABLE_ORDER_TRANSMISSION=true`. Requisitos por broker, lanzador y tabla de combinaciones en la [guía de brokers](guia-brokers-ibkr-webull.md).

## Alcance acotado Alpaca PAPER

`LOCAL_PAPER_OPTIONS_SCOPE=ALPACA_PAPER` permite transmitir órdenes de opciones **sin abrir la compuerta general**. No está definida por defecto y no debe definirse salvo para pruebas deliberadas con una cuenta PAPER propia.

| Aspecto | Comportamiento |
|---|---|
| Origen del valor | **Solo el entorno del proceso** que ejecuta el API (variable de la terminal o de la plataforma). Escrita en `options_api/.env` **se ignora** |
| Valor | Debe ser exactamente `ALPACA_PAPER`; cualquier otro equivale a no definirla |
| Compuerta general | Solo actúa con la compuerta cerrada. Si `ENABLE_ORDER_TRANSMISSION` o `TRANSMISSION_GATE_OPEN` valen `true` (en el proceso o en el `.env`), el alcance queda sin efecto y el envío de CC/CSP por intenciones se rechaza |
| Rutas que permite | `POST /api/v2/orders/intents/:intentId/submit`, `.../reconcile` y `.../cancel`; el resto de rutas que transmiten sigue respondiendo 403 `TRANSMISSION_DISABLED` |
| Órdenes que permite | Intenciones de Covered Call o Cash-Secured Put de apertura (`SELL_TO_OPEN`) en **Alpaca** o, si `LOCAL_OPTIONS_BROKERS` está definida, en todos los brokers de esa lista; cualquier otra recibe 403 `TRANSMISSION_DISABLED` |
| Requisitos | Sesión firmada (`SESSION_SIGNING_KEY`), cuenta PAPER propia con credenciales custodiadas (`CREDENTIAL_ENCRYPTION_KEY`), confirmación vigente y preflight superado |

Para definirla solo en la sesión actual: en PowerShell, `$env:LOCAL_PAPER_OPTIONS_SCOPE = 'ALPACA_PAPER'` antes de `npm run dev`; en Linux, anteponerla al comando. Retírela al terminar. El archivo `render.yaml` no la define.

## Ejecución y puertos (`npm run dev`)

`npm run dev` ejecuta `scripts/dev.mjs`: comprueba Node/npm, `node_modules` y que los puertos del API (`PORT`, 3000 por defecto) y de la interfaz (5173) estén libres; **compila siempre** el API con `npm run build:api`; inicia `npm start` del API y el `dev` de la interfaz con la salida prefijada `[api]`/`[ui]`; consulta `GET /api/v1/health` con un plazo acotado e imprime las direcciones efectivas. No instala ni verifica bases de datos.

- **Puerto de la interfaz:** `npm run dev -- --ui-port 5176` (1–65535). Se comprueba que esté libre y se pasa a Vite con sus argumentos (`--port 5176 --strictPort`); `vite.config.ts` y el proxy no cambian. En Windows PowerShell 5.1 escriba `'--'` entre comillas.
- **Puertos ocupados:** si el del API o el solicitado de la interfaz está en uso, `dev` lo informa antes de iniciar, termina con código 2 y **no finaliza procesos ajenos**. La comprobación no reserva el puerto: si otro proceso lo ocupa justo después, `dev` informa la dirección efectiva de Vite o el fallo del API.
- **Si cambia `PORT`:** defina `SIXSEVEN_API_PROXY=http://127.0.0.1:<PORT>` **solo** en `projects/frontend/options-ui/.env`. **No la exporte en el shell**: el API la heredaría y rechazaría la variable (`CONFIG_INVALID`). `dev` advierte la discrepancia y no modifica el proxy.
- **Cambios en el API:** no hay recarga en caliente; detenga con Ctrl+C y vuelva a ejecutar `npm run dev`. La interfaz sí tiene HMR.
- **Detención (Ctrl+C):** se detienen los árboles de ambos procesos y de la compilación, con un plazo tras el cual se fuerza. En Linux el API recibe SIGTERM y cierra ordenadamente; en Windows se usa `taskkill /T /F` (terminación forzada, sin cierre ordenado). La limpieza de descendientes de segundo nivel cuyo padre ya terminó se intenta pero **no es una garantía absoluta**. Si el propio `dev` se mata a la fuerza (`kill -9`), el sistema no ejecuta sus manejadores y pueden quedar procesos. `npm` informa 130 tras Ctrl+C aunque `dev` termine bien.
- **Si un proceso falla** o termina inesperadamente (incluso con código 0), `dev` detiene el otro y termina con código 1.
- **Significado de `UP`:** confirma que el proceso del API responde; no acredita persistencia, proveedores, brokers ni funcionalidad integral.
- **Plataformas:** verificado en Windows y Linux; macOS no está verificado.
