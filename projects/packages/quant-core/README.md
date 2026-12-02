# Quant Core

## Binomial CRR Option Pricing

`priceOptionBinomialCrr` prices CALL/PUT × EUROPEAN/AMERICAN options via the Cox-Ross-Rubinstein (CRR) binomial tree.

**Fórmulas CRR** (T > 0, sigma > 0):

```
dt  = T / steps
u   = exp(σ · sqrt(dt))
d   = 1 / u                    (recíproco exacto: u·d = 1)
p   = (exp((r−q)·dt) − d) / (u − d)
df  = exp(−r · dt)
```

**Casos límite:**
- **T = 0**: precio = intrínsico exacto (`max(S−K,0)` CALL, `max(K−S,0)` PUT); sin árbol ni descuento.
- **sigma = 0, T > 0**: trayectoria determinista `S(t_k) = S · exp((r−q)·k·dt)`. EUROPEAN: solo nodo terminal. AMERICAN: backward induction O(N).

**Política de steps:** `1 ≤ steps ≤ MAX_BINOMIAL_STEPS` (= 1000). Steps fraccionario, cero, negativo o > 1000 → VALIDATION/INVALID_INPUT.

**Probabilidad inválida:** si `p ∉ (0,1)` o `p` no es finito → VALIDATION/INVALID_INPUT (INVALID_CRR_PROBABILITY).

**Nota:** AMERICAN está disponible en la función `priceOptionBinomialCrr` como pricing unitario. No está habilitado en MTM, Expiry, F1, F2 ni REST en esta versión.

```ts
import { BinomialPricingRequestSchema } from '@sixseven/contracts/quant';
import { priceOptionBinomialCrr } from '@sixseven/quant-core';

const request = BinomialPricingRequestSchema.parse({
  modelId: 'BINOMIAL_CRR', contractVersion: '1.0.0', steps: 500,
  valuation: { /* ValuationInput con exerciseStyle: 'AMERICAN' */ },
});
const outcome = priceOptionBinomialCrr(request);
if ('category' in outcome) { /* DomainFailure */ }
else if (outcome.result.availability === 'AVAILABLE') {
  const { pricePerUnit, assumptions: { effectiveSteps } } = outcome.result.value;
}
```

## Scenario Sweeps V1 EUROPEAN

`evaluateExpiryScenarioSweep` y `evaluateEuropeanMarkToMarketScenarioSweep` convierten ejes explícitos en listas de escenarios y delegan una vez la lista completa a Expiry/MTM. No calculan payoff, BSM, P&L, fees, summary ni métricas F1/F2; aceptan las ocho ReadyComposition actuales sin llamar sus evaluadores.

| Modo | Ejes y valores |
|---|---|
| EXPIRY 1D | TERMINAL_SPOT: números finitos >=0 |
| EUROPEAN_MTM 1D/2D | SPOT>0, VOLATILITY>=0, RATE finita (negativos válidos), DIVIDEND_YIELD>=0, VALUATION_TIME con instantes UTC explícitos |

El request incluye inputId, ReadyComposition, valuationAt, fees, contractVersion y baseScenario válido por sí mismo sin scenarioId. Base Expiry usa EXPIRY_PAYOFF/assumptions NOT_APPLICABLE; base MTM usa MARK_TO_MARKET y sigma/r/q/T explícitos. No defaults ni Market Data. VALUATION_TIME reemplaza scenarioAt; valuationAt permanece anchor y baseValuationAt, T deriva ACT/365F existente. Antes del anchor/después de expiry falla global; igualdad con anchor/expiry válida y expiry produce T=0.

```ts
import { ExpiryScenarioSweepRequestSchema, EuropeanMarkToMarketScenarioSweepRequestSchema } from '@sixseven/contracts/strategies';
import { evaluateExpiryScenarioSweep, evaluateEuropeanMarkToMarketScenarioSweep } from '@sixseven/quant-core';

export function expirySweep(raw: unknown) {
  return evaluateExpiryScenarioSweep(ExpiryScenarioSweepRequestSchema.parse(raw));
}
export function europeanSweep(raw: unknown) {
  return evaluateEuropeanMarkToMarketScenarioSweep(EuropeanMarkToMarketScenarioSweepRequestSchema.parse(raw));
}
```

El ejemplo compila en [consumer](../../../tests/typeConsumer.ts). Las APIs revalidan y retornan DomainFailure; parse es la validación contractual opcional del consumidor. Los valores son listas ordenadas: `SPOT=[120,80,100]` produce esos tres puntos, sin sort/ranges/interpolación. Dimensiones repetidas y valores exactos duplicados se rechazan (±0 iguales; instantes después de UTC), sin epsilon ni dedupe. NaN/±Infinity no son inputs válidos.

2D usa axis 0 exterior/axis 1 interior: `SPOT=[90,100]` y `VOLATILITY=[.2,.3,.4]` producen (90,.2),(90,.3),(90,.4),(100,.2),(100,.3),(100,.4). Shape [2,3], flatIndex=i*3+j; inversa floor(k/3),k%3. 1D tiene shape [N]; 1xN/Nx1/1x1 conservan dos dimensiones. Output plano: inputId/mode/axes/shape/totalGenerated/order/points; cada point incluye coordinates/axisValues/scenario y financialResult F0 íntegro, con su normalización vigente. axisValues es proyección validada de uno/dos escalares, no matriz financiera ni UI.

`MAX_GENERATED_SCENARIOS=2500` limita el total (incluye 50x50, 1x2500 y 2500x1); cardinalidad se comprueba por división antes de producto/expansión, sin truncación ni límite CRUD 100. Validación lineal en valores, generación/metadata O(P), memoria O(P); coste financiero del motor delegado. Correlación pública inputId+flatIndex/coordinates; scenarioId requerido por F0 usa UUIDv8 local determinista por índice, sin identidad extra/random/garantía global.

DomainFailure estructural o retornado por F0 falla todo el sweep; Availability permanece por punto sin omisiones, retry ni totales parciales nuevos. AMERICAN conserva las razones de cada F0 (Expiry UNSUPPORTED_MODEL, MTM pricing NOT_APPLICABLE/NONE) y no se habilita. Fees se descuenta exclusivamente en F0; funding/reservedCash fuera de P&L. Sin portfolios, Binomial, model dispatch, REST/DB/PWA/mercado remoto ni efectos. Imports/loops y deep freeze verifican pureza sin IO/env/reloj/random.

Pruebas: `npm test -- tests/scenarioSweepContracts.test.ts tests/quant-core/sweeps` después de build. Listas manuales independientes acreditan cinco ejes 1D y tres grids con composiciones F1/F2.


## Evaluadores Single Leg F1

