# Arquitectura

## Visión general

SIXSEVEN es un monorepo ESM (npm workspaces, Node.js 24, TypeScript) con cuatro workspaces:

| Workspace | Paquete | Responsabilidad |
|---|---|---|
| `projects/packages/contracts` | `@sixseven/contracts` | Esquemas Zod, tipos y envolturas compartidas entre API, núcleo e interfaz ([README](../projects/packages/contracts/README.md)) |
| `projects/packages/quant-core` | `@sixseven/quant-core` | Matemática financiera, evaluadores de estrategias y cores de análisis; sin HTTP ni infraestructura ([README](../projects/packages/quant-core/README.md)) |
| `projects/rest-api/options_api` | `@sixseven/options-api` | API REST Express ([README](../projects/rest-api/options_api/README.md)) |
| `projects/frontend/options-ui` | `@sixseven/options-ui` | Interfaz React/Vite ([frontend](frontend.md)) |

Dependencias permitidas: `options-api` y `options-ui` dependen de `contracts` y `quant-core`; `quant-core` depende de `contracts`; `contracts` no depende de nadie. `npm run check:architecture` (`scripts/check-architecture.mjs`) verifica imports permitidos y ausencia de ciclos.

## Capas del API

`Routes → Middleware → Controllers → Services → (Quant Core, puertos de repositorios, adaptadores de brokers y de datos de mercado)`.

- **Routes** (`src/routes`): solo declaran rutas y middleware. Las rutas v1 (`/api/v1/health`) y v2 (`/api/v2/**`) se montan en `src/app.ts`.
- **Middleware** (`src/middleware`): contexto de petición (`requestId`), analizador JSON con límite configurable (`JSON_PAYLOAD_MAX_BYTES`, 1 MiB por defecto), cabeceras CORS permisivas de desarrollo, 404 y manejo de errores con respuestas uniformes.
- **Controllers**: validan entrada con los esquemas de `contracts` y delegan.
- **Services**: orquestan casos de uso (órdenes, simulaciones, cuentas, datos de mercado, ciclo de vida, IA). No contienen consultas ni matemática inline. En órdenes de opciones, las reglas puras de la intención (`optionOrderRules`), el preflight de solo lectura (`optionsOrderPreflight`, con lectores de IBKR y Webull en `brokerPreflightReaders`) y el cálculo de capacidad de Alpaca (`alpacaCapacity`, compartido con la evidencia de análisis) son piezas separadas; la compuerta de transmisión se aplica en las rutas y el alcance por broker y estrategia en el controlador.
- **Repositorios y persistencia**: puertos en `src/repositories` y `src/database`; la persistencia dual (`DualDatabaseManager`) abstrae PostgreSQL (vía PostgREST de Supabase) y MongoDB y elige el almacén por petición (ver [persistencia](persistencia.md)).
- **Adaptadores** (`src/adapters`): brokers (Alpaca, Webull, IBKR) restringidos a destinos PAPER/sandbox y adaptadores de datos de mercado ([documentación de brokers](../projects/rest-api/options_api/src/adapters/brokers/README.md)).

`src/index.ts` carga la configuración (única lectura del entorno: `src/config/envLoader.ts`), valida con `parseConfiguration`, compone las dependencias (`src/bootstrapV2.ts`), escucha en `HOST:PORT` y cierra ordenadamente ante `SIGINT`/`SIGTERM`. El detalle de configuración está en [configuración](configuracion.md).

## Flujo de una petición

`Cliente → Vite (proxy /api, solo en desarrollo) → Express → middleware → controlador → servicio → Quant Core / repositorio / adaptador → respuesta` con un `requestId` y una envoltura de éxito o error uniforme. La interfaz elige el almacén de datos con la cabecera `X-Datastore-Mode` (`POSTGRES_SUPABASE` o `MONGODB`).

## Quant Core y estrategias

Quant Core es independiente de HTTP, de bases de datos y de brokers: recibe entradas explícitas, aplica una política numérica determinista y devuelve resultados con disponibilidad explícita (`Availability`: valor o motivo de indisponibilidad, por ejemplo `NOT_IMPLEMENTED`). Su descripción funcional está en [estrategias y cores](estrategias-y-cores.md).

## Estado de integración

| Componente | Estado |
|---|---|
| Quant Core, contratos, API REST, interfaz, persistencia dual, instalador | Implementados |
| Ciclo de vida de opciones, libro de caja y posiciones (`/api/v2/lifecycle`, `/api/v2/portfolio`, `/api/v2/accounts`) | Parcialmente integrados: lógica probada, **repositorio en memoria** (no persiste entre reinicios) |
| Módulos `ledger` y `fills` (adaptadores PostgreSQL, MongoDB y en memoria) | Implementados y probados de forma aislada; **no conectados** al router por defecto; sus estructuras no las crea el instalador |
| Datos de mercado, IA y brokers | Requieren configuración externa y credenciales ([configuración](configuracion.md)) |

## Despliegue

El repositorio incluye `render.yaml` con el despliegue existente en Render ([pruebas y despliegue](pruebas-y-despliegue.md)).
