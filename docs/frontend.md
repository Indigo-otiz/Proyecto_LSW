# Interfaz web

Aplicación React 19 con Vite, Tailwind CSS y PWA, en `projects/frontend/options-ui`. Consume el API con rutas relativas (`/api/v2/...`).

## Ejecución

`npm run dev` (en la raíz) arranca el API y esta interfaz. La interfaz usa el puerto **5173** (Vite); `npm run dev -- --ui-port 5176` selecciona otro (en PowerShell 5.1 escriba `'--'` entre comillas). En desarrollo, Vite reenvía `/api` al API en `http://127.0.0.1:3000` (o al destino de `SIXSEVEN_API_PROXY`, que se define **solo** en `projects/frontend/options-ui/.env`; ver [configuración](configuracion.md)). La interfaz tiene recarga en caliente (HMR); el API no: tras cambiar el API hay que reiniciar `npm run dev`.

Otros comandos: `npm run build:ui` (compilación de producción, `projects/frontend/options-ui/dist`), `npm run test:ui` y `npm run test:e2e-modos` (pruebas).

## Pantallas

| Pantalla | Contenido |
|---|---|
| Acceso | **Crear cuenta** e **Iniciar sesión**, con elección del almacén de datos y de la cuenta de broker; también permite analizar sin cuenta ([documento histórico del diseño](ux/login-approved/INTEGRACION.md)) |
| Mi cuenta | Identidad, almacén de la sesión y cuenta de broker activa |
| Mis listas | Activos en seguimiento y cotizaciones |
| Cadena de Opciones | Contratos por vencimiento |
| Estrategias | Tres modos: **1 · Buscar oportunidades** (universo, ranking Top 5/10, cores y pesos), **2 · Analizar un activo** (velas, cadena, diagnóstico por core, noticias, asistente y simulación histórica) y **3 · Comparar estrategias** (según las acciones o el efectivo de la cuenta). Los tres permiten preparar una orden CC/CSP |
| Mis órdenes y Mi cartera | Órdenes PAPER y resumen de la cuenta |
| Conexiones | Alta y verificación de cuentas de broker y de proveedores |

Las cuentas de demostración que ofrece la interfaz son datos simulados con fines educativos, no operaciones reales.

Las funciones que dependen de datos de mercado, IA o brokers muestran su estado de configuración (no configurado, no disponible) cuando no hay credenciales. La interfaz no transmite órdenes por sí sola: el envío lo decide el servidor y está deshabilitado por defecto.

El [documento del diseño de acceso](ux/login-approved/INTEGRACION.md) es un artefacto histórico y se conserva sin cambios: describe la etapa previa a la implementación y menciona carpetas que no forman parte de la entrega. El componente en uso está en `projects/frontend/options-ui/src/components/auth/approved/`.

## Análisis

- **Configurar cores:** el botón «Configurar» junto a un core edita sus umbrales (como máximo ocho campos por formulario, con rango y valor predeterminado). Se comparten entre los tres modos y **duran hasta recargar la página**. Detalle en [estrategias y cores](estrategias-y-cores.md#configurar-cores).
- **Modo 2:** las noticias que declara el core de noticias aparecen en la sección «Noticias recientes», con fuente, fecha y enlace; el asistente de análisis («Consultar con Gemini») va a continuación del diagnóstico, es informativo y no modifica la evaluación.
- **Evidencia incompleta:** cuando un core no puede evaluar, o incumple y además falta evidencia, se listan las entradas que faltan o son inválidas, tomadas de la propia respuesta del core.
- **Cuenta del análisis:** solo se pide elegir cuenta cuando la sesión no la identifica, y solo se avisa si la lectura de cartera tiene problemas.

## Órdenes CC/CSP desde los modos

«Preparar orden» (modos 1 y 2) y la vista previa del modo 3 llevan a la misma mesa de órdenes con el contrato, strike, vencimiento y prima elegidos. Sin contrato vigente con prima de la cadena no se puede preparar, y la mesa no completa precios, strikes ni vencimientos por omisión. Antes de transmitir, la persona revisa el resultado del preflight, acepta expresamente la obligación de asignación y confirma dentro del plazo del token. El resultado distingue orden recibida, rechazada, no enviada y no confirmada; en las dos situaciones con orden posible en el broker se puede consultar su estado. Al revisar una orden se verifica primero el saldo de la cuenta elegida (en IBKR, con el canal elegido). Cambiar contratos, precio o cuenta después de prepararla **no** invalida la confirmación: cancele y vuelva a prepararla ([riesgos conocidos](guia-brokers-ibkr-webull.md#riesgos-conocidos)). En Cartera, la sincronización de saldo de una cuenta IBKR usa el canal TWS y muestra la causa si la verificación falla. Flujo y códigos en [API REST](api-rest.md#flujo-de-una-orden-cccsp).

## PWA

La interfaz publica un manifiesto y un shell sin conexión (`pwa-build.ts`); el modo sin conexión solo cubre el shell, no los datos.

## Estructura

`src/screens` (pantallas), `src/features` (screener, confluencia, gráficos, simulación, explicación con IA, trading), `src/components`, `src/services/api.ts` (cliente HTTP) y `src/context`. Las pruebas están junto al código (`__tests__`) y en `tests/e2e/demo` ([README](../tests/e2e/demo/README.md)).
