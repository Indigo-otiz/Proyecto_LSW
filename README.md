# SIXSEVEN: análisis y gestión de estrategias de opciones

SIXSEVEN es una aplicación web para estudiar dos estrategias de opciones sobre acciones:

- **Covered Call (CC):** tener 100 acciones y vender a otra persona el derecho a comprarlas a un precio fijado (*strike*) antes de una fecha, a cambio de un pago (*prima*).
- **Cash-Secured Put (CSP):** vender el compromiso de comprar 100 acciones a un precio fijado, con el dinero necesario reservado, a cambio de una prima.

La aplicación busca oportunidades, las analiza con varios criterios, simula resultados posibles y, si usted conecta una cuenta de práctica de un broker, prepara las órdenes. Solo trabaja con cuentas simuladas (**PAPER**): no opera dinero real, y el envío de órdenes está apagado mientras usted no lo habilite.

## Características principales

- **Tres modos de análisis:** buscar oportunidades en una lista de activos, estudiar un activo en detalle y comparar estrategias según sus acciones o su efectivo.
- **Siete criterios de análisis («cores»)** combinados en una puntuación: estrategia propia, técnico, indicadores, fundamental, institucional, noticias y simulación Monte Carlo ([estrategias y cores](docs/estrategias-y-cores.md)).
- **Cálculo cuantitativo propio:** precio Black-Scholes-Merton, sensibilidades (griegas), volatilidad implícita, árbol binomial y escenarios de ganancia y pérdida.
- **Órdenes PAPER** en Alpaca, Webull e Interactive Brokers (IBKR), con confirmación y verificación previa de la cuenta ([guía de brokers](docs/guia-brokers-ibkr-webull.md)).
- **Dos bases de datos a elegir en cada sesión:** PostgreSQL (Supabase) o MongoDB (Atlas).
- **Asistente explicativo opcional** con Gemini.

Cuando falta un dato, una credencial o una función no existe, la aplicación lo indica (`UNAVAILABLE`, con motivos como `NOT_IMPLEMENTED`) en lugar de inventar un resultado.

## Requisitos previos

