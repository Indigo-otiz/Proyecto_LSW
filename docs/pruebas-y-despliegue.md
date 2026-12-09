# Pruebas y despliegue

## Comandos de verificación

| Comando | Qué hace |
|---|---|
| `npm run typecheck` | Comprobación de tipos en todos los workspaces |
| `npm test` | Pruebas del repositorio con Vitest (contratos, Quant Core, API, persistencia, instalador, documentación) |
| `npm run test:ui` | Pruebas de la interfaz |
| `npm run test:e2e-modos` | Prueba de extremo a extremo de los tres modos de análisis, con datos sintéticos |
| `npm run check:architecture` | Comprueba las fronteras entre paquetes |
| `npm run check:render-contract` | Comprueba el contrato de compilación usado por el despliegue |
| `npm run demo:sintetico` | Demostración con datos sintéticos, sin conexiones externas |
| `npm run build` | Compila todos los workspaces |

Las pruebas por defecto **no** se conectan a bases de datos remotas, brokers ni proveedores: usan dobles de prueba y datos sintéticos. Que estas pruebas pasen demuestra el comportamiento de cada módulo de forma aislada; **no** acredita que la aplicación opere de extremo a extremo con credenciales reales. Algunos scripts de verificación de las bases de datos exigen una base desechable propia y variables específicas de prueba; no forman parte del uso normal.

El flujo de órdenes CC/CSP PAPER (validación de la intención, preflight, compuerta y alcance acotado) se prueba con dobles del broker; ninguna prueba transmite a un broker real.

## Documentación

`tests/docs/documentation.test.ts` comprueba la documentación distribuida: enlaces y anclas relativas, comandos `npm run` existentes, subcomandos y opciones del instalador, variables de entorno reconocidas, rutas de API existentes en el router y ausencia de secretos.

## Despliegue

El archivo [`render.yaml`](../render.yaml) describe un despliegue de ejemplo con tres servicios:

| Servicio | Tipo | Notas |
|---|---|---|
| `sixseven-options-api` | Node | Compila con `npm run build:api` y `npm run check:render-contract`; arranca `node projects/rest-api/options_api/dist/index.js`; salud en `/api/v1/health`; perfil `F2A_PERSISTENCE` |
| `sixseven-options-ui` | Sitio estático | Compila con `npm run build:ui`; publica `projects/frontend/options-ui/dist`; usa `VITE_API_URL` |
| `sixseven-ibkr-gateway` | Docker | Definición del Client Portal Gateway de IBKR (`docker/ibkr`). El despliegue en Render **no es operativo** para conectar cuentas; use TWS ([guía de brokers](guia-brokers-ibkr-webull.md#ibkr-interactive-brokers)) |

Las variables marcadas `sync: false` (`SUPABASE_URL`, `SUPABASE_DB_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `MONGODB_URI`, credenciales de Alpaca y `GEMINI_API_KEY`) deben cargarse en el panel de la plataforma; nunca en el repositorio. Las bases deben prepararse **antes** con el instalador ([INSTALLATION.md](../INSTALLATION.md)); el despliegue no instala estructuras.

**Estado:** es una definición de referencia **no verificada** en la plataforma remota. Requiere cuentas, credenciales y bases propias de quien despliega.
