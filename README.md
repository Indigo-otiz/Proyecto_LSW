# SIXSEVEN — plataforma de análisis y gestión de estrategias de opciones

SIXSEVEN es una aplicación web para analizar oportunidades de **Covered Call (CC)** y **Cash-Secured Put (CSP)** sobre acciones, con un núcleo cuantitativo propio (Quant Core), un API REST en Node.js y una interfaz React. Evalúa estrategias de opciones, combina varios módulos de análisis («cores») en una confluencia ponderada, simula escenarios de resultado y, con configuración externa, prepara órdenes contra cuentas PAPER de brokers. Las órdenes de Covered Call y Cash-Secured Put se preparan desde los tres modos de análisis; su transmisión está deshabilitada por defecto.

Esta documentación técnica describe el estado real del producto y **no es el documento académico final** del curso.

## Asignación académica y alcance

Equipo 7 — SIXSEVEN. Núcleo común obligatorio: **F0 (Core Quant)**. Estrategias asignadas: **F2: Con Subyacente (Parte A)** con **Covered Call** y **Cash-Secured Put**. Responsabilidad específica: F0 más el módulo de generación de flujo de caja e ingresos sobre acciones, con seguimiento de costo base efectivo (fuente: *Projects 2026-AGO-DIC*, apartado «Mapeo de la Distribución por Equipos»).

