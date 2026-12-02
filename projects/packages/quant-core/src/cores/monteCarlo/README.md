# Core MONTE_CARLO

Plugin analítico local sobre snapshots explícitos CC/CSP. No adquiere datos ni ejecuta órdenes. La integración en el registro/barrel central y API/UI se coordina por separado.

## Entrada y diagnóstico

Contexto requerido: símbolo, estrategia (`COVERED_CALL`/`CASH_SECURED_PUT`), timeframe explícito, `asOf` y `evaluatedAt` con offset. Los instantes se normalizan a UTC y asOf no supera evaluatedAt; una identidad inválida arroja `MonteCarloInputError` con código/ruta sin copiar el snapshot en el error.

`monteCarloInput` requiere `inputId`, `contractId`, `currency: USD`, `optionType`, `expirationAt`, `contractQuantity`, `contractMultiplier`, `totalFees`, `seed` y `policy:{id,approvalRef,minPoP,maxObservationAgeSeconds}`. No hay defaults para política, drift, IV, semilla, moneda ni multiplicador.

`market`, `volatility` y `drift` usan Availability común. Cada valor declara símbolo/fuente/observedAt. Mercado e IV declaran contrato/tipo/moneda/expirationAt concordantes. Mercado aporta spot/strike/`premiumPerUnit` (cotización prospectiva seleccionada); IV aporta `annualIV` (fracción anual,0.25=25%); drift aporta `annualRate` aritmético anual, incluso negativo. IV0 es válido,25 permanece25 y nunca se interpreta silenciosamente como25%.

`UNAVAILABLE` distingue NOT_PROVIDED, razones del proveedor y INVALID_INPUT/INVALID_DATA, sin IV ni prima inventadas. Un dato futuro respecto a asOf es inválido. Una observación completa cuya edad al corte excede el máximo explícito produce DEGRADED/STALE_DATA; igualdad es fresca. Ausencia/invalidez domina antigüedad. Ninguno de esos casos simula. Las referencias de aprobación/fuente son declaraciones del llamador, no autenticación real.

Tiempo ACT/365F: `(expirationAt-asOf)/(365*86400000)`; horizonte0..366 días exactos. El DTO mide freshness como evaluatedAt-asOf, mientras evidencia conserva edades por observación respecto al corte. No depende de TZ del sistema ni días hábiles.

## Semilla reproducible

Algoritmo `GBM_IV_PM48271_BOX_MULLER_V1`. Semilla requerida1..2147483646. Cada evaluación crea estado propio: `state=(48271*state)%2147483647`, `U=state/2147483647`. El producto entero permanece por debajo de2^53 y U está estrictamente entre0 y1. No se consulta aleatoriedad externa.

Box–Muller toma dos uniformes: radio `sqrt(-2*ln(U1))`, ángulo `2*pi*U2`; produce primero coseno y conserva el seno para la siguiente llamada, incluso entre trayectorias. Cambiar orden/algoritmo cambia resultados y exige otra versión. Una llamada intercalada a otro snapshot no afecta el estado. Misma entrada/versión/runtime produce igualdad exacta; entre librerías matemáticas se usan tolerancias de diseño, sin prometer igualdad binaria.

## GBM y costo computacional

`mu=annualRate` es drift aritmético, distinto de `mu-sigma²/2` del log-precio. Por paso se suma al log del spot `(mu-sigma²/2)*dt + sigma*sqrt(dt)*Z`, con Z normal estándar. Es la transición exacta GBM, no Euler ni una caminata con precios negativos. IV es sigma anual explícita; no basta para determinar una probabilidad física real.

N=10000 fijo. Para T>0 hay ceil(horizonte en días) pasos uniformes de hasta un día; se recorren primero todos los pasos de una trayectoria y después la siguiente. Se valida cada precio intermedio. Solo se guardan10000 terminales y pagos: memoriaO(10000), trabajoO(10000*steps), máximo366 pasos. No hay SLA de velocidad certificado.

T0 conserva exactamente spot; sigma0 da `S0*exp(mu*T)` y spot0 permanece0. No se usan normales en esos límites. Un overflow, número no finito o underflow de spot positivo invalida todo el resultado, sin descartar trayectorias. El diagnóstico local NUMERIC_ERROR usa la razón pública INVALID_DATA.

Referencias de aceptación fijadas en D6 antes del código: CSP30=0.8440144226111786, CC45=0.5599437950221929, CSP365=0.5, cada una con seeds1/42/20261108. Son supervivencias lognormales analíticas calculadas mediante integración independiente; error absoluto permitido0.02 por caso, no una promesa de precisión de mercado. Los momentos del log-precio tienen tolerancias estadísticas predefinidas y no se cambian semillas para obtener PASS.

## Pagos y definición de beneficio

`u=quantity*multiplier`, `p=prima-comisionesTotales/u`. CSP: pago unitario `p-max(K-ST,0)` y breakeven `K-p`. CC: pago unitario `min(ST,K)-S0+p` y breakeven `S0-p`. Multiplicar por u entrega USD totales. Las comisiones se restan una vez; no se redondea antes de contar. CC usa spot prospectivo del corte, no costo histórico de cartera. No incluye carry ni dividendos separados, ni ejercicio anticipado.

Ejemplo CSP K100/prima3/u20/comisiones10: p2.5, P&L con ST95=-50 USD y con ST105=50 USD. CC S0100/K105/prima2/u100/comisiones0: ST90/105/120 da -800/700/700 USD; el call limita la ganancia.

PoP es la fracción de10000 pagos con P&L>=0: **el equilibrio cuenta**, siguiendo el plan maestro. Comparar solo ST con breakeven sería incorrecto para CC si K<breakeven o CSP si p<0: el máximo pago es negativo y PoP0. CC S0100/K90/prima2 nunca supera -8 por unidad. Esta precisión impide una falsa probabilidad positiva por ignorar el límite del call.

