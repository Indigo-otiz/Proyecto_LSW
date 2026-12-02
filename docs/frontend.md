# Interfaz web

Aplicación React 19 con Vite, Tailwind CSS y PWA, en `projects/frontend/options-ui`. Consume el API con rutas relativas (`/api/v2/...`).

## Ejecución

`npm run dev` (en la raíz) arranca el API y esta interfaz. La interfaz usa el puerto **5173** (Vite); `npm run dev -- --ui-port 5176` selecciona otro (en PowerShell 5.1 escriba `'--'` entre comillas). En desarrollo, Vite reenvía `/api` al API en `http://127.0.0.1:3000` (o al destino de `SIXSEVEN_API_PROXY`, que se define **solo** en `projects/frontend/options-ui/.env`; ver [configuración](configuracion.md)). La interfaz tiene recarga en caliente (HMR); el API no: tras cambiar el API hay que reiniciar `npm run dev`.

Otros comandos: `npm run build:ui` (compilación de producción, `projects/frontend/options-ui/dist`), `npm run test:ui` y `npm run test:e2e-modos` (pruebas).

## Pantallas

| Pantalla | Contenido |
|---|---|
| Acceso | Registro e inicio de sesión (recursos aprobados en [docs/ux/login-approved](ux/login-approved/INTEGRACION.md)) y selección del almacén de datos |
| Análisis | Los tres modos: **Modo 1** buscar oportunidades (estrategia CC/CSP, universo, ranking Top 5/10, cores y pesos), **Modo 2** detalle de un activo (velas, diagnóstico por core, simulación histórica, vista previa de orden) y **Modo 3** recomendador según la cuenta |
| Cadena | Cadena de opciones por vencimiento |
| Lista de seguimiento | Activos y cotizaciones |
| Órdenes y cartera | Intenciones de orden PAPER y resumen de cuenta |
| Conexiones | Alta y verificación de cuentas de broker y de proveedores |

Las funciones que dependen de datos de mercado, IA o brokers muestran su estado de configuración (no configurado, no disponible) cuando no hay credenciales. La interfaz no transmite órdenes por sí sola: el envío lo decide el servidor y está deshabilitado por defecto.

## PWA

La interfaz publica un manifiesto y un shell sin conexión (`pwa-build.ts`); el modo sin conexión solo cubre el shell, no los datos.

## Estructura

`src/screens` (pantallas), `src/features` (screener, confluencia, gráficos, simulación, explicación con IA, trading), `src/components`, `src/services/api.ts` (cliente HTTP) y `src/context`. Las pruebas están junto al código (`__tests__`) y en `tests/e2e/demo` ([README](../tests/e2e/demo/README.md)).