`evaluateSingleLegStrategy(input: SingleLegRequest): StrategyResult | DomainFailure` evalúa LONG_CALL, SHORT_CALL, LONG_PUT y SHORT_PUT con exactamente una opción y sin posición de subyacente. La capacidad `singleLegStrategies` declara IMPLEMENTED en main. F2 conserva su API y catálogo de main. [Contratos](../contracts/README.md#contratos-de-estrategias-single-leg-f1) y [consumidor completo](../../../tests/typeConsumer.ts).

```ts
import { SingleLegRequestSchema } from '@sixseven/contracts/strategies';
import { evaluateSingleLegStrategy } from '@sixseven/quant-core';
export function evaluateSingleLeg(raw: unknown) {
  return evaluateSingleLegStrategy(SingleLegRequestSchema.parse(raw));
}
```

La frontera revalida la solicitud, primas disponibles y fees explícitos no negativos. Los escenarios terminales y MTM pueden intercalarse: se delegan una vez por grupo en los motores F0 existentes y se proyecta exactamente su summary, conservando identidad, fechas, orden y supuestos. Terminal admite spot cero; MTM requiere spot positivo, supuestos sigma/r/q/T explícitos y horizonte valuationAt<=scenarioAt<=expirationAt. Fees se aplican una vez por escenario alternativo. No se suman los escenarios ni se genera una malla.

Para strike K, prima unitaria p, cantidad n, multiplicador m y fees f, P=p*n*m y U=n*m. Los límites son magnitudes no negativas; el flujo de entrada es firmado:

| Estrategia | maxProfit | maxLoss | breakeven | flujo neto de entrada |
|---|---|---|---|---|
| LONG_CALL | UNBOUNDED | P+f | K+(P+f)/U | -(P+f) |
| SHORT_CALL | P-f | UNBOUNDED | K+(P-f)/U | P-f |
| LONG_PUT | K*n*m-P-f | P+f | K-(P+f)/U | -(P+f) |
| SHORT_PUT | P-f | K*n*m-P+f | K-(P-f)/U | P-f |

Un límite analítico negativo se reporta UNAVAILABLE/INVALID_DATA con mensaje explicativo, sin recortarlo a cero. Una raíz negativa o sin solución en la rama del payoff usa UNAVAILABLE/NO_SOLUTION; un valor cero representable se conserva. El resultado público usa BoundSchema con `{kind:'FINITE',value:...}` o `{kind:'UNBOUNDED'}`, nunca Infinity. Overflow de fórmulas estratégicas retorna INTERNAL/NUMERIC_RANGE global; errores de validación producen VALIDATION/INVALID_INPUT y una excepción inesperada INTERNAL/UNEXPECTED, sin resultado parcial ni texto privado. La aritmética es binary64, con productos de izquierda a derecha y sin redondeo monetario.

`fundingContext` opcional se conserva íntegro y no altera métricas ni P&L; si se omite, reservedCash es NOT_PROVIDED. Eligibility permanece NOT_ASSESSED. AMERICAN es representable como entrada, pero sus métricas y P&L de escenarios son UNAVAILABLE/UNSUPPORTED_MODEL; los contenedores preservan scenarioId y orden. `exposures` y el P&L agregado entre escenarios alternativos son NOT_APPLICABLE. Sin cálculo de margen, financiación, Greeks, PoP, ejercicio temprano, brokers o persistencia. F1 solo importa F0 y contratos públicos; no depende del motor F2.

Pruebas: `npm test -- tests/quant-core/singleLeg tests/singleLegContracts.test.ts` después de build. Las [referencias analíticas](../../../tests/quant-core/singleLeg/fixtures.ts), [delegación](../../../tests/quant-core/singleLeg/delegation.test.ts), [bordes](../../../tests/quant-core/singleLeg/metrics.test.ts) y [pureza](../../../tests/quant-core/singleLeg/determinism.test.ts) verifican el comportamiento.

## Escenarios europeos MARK_TO_MARKET

La función `evaluateEuropeanMarkToMarketScenarios(input: EuropeanMarkToMarketRequest): EuropeanMarkToMarketScenarioResult[] | DomainFailure` se publica desde raíz. `QUANT_CORE_CAPABILITIES.europeanMarkToMarketScenarios='IMPLEMENTED'`; pnl genérico/binomial siguen NOT_IMPLEMENTED y los evaluadores F1/F2 se documentan en sus secciones. Sin soporte terminal ni endpoints nuevos. [Consumidor ESM completo](../../../tests/typeConsumer.ts).

```ts
import { EuropeanMarkToMarketRequestSchema } from '@sixseven/contracts/strategies';
import { evaluateEuropeanMarkToMarketScenarios } from '@sixseven/quant-core';
export function evaluate(raw: unknown) {
  return evaluateEuropeanMarkToMarketScenarios(EuropeanMarkToMarketRequestSchema.parse(raw));
}
```

Cada escenario aporta spot, instante/vencimiento, sigma, r y q explícitos para todas sus legs, sin heredar supuestos de otros escenarios ni consultar mercado. Sigma/q son fracciones anuales no negativas; r admite negativos; r/q continuamente compuestos. T deriva ACT/365F. Se exige valuationAt<=scenarioAt<=expirationAt y spot>0 incluso al vencimiento. T=0, sigma=0 y un segundo positivo se delegan a priceEuropeanOption con BLACK_SCHOLES y contrato original, sin aproximaciones nuevas, Greeks ni IV. Precio unitario independiente de lado/cantidad/multiplier: CALL S=K=100,T=1,sigma=.2,r=.05,q=0 da aproximadamente 10.450583572185566782; sigma=0,r=.05,q=.02 da aproximadamente 2.896924880604129313; un segundo con sigma=.2,r=q=0 da aproximadamente .001420812463078565702342. [Referencias y delegación](../../../tests/quant-core/markToMarket/valuation.test.ts).

Con d=+1 LONG/-1 SHORT, prima p, precio v, quantity n y multiplier m explícito: entrada=-d*(p*n*m), valor=d*(v*n*m), bruto=d*((v-p)*n*m). Diferencia antes de escala, sin default100 ni prima firmada. Underlying LONG: entrada=-cost*units, valor=spot*units, bruto=(spot-cost)*units, sin multiplier. OpenedAt es informativo; reservedCash no entra en composición. r/q solo afectan pricing: no se imputan intereses, dividendos realizados, carry ni financiación.

Acumulación de legs en orden, luego underlying. Bruto=optionGrossPnl+underlyingGrossPnl; neto=bruto-fees.amount una vez por escenario alternativo, sin repartir fees por leg. Valor y flujo totales son montos firmados completos, diferentes de P&L. Summary copia neto/contribuciones brutas/fees, ENTRY_COST, MARK_TO_MARKET y costBasis=-totalEntryCashFlow. Collar a T=0,S=100,putK=90/callK=110,pPut=3/pCall=2,nPut=2/mPut=10,nCall=1/mCall=10,underlying=3 unidades a costo80 y fees5: optionGross=-40, underlyingGross=60, bruto20, neto15, valor300, entrada-280. Cobertura desigual aceptada estructuralmente. [Signos, patrones y proyección](../../../tests/quant-core/markToMarket/pnl.test.ts).

Resultado exterior disponible con Availability por métrica, sin estado PARTIAL. Pricing completo conserva contexto/procedencia/supuestos/warnings. AMERICAN conserva NOT_APPLICABLE/NONE incluso en T=0; rango de pricing conserva INVALID_DATA; derivados necesarios usan DEPENDENCY_UNAVAILABLE. Otros componentes, entrada representable y escenarios se conservan; no hay total de subconjunto. Input inválido produce VALIDATION global; DomainFailure de pricing conserva categoría/reasonCode seguro; excepción inesperada produce INTERNAL/UNEXPECTED sin texto privado.

Binary64 sin redondeo monetario ni clamps: operación/suma propia no finita produce INVALID_DATA y dependientes DEPENDENCY_UNAVAILABLE. Con v=p=1e308,n=2,m=1,fees5, valor/entrada no son representables pero bruto=+0, neto=-5 y summary disponible con costBasis indisponible. Underflow propio finito conserva +0; suma intermedia fuera de rango no se rescata por cancelación posterior. No precisión contable exacta ni invarianza al reordenar componentes. [Fallos/rango](../../../tests/quant-core/markToMarket/failures.test.ts) y [pureza](../../../tests/quant-core/markToMarket/determinism.test.ts).

Paquete ESM independiente de HTTP, entorno, persistencia, brokers y datos remotos. Consume los contratos públicos de @sixseven/contracts; helpers matemáticos privados al paquete.

APIs implementadas: priceEuropeanOption(input: PricingRequest): PricingResult | DomainFailure, calculateEuropeanOptionGreeks(input: PricingRequest): GreeksResult | DomainFailure y calculateEuropeanImpliedVolatility(input: ImpliedVolatilityRequest): ImpliedVolatilityResult | DomainFailure desde el export raíz. QUANT_CORE_CAPABILITIES.pricing/greeks/impliedVolatility='IMPLEMENTED' identifica capacidades europeas con q continuo; cada resultado expresa soporte/disponibilidad propios. Binomial y P&L general conservan NOT_IMPLEMENTED; estrategias F1/F2 IMPLEMENTED en esta rama. Sin REST, persistencia, brokers, frontend, exposiciones, Monte Carlo, breakeven o Probability of Profit.

## Volatilidad implícita europea

La volatilidad implícita europea se resuelve por bisección con las reglas descritas en esta sección.

`calculateEuropeanImpliedVolatility` invierte `priceEuropeanOption` por bisección, sin Vega ni dependencias externas. Consume la salida de `ImpliedVolatilityRequestSchema.parse(raw)` y revalida runtime. Prima por unidad, USD explícito, IV en fracción anual, r/q continuamente compuestos y T derivado ACT/365F; admite r negativo y exige q>=0. `targetPriceSource` describe INPUT/BID/ASK/LAST/MID suministrado: no consulta ni selecciona cotizaciones. No usa lado, cantidad ni multiplicador para escalar el precio.

```ts
import { ImpliedVolatilityRequestSchema } from '@sixseven/contracts/quant';
import { calculateEuropeanImpliedVolatility } from '@sixseven/quant-core';
const iv = calculateEuropeanImpliedVolatility(ImpliedVolatilityRequestSchema.parse({
  valuation: {
    inputId: '10000000-0000-4000-8000-000000000001',
    contract: { contractId: '10000000-0000-4000-8000-000000000002', underlyingSymbol: 'SPY',
      optionType: 'CALL', exerciseStyle: 'EUROPEAN', strike: 100, expirationAt: '2027-01-01T00:00:00Z', multiplier: 10, currency: 'USD' },
    spot: 100, valuationAt: '2026-01-01T00:00:00Z', riskFreeRateAnnual: .05, dividendYieldAnnual: 0,
  }, targetPremiumPerUnit: 10.450583572185566782, targetPriceSource: 'INPUT',
  solverOptions: { priceTolerance: 1e-10, volatilityTolerance: 1e-10, maxIterations: 200 }, contractVersion: '1.0.0',
}));
```

Para una IV positiva, aceptación requiere simultáneamente residual absoluto <=priceTolerance y ancho de intervalo <=volatilityTolerance. Sin bracket empieza en [0,1] y duplica high hasta 1024; un bracket explícito positivo no se expande. El presupuesto cuenta cada evaluación sigma>0 (extremos, expansión y bisección), incluso la evaluación fallida; sigma=0 no lo consume. `diagnostics.residual` corresponde al precio del candidato retornado o del último candidato válido; sin candidato, diagnóstico UNAVAILABLE. No publica IV provisional al agotar presupuesto, ni relaja tolerancias. En coincidencia exacta con precio sigma=0 sin bracket devuelve +0; una prima solo próxima no se trata como cero.

| Caso | Resultado |
|---|---|
| Entrada/version inválida | DomainFailure VALIDATION/INVALID_INPUT o UNSUPPORTED_CONTRACT_VERSION |
| AMERICAN | UNAVAILABLE/UNSUPPORTED_MODEL, NONE/NOT_IMPLEMENTED |
| T=0 | NO_SOLUTION: IV no identificable o prima incompatible |
| Prima <L o >=U, con límites no degenerados | NO_SOLUTION sin recortar prima |
| Bracket insuficiente, tope 1024, presupuesto/estancamiento | NON_CONVERGENCE, no ausencia global demostrada |
| Underflow de descuentos o L/U sin separación | NON_CONVERGENCE por degeneración double |
| Pricing fuera de rango | DEPENDENCY_UNAVAILABLE con diagnóstico previo si existe |
| Invariante/exception inesperada | INTERNAL/NUMERICAL_INVARIANT_FAILED o UNEXPECTED sin texto privado |

Para CALL L=max(A-B,0), U=A; PUT L=max(B-A,0), U=B; descuentos obtenidos con el mismo helper del pricing. En el límite superior, q=0 conserva U=S exactamente para CALL y r=0 conserva U=K exactamente para PUT, sin reconstrucción log/exp. Procedencia soportada ALGORITHM/EUROPEAN_IV_BISECTION/1.0.0, separada de contractVersion. Cerca de límites y con sensibilidad pequeña, double limita la recuperación de sigma; el éxito acredita las tolerancias computacionales solicitadas, no precisión universal respecto de un modelo exacto.

| Requisito | Pruebas |
|---|---|
| EIV-01/02 | [validation](../../../tests/quant-core/iv/validation.test.ts), [consumer](../../../tests/typeConsumer.ts), API en [solver](../../../tests/quant-core/iv/solver.test.ts) |
| EIV-03–08 | [solver](../../../tests/quant-core/iv/solver.test.ts): soporte, límites, siete referencias CALL/PUT, bracket, conteo, tope y diagnóstico |
| EIV-09 | [failures](../../../tests/quant-core/iv/failures.test.ts) y overflow real en solver |
| EIV-10/11 | entrada congelada y [fixtures literales](../../../tests/quant-core/iv/fixtures.ts); suites de pricing/Greeks sin cambios de referencias |

Ejecutar build antes de `npm test -- tests/quant-core/iv` para probar el export ESM emitido; `npm test -- tests/quant-core` conserva regresiones.

## Griegas europeas F0.2

F0.2 usa constantes independientes fijadas antes del algoritmo: nueve pares CALL/PUT, fronteras, colas y contraejemplos U-*. El [archivo de referencias](../../../tests/quant-core/greeks/fixtures.ts) documenta el oráculo Decimal y solo contiene constantes trasladadas del diseño. Comparación: abs(error)<=absTol+relTol*abs(expected), sin redondear; regular absTol=relTol=1e-11, métricas profundas seleccionadas absTol=0/relTol=1e-9 y productos rescatados absTol=0/relTol=1e-10. No se usan estas bandas en el runtime ni se amplían las de pricing F0.1.

La rejilla fija contiene 120 pares CALL/PUT con spot 50/80/100/120/150, K=100, r=-.01/0/.05, q=0/.02, sigma=.20/.60 y T=1/365 o 1. Se comprueban todas las disponibilidades, bounds, signos y paridades de Delta/Gamma/Vega/Theta/Rho con banda 1e-10+1e-10*max(abs(lados)). Rho interior matemática tiene signo estricto, pero su representación permite underflow final a +0; los ceros de la rejilla se justifican por una cota gaussiana independiente.

Las [diferencias finitas](../../../tests/quant-core/greeks/finiteDifferences.test.ts) son secundarias: solo cinco fixtures regulares y ambos tipos, hSpot=.01,hSigma=hRate=1e-4, y valoración ±864 segundos con T rederivado. Su banda es absTol=2e-6,relTol=2e-5; no generan esperados primarios ni se usan en kinks/colas. [Determinismo](../../../tests/quant-core/greeks/determinism.test.ts) verifica entradas congeladas y resultados repetidos regulares, parciales, inválidos/no soportados y fuera de rango, junto a arquitectura.

Gamma/Vega/Rho combinan todos los pesos en log-magnitud antes de exponenciar. Theta usa endpoints binarios escalados privados: factores binary64 se descomponen exactamente y sus productos/sumas se acumulan con BigInt sin recorte intermedio. División, raíces y series tienen redondeo dirigido y cotas del resto. Solo se publica el número si ambos endpoints prueban el mismo redondeo ties-to-even, incluidos subnormales y +0. Para las series se conserva una mantisa intervalar acotada; esa reducción mantiene incertidumbre y no se aplica a los productos exactos del modelo.

El refinamiento utiliza como máximo seis stages fijos:192,384,768,1536,3072,4096 bits.4096 limita recursos y terminación; no es una garantía universal ni deriva normativamente de80 guard bits. Si tras el último stage el enclosure no acredita el resultado, solo Theta queda UNAVAILABLE/INVALID_DATA. Todas las series/convergentes/raíces tienen límites explícitos; no bits*=2 ilimitado ni timeout externo. Identidad de expresión demuestra x-x y exp repetida; aproximaciones coincidentes no demuestran cero.

Objetivo de Theta regular: BSM sobre los valores reales exactos representados por los inputs binary64 públicos normalizados. M encierra log(S/K)+(r-q)T desde esos inputs, con 2*atanh((S-K)/(S+K)) cerca del strike y logs encerrados fuera. El carry se construye exactamente. Una sola raíz R=sqrt(T),W=sigma*R,W²=sigma²*T y d1/d2=(M±W²/2)/W alimentan toda la expresión. No se canonizan m,arg,CDF,PDF o log-CDF aproximados en double. Difusión=A*phi(d1)*W/(2T), suma anual y /365 una sola vez al final. D5 sigue fijando la clasificación sigma cero,guards y las otras cuatro métricas.

Las fórmulas de Theta en sigma cero también encierran sus inputs,exp y pesos; en empate se conserva la tabla D5 y se certifica su fórmula activa sobre A=S*exp(-qT),sin logs double promovidos.

La normal privada de Theta contiene error del argumento y de la evaluación. En |x|<=4 integra la serie gaussiana con resto geométrico explícito; en las colas usa convergentes pares/impares de Mills cuyo orden se deriva de integración por partes. Estados de series/convergentes se redondean hacia fuera; PDF utiliza exp/pi/sqrt encerrados. Una exponencial extrema conserva [0,2^-16384] cuando x<-16384, sin inventar un punto cero. La aproximación Cephes de F0.1/log-CDF de otras métricas permanece intacta; sus fixtures no prueban una cota universal1ULP para Theta.

I=N(d1)-N(d2)=W*phi(c)*F(M,W²) y las identidades de carry preservan residuos. En variación<=1/2, F usa recurrencia e integral con resto uniforme; fuera, CDF encerrada. AVAILABLE se acredita únicamente cuando los extremos de la Theta diaria completa redondean al mismo binary64, incluyendo incertidumbre de argumentos/transcendentales/productos/cancelación. El objetivo interno de ancho de convergentes es eficiencia, no certificación. En regiones mal condicionadas se refina dentro del presupuesto; la incertidumbre no resuelta conserva una ausencia individual honesta.

Las [regresiones C4](../../../tests/quant-core/greeks/c4Regression.test.ts) fijan140 referencias independientes y protegen las60 discrepancias/siete signos. C4 CALL es4.2374898329913484e279. [Componentes](../../../tests/quant-core/greeks/c4Enclosures.test.ts) contrastan M,W,d1/d2,CDF/PDF,carry,difusión y Theta con Decimal1100/Fraction y prueban el agotamiento público instrumentado. [Primitivas](../../../tests/quant-core/greeks/certifiedMath.test.ts) usan Decimal2500 y una integral gaussiana independiente para bounds de exp/log/log-ratio/normal en los seis stages. Ningún oracle proviene de los helpers del motor; bandas anteriores y fixtures F0.1 se conservan.

Los ceros matemáticos y underflows finales legítimos quedan AVAILABLE/+0; underflow intermedio no autoriza perder una métrica final representable. Overflow final exclusivo produce esa métrica UNAVAILABLE/INVALID_DATA; fallos comunes (descuento no representable, drift/d1/d2 no finitos o w perdido con sigma/T positivos) invalidan el envelope, manteniendo ALGORITHM. No existe epsilon runtime para signos/bounds: Delta debe pertenecer al intervalo por tipo, Gamma/Vega>=0, Rho CALL>=0/PUT<=0; una violación es INTERNAL/NUMERICAL_INVARIANT_FAILED, no clipping. Theta carece de bound de signo. NaN/Infinity no se publican y -0 se normaliza a +0.

Los [tests numéricos](../../../tests/quant-core/greeks/numericPolicy.test.ts) incluyen U-GAMMA (spot/strike 1e-300, sigma=80), U-BIG (1e300, sigma=80) y U-OVERFLOW (1e-300,sigma=1e-100), con T=1,r=q=0. Detectan pérdida prematura de phi(40), rescatan Rho ponderada aunque N(-40) aislada sea cero, limitan overflow real a Gamma y verifican cancelación de -1e309,+1e309,+1 sin materializar Infinity. Las tolerancias de estos valores no nulos son exclusivamente relativas 1e-10; ningún cero artificial las satisface.

Fórmulas unitarias LONG para T>0,sigma>0, con E=exp(-qT), A=S*E, B=K*exp(-rT), w=sigma*sqrt(T), m=log(S/K)+(r-q)T, evaluado en binary64 para cuatro métricas y encerrado desde inputs exactos para Theta, d1=m/w+w/2, d2=d1-w y phi normal estándar:

| Métrica | CALL | PUT |
|---|---|---|
| Delta | E*N(d1) | -E*N(-d1) |
| Gamma | E*phi(d1)/(S*w) | misma |
| Theta diaria | [-A*phi(d1)*sigma/(2sqrt(T))-rB*N(d2)+qA*N(d1)]/365 | [-A*phi(d1)*sigma/(2sqrt(T))+rB*N(-d2)-qA*N(-d1)]/365 |
| Vega por +0.01 | .01*A*phi(d1)*sqrt(T) | misma |
| Rho por +0.01 | .01*T*B*N(d2) | -.01*T*B*N(-d2) |

Theta usa avance de valoración, no aumento de tiempo restante; es una sensibilidad instantánea dividida entre 365, incluso con menos de un día restante. No promete el cambio exacto de precio al cruzar un día y puede ser positiva. Delta/Gamma usan cambios de una unidad de spot; Vega/Rho usan incrementos absolutos .01, sin escala por multiplier/cantidad/lado. Exposiciones de posición permanecen fuera de F0.2. [Referencias analíticas](../../../tests/quant-core/greeks/analytic.test.ts) prueban cada métrica contra constantes independientes CALL y PUT.

En T=0: Delta/Gamma son NOT_APPLICABLE en S=K; fuera del strike, Delta CALL/PUT es 1/0 o 0/-1 y Gamma=0. Vega/Rho=0 y Theta NOT_APPLICABLE por dirección temporal fuera del dominio. T=0 precede a descuentos y sigma.

Para la clasificación sigma cero,guards comunes y las otras cuatro métricas regulares, el único helper privado `greeks/moneyness.ts` evalúa m binary64 estable. Theta regular encierra el mismo m matemático desde inputs exactos conforme a la política anterior. Con sigma=0,T>0, la clasificación usa ell=log1p((S-K)/K) si S>=K/2 y S/2<=K, o log(S)-log(K) fuera; después spread=r-q, drift=spread*T, m=ell+drift en ese orden binary64. Empate es exactamente m===0, incluidos ±0, sin epsilon ni comparación de A-B. m>0 activa CALL; m<0 activa PUT. Gamma/Vega=0 fuera del empate; Delta activa=±E, Rho activa=±.01*T*B. Theta CALL activa=(qA-rB)/365, PUT activa=(rB-qA)/365, y OTM=0.

Theta determinista fuera del empate usa la misma acumulación exacta/confinada para q*S*exp(-qT)-r*K*exp(-rT); PUT invierte el signo. Tasas iguales comparten descuento y S-K exacto; tasas distintas conservan los residuos mediante enclosures, sin región restrictiva ni h===0 como prueba de cero. Los coeficientes cero se omiten algebraicamente y r<0 conserva suma de igual signo. La tabla de empate computacional precede a este cálculo y permanece intacta. Pricing conserva su evaluación histórica de m y sus resultados.

Las [regresiones correctivas](../../../tests/quant-core/greeks/stabilityRegression.test.ts) usan [constantes independientes](../../../tests/quant-core/greeks/stabilityFixtures.ts) Decimal(150) fijadas en design D7.1: ocho filas regulares CALL/PUT, vecinos inmediatos de 100/1e300 con sigma=1e-16, y diez casos de carry sigma cero, tasas adyacentes, tasa subnormal rescatada y Theta subnormal final. Conservan la banda relativa ya aprobada 1e-10, sin ampliar las tolerancias previas; el resultado subnormal se exige igual al literal redondeado una vez.

En empate sigma=0, Delta/Gamma/Rho son NOT_APPLICABLE, Vega derecha=.01*A*sqrt(T)/sqrt(2*pi) y Theta direccional CALL=max((q-r)A,0)/365, PUT=max((r-q)A,0)/365. Por tanto r>q da CALL=0/PUT positiva, r<q CALL positiva/PUT=0 y r=q ambas cero. Los [tests de frontera](../../../tests/quant-core/greeks/boundaries.test.ts) incluyen vecinos, logs colisionados, descuentos ambos cero y tres casos de carry, sin redondear T/sigma positivos a cero.

La [familia conjunta de Theta](../../../tests/quant-core/greeks/thetaStability.test.ts) usa [100 constantes independientes](../../../tests/quant-core/greeks/thetaStabilityFixtures.ts) Decimal(220/400/850), entradas binary64 exactas, pi Gauss-Legendre, integral normal y PDE/precios independientes. Incluye C2 CALL≈+1.4626234535113853e281, W2 CALL≈-5.349022863779069e279, vecinos CALL/PUT, rates iguales/distintos, signos, rutas, cancelación de segundo orden y más profunda, subnormales, underflow final y overflow individual. Conserva abs=0/rel=1e-10 y exige literalmente el redondeo subnormal. Los [tests aritméticos](../../../tests/quant-core/greeks/thetaArithmetic.test.ts) verifican residuos, rescates y conversión ties-to-even. C1/W1 y sus 64 regresiones permanecen intactos. Ningún helper nuevo es público ni añade dependencias.

Los resultados de griegas reutilizan PricingRequest y GreeksResult, sin nuevo DTO ni cambios de schemas. El modelo se selecciona como BLACK_SCHOLES en la entrada; ResultContext identifica BLACK_SCHOLES_MERTON_GREEKS/1.0.0 al intentar cálculo. Conserva inputId/inputRef OPTION_CONTRACT, símbolo, UTC, USD y contractVersion; las unidades son GREEK_UNITS. No añade modelId, timestamps de ejecución, assumptions ni warnings al resultado.

Las [60 regresiones C3](../../../tests/quant-core/greeks/c3Regression.test.ts) usan [oracles estáticos Decimal1100](../../../tests/quant-core/greeks/c3Fixtures.ts):18 discrepancias verify3, variante MAX/1ms, vecinos S/K/sigma/tasas/T, normales/subnormales y signos. T privado nextUp/nextDown se contrasta sin alterar el contrato público; las fechas públicas vecinas usan±1ms. C3 CALL/PUT conserva≈+3.9063730629248465e247. Las [15 pruebas de terminación](../../../tests/quant-core/greeks/thetaTermination.test.ts) cubren cero probado,exp repetida,residuos no nulos,máximo stage y agotamiento individual, con contadores y límites matemáticos; no workers/timeouts. Los160 esperados financieros anteriores permanecen intactos. La prueba aritmética previa de2^-160 mantiene su resultado y ahora exige una evaluación porque la suma es exacta.

El envelope AVAILABLE expresa un payload evaluado, que puede tener una o varias métricas UNAVAILABLE. NOT_APPLICABLE identifica derivada clásica sin valor finito en el kink; INVALID_DATA identifica rango, NOT_PROVIDED ausencia de fuente y NO_SOLUTION corresponde al problema de solución de IV, sin uso en griegas. Un fallo numérico común da envelope UNAVAILABLE/INVALID_DATA; un fallo exclusivo conserva las otras métricas. Modelo desconocido/AMERICAN usa NONE honesto sin ejecución. Entrada inválida da DomainFailure VALIDATION y excepción/invariante da INTERNAL global, sin stack ni mensajes privados. El [contrato y pruebas de resultado](../../../tests/quant-core/greeks/results.test.ts) comprueba correlaciones, metadata fija, ausencias múltiples y estructura strict.

Los términos BSM y la CDF se reutilizan dentro del paquete sin publicarlos en el export raíz. La evaluación `normalCdf` utilizada por pricing conserva sus coeficientes, ramas, corte y política F0.1. La log-CDF adicional usa esos mismos coeficientes mediante Horner escalado: conserva log(N(-40)) cuando la CDF aislada ya es cero representado. PDF/log-PDF son internas; una PDF aislada cero nunca se usa para destruir un producto ponderado de griegas representable.

Referencias fijadas: log(phi(40))=-800.9189385332046727417803297364044428431 y log(N(-40))=-804.6084420137537881666068329186099361906; banda logarítmica absoluta 1e-10. PDF central usa absTol=2e-15 y las colas ±8 relTol=1e-12. Los [tests matemáticos F0.2](../../../tests/quant-core/greeks/normalPdf.test.ts) verifican densidad, simetría, logs, extremos y NaN, junto a la regresión de CDF F0.1. No se añade una dependencia de distribución normal ni un subpath matemático público.

## Normal CDF interna

`N(x)=erfc(-x/sqrt(2))/2`. Para `u=x/sqrt(2)` y `z=abs(u)`:

- z<1: `erf(u) = u*T(u²)/U(u²)` y `N(x)=.5+.5*erf(u)`.
- 1<=z<8: `h=((exp(-z²)*P(z))/Q(z))/2`.
- z>=8: `h=((exp(-z²)*R(z))/S(z))/2`.
- En las ramas de cola, N(x)=h para x<0 y 1-h para x>0; la cola negativa se calcula directamente.

Los coeficientes están en orden descendente y usan Horner. El principal 1 de U/Q/S **ya está incluido**, sin añadir otro. Grados T/U/P/Q/R/S: 4/5/8/8/5/6. N(0)=.5; límites internos para ±Infinity y corte |x|>=40 retornan 0/1. NaN interno señala fallo de precondición. Una cola que cae a cero por underflow double es válida. No se publican CDF, erf ni detalles internos.

Los coeficientes matemáticos de Stephen L. Moshier/Cephes se conservan del diseño aprobado. Fuente documental inmutable: [XSF ndtr.h, commit b3b55dbe6f06cb74891a39631945be870dbbdc21](https://raw.githubusercontent.com/scipy/xsf/b3b55dbe6f06cb74891a39631945be870dbbdc21/include/xsf/cephes/ndtr.h). SHA-256 UTF-8: `92a6c47c10fe8a27b77847e09809387a01993a6b10f3229797bce25bb7019a22`. [Atribución/licencia XSF](https://raw.githubusercontent.com/scipy/xsf/b3b55dbe6f06cb74891a39631945be870dbbdc21/LICENSE). Se utilizan como fuente matemática/documental; no se copia código externo ni se añade una dependencia. La evaluación TypeScript es nueva.

Las pruebas usan referencias independientes ya fijadas: error absoluto CDF central/simetría <=2e-15; relativo de colas negativas y vecinos profundos <=1e-12. Para delta=2^-26, continuidad compara `N_impl(b+delta)-N_impl(b-delta)` con Delta_ref, usando la suma de presupuestos por extremo. En b=±sqrt(2), Delta_ref=4.37386820238053516523909636511327557e-9; en b=±8sqrt(2), 1.90683595540562016909870465227938276e-36. La variación real no se compara contra cero; la resta positiva profunda puede redondear a cero dentro de su banda absoluta.

Las constantes/oráculo están documentadas en [fixtures](../../../tests/quant-core/fixtures.ts); no se regeneran desde el motor ni durante las pruebas. `npm test -- tests/quant-core/normalCdf.test.ts` verifica referencias, simetría, rango, colas, centros/vecinos, continuidad y extremos sin red.

## Entrada contractual y soporte

La API tipada recibe `PricingRequest`, salida normalizada de `PricingRequestSchema.parse(rawInput)` de `@sixseven/contracts/quant`. La entrada cruda puede omitir timeToExpiryYears; la salida lo incluye y normaliza los instantes a UTC. La frontera de pricing vuelve a validar con el mismo schema, sin otro DTO. Modelo soportado: BLACK_SCHOLES (variante Merton con q explícito), estilo EUROPEAN, contractVersion=CONTRACT_VERSION publicado (actualmente 1.0.0). La versión de algoritmo es independiente.

| Entrada | Unidad / restricción |
|---|---|
| spot S, strike K | Positivos, misma currency explícita; USD soportado inicialmente |
| volatilityAnnual | Fracción anual no negativa; .20 significa 20%, sin inferir porcentajes |
| riskFreeRateAnnual r | Fracción anual continuamente compuesta, finita; r<0 válido |
| dividendYieldAnnual q | Fracción anual continua, explícita y >=0 por QC-02; no es una restricción nueva de Black-Scholes |
| T | Años ACT/365F derivados de valuationAt/expirationAt |
| multiplier | Entero seguro positivo requerido por OptionContract; no escala el precio unitario |

`T=(expirationAt-valuationAt)/31_536_000` segundos. El tiempo redundante se rechaza si su diferencia supera `1+1e-7` segundos equivalentes; después se usa el derivado. Expiración anterior a valuación se rechaza; T=0 y sigma=0 son límites válidos. No se lee el reloj actual. Cantidad y LONG/SHORT no pertenecen a la entrada de pricing, ni cambian el precio teórico unitario. No se infiere moneda ni q y no se introducen máximos financieros arbitrarios.

## Resultado y errores contractuales

PricingResult reutiliza ResultContext y Availability. Contexto conserva inputId/inputRef OPTION_CONTRACT, símbolo, instante UTC, currency y contractVersion; ALGORITHM identifica BLACK_SCHOLES_MERTON/1.0.0 únicamente cuando se intenta el cálculo. Un valor AVAILABLE tiene pricePerUnit, assumptions (sigma/r/q/T normalizados), warnings y reason null; UNAVAILABLE tiene value null y razón tipada.

| Situación | Salida |
|---|---|
| Input/schema inválido o S<=0 | DomainFailure VALIDATION/INVALID_INPUT, paths/códigos seguros y mensaje Campo inválido. |
| Versión desconocida | VALIDATION/UNSUPPORTED_CONTRACT_VERSION |
| Modelo desconocido | PricingResult UNAVAILABLE/UNSUPPORTED_MODEL, NONE/NOT_IMPLEMENTED |
| AMERICAN | UNAVAILABLE/NOT_APPLICABLE, NONE/NOT_APPLICABLE incluso con T=0 |
| Intermedio/resultado no finito o rango no representable | UNAVAILABLE/INVALID_DATA, mensaje Resultado fuera del rango numérico representable., ALGORITHM |
| Fallo interno inesperado | DomainFailure INTERNAL/UNEXPECTED, sin stack/input crudo/texto privado |
| Violación material de invariante | INTERNAL/NUMERICAL_INVARIANT_FAILED, sin precio |

Validación precede a soporte de modelo, soporte precede a estilo/cálculo y ambas preceden a los límites matemáticos. Los detalles no transportan mensajes nativos ni valores de entrada. No se importa REST ni se construye un envelope HTTP.

## Límites matemáticos

T=0 tiene precedencia incluso si sigma=0 o r es una tasa finita extrema. Se calcula Call=max(S-K,0) y Put=max(K-S,0), sin descuentos, logaritmos ni división por sigma*sqrt(T).

Con sigma=0 y T>0, la evolución determinista es `S_T=S*exp((r-q)*T)`. Descontar su payoff da `A=S*exp(-q*T)`, `B=K*exp(-r*T)`, Call=max(A-B,0) y Put=max(B-A,0). A=B produce ambos cero. Este límite incluye q y descuento; no es el intrínseco actual. Un descuento no representable conserva UNAVAILABLE/INVALID_DATA, aunque sigma=0 sea matemáticamente válida.

Solo el cero exacto del parámetro activa cada rama. Sigma=1e-6 y un segundo restante conservan la fórmula general; las tolerancias de tests no reclasifican parámetros positivos. `npm test -- tests/quant-core/boundaries.test.ts` verifica los tres estados ITM/ATM/OTM, los tres límites descontados y los extremos fijados.

## Black-Scholes-Merton: Call

Para T>0 y sigma>0:

`d1=[ln(S/K)+(r-q+.5*sigma²)*T]/[sigma*sqrt(T)]`, `d2=d1-sigma*sqrt(T)`.

`C=S*exp(-q*T)*N(d1)-K*exp(-r*T)*N(d2)`.

S y K son spot/strike positivos en la misma moneda; r y q son tasas anuales continuas, sigma es volatilidad anual y T son años ACT/365F. El resultado es unitario y se conserva sin redondearlo a centavos; multiplier, cantidad y LONG/SHORT pertenecen a otras capas.

Se asumen ejercicio europeo, parámetros constantes y difusión lognormal, sin costos de transacción. No se valoran ejercicio anticipado, dividendos discretos, smiles/superficies ni condiciones de ejecución. El motor no obtiene datos de mercado. Los cálculos se desarrollaron dentro de Nuevo sin copiar Viejo ni código externo.

La evaluación aprobada usa `log(S)-log(K)`, `A=exp(log(S)-q*T)` y `B=exp(log(K)-r*T)`. Con w=sigma*sqrt(T), d1=(log(S)-log(K)+(r-q)*T)/w+w/2 y d2=d1-w; esta forma es algebraicamente equivalente y evita formar sigma² cuando no es necesario. Se comprueba finitud de sus intermedios y se rechaza w perdido por underflow, sin cambiar de rama. `npm test -- tests/quant-core/call.test.ts` contrasta las referencias independientes, incluidos dividendos, r negativo y Call profunda.

## Put y consumo público

Con los mismos d1/d2 y supuestos:

`P=K*exp(-r*T)*N(-d2)-S*exp(-q*T)*N(-d1)`.

Put usa su fórmula explícita, no un precio obtenido restando paridad de Call. Ambas ramas tienen fixtures independientes. La misma entrada normalizada produce el mismo resultado computacional en el mismo runtime, sin mutarla; entre runtimes se usan las tolerancias numéricas.

```ts
import { PricingRequestSchema } from '@sixseven/contracts/quant';
import { priceEuropeanOption } from '@sixseven/quant-core';

const request = PricingRequestSchema.parse({
  modelId: 'BLACK_SCHOLES', contractVersion: '1.0.0',
  valuation: {
    inputId: '10000000-0000-4000-8000-000000000001',
    contract: {
      contractId: '10000000-0000-4000-8000-000000000002',
      underlyingSymbol: 'SPY', optionType: 'CALL', exerciseStyle: 'EUROPEAN',
      strike: 100, expirationAt: '2027-01-01T00:00:00Z', multiplier: 10, currency: 'USD',
    },
    spot: 100, valuationAt: '2026-01-01T00:00:00Z',
    volatilityAnnual: .20, riskFreeRateAnnual: .05, dividendYieldAnnual: 0,
  },
});
const outcome = priceEuropeanOption(request);
if ('category' in outcome) {
  // DomainFailure: outcome.category y outcome.reasonCode.
} else if (outcome.result.availability === 'AVAILABLE') {
  const unitPrice = outcome.result.value.pricePerUnit;
  // Referencia ATM Call: 10.450583572185566782, dentro del presupuesto de error.
} else {
  // PricingResult UNAVAILABLE: outcome.result.reason.code, value=null.
}
```

## Política numérica obligatoria

Se revisan los intermedios de cada rama, CDF, términos y precio final. NaN/+Infinity/-Infinity aritméticos, descuentos no representables o w=0 con sigma/T positivos retornan UNAVAILABLE/INVALID_DATA con procedencia ALGORITHM; no se convierten a cero ni se reclasifican como input inválido. Una excepción inesperada es INTERNAL/UNEXPECTED. No se usa NON_CONVERGENCE ni una dependencia externa para un cálculo cerrado.

Underflow válido de cola o exp con exponente finito puede producir cero double, manteniendo AVAILABLE y warnings vacío cuando el resto de condiciones se cumple. Cero exacto y -0 se representan como +0 sin warning.

La banda runtime es exactamente `epsilon_round=(64*Number.EPSILON)*max(A,B)`, con Number.EPSILON=2^-52 (A=S/B=K en expiración). Si `-epsilon_round<=p<0`, **se normaliza obligatoriamente** a +0, AVAILABLE y warnings=['ROUNDING_TO_ZERO']. Si p<-epsilon_round o excede el bound superior por más de esa banda, se retorna INTERNAL/NUMERICAL_INVARIANT_FAILED, sin precio. Todo precio positivo se conserva; no se recorta la Call profunda. Esta banda no usa tolerancias de tests ni decisiones heurísticas.

Los tests sintéticos R-* verifican esa política directamente; no se presentan como precios financieros de referencia. P-* de rango/underflow verifican el recorrido real y los distintos outcomes. Mensajes/objetos nativos, stack y texto privado de excepciones no se exponen.

## Precisión y propiedades

Comparación de referencias: `abs(actual-expected)<=absTol+relTol*abs(expected)`.

| Verificación | Presupuesto aprobado |
|---|---|
| Pricing regular y límites, incluidos sigma=1e-6 y un segundo | absTol=1e-10 USD/unidad, relTol=1e-12 |
| Call profunda | absTol=1e-26 USD/unidad, relTol=1e-10 |
| CDF central/simetría y colas | absTol=2e-15 central; absTol=0/relTol=1e-12 en colas negativas seleccionadas |
| Paridad/bounds | tau_prop=1e-10+1e-12*max(A,B) |
| Monotonicidad | base=max(A_anterior,A_siguiente,B); tau_mono=1e-10+1e-12*max(abs(V_anterior),abs(V_siguiente),base) |

La rejilla fija de 180 pares usa S=[50,80,100,120,150], K=100, r=[-.01,0,.05], q=[0,.02], sigma=[0,.20,.60], T=[0,1]. Cada opción debe ser AVAILABLE, sin omitir casos. Se comprueba C-P≈A-B, precios finitos/no negativos, C<=A/P<=B y aserciones directas C>=max(A-B,0)/P>=max(B-A,0), con la banda de propiedades. Call no decrece y Put no crece al recorrer spots consecutivos; la comparación no exige cambio estricto en precios prácticamente iguales.

Las bandas se justifican por la precisión double/CDF, descuentos y cancelación; las colas usan tolerancia relativa y el fixture profundo exige detectar un cero incorrecto. Las pruebas no redondean a centavos ni amplían presupuestos. La garantía se exige sobre los fixtures y rejilla aprobados, sin prometer precisión relativa universal para todas las magnitudes finitas. `npm test -- tests/quant-core/properties.test.ts` verifica estas propiedades y los dos parámetros positivos próximos a cero.

## Payoff y P&L terminal de escenarios explícitos

API pública: `evaluateExpiryPayoffScenarios(input: ExpiryPayoffRequest): ExpiryScenarioResult[] | DomainFailure`. El descriptor `expiryPayoffScenarios` declara IMPLEMENTED; `pnl` general y Binomial siguen NOT_IMPLEMENTED. Esta capacidad consume exclusivamente los contratos estables de Foundation: no llama BSM, Greeks, IV, Market Data o Mark-to-Market. Readiness conserva STRUCTURAL_ONLY y NOT_ASSESSED; las capacidades estratégicas se documentan por separado.

```ts
import { available, unavailable } from '@sixseven/contracts/common';
import { ExpiryPayoffRequestSchema } from '@sixseven/contracts/strategies';
import { evaluateExpiryPayoffScenarios } from '@sixseven/quant-core';
const expiry = '2027-01-01T00:00:00Z';
const result = evaluateExpiryPayoffScenarios(ExpiryPayoffRequestSchema.parse({
  inputId: '10000000-0000-4000-8000-000000000001', valuationAt: '2026-01-01T00:00:00Z', contractVersion: '1.0.0',
  composition: {
    compositionId: '10000000-0000-4000-8000-000000000002', kind: 'LONG_CALL', definitionVersion: '1.0.0',
    underlyingSymbol: 'SPY', currency: 'USD', underlyingPosition: unavailable('NOT_APPLICABLE'),
    legs: [{ legId: '10000000-0000-4000-8000-000000000010', side: 'LONG', contractQuantity: 2,
      entryPremiumPerUnit: available(3), openedAt: unavailable('NOT_PROVIDED'),
      contract: { contractId: '10000000-0000-4000-8000-000000000020', underlyingSymbol: 'SPY',
        optionType: 'CALL', exerciseStyle: 'EUROPEAN', strike: 100, expirationAt: expiry, multiplier: 10, currency: 'USD' } }],
  }, fees: { amount: 5, currency: 'USD' },
  scenarios: [80,100,120].map((underlyingPrice,index) => ({
    scenarioId: `10000000-0000-4000-8000-00000000004${index}`, scenarioAt: expiry, expirationAt: expiry,
    underlyingPrice, valuationMode: 'EXPIRY_PAYOFF', assumptions: unavailable('NOT_APPLICABLE'),
  })),
}));
```

Este ejemplo produce grossPnl de -60/-60/340 y netPnl de -65/-65/335, en el orden de los precios proporcionados. No suma los escenarios entre sí ni genera mallas. Cada escenario conserva ID, fechas UTC y el contexto con inputId/compositionId/símbolo/moneda/versiones. Procedencia ALGORITHM/EXPIRY_PAYOFF/1.0.0, separada de contractVersion.

Con direction +1 LONG/-1 SHORT, intrinsicUnit es max(S_T-K,0) CALL o max(K-S_T,0) PUT. terminalValue=direction*intrinsicUnit*contractQuantity*multiplier; entryCashFlow=-direction*entryPremiumPerUnit*contractQuantity*multiplier; signedEntryCost=-entryCashFlow únicamente derivado. grossPnl es económicamente terminalValue+entryCashFlow; se evalúa como direction*((intrinsicUnit-entryPremiumPerUnit)*contractQuantity)*multiplier para conservar la diferencia unitaria antes de escala. La prima es no negativa y sin signo por unidad de subyacente; no puede sustituirse por flujo firmado o prima actual. Underlying permitido LONG: grossPnl=(S_T-costBasisPerUnit)*quantity, costo por unidad sin signo y sin multiplier de opción.

optionGrossPnl suma todas las opciones; underlyingGrossPnl es contribución de underlying o cero disponible si no aplica. grossPnl agregado los suma y netPnl=grossPnl-fees.amount descuenta fees explícitos exactamente una vez. Son comisiones totales aplicables de composición suministradas por el consumidor (entrada/terminal), no estimadas ni distribuidas por leg. La ausencia de fees es inválida, cero es válido. Todos los componentes tienen pnlBasis BEFORE_COMPOSITION_FEES. ReservedCash/collateral no aparece en la entrada ni afecta el resultado.

summary solo proyecta valores calculados: total=netPnl.value, optionPnl=optionGrossPnl.value, underlyingPnl=underlyingGrossPnl.value. Estas contribuciones son brutas y total es neto. CostBasis es el costo firmado agregado derivado del flujo, puede representar crédito negativo o ausencia por razón; no vuelve a restarse de grossPnl. No recálculo ni resta de fees en summary.

| Caso | Tratamiento |
|---|---|
| Composición vacía/underlying-only/incompleta, expiraciones distintas, prima firmada negativa, inputs derivados independientes | DomainFailure VALIDATION/INVALID_INPUT global |
| Horizonte | Al menos una opción; vencimiento común exacto UTC; valuationAt<=expirationAt<=scenarioAt; S_T pertenece a ese vencimiento, también para underlying; etiqueta posterior no genera interés |
| Costos/prima/fees/moneda obligatorios ausentes, quantity/multiplier inválidos, NaN/Infinity de entrada | INVALID_INPUT global, sin valores inventados |
| contractVersion distinta de 1.0.0 | VALIDATION/UNSUPPORTED_CONTRACT_VERSION |
| AMERICAN estructuralmente válido | intrinsicUnit/terminalValue/grossPnl UNSUPPORTED_MODEL parcial, sin ejercicio/assignment; se conservan resultados individuales disponibles |
| Falta grossPnl de componente necesario | gross/net agregados DEPENDENCY_UNAVAILABLE, sin sumar subconjunto; contribuciones independientes se conservan |
| Producto/suma no finitos | INVALID_DATA propio; DEPENDENCY_UNAVAILABLE de agregados dependientes; nunca NaN/Infinity serializados |
| Costos/valores fuera de rango con diferencia unitaria representable | gross/net pueden seguir disponibles; summary conserva costBasis no disponible por razón |
| Excepción inesperada | INTERNAL/UNEXPECTED sin texto privado |

Aritmética binary64, productos y sumas comprobados en orden determinista, sin redondeo a centavos, sin garantía de precisión decimal contable o rescate de overflow intermedio. q/m son individualmente enteros seguros, no se impone entero seguro a su producto. -0 se normaliza +0. No igualdad bit a bit exigida entre fórmulas algebraicamente equivalentes; summary sí copia exactamente sus fuentes. Se valida toda la entrada antes de calcular escenarios; indisponibilidad numérica de un escenario válido no daña los otros.

Pruebas: `npm test -- tests/quant-core/expiry tests/expiryContracts.test.ts` después de build; tests de fixtures manuales, schemas, fronteras, propagación, determinismo y propiedades. Sin REST, persistencia, brokers, estrategias F1/F2, breakeven, PoP, asignación, elegibilidad ni frontend.

## Extracción de primitivas de expiry

La fachada privada src/expiry/numericPolicy.ts reexporta las primitivas de `@sixseven/contracts/quant` (`expiryArithmetic.ts`). Son las mismas operaciones puras de clasificación, escala, mapa y reducción que usaba Core; el schema público usa ahora esa misma política para acreditar sumas y terminales sin divergencias de orden binary64. Las fórmulas de components/results/evaluateExpiryPayoffScenarios y la API pública de Core no cambian.

No se reconstruyen primas/costos originales desde flujos de salida, porque esa inversión puede perder información. El DTO aprobado no incorpora esos inputs; el schema valida sus relaciones comprobables, y Core calcula entryCashFlow/gross de cada componente con la prima/costo original explícito. No se añade una equivalencia bit a bit entre gross por diferencia unitaria y terminal más flujo.

## Evaluadores F2 de composiciones con subyacente

`evaluateUnderlyingComboStrategy(input: UnderlyingComboRequest): StrategyResult | DomainFailure` evalúa Covered Call, Cash-Secured Put, Protective Put y Collar con option legs EUROPEAN. `QUANT_CORE_CAPABILITIES.underlyingComboStrategies='IMPLEMENTED'`; pnl genérico y binomial siguen NOT_IMPLEMENTED y F1 se documenta en su sección. No hay endpoints, Greeks, IV, Market Data ni soporte AMERICAN. [Consumidor ESM](../../../tests/typeConsumer.ts).

- **Entrada:** `UnderlyingComboRequest` (PnlRequest restringido a los cuatro kinds F2) más `fundingContext`. Escenarios `EXPIRY_PAYOFF` y `MARK_TO_MARKET` pueden mezclarse; `quantity` es positiva, el lado se declara aparte y el `multiplier` es explícito (nunca se asume 100).
- **Delegación:** los escenarios terminales se evalúan con `evaluateExpiryPayoffScenarios` y los previos al vencimiento con `evaluateEuropeanMarkToMarketScenarios`; F2 solo proyecta su `summary` a `ScenarioResult`, en el orden del consumidor, sin recalcular fórmulas. Un `DomainFailure` delegado se propaga como fallo global.
- **Métricas terminales** (independientes de los escenarios suministrados): curva de P&L neto sobre el precio del subyacente en [0, ∞), con primas, costo base y fees una sola vez, evaluada con el motor de payoff en S=0 y en cada strike más la pendiente asintótica de las cantidades firmadas.
  - `maxProfit` es `UNBOUNDED` si la pendiente es positiva; si no, `FINITE` con el supremo, o `UNAVAILABLE/NOT_APPLICABLE` si el mejor caso es una pérdida.
  - `maxLoss` es `UNBOUNDED` si la pendiente es negativa; si no, `FINITE` con la magnitud del ínfimo, o `UNAVAILABLE/NOT_APPLICABLE` si no hay pérdida.
  - `breakevens` lista las raíces ascendentes; una lista vacía disponible significa que no existe ninguna, y un P&L cero sobre un intervalo da `UNAVAILABLE/NOT_APPLICABLE`.
  - `netEntryPremiumCashFlow` suma los flujos de apertura de las option legs (crédito positivo, débito negativo) y excluye costo base, fees y `reservedCash`.
- **Ejemplos** (multiplier 100, 1 contrato, fees 0): Covered Call (100 acciones a 50, CALL corto K=55 prima 2) → 700 / 4800 / [48] / +200; Cash-Secured Put (PUT corto K=50 prima 3) → 300 / 4700 / [47] / +300; Protective Put (100 a 50, PUT largo K=48 prima 2) → UNBOUNDED / 400 / [52] / −200; Collar (100 a 50, PUT largo K=45 prima 1, CALL corto K=60 prima 2) → 1100 / 400 / [49] / +100. Coinciden con `tests/quant-core/underlyingCombo/metrics.test.ts`.
- **Financiación:** `reservedCash` vive solo en `fundingContext`, se devuelve intacto y no es gasto, pérdida ni parte del P&L; la suficiencia no se evalúa (`eligibility: NOT_ASSESSED`).
- **Cobertura:** las cantidades se usan tal como se declaran (SC-06). `warnings` informa con códigos estables `COVERAGE_EXCESS_SHORT_CALL`, `COVERAGE_PARTIAL` y `PROTECTION_PARTIAL`, sin cambiar números.
- **Límites:** `pnl` de nivel superior y `exposures` son `UNAVAILABLE/NOT_APPLICABLE`; una leg AMERICAN es estructuralmente válida pero sus escenarios y métricas son `UNAVAILABLE`; Collar exige vencimiento común; sin Probability of Profit, ejercicio anticipado ni assignment.