## Percentiles y distribución

Los percentiles5/50/95 se calculan sobre copia ordenada, con h=(n-1)q e interpolación lineal. Para[0,10,20,30,40] resultan2/20/38. Se distinguen percentiles del precio y del P&L total. El histograma del P&L tiene20 intervalos de igual ancho: izquierda incluida, derecha excluida salvo el último; para datos constantes hay un intervalo. Conteos suman10000.

Error de muestreo estimado=`sqrt(PoP*(1-PoP)/10000)`, bajo supuestos del modelo. No es intervalo de confianza ni precisión predictiva. En PoP0/1 vale0 sin garantizar una probabilidad real0/1. `confidence` del DTO representa completitud, no este error.

## Resultado y consumo local

El `index.ts` del silo expone `monteCarloPlugin`, `evaluateMonteCarlo` y `evaluateMonteCarloDetailed`, además de sus tipos de resultado. El primero cumple CorePlugin y devuelve un CoreResultDTO; la API detallada calcula una sola vez y retorna `{coreResult,simulation}` con Availability común. Un integrador del mismo paquete puede importar `./monteCarlo/index.js` desde su módulo de composición; el paquete aún no publica un subpath para MONTE_CARLO. No usar rutas internas de otro paquete ni editar el registro para las pruebas.

Para simulación válida/fresca, score=PoP y confidence1 (completitud); si PoP>=minPoP, PASS/SELL, si no, FAIL/HOLD. SELL identifica una opción candidata, no venta de acciones ni orden enviada. Para ausencia, invalidez, fallo numérico o antigüedad: score0/confidence0/NONE y simulation UNAVAILABLE; ese cero no es una PoP calculada. En cambio una CC con ganancia máxima negativa tiene simulation AVAILABLE/PoP0/confidence1. El consumidor debe comprobar availability/status, no interpretar aisladamente score.

El detalle conserva parámetros, algoritmo, versión, semilla, N, pasos, referencias de entrada/contrato/política, unidades, breakeven, P&L máximo unitario, PoP, percentiles de precio y resumen de P&L. Cada observación conserva fuente/fecha/edad en evidencia. Un error numérico no devuelve estadísticas parciales. La evidencia no certifica autenticidad del proveedor ni aprobación de la política.

## Defensa oral: recorrido del algoritmo

1. `input.ts` separa identidad de snapshot. Sin identidad no puede emitirse DTO; con identidad pero datos incompletos se informa ausencia tipada. Tiempo/moneda/unidades siempre son explícitos.
2. `random.ts` transforma una semilla en uniformes deterministas y normales Box–Muller. Es cálculo reproducible, no lectura de azar externo.
3. `simulation.ts` recorre10000 trayectorias con incrementos exactos GBM y comprueba cada punto. Cambiar IV aumenta dispersión; drift determina crecimiento del escenario y no se deduce de IV.
4. `payoff.ts` aplica composición CC/CSP, costos y multiplicador. PoP no es probabilidad de quedar OTM: cuenta todos los pagos no negativos, incluido el equilibrio.
5. `statistics.ts` ordena copias para percentiles e histograma. Un percentil de precio no es un precio garantizado, y la media del P&L no es el P&L de la media del precio.
6. `evaluator.ts` compone evidencia y voto sin recalcular la simulación; `plugin.ts` adapta al contrato base de cores sin autorregistro.

Preguntas de defensa: ¿por qué restar sigma²/2 al drift del log? Para que E[S(T)]=S0*exp(mu*T). ¿Por qué CC no gana ilimitadamente? El short call limita el terminal de la composición a K. ¿Por qué una semilla fija? Para repetir y revisar el mismo experimento. ¿PoP significa frecuencia real certificada? No: es frecuencia terminal condicional a GBM, IV y drift declarados; no modela saltos, earnings, cambios de IV ni ejercicio anticipado. ¿Por qué confidence1 no significa certeza? Solo expresa completitud de esta evaluación local.

## Trazabilidad de aceptación

| Requisitos | Suites locales | Casos identificables |
|---|---|---|
| MC-01/02 | input, plugin | Identidad saneada, offsets, congelación, registro intacto, sin reloj/red/azar |
| MC-03/04 | input, evaluator | Availability, mismatch, IV0, faltantes, fronteras temporales y stale |
| MC-05/06 | random, simulation, acceptance | Vector semilla1, cache A/B/A,10000 caminos, límites y nueve combinaciones D6 |
| MC-07/08 | payoff, evaluator, statistics | Costos/unidades, CC limitada, prima neta negativa, empate, PoP0 real |
| MC-09/10 | statistics, simulation, evaluator | Interpolación2/20/38, bins sin duplicados, overflow/underflow sin parcial |
| MC-11/12 | evaluator | Umbral inclusivo, votos, error muestreo, referencias/edades/limitaciones |
| MC-13/14 | acceptance, plugin y reporte | Oráculo independiente, tipos, TZ, controles de alcance y guía oral |

## Validación local

Desde la raíz del repositorio, después de `npm ci --ignore-scripts --cache .cache/npm` y `npm run build --workspace=@sixseven/contracts`:

```sh
npx vitest run --config projects/packages/quant-core/src/cores/monteCarlo/vitest.config.mts
npx tsc -p projects/packages/quant-core/src/cores/monteCarlo/tsconfig.tests.json --noEmit
```

La configuración local exige que existan tests; el patrón raíz `tests/**/*.test.ts` no descubre estas suites `.test.mts`. En Windows, Vitest puede requerir ejecución fuera del sandbox por el renombrado de caché temporal; eso no es un fallo del cálculo.
