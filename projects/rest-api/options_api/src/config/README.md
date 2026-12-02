# Configuración local

Mantenimiento compartido: HOST default es 0.0.0.0 para despliegue; el ejemplo usa override local 127.0.0.1. Perfiles válidos (CFG-02/CFG-11): CONTRACT_ONLY (cinco flags false), MARKET_DATA_READ_ONLY (Alpaca true, otros cuatro false) y F2A_PERSISTENCE (Supabase y MongoDB true; Alpaca, IBKR y Webull false). Los módulos V2 integrados se conservan.

La lectura validada se conserva una sola vez y no escribe process.env. RuntimeSettings retiene valores privados inmutables mediante un WeakMap asociado a AppConfig; JSON e inspección del contenedor son redactados. Los consumidores reciben settings explícitos, nunca leen el entorno. Las claves IBKR TWS ya consumidas quedan enumeradas (puerto entero 1–65535, clientId entero 1–2147483647, de acuerdo con el transporte TWS existente); no crean conexiones. .env.example distingue reservas privadas vacías y defaults no sensibles.

Migración: los valores antes encontrados por búsqueda secundaria de .env deben pasar al archivo anclado options_api/.env o al entorno del proceso. DualDatabaseManager ya no buscará archivos desde cwd ni recargará dotenv. No se necesita ni se debe copiar un .env real al repositorio.

envLoader es el único lector process.env. La .env se ancla a options_api mediante import.meta.url en src/config o dist/config; proceso > archivo > defaults. La carga se cachea una vez y no modifica el entorno global. ConfigurationError muestra nombres, nunca valores.

parseConfiguration recibe objeto explícito, valida y congela AppConfig antes de componer dependencias. Node24/npm11 y ESM son requisitos. Payload JSON default 1 MiB, configurable por JSON_PAYLOAD_MAX_BYTES e inyectado a App; puerto entero seguro1–65535.

CONTRACT_ONLY funciona por defecto; MARKET_DATA_READ_ONLY añade exclusivamente el opt-in Alpaca descrito abajo. ENABLED=true para otras integraciones y activar PAPER/DEMO/SANDBOX/LIVE/REAL no están disponibles; valores de entorno futuros no vacíos son únicamente metadatos previstos. URLs arbitrarias de brokers se rechazan. Variables privadas reservadas no se incluyen en AppConfig público ni crean requests automáticamente.

.env.example contiene defaults no sensibles y secretos vacíos. No copiar credenciales anteriores ni registrar config, passwords, tokens, URIs o headers. Pruebas con secretos sintéticos no acreditan autenticación real.

Versionado protege .env y .env.* y conserva .env.example. Claves/certificados/archivos de credenciales y .cache son ignorados. La verificación de patrones usa fixtures sin crear Git ni archivos de credenciales reales.
# Alpaca Market Data de lectura

CONTRACT_ONLY continúa como default sin credenciales/red. MARKET_DATA_READ_ONLY exige ALPACA_ENABLED=true; las otras integraciones siguen false y ALPACA_ENVIRONMENT vacío. No activa cuentas ni trading. El loader anclado a options_api/.env conserva precedencia proceso/archivo/default y es el único que lee entorno.

Variables privadas nuevas: ALPACA_API_KEY_ID y ALPACA_API_SECRET_KEY, par completo no vacío al habilitar; .env.example solo tiene placeholders vacíos. No se crean .env reales ni se almacenan credenciales en fixtures. La configuración pública y bootstrap.config excluyen secretos; la infraestructura conserva un contenedor privado con JSON/inspección redactados.

Feeds seleccionados obligatorios al habilitar: ALPACA_STOCK_FEED iex/sip y ALPACA_OPTIONS_FEED indicative/opra. Cualquier otro valor seleccionado, presente incluso deshabilitado, falla ConfigurationError por nombre antes de crear cliente/HTTP. Vacío en reservas deshabilitadas significa sin selección. No fallback y ninguna licencia OPRA asumida.

ALPACA_HTTP_TIMEOUT_MS default10000, entero1–60000; ALPACA_HTTP_MAX_RESPONSE_BYTES default2097152 (2 MiB), entero1–16777216. Son límites SIXSEVEN, no cuotas del proveedor. No variable de baseURL/endpoint/version ni perfil LIVE/REAL. Construir configuración, App, bootstrap o fábrica no autentica ni hace requests externos.

Cada llamada autorizada requiere contexto y registro suministrados; transporte inyectable, cero retries, cancelación/deadline y body limitado. Las pruebas usan dobles en memoria sin Internet ni claves reales. Un futuro smoke manual requiere opt-in humano explícito, configuración/registro completos y se omite si faltan; fuera de CI/npm test, sin dumps de headers/config/body. No hay runner smoke ni llamada live en esta versión.

La integridad del cursor reutiliza material privado existente mediante HKDF-SHA256 con separación de dominio y framing inequívoco de ambos campos (longitud en bytes + code units UTF-16LE), sin restringir silenciosamente el dominio de credenciales ni añadir otra configuración. Claves derivadas no se serializan; el cursor solo contiene digest/tag y token opaco. Rotación de API key/secret invalida cursores anteriores. La fábrica sanea excepciones de configuración/dependencias/getters/proxies como ConfigurationError controlado, sin leer el thrown value. El guard de egreso compara exclusivamente material configurado conocido y prefijos protegidos en posiciones no confiables; las constantes normativas generadas internamente conservan su semántica. No detecta supuestas claves por apariencia.


## Perfil F2A_PERSISTENCE (Render)

| Flag | CONTRACT_ONLY | MARKET_DATA_READ_ONLY | F2A_PERSISTENCE |
|---|---|---|---|
| SUPABASE_ENABLED | false | false | true |
| MONGODB_ENABLED | false | false | true |
| ALPACA_ENABLED | false | true | false |
| IBKR_ENABLED | false | false | false |
| WEBULL_ENABLED | false | false | false |

Variables privadas requeridas (solo nombres y formatos; nunca valores): `SUPABASE_URL` (`https://<ref>.supabase.co`; forma legada deprecada `postgresql://…` aceptada), `SUPABASE_DB_URL` (`postgresql://` o `postgres://`; requerida con `SUPABASE_URL` HTTPS), `SUPABASE_SERVICE_ROLE_KEY`, `MONGODB_URI` (`mongodb://` o `mongodb+srv://`), `MONGODB_DATABASE`. Las credenciales de brokers son opcionales y no activan brokers ni cambian el perfil. El arranque no abre conexiones. Los flags no condicionan aún a `DualDatabaseManager` ni a los adaptadores broker (limitación conocida).

`npm run check:render-contract` valida `render.yaml` con valores sintéticos y se ejecuta en el `buildCommand` de Render; no puede comprobar los valores reales de las variables `sync: false`.
