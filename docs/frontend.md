# Interfaz web

Aplicación React 19 con Vite, Tailwind CSS y PWA, en `projects/frontend/options-ui`. Consume el API con rutas relativas (`/api/v2/...`).

## Ejecución

`npm run dev` (en la raíz) arranca el API y esta interfaz. La interfaz usa el puerto **5173** (Vite); `npm run dev -- --ui-port 5176` selecciona otro (en PowerShell 5.1 escriba `'--'` entre comillas). En desarrollo, Vite reenvía `/api` al API en `http://127.0.0.1:3000` (o al destino de `SIXSEVEN_API_PROXY`, que se define **solo** en `projects/frontend/options-ui/.env`; ver [configuración](configuracion.md)). La interfaz tiene recarga en caliente (HMR); el API no: tras cambiar el API hay que reiniciar `npm run dev`.

Otros comandos: `npm run build:ui` (compilación de producción, `projects/frontend/options-ui/dist`), `npm run test:ui` y `npm run test:e2e-modos` (pruebas).

## Pantallas

| Pantalla | Contenido |
|---|---|
| Acceso | Registro e inicio de sesión (recursos aprobados en [docs/ux/login-approved](ux/login-approved/INTEGRACION.md)) y selección del almacén de datos |
| Análisis | Los tres modos: **Modo 1** buscar oportunidades (estrategia CC/CSP, universo, ranking Top 5/10, cores y pesos), **Modo 2** detalle de un activo (velas, cadena de contratos, diagnóstico por core, noticias recientes, asistente de análisis, simulación histórica) y **Modo 3** recomendador según la cuenta. Los tres permiten preparar una orden CC/CSP |
| Cadena | Cadena de opciones por vencimiento |
| Lista de seguimiento | Activos y cotizaciones |
| Órdenes y cartera | Intenciones de orden PAPER y resumen de cuenta |
| Conexiones | Alta y verificación de cuentas de broker y de proveedores |

Las funciones que dependen de datos de mercado, IA o brokers muestran su estado de configuración (no configurado, no disponible) cuando no hay credenciales. La interfaz no transmite órdenes por sí sola: el envío lo decide el servidor y está deshabilitado por defecto.

## Análisis

- **Configurar cores:** el botón «Configurar» junto a un core edita sus umbrales (como máximo ocho campos por formulario, con rango y valor predeterminado). Se comparten entre los tres modos y **duran hasta recargar la página**. Detalle en [estrategias y cores](estrategias-y-cores.md#configurar-cores).
- **Modo 2:** las noticias que declara el core de noticias aparecen en la sección «Noticias recientes», con fuente, fecha y enlace; el asistente de análisis («Consultar con Gemini») va a continuación del diagnóstico, es informativo y no modifica la evaluación.
- **Evidencia incompleta:** cuando un core no puede evaluar, o incumple y además falta evidencia, se listan las entradas que faltan o son inválidas, tomadas de la propia respuesta del core.
- **Cuenta del análisis:** solo se pide elegir cuenta cuando la sesión no la identifica, y solo se avisa si la lectura de cartera tiene problemas.

## Órdenes CC/CSP desde los modos

«Preparar orden» (Modos 1 y 2) y la continuación desde la vista previa (Modo 3) llevan a la misma mesa de órdenes con el contrato, strike, vencimiento y prima elegidos. Sin contrato vigente con prima de la cadena no se puede preparar, y la mesa no completa precios, strikes ni vencimientos por omisión. Antes de transmitir, la persona revisa el resultado del preflight, acepta expresamente la obligación de asignación y confirma dentro del plazo del token. El resultado distingue orden recibida, rechazada, no enviada y no confirmada; en las dos situaciones con orden posible en el broker se puede consultar su estado. Al revisar una orden se verifica primero el saldo de la cuenta elegida (en IBKR, con el canal elegido). Cambiar contratos, precio o cuenta después de prepararla **no** invalida la confirmación: cancele y vuelva a prepararla ([riesgos conocidos](guia-brokers-ibkr-webull.md#riesgos-conocidos)). En Cartera, la sincronización de saldo de una cuenta IBKR usa el canal TWS y muestra la causa si la verificación falla. Flujo y códigos en [API REST](api-rest.md#flujo-de-una-orden-cccsp).

## PWA

La interfaz publica un manifiesto y un shell sin conexión (`pwa-build.ts`); el modo sin conexión solo cubre el shell, no los datos.

## Estructura

`src/screens` (pantallas), `src/features` (screener, confluencia, gráficos, simulación, explicación con IA, trading), `src/components`, `src/services/api.ts` (cliente HTTP) y `src/context`. Las pruebas están junto al código (`__tests__`) y en `tests/e2e/demo` ([README](../tests/e2e/demo/README.md)).
