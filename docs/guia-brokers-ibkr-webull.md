# Guía: acciones, CSP y CC en Alpaca, Webull e IBKR (PAPER)

Cómo habilitar y operar órdenes de práctica con los tres brokers. Todo es PAPER o sandbox: no se opera dinero real. La transmisión viene deshabilitada. Antes de habilitarla lea [Riesgos conocidos](#riesgos-conocidos).

## Qué habilita cada variable

| Variable | Dónde se lee | Efecto |
|---|---|---|
| `ENABLE_ORDER_TRANSMISSION=true` | Proceso o `options_api/.env` | Abre la compuerta general: se transmiten las órdenes de acciones y quedan abiertas las demás rutas de envío |
| `TRANSMISSION_GATE_OPEN=true` | Proceso o `options_api/.env` | Equivalente; basta con una de las dos |
| `LOCAL_OPTIONS_BROKERS=ALPACA,WEBULL,IBKR` | **Solo el proceso** | Lista de brokers que pueden transmitir CC/CSP por intenciones de orden. Vacía por omisión, también para Alpaca. **`npm run dev` la define por usted como `ALPACA,WEBULL,IBKR` para el API** (solo desarrollo local PAPER) salvo que usted la defina; vacía = ninguno |
| `LOCAL_PAPER_OPTIONS_SCOPE=ALPACA_PAPER` | **Solo el proceso** | Con la compuerta cerrada, permite transmitir CC/CSP de apertura por intenciones sin abrir la compuerta general |

| Compuerta general | `LOCAL_PAPER_OPTIONS_SCOPE` | `LOCAL_OPTIONS_BROKERS` | Acciones por intenciones | CC/CSP por intenciones |
|---|---|---|---|---|
| Cerrada | Sin definir | Cualquiera | No | No |
| Abierta | Cualquiera (sin efecto) | Vacía | Sí | No (`BROKER_NOT_ENABLED_FOR_OPTIONS`); es lo que ocurre con `npm start` sin definirla |
| Abierta | Cualquiera (sin efecto) | Con brokers | Sí | Sí, en los brokers listados |
| Cerrada | `ALPACA_PAPER` | Vacía | No | Solo Alpaca |
| Cerrada | `ALPACA_PAPER` | Con brokers | No | En **todos los listados**, pese al nombre del valor |

Un valor escrito en `.env` para `LOCAL_OPTIONS_BROKERS` o `LOCAL_PAPER_OPTIONS_SCOPE` se ignora.

## Preparación común

1. Siga [INSTALLATION.md](../INSTALLATION.md): `npm ci`, bases de datos y `projects/rest-api/options_api/.env` con el perfil `F2A_PERSISTENCE`, `SESSION_SIGNING_KEY` y `CREDENTIAL_ENCRYPTION_KEY`.
2. Arranque la aplicación, cree su usuario y vincule sus cuentas en **Conexiones**.

## Arrancar con transmisión habilitada

### Con `npm run dev`

`npm run dev` entrega al API `LOCAL_OPTIONS_BROKERS=ALPACA,WEBULL,IBKR` si usted no la define: los tres brokers quedan habilitados para CC/CSP **y solo falta abrir la compuerta**. En PowerShell:

```
$env:ENABLE_ORDER_TRANSMISSION = 'true'
npm run dev
```

En Linux:

```
ENABLE_ORDER_TRANSMISSION=true npm run dev
```

Sin esa variable (ni `TRANSMISSION_GATE_OPEN`) nada se transmite. Para limitar los brokers defina `LOCAL_OPTIONS_BROKERS` antes de arrancar (por ejemplo `ALPACA`; vacía = ninguno). Retire las variables al terminar.

### Con el lanzador de brokers

`scripts/local/api-con-brokers.mjs` arranca **solo el API** ya compilado; no use `npm run dev` al mismo tiempo, porque ambos ocupan el puerto del API.

```
npm run build:api
$env:ENABLE_ORDER_TRANSMISSION = 'true'    # PowerShell; en Linux: export ENABLE_ORDER_TRANSMISSION=true
node scripts/local/api-con-brokers.mjs --brokers ALPACA --abrir-compuerta
```

En otra terminal:

```
npm run dev -w @sixseven/options-ui
```

| Opción | Comportamiento |
|---|---|
| `--abrir-compuerta` | Deja la compuerta como la definan su entorno y su `.env`, y aborta si no queda abierta. **No la abre por sí sola**: defina además `ENABLE_ORDER_TRANSMISSION=true` |
| Sin `--abrir-compuerta` | Fija en `false` las dos variables de la compuerta. **No retira `LOCAL_PAPER_OPTIONS_SCOPE`**: si está definida, las CC/CSP de los brokers listados se transmiten |
| `--brokers A,B` | Valor de `LOCAL_OPTIONS_BROKERS`. Sin la opción son **los tres**; sustituye el valor que hubiera en el entorno |
| `--puerto N`, `--origen URL` | Puerto del API y `AUTH_COOKIE_ORIGIN`. Sin ellas usa las variables del proceso o 3000 y `http://127.0.0.1:5173`: los valores de `PORT` y `AUTH_COOKIE_ORIGIN` del `.env` quedan sustituidos, y `HOST` queda en `127.0.0.1` |
| `--env RUTA` | Carga en memoria otro archivo de entorno, por encima de las variables de la terminal. Aborta si además existe `options_api/.env`. Si ese archivo define `LOCAL_PAPER_OPTIONS_SCOPE`, también se aplica |

El lanzador solo comprueba que Alpaca esté en PAPER cuando `ALPACA_ENABLED=true`. La interfaz de desarrollo responde en `http://localhost:5173`.

## Requisitos por broker

### Alpaca PAPER

- Llaves de una cuenta PAPER, registradas desde **Conexiones**.
- Nivel de opciones 1 o superior, informado por el broker.
- Para CC/CSP también necesita `LOCAL_OPTIONS_BROKERS` (que `npm run dev` ya define) o el alcance acotado.

### Webull (sandbox de OpenAPI)

- App Key y App Secret del sandbox, registradas desde **Conexiones**.
- La IP pública desde la que ejecuta el API debe estar autorizada en su aplicación de Webull; si no, el broker responde `IP_NOT_ALLOWED`.
- Si Webull devuelve varias subcuentas y la cuenta no está indicada, se usa la única `INDIVIDUAL_MARGIN`; si hay varias, defina `WEBULL_TRADING_ACCOUNT_ID`. Déjela vacía o igual a la cuenta vinculada: las posiciones y órdenes se leen de la cuenta de esa variable.
- El nivel de opciones no se obtiene por la API: el preflight lo declara no verificado. El contrato se comprueba con la previsualización de Webull en el momento del envío.

### IBKR (TWS o IB Gateway por socket)

- TWS o IB Gateway abierto en **PAPER**, con la API de socket habilitada (puerto 7497 en TWS PAPER).
- Windows: el API reenvía al worker las variables de lanzamiento del sistema (`PATH`, `SYSTEMROOT`, `TEMP`, `USERPROFILE`, etc.) y nunca claves de la aplicación; así arranca el `python` del entorno virtual o el de Windows.
- El worker Python de `projects/auxiliary/ibkr-python` y su entorno virtual en esa misma carpeta. Desde la raíz:

```
python -m venv projects/auxiliary/ibkr-python/.venv
projects/auxiliary/ibkr-python/.venv/Scripts/python -m pip install -r projects/auxiliary/ibkr-python/requirements.txt
```

  En Linux la ruta del intérprete es `.venv/bin/python`. Más detalle en el [README del worker](../projects/auxiliary/ibkr-python/README.md).

- En **Conexiones** elija el canal TWS e indique su cuenta `DU…`. El canal Gateway REST no admite la lectura de cartera ni el preflight de CC/CSP.
- Si no usa los valores predeterminados, defina `IBKR_TWS_HOST`, `IBKR_TWS_PORT` o `IBKR_CLIENT_ID`. `IBKR_PAPER_ACCOUNT_ID` solo se usa cuando la cuenta no viene indicada.
- El nivel de opciones no se obtiene por la API: el preflight lo declara no verificado.

## Preflight y análisis

El preflight de CC/CSP lee cuenta, efectivo, posiciones y órdenes abiertas del broker. Las órdenes abiertas **simples y en USD** reservan capacidad: las ventas de opciones (colateral o acciones comprometidas) y las compras de acciones a límite (efectivo restante por el límite). Una orden abierta a mercado, combinada o que no se reconozca, una posición no reconocida, una moneda distinta de USD, una opción que no sea de 100 acciones, o un contrato sin divisa o multiplicador informados dejan la capacidad como no verificable y la orden no avanza. IBKR y Webull traducen sus órdenes abiertas a esa misma forma. La **Estrategia propia** usa esas mismas lecturas para el análisis con cuentas de Webull e IBKR.

## Listado de órdenes

`GET /api/v2/orders/intents` (con `accountId`) devuelve las órdenes del usuario de la sesión: las de memoria y las persistidas **solo en el almacén seleccionado en la sesión** (Supabase o MongoDB, nunca el otro) y filtradas por dueño. Si ese almacén no responde, la lista trae solo lo que hay en memoria y la respuesta incluye `persistence: "UNAVAILABLE"`. Cada orden muestra su estado real (`CREATED`, `SUBMITTED`, `ACCEPTED`, `UNKNOWN`, `FILLED`, `REJECTED`, `CANCELLED`) también en PostgreSQL; ver [persistencia](persistencia.md).

## Riesgos conocidos

Comportamientos de esta versión que conviene conocer antes de habilitar la transmisión:

1. **Contrato de opción en una orden etiquetada como acción.** Las reglas de opciones se aplican según la estrategia declarada. Con la compuerta abierta, una intención `SPOT_STOCK` con un símbolo de contrato se transmite sin lista de brokers ni preflight; en una venta solo se exige tener tantas acciones como la cantidad indicada.
2. **Rutas heredadas.** Con la compuerta abierta, `/api/v2/brokers/{broker}/orders` transmite CC/CSP sin confirmación, preflight ni lista de brokers.
3. **Cambios después de preparar la orden.** En la mesa de órdenes, cambiar contratos, precio o cuenta no invalida la confirmación: el resumen muestra los valores nuevos y se envía la orden preparada antes. Pulse «cancelar» y prepárela de nuevo tras cualquier cambio.
4. **Lanzador sin `--abrir-compuerta`.** No garantiza que nada se transmita si `LOCAL_PAPER_OPTIONS_SCOPE` está definida.

No habilite la transmisión con credenciales que no sean PAPER ni exponga el API fuera de su equipo.

## Problemas frecuentes

| Síntoma | Causa habitual |
|---|---|
| `TRANSMISSION_DISABLED` | Compuerta cerrada |
| `BROKER_NOT_ENABLED_FOR_OPTIONS` | El broker no está en `LOCAL_OPTIONS_BROKERS` del proceso |
| `CAPACITY_NOT_VERIFIABLE` | Lectura fallida, órdenes abiertas, posiciones no reconocidas o canal IBKR Gateway |
| «La cuenta de broker no pudo revalidarse contra el almacén de la sesión» | Cuenta sin verificar: sincronice el saldo en Cartera o vuelva a revisar la orden |
| `CONFIGURATION_INCOMPLETE` (IBKR) | Falta la cuenta vinculada o el canal TWS |
| `IP_NOT_ALLOWED` (Webull) | IP pública no autorizada |

La validación incluida en esta entrega usa dobles de prueba: no acredita el funcionamiento contra los brokers reales.
