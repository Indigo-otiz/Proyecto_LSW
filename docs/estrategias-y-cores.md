# Estrategias, algoritmos y cores

Este documento resume lo que el producto calcula y en qué estado está cada módulo. Las fórmulas, las entradas y los límites matemáticos de cada algoritmo están en el [README de Quant Core](../projects/packages/quant-core/README.md) y los esquemas de entrada y salida en el [README de contratos](../projects/packages/contracts/README.md).

## Estrategias

| Estrategia | Descripción | Estado |
|---|---|---|
| **Covered Call (CC)** | Venta de una call cubierta por 100 acciones por contrato | Implementada: evaluador F2 (`evaluateUnderlyingComboStrategy`), cálculo y simulación (`/api/v2/cc/*`, `/api/v2/simulations`), órdenes PAPER con configuración externa |
| **Cash-Secured Put (CSP)** | Venta de una put con efectivo reservado como colateral | Implementada: evaluador F2, cálculo (`/api/v2/csp/*`), órdenes PAPER con configuración externa |
| Protective Put, Collar | Composiciones con subyacente | Implementadas como evaluadores de Quant Core; sin flujo de órdenes propio |
| Long/Short Call y Long/Short Put | Una sola pata (F1) | Implementadas como evaluadores de Quant Core |

Los evaluadores calculan ganancia y pérdida máximas, puntos de equilibrio, débito o crédito y mantienen el efectivo reservado fuera del P&L. Usan el modelo europeo de Black-Scholes-Merton para valorar: las opciones sobre acciones de EE. UU. son de ejercicio americano, por lo que los resultados son una aproximación y no sustituyen la liquidación real del broker.

## Núcleo cuantitativo (F0)

Funcionalidad implementada y verificada con pruebas unitarias independientes: pricing Black-Scholes-Merton para calls y puts europeas con dividend yield continuo; griegas Delta, Gamma, Theta, Vega y Rho; volatilidad implícita por bisección; valoración binomial CRR; escenarios explícitos de payoff terminal y de mark-to-market (precio, volatilidad, tiempo, tasa y dividendos, en 1D y 2D, con un máximo de 2 500 escenarios); Monte Carlo y probabilidad de beneficio sobre instantáneas explícitas de CC y CSP. Las entradas no válidas producen errores contractuales, nunca valores recortados en silencio.

## Seguimiento de costo base, ciclo de vida y flujo de caja

Estado: **parcialmente integrado**.

- Quant Core calcula el resultado de una expiración o asignación (`EXPIRED_WORTHLESS`, `ASSIGNED_STOCK`): acciones transferidas, efectivo intercambiado, **costo base efectivo por acción** y P&L realizado.
- El API expone `POST /api/v2/lifecycle/evaluate`, `POST /api/v2/lifecycle/assign` y `GET /api/v2/lifecycle/events`, y un resumen de cartera y caja (`/api/v2/portfolio/*`, `/api/v2/accounts/:accountId/*`).
- Estas rutas guardan su estado en un **repositorio en memoria**: los eventos, depósitos y posiciones se pierden al reiniciar y no existen tablas ni colecciones para ellos en las bases instaladas. Los módulos `ledger` y `fills` (con adaptadores PostgreSQL y MongoDB) están implementados y probados de forma aislada, pero no están conectados al router por defecto.

## Modos de análisis y cores

La interfaz ofrece tres modos de análisis: **Modo 1** (buscar oportunidades: screener y ranking), **Modo 2** (detalle de un activo con selección de cores, pesos y velas) y **Modo 3** (recomendador según la cuenta: acciones disponibles o efectivo). Los cores seleccionados se combinan en una puntuación de confluencia ponderada (`calculateConfluenceScore`); un core sin datos se informa como no disponible, con su motivo.

| Core | Qué evalúa | Notas de estado |
|---|---|---|
| `ESTRATEGIA_PROPIA` | Reglas de la estrategia sobre una política explícita (delta, vencimiento, prima) con observaciones de mercado, cuenta y costo base | Evaluador puro; los datos de cuenta provienen del broker |
| `TECNICO` | Soportes, resistencias y pivotes validados | Requiere velas históricas |
| `INDICADORES` | RSI, MACD, medias móviles, ADX y bandas de Bollinger con voto consolidado | Requiere velas históricas |
| `FUNDAMENTAL` | Salud financiera e ingresos con reglas explícitas | Requiere proveedor fundamental configurado |
| `INSTITUCIONAL` | Señales institucionales y *max pain* | Requiere datos de cadena de opciones |
| `NOTICIAS` | Sentimiento de noticias y proximidad de resultados (earnings) | Requiere proveedor de noticias |
| `MONTE_CARLO` | Probabilidad de beneficio mediante simulación | Plugin analítico sobre instantáneas explícitas de CC y CSP |
| IA explicativa | Síntesis y conversación sobre los resultados (`/api/v2/cores/ia/*`) | **Opcional** y solo informativa: requiere `GEMINI_API_KEY`; sin ella queda como no disponible |

Los siete cores se registran en el catálogo `CORES` de la base de datos. Qué proveedor alimenta cada capacidad (cotizaciones, cadena, velas, fundamentales, noticias, serie macro) se elige en la base de datos y se describe en [persistencia](persistencia.md). La disponibilidad real de cada core depende de que su proveedor tenga credenciales ([configuración](configuracion.md)); que exista la ruta o el módulo no acredita que el core produzca resultados sin esa configuración.

## Operaciones no implementadas

Operación en cuentas reales; transmisión de órdenes habilitada por defecto; persistencia de caja, posiciones y ciclo de vida en PostgreSQL o MongoDB; resiembra automática de catálogos y proveedores.
