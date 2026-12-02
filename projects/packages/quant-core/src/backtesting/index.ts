/**
 * API pública de la simulación histórica (backtesting) de quant-core.
 *
 * Flujo general:
 *  1. El servicio de la API (`backtestService.ts`) descarga de Alpaca los datos reales del pasado y arma un
 *     `HistoricalDataset` (velas del subyacente, contratos de opciones y sus velas).
 *  2. Llama a una de estas funciones principales, que calculan sin red, sin base de datos y sin reloj del sistema:
 *     - `listEntryContracts`: contratos que existían en la fecha de entrada (pantalla «Buscar contratos»).
 *     - `simulateHistoricalPosition`: una posición CSP o CC elegida por el usuario, día a día.
 *     - `runAutomaticBacktest`: la estrategia aplicada sola en una ventana: las reglas de la estrategia eligen el
 *       contrato y, si el filtro está activo, los cores TECNICO e INDICADORES deciden si se entra.
 *     El servicio usa además las auxiliares `checkUnderlyingCoverage`, `requiredWarmupSessions` e
 *     `isMonthlyExpiration` para comprobar datos y decidir qué descargar.
 *  3. El valor y las decisiones de cada día se calculan con las consultas por índice de `Market` (`market.ts`),
 *     que solo devuelven datos de ese día o anteriores: así se evita el sesgo de anticipación (mirar el futuro).
 */
export { simulateHistoricalPosition } from './position.js';
export { listEntryContracts } from './entryContracts.js';
export type { HistoricalDataset, UnderlyingBar, OptionContractInfo, OptionBar } from './market.js';
export { runAutomaticBacktest, requiredWarmupSessions } from './automatic.js';
export type { AutomaticRunOptions } from './automatic.js';
export { checkUnderlyingCoverage, isMonthlyExpiration } from './coverage.js';
export type { CoverageInput, CoverageIssue } from './coverage.js';