- [Node.js 24](https://nodejs.org/) (incluye npm 11) y [Git](https://git-scm.com/downloads) para clonar el repositorio.
- Para guardar datos: un proyecto nuevo de Supabase y un clúster de MongoDB Atlas propios.
- Opcional, según lo que quiera usar: claves de proveedores de datos de mercado, de Gemini o de un broker en modo PAPER; para IBKR, Trader Workstation y Python.

## Instalación y ejecución

Hay dos niveles. Si no tiene experiencia con terminales, siga directamente la [guía de instalación](INSTALLATION.md), que explica cada paso.

**Arranque básico**, para comprobar que la aplicación se ejecuta. No necesita bases de datos ni cuentas, y no guarda usuarios ni datos:

```bash
git clone https://github.com/UltraFIC/fic-lsw-ago-dic-26-inv-e7.git proyecto
cd proyecto
npm ci
cp projects/rest-api/options_api/.env.example projects/rest-api/options_api/.env   # PowerShell: Copy-Item
npm run dev
```

Funciona si al abrir <http://localhost:5173> aparece la pantalla de acceso. El API queda en <http://127.0.0.1:3000>; para detener ambos, pulse Ctrl+C.

**Instalación funcional**, con usuarios y datos guardados: requiere preparar las dos bases y completar el archivo `.env`. Siga la [guía de instalación](INSTALLATION.md).

| Comando | Función |
|---|---|
| `npm run dev` | Compila el API y arranca API e interfaz |
| `npm start` | Arranca solo el API ya compilado |
| `npm run build` | Compila todo el proyecto |
| `npm test` | Pruebas automáticas ([pruebas y despliegue](docs/pruebas-y-despliegue.md)) |
| `npm run db:plan`, `db:install`, `db:verify`, `db:status`, `db:resume` | Instalador de las bases de datos |

## Tecnologías

TypeScript sobre Node.js 24 (monorepo con npm workspaces), Express 5, Zod, React 19 con Vite y Tailwind CSS (instalable como PWA), gráficos con lightweight-charts y TradingView, PostgreSQL (Supabase), MongoDB (Atlas), Vitest y un proceso auxiliar en Python para IBKR.

## Arquitectura y estructura del repositorio

El navegador muestra la interfaz, que llama a un API REST. El API valida cada petición, aplica los cálculos de Quant Core y habla con las bases de datos, los proveedores de datos y los brokers ([arquitectura](docs/arquitectura.md)).

| Carpeta | Contenido |
|---|---|
| `projects/frontend/options-ui` | Interfaz web ([frontend](docs/frontend.md)) |
| `projects/rest-api/options_api` | API REST ([documentación](projects/rest-api/options_api/README.md)) |
| `projects/packages/quant-core` | Cálculos financieros y cores ([documentación](projects/packages/quant-core/README.md)) |
| `projects/packages/contracts` | Formatos de datos compartidos ([documentación](projects/packages/contracts/README.md)) |
| `projects/auxiliary/ibkr-python` | Conector de IBKR por Trader Workstation |
| `database/`, `scripts/database/` | Instalador de las bases de datos |
| `database/direct/` | Scripts para preparar las bases sin el instalador |
| `scripts/`, `tests/`, `docs/` | Arranque y utilidades, pruebas y documentación |

## Documentación y recursos

| Documento | Para qué sirve |
|---|---|
| [Instalación](INSTALLATION.md) | Instalar y configurar desde cero |
| [Guía de brokers](docs/guia-brokers-ibkr-webull.md) | Conectar Alpaca, Webull o IBKR y habilitar órdenes de práctica |
| [Configuración](docs/configuracion.md) | Variables, perfiles y puertos |
| [Estrategias y cores](docs/estrategias-y-cores.md) | Qué calcula la aplicación |
| [Interfaz](docs/frontend.md) | Pantallas y uso |
| [API REST](docs/api-rest.md) y [contratos HTTP](docs/api/README.md) | Rutas y formatos |
| [Arquitectura](docs/arquitectura.md) y [persistencia](docs/persistencia.md) | Diseño interno y datos guardados |
| [Scripts directos de bases](database/direct/README.md) | Preparar las bases sin dependencias de npm |
| [Pruebas y despliegue](docs/pruebas-y-despliegue.md) | Verificaciones y despliegue de referencia |

**Videos y recursos de instalación:** [carpeta de Google Drive](https://drive.google.com/drive/folders/1FpWGxiZuISBVVSexnh5fNt4ahuA6rLYx?usp=sharing), con material explicativo para instalar, configurar y utilizar SIXSEVEN.

## Limitaciones relevantes

- Solo se admiten cuentas PAPER. Antes de habilitar el envío de órdenes lea los [riesgos conocidos](docs/guia-brokers-ibkr-webull.md#riesgos-conocidos).
- El envío de órdenes a los brokers se ha probado con simulaciones en las pruebas automáticas, que no realizan ninguna conexión real a proveedores ni brokers.
- Los precios usan un modelo europeo; las opciones sobre acciones de EE. UU. son de ejercicio americano, así que los resultados son aproximados.
- La caja, las posiciones y el ciclo de vida de las opciones (asignación y vencimiento) se guardan en memoria y se pierden al reiniciar.
- El nivel de opciones de una cuenta nueva figura como 0 hasta que el broker informa el real.
- El calendario bursátil NYSE cubre 2026 y 2027. Los umbrales cambiados en la interfaz duran hasta recargar la página.
- `npm run dev` está comprobado en Windows y Linux, no en macOS.

## Equipo y contexto académico

Proyecto del **Equipo 7 (SIXSEVEN)** del Laboratorio de Servicios Web. El núcleo común es **F0 (Core Quant)** y la estrategia asignada es **F2, Con Subyacente (Parte A)**: Covered Call y Cash-Secured Put, con el módulo de generación de ingresos sobre acciones y el seguimiento del costo base efectivo (fuente: *Projects 2026-AGO-DIC*). La planificación técnica cubre F0+F1+F2: además de la asignación del equipo (F0+F2 Parte A), incluye evaluadores de una sola opción (F1).

Este README es documentación técnica del producto; no es el documento académico final del curso.

### Trazabilidad A–H

| Apartado | Archivos | Verificación |
|---|---|---|
| A APIs | [OpenAPI](docs/api/openapi.json), [schemas](docs/api/schemas.json), [peticiones](projects/rest-api/options_api/requests/health.http) | Pruebas de contrato y de superficie HTTP |
| B Estructura | [Workspaces](package.json), [arquitectura](scripts/check-architecture.mjs) | `npm run check:architecture` |
| C Modelos | [Contratos](projects/packages/contracts/README.md), [modelos](projects/rest-api/options_api/src/models/README.md) | Pruebas de contratos |
| D Conexiones | [Supabase](projects/rest-api/options_api/src/database/supabase/port.ts), [MongoDB](projects/rest-api/options_api/src/database/mongodb/port.ts), [configuración](projects/rest-api/options_api/src/config/README.md) | Con dobles de prueba |
| E Servicios | [Health](projects/rest-api/options_api/src/services/healthService.ts), [Quant Core](projects/packages/quant-core/src/index.ts), [repositorios](projects/rest-api/options_api/src/repositories/ports.ts) | Pruebas de servicios |
| F Controladores | [Health controller](projects/rest-api/options_api/src/controllers/healthController.ts) | Pruebas de controladores |
| G Rutas | [Health routes](projects/rest-api/options_api/src/routes/healthRoutes.ts) | Pruebas de rutas |
| H App/Index | [App](projects/rest-api/options_api/src/app.ts), [Index](projects/rest-api/options_api/src/index.ts), [lifecycle](projects/rest-api/options_api/src/config/lifecycle.ts) | Pruebas de arranque y cierre |
