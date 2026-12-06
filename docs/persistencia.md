# Persistencia

La aplicación usa **dos almacenes independientes** que el usuario elige por sesión: PostgreSQL (Supabase, accedido a través de PostgREST con la clave `service_role`, más una conexión directa para operaciones transaccionales) y MongoDB (Atlas). Ninguno replica al otro: cada petición se atiende en el almacén indicado con la cabecera `X-Datastore-Mode` (`POSTGRES_SUPABASE` o `MONGODB`). Con `F2A_PERSISTENCE` ambos deben estar configurados ([configuración](configuracion.md)). Las estructuras las crea el instalador de `database/` y `scripts/database/` o, de forma equivalente, los scripts directos de `database/direct/` ([INSTALLATION.md](../INSTALLATION.md), [scripts directos](../database/direct/README.md)); ambos se generan del mismo paquete canónico y producen las mismas estructuras, permisos y semillas. Los nombres de proyectos, clústeres, cuentas y de la base de MongoDB son del operador; las tablas, colecciones, índices, validadores y el registro de instalación son los que exige el producto.

## Qué se persiste

Usuarios y sesiones auxiliares, cuentas de broker y su custodia cifrada, verificaciones de cuenta, **diario de intenciones de orden**, proveedores de datos de mercado y sus preferencias por capacidad, y los catálogos de la aplicación. **No** se persisten en estas bases: el libro de caja, las posiciones y el ciclo de vida (repositorio en memoria), ni las estructuras de `ledger` y `fills` (módulos aislados, no creados por el instalador).

## PostgreSQL: 10 tablas (esquema `public`)

| Tabla | Contenido |
|---|---|
| `f2a_users` | Usuarios (correo único, identificador global único, hash de contraseña, rol) |
| `f2a_sync_operations` | Operaciones de sincronización bilateral entre almacenes |
| `f2a_broker_accounts` | Cuentas de broker PAPER por usuario (broker, número, saldo en centavos, nivel de opciones, compuerta de ejecución) |
| `f2a_broker_credentials` | Credenciales de broker **cifradas** (`CREDENTIAL_ENCRYPTION_KEY`) |
| `f2a_broker_account_verifications` | Resultado de la verificación de una cuenta |
| `f2a_order_intents` | Diario de intenciones de orden (estado, cantidades, precios en centavos, revisión) |
| `f2a_market_data_providers` | Proveedores de datos de mercado: código, nombre, habilitado, adaptador, capacidades |
| `f2a_market_data_defaults` | Proveedor activo por capacidad |
| `catalogs`, `catalog_values` | Catálogos jerárquicos de la aplicación |

Seguridad: RLS activado sin políticas; sin acceso para `PUBLIC`, `anon` ni `authenticated`; `service_role` con exactamente `SELECT`, `INSERT`, `UPDATE` y `DELETE`. El registro de la instalación vive en el esquema `sixseven_installation`.

## MongoDB: 8 colecciones

`users`, `syncOperations`, `brokerCredentials`, `brokerVerifications`, `orderIntents`, `marketDataProviders`, `marketDataDefaults` y `catalogs` (con los valores de cada catálogo incrustados), con sus índices y validadores. El registro de la instalación y su bloqueo viven en la colección `sixseven_schema_migrations`.

## Catálogos y proveedores sembrados

Siete catálogos y 60 valores, idénticos en ambos motores: `DATOS_DE_MERCADO` (26), `INSTRUMENTOS` (4), `ACCIONES_DE_ORDEN` (6), `ESTADOS_DE_ORDEN` (9), `BROKERS` (5), `MODOS` (3: los tres modos de análisis) y `CORES` (7).

Proveedores y preferencias iniciales **por motor** (las diferencias son datos observados y se conservan; no se resiembran):

| | PostgreSQL | MongoDB |
|---|---|---|
| Proveedores | `WEBULL` (**deshabilitado**), `ALPACA`, `YAHOO_FINANCE`, `FINNHUB`, `TRADIER`, `SEC_EDGAR`, `FRED` (7) | Los siete anteriores con `WEBULL` **habilitado** y además `ALPHA_VANTAGE` y `FMP` (9) |
| Preferencias por capacidad | `QUOTE`, `OPTION_CHAIN`, `BARS`, `CONTRACT`, `NEWS`, `OPTION_VOLUME_HISTORY` = `ALPACA`; `FUNDAMENTALS`, `CORPORATE_ACTIONS` = `FINNHUB`; `MACRO_SERIES` = `FRED` (9) | Las mismas más `GREEKS` = `WEBULL` (10) |

Las semillas no contienen usuarios, cuentas, órdenes, credenciales ni claves. Las credenciales de proveedores se guardan por la API (`POST /api/v2/market/providers/:code/credentials`), no en las semillas. Un proveedor habilitado no está operativo sin su credencial y su adaptador; que figure una asociación (por ejemplo `ALPHA_VANTAGE` para `BARS`) no implica que exista un adaptador de ese tipo de datos.

## Estados de orden y limitación B2

El CHECK de `f2a_order_intents.status` acepta siete estados: `CREATED`, `SUBMITTED`, `ACCEPTED`, `UNKNOWN`, `FILLED`, `REJECTED`, `CANCELLED`. El **diario de órdenes** escribe esos siete estados en ambos almacenes. El **gestor de persistencia** envía a PostgreSQL el estado tal cual cuando es uno de esos siete (cualquier otro valor se guarda como `UNKNOWN`), de modo que el listado persistido refleja el estado real de cada orden. El listado de una sesión verificada lee solo el almacén seleccionado y solo las órdenes de su dueño (`owner_ref` en PostgreSQL, `ownerRef` en MongoDB); si el almacén no responde, el listado lo indica con `persistence: "UNAVAILABLE"` y no devuelve un vacío silencioso. Ni el instalador ni los scripts directos cambian: el esquema ya contiene esas columnas y los siete estados.

El flujo de órdenes CC/CSP PAPER no añade estados, campos, tablas ni colecciones. Antes de transmitir se exige un registro durable del estado `SUBMITTED`: con el diario de órdenes (`ORDER_JOURNAL_MODE=isolated`) se escribe en el almacén de la sesión; por el gestor de persistencia (modo por omisión) se guarda en el almacén de la sesión (PostgreSQL o MongoDB), y si ese almacén no lo confirma la orden **no se envía**.

Otra limitación conocida (B1): el nivel de opciones de una cuenta se guarda como 0 hasta que el broker responde con el nivel real al dar de alta la cuenta con credenciales.

## Operación

- `db:verify` y `db:status` comprueban estructura, semillas y planos de seguridad; los cambios del operador no son errores. El plano de PostgREST consulta privilegios en el catálogo; las peticiones HTTP reales se describen en INSTALLATION.md (C3).
- El instalador y los scripts directos no resiembran, no reparan, no migran ni revierten. Para reinstalar use una base nueva.
- No existe respaldo integrado: use las herramientas de su plataforma.