La planificación técnica del repositorio cubre F0+F1+F2: además de la asignación del equipo (F0+F2 Parte A) incluye evaluadores de una sola pata (F1). La asignación describe responsabilidades; **que una capacidad aparezca en ella no implica que esté operativa**: el estado real de cada módulo se detalla en [estrategias y cores](docs/estrategias-y-cores.md) y en [Limitaciones relevantes](#limitaciones-relevantes).

## Estado de las funcionalidades

| Estado | Funcionalidad |
|---|---|
| **Implementada** | Pricing Black-Scholes-Merton europeo, griegas (Delta, Gamma, Theta, Vega, Rho), volatilidad implícita, árbol binomial CRR, escenarios de payoff terminal y mark-to-market, evaluadores F1 (Long/Short Call/Put) y F2 (Covered Call, Cash-Secured Put, Protective Put, Collar), Monte Carlo y probabilidad de beneficio, siete cores de análisis con confluencia y umbrales configurables, API REST v1/v2, interfaz con tres modos (screener, detalle de activo, recomendador), preparación de órdenes CC/CSP PAPER desde los tres modos con validación de la intención y preflight de solo lectura en el servidor, persistencia dual PostgreSQL/Supabase y MongoDB, catálogos y proveedores configurables, instalador de bases de datos, arranque local con un comando |
| **Requiere configuración externa** | Datos de mercado reales (Alpaca, Yahoo Finance, Finnhub, Tradier, SEC EDGAR, FRED, Alpha Vantage, FMP, Webull), IA explicativa (Gemini), cuentas de broker PAPER (Alpaca, Webull, IBKR) y custodia de sus credenciales |
| **Parcialmente integrada** | Ciclo de vida de opciones (asignación/expiración y costo base efectivo), libro de caja y posiciones: las rutas existen y la lógica está probada, pero usan un repositorio **en memoria** (se pierde al reiniciar) y sus tablas no forman parte del instalador. Los módulos `ledger` y `fills`, con adaptadores PostgreSQL y MongoDB, existen y están probados, pero no se conectan al router por defecto |
| **Limitaciones conocidas** | B1: el nivel de opciones de una cuenta nueva es 0 hasta recibir la respuesta del broker. B2: el gestor de persistencia traduce algunos estados de orden a valores que el CHECK de PostgreSQL rechaza (en PostgreSQL solo se guardan `FILLED` y `REJECTED`; los demás quedan en MongoDB). Los evaluadores usan un modelo europeo, mientras que las opciones sobre acciones de EE. UU. son de ejercicio americano. El preflight de órdenes de opciones tiene lectores para Alpaca, Webull e IBKR (los dos últimos sin nivel de opciones verificado); existen [riesgos conocidos al habilitar la transmisión](docs/guia-brokers-ibkr-webull.md#riesgos-conocidos); el calendario bursátil NYSE cubre 2026–2027; los umbrales modificados en la interfaz duran hasta recargar la página |
| **No implementada** | Operación en cuentas reales (solo PAPER), transmisión de órdenes habilitada por defecto, y la comprobación en el *pooler* de Supabase en modo sesión y en el editor SQL del panel |

## Tecnologías

Node.js 24 y npm 11 (monorepo ESM con npm workspaces) · TypeScript · Express 5 · Zod 4 · React 19 con Vite, Tailwind CSS y PWA · lightweight-charts y un widget de TradingView para gráficos · Vitest 4 · PostgreSQL (Supabase, mediante PostgREST) y MongoDB (Atlas) con los controladores `pg` y `mongodb`.

## Arquitectura general

`Routes → Middleware → Controllers → Services`. Los servicios consumen Quant Core, puertos de repositorios y adaptadores de brokers y de datos de mercado; los repositorios y los modelos no hacen HTTP. `App` configura Express e `Index` carga la configuración, compone las dependencias, escucha y cierra ordenadamente. Más detalle en [arquitectura](docs/arquitectura.md); `npm run check:architecture` verifica imports y ciclos.

### Trazabilidad A–H

| Apartado | Archivos funcionales / contractuales | Verificación |
|---|---|---|
| A APIs | [OpenAPI](docs/api/openapi.json), [schemas](docs/api/schemas.json), [requests](projects/rest-api/options_api/requests/health.http), [rutas REST](docs/api-rest.md) | Pruebas de contrato y de superficie HTTP |
| B Estructura | [Workspaces](package.json), [arquitectura](scripts/check-architecture.mjs) | `npm run check:architecture` |
| C Modelos | [Contratos](projects/packages/contracts/README.md), [modelos](projects/rest-api/options_api/src/models/README.md) | Pruebas de contratos |
| D Conexiones | [Supabase](projects/rest-api/options_api/src/database/supabase/port.ts), [MongoDB](projects/rest-api/options_api/src/database/mongodb/port.ts), [configuración](projects/rest-api/options_api/src/config/README.md), [persistencia](docs/persistencia.md) | Las pruebas automáticas estándar no realizan ninguna conexión real a proveedores ni brokers; las conexiones a las bases solo se abren con el perfil `F2A_PERSISTENCE` |
| E Servicios | [Health](projects/rest-api/options_api/src/services/healthService.ts), [Quant Core](projects/packages/quant-core/src/index.ts), [repositorios](projects/rest-api/options_api/src/repositories/ports.ts) | Pruebas de servicios |
| F Controladores | [Health controller](projects/rest-api/options_api/src/controllers/healthController.ts) | Pruebas de controladores |
| G Rutas | [Health routes](projects/rest-api/options_api/src/routes/healthRoutes.ts) | Pruebas de rutas |
| H App/Index | [App](projects/rest-api/options_api/src/app.ts), [Index](projects/rest-api/options_api/src/index.ts), [lifecycle](projects/rest-api/options_api/src/config/lifecycle.ts) | Pruebas de arranque y cierre |

Las capacidades que el producto no ofrece se publican como `UNAVAILABLE` con el motivo `NOT_IMPLEMENTED` en lugar de resultados inventados.

## Organización del repositorio

| Carpeta | Contenido |
|---|---|
| `projects/packages/contracts` | Esquemas Zod y tipos compartidos ([documentación](projects/packages/contracts/README.md)) |
| `projects/packages/quant-core` | Algoritmos cuantitativos, estrategias y cores, independientes de HTTP e infraestructura ([documentación](projects/packages/quant-core/README.md)) |
| `projects/rest-api/options_api` | API REST Express ([documentación](projects/rest-api/options_api/README.md)) |
| `projects/frontend/options-ui` | Interfaz React/Vite ([documentación](docs/frontend.md)) |
| `database/` y `scripts/database/` | Paquete y CLI del instalador de bases de datos |
| `database/direct/` | Scripts autocontenidos para preparar las bases sin el instalador ([documentación](database/direct/README.md)) |
| `scripts/` | Arranque (`dev.mjs`), verificaciones y utilidades |
| `tests/` | Pruebas del repositorio |
| `docs/` | Documentación técnica, contratos HTTP (`docs/api`) y recursos de interfaz (`docs/ux`) |

## Requisitos previos

Node.js 24 (`>=24 <25`) y npm 11 (`>=11 <12`); Docker solo para ejecutar las pruebas con bases locales. Para persistir datos: una base nueva de PostgreSQL (por ejemplo un proyecto de Supabase) y una base nueva de MongoDB (por ejemplo en Atlas), de **su propia cuenta**, o bases locales para pruebas. Puede prepararlas con el instalador automatizado o con los scripts directos (ambos caminos en [INSTALLATION.md](INSTALLATION.md)); nada depende de cuentas, nombres o infraestructura de terceros.

## Arranque rápido

```bash
npm ci
cp projects/rest-api/options_api/.env.example projects/rest-api/options_api/.env   # PowerShell: Copy-Item
npm run dev
```

Con ese `.env` de ejemplo el API arranca en `CONTRACT_ONLY` (sin integraciones ni bases de datos), lo que sirve para comprobar el arranque. La interfaz queda en <http://localhost:5173> y el API en <http://127.0.0.1:3000>. **La instalación funcional con persistencia** (`F2A_PERSISTENCE`, ambas bases preparadas) se describe paso a paso en [INSTALLATION.md](INSTALLATION.md).

## Comandos principales

| Comando | Función |
|---|---|
| `npm ci` | Instala las dependencias de forma reproducible |
| `npm run dev` | Compila el API y arranca API e interfaz (`npm run dev -- --ui-port 5176` cambia el puerto de la interfaz; en Windows PowerShell 5.1 escriba `'--'` entre comillas) |
| `npm run build` / `npm run build:api` | Compila los workspaces / el API y sus paquetes |
| `npm start` | Arranca el API compilado |
| `npm run typecheck` | Comprueba tipos |
| `npm test` | Suite de pruebas (ver [pruebas y despliegue](docs/pruebas-y-despliegue.md)) |
| `npm run test:ui` / `npm run test:e2e-modos` | Pruebas de la interfaz |
| `npm run check:architecture` / `npm run check:render-contract` | Límites arquitectónicos / contrato de despliegue |
| `npm run db:plan` / `db:install` / `db:resume` / `db:verify` / `db:status` | Instalador de bases de datos (Camino A); el Camino B usa los scripts de `database/direct/` |

## Documentación

[Instalación](INSTALLATION.md) · [Arquitectura](docs/arquitectura.md) · [API REST](docs/api-rest.md) · [Estrategias y cores](docs/estrategias-y-cores.md) · [Frontend](docs/frontend.md) · [Persistencia](docs/persistencia.md) · [Configuración](docs/configuracion.md) · [Guía de brokers](docs/guia-brokers-ibkr-webull.md) · [Scripts directos de bases](database/direct/README.md) · [Pruebas y despliegue](docs/pruebas-y-despliegue.md) · [Contratos HTTP](docs/api/README.md).

## Limitaciones relevantes

- La instalación de las bases (instalador y scripts directos) se probó con PostgreSQL, MongoDB y PostgREST **locales**; ambos caminos también se comprobaron sobre un proyecto gratuito de Supabase y un clúster gratuito de MongoDB Atlas reales (no verificados: el *pooler* de Supabase en modo sesión y el editor SQL del panel).
- El arranque con `npm run dev` está verificado en Windows y Linux; **macOS no está verificado**.
- Una respuesta `UP` de `/api/v1/health` solo indica que el proceso responde: no acredita persistencia, proveedores, brokers ni funcionalidad integral.
- Solo se admiten cuentas PAPER. La transmisión de órdenes está deshabilitada salvo configuración expresa y no debe habilitarse con credenciales reales. Las intenciones de orden CC/CSP exigen además habilitar el broker por entorno del proceso ([guía de brokers](docs/guia-brokers-ibkr-webull.md)); el flujo se ha probado con dobles de prueba, no contra el broker como parte de esta entrega.
- Limitaciones B1 y B2 descritas arriba; el ledger, las posiciones y el ciclo de vida usan almacenamiento en memoria.
- No guarde credenciales en archivos versionados: `.env` está ignorado por Git y los `.env.example` solo contienen valores vacíos o ficticios.
