# Guía de brokers: Alpaca, Webull e IBKR (PAPER)

Cómo conectar una cuenta de práctica y, si lo desea, habilitar el envío de órdenes de acciones, Covered Call y Cash-Secured Put. Todo funciona con cuentas simuladas (PAPER o *sandbox*): no se opera dinero real. El envío viene **deshabilitado**; antes de habilitarlo lea los [riesgos conocidos](#riesgos-conocidos).

1. [Preparación](#preparación-común)
2. [Conectar su broker](#requisitos-por-broker): Alpaca, Webull o IBKR
3. [Habilitar el envío de órdenes](#arrancar-con-transmisión-habilitada) (opcional)

## Preparación común

1. Complete la [guía de instalación](../INSTALLATION.md), incluidas `SESSION_SIGNING_KEY` y `CREDENTIAL_ENCRYPTION_KEY`.
2. Arranque la aplicación, cree su usuario y registre sus cuentas en **Conexiones**.

## Requisitos por broker

### Alpaca PAPER

- Claves de una cuenta PAPER (*API Key ID* y *Secret*), registradas en **Conexiones** como «Alpaca Securities (Paper REST)».
- Para opciones, nivel 1 o superior informado por el broker.

### Webull (*sandbox* de OpenAPI)

- *App Key* y *App Secret* del *sandbox*, registradas en **Conexiones** como «Webull Financial (Paper OpenAPI)».
- La IP pública desde la que ejecuta la aplicación debe estar autorizada en su aplicación de Webull; si no, el broker responde `IP_NOT_ALLOWED`.
- Si Webull devuelve varias subcuentas y no indica ninguna, se usa la única de tipo `INDIVIDUAL_MARGIN`; si hay varias, defina `WEBULL_TRADING_ACCOUNT_ID`. Déjela vacía o igual a la cuenta vinculada: las posiciones y órdenes se leen de la cuenta indicada en esa variable.
- El nivel de opciones no se obtiene por la API y la verificación previa lo declara no verificado. El contrato se comprueba con la previsualización de Webull al enviar.

### IBKR (Interactive Brokers)

Interactive Brokers ofrece varios programas de conexión. No son equivalentes:

| Opción | Qué es | Uso en SIXSEVEN |
|---|---|---|
| **Trader Workstation (TWS)** local | Aplicación de escritorio, conexión por *socket* | **Procedimiento principal**: saldo, cartera, verificación previa, análisis y órdenes |
| **IB Gateway** local por *socket* | Versión ligera de TWS, con la misma conexión por *socket* | Igual que TWS, cambiando el puerto |
| **Client Portal Gateway** local | Programa distinto, con API REST | Canal alternativo y limitado: sin lectura de cartera ni verificación previa de CC/CSP |
| **Client Portal Gateway** en infraestructura propia (por ejemplo, un VPS) | El mismo programa en un servidor suyo | Posibilidad **no validada**; esta guía no documenta su instalación |

#### Configurar TWS

1. Instale [Trader Workstation](https://www.interactivebrokers.com/en/trading/tws.php) e inicie sesión en modo **Paper**. Su número de cuenta empieza por `DU`.
2. En TWS abra *File → Global Configuration → API → Settings*: active **Enable ActiveX and Socket Clients** y compruebe que el puerto sea **7497**. Si va a enviar órdenes, desmarque **Read-Only API**.
3. Instale Python 3.10 o posterior y, desde la raíz del proyecto, cree el entorno del conector (`projects/auxiliary/ibkr-python`, [detalles](../projects/auxiliary/ibkr-python/README.md)):

   Windows:

   ```
   python -m venv projects/auxiliary/ibkr-python/.venv
   projects/auxiliary/ibkr-python/.venv/Scripts/python -m pip install -r projects/auxiliary/ibkr-python/requirements.txt
   ```

   Linux:

   ```
   python3 -m venv projects/auxiliary/ibkr-python/.venv
   projects/auxiliary/ibkr-python/.venv/bin/python -m pip install -r projects/auxiliary/ibkr-python/requirements.txt
   ```

4. Deje TWS abierto y arranque la aplicación.
5. En **Conexiones** elija «Interactive Brokers (TWS Desktop Socket - Puerto 7497)» y escriba su cuenta `DU…`. No necesita claves ni contraseña de IBKR.

Si TWS está en otro equipo o puerto, defina `IBKR_TWS_HOST` o `IBKR_TWS_PORT` en el `.env` (por omisión `127.0.0.1` y `7497`); si otro programa usa el mismo identificador de cliente, cambie `IBKR_CLIENT_ID`. Para **IB Gateway** en modo Paper, el puerto habitual es `4002`. El nivel de opciones no se obtiene por esta conexión.

#### Client Portal Gateway (alternativa limitada)

Requiere Java. En Windows, `scripts\iniciar-ibkr-gateway.bat` lo descarga y lo inicia en el puerto 5000; inicie sesión en la página que abre. En **Conexiones** elija «Interactive Brokers (Client Portal Gateway - Puerto 5000)». La aplicación usa la dirección de `IBKR_GATEWAY_URL`; sin ella o sin una dirección escrita en el formulario, el canal no funciona.

El archivo [`render.yaml`](../render.yaml) define también ese programa como servicio en Render, pero **ese despliegue no es una alternativa operativa** para conectar una cuenta: use TWS en su equipo. Si experimenta con un servidor propio, use solo cuentas PAPER y no deje el Gateway accesible a terceros.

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

## Verificación previa y análisis

Antes de confirmar una CC o CSP la aplicación hace una verificación previa (*preflight*) de solo lectura: lee cuenta, efectivo, posiciones y órdenes abiertas del broker. Las órdenes abiertas **simples y en USD** reservan capacidad: las ventas de opciones (colateral o acciones comprometidas) y las compras de acciones a límite (efectivo restante por el límite). Una orden abierta a mercado, combinada o que no se reconozca, una posición no reconocida, una moneda distinta de USD, una opción que no sea de 100 acciones, o un contrato sin divisa o multiplicador informados dejan la capacidad como no verificable y la orden no avanza. IBKR y Webull traducen sus órdenes abiertas a esa misma forma. La **Estrategia propia** usa esas mismas lecturas para el análisis con cuentas de Webull e IBKR.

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
| `CAPACITY_NOT_VERIFIABLE` | Lectura fallida, órdenes abiertas o posiciones que no se pueden cuantificar, o canal Client Portal Gateway |
| «La cuenta de broker no pudo revalidarse contra el almacén de la sesión» | Cuenta sin verificar: sincronice el saldo en Cartera o vuelva a revisar la orden |
| `CONFIGURATION_INCOMPLETE` (IBKR) | Falta la cuenta vinculada o el canal TWS |
| `IP_NOT_ALLOWED` (Webull) | IP pública no autorizada |

Las pruebas automáticas usan simulaciones de los brokers: no demuestran el funcionamiento contra los brokers reales.
