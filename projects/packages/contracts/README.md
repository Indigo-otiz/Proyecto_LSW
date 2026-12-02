# Contratos SIXSEVEN

## Contratos de Scenario Sweeps EUROPEAN

La capacidad european-scenario-sweeps posee las extensiones públicas aditivas: TerminalSpotAxisSchema, EuropeanMtmAxisSchema, MAX_GENERATED_SCENARIOS=2500 y ExpiryScenarioSweepResultSchema/EuropeanMarkToMarketScenarioSweepResultSchema en quant; ExpiryScenarioSweepRequestSchema/EuropeanMarkToMarketScenarioSweepRequestSchema en strategies. Sus tipos y exports raíz reutilizan contratos actuales sin cambiar ScenarioInput, ReadyComposition, F0/F1/F2 o la versión global.

Request: inputId, composition, valuationAt anchor, fees y contractVersion explícitos; baseScenario sin scenarioId, con underlyingPrice/scenarioAt/expirationAt/mode/assumptions vigentes. Debe ser válido por sí mismo, incluso si un eje sobrescribe un valor. Expiry: tuple readonly de un TERMINAL_SPOT y base EXPIRY_PAYOFF/NOT_APPLICABLE. MTM: tuple readonly de uno/dos ejes numéricos o instantes UTC y base MARK_TO_MARKET/AVAILABLE. Las APIs aceptan inputs readonly sin mutación.

Los schemas prevalidan cardinalidad antes de copiar listas; tipos, finitud, normalización UTC y duplicados de axes son propios del sweep. Composición, primas/costos, fees, moneda, fechas/T y contexto se revalidan mediante los requests F0 existentes, sin validador financiero duplicado. Sin defaults, campos de funding/portfolios/rangos ni ejes extra.

Resultados planos especializados contienen mode/inputId/axes/shape/totalGenerated/order y points con índice/coordenadas/axisValues/scenario/financialResult íntegro. Los schemas comprueban cardinalidad/shape, orden, ids UUIDv8 locales y correlación, reutilizando los schemas financieros existentes. La correlación pública es inputId+flatIndex; los helpers de cardinalidad/generación no son exports públicos. [Consumer y controles negativos TypeScript](../../../tests/typeConsumer.ts).


## Contratos europeos MARK_TO_MARKET

`EuropeanMarkToMarketRequestSchema` y su tipo se exportan desde strategies y raíz. Especializan PnlRequest sin nuevos campos: inputId, composition (ReadyComposition), valuationAt, fees, scenarios y contractVersion. Requieren costos históricos disponibles, fees USD explícitos, escenarios MARK_TO_MARKET con supuestos disponibles, spot>0, ids únicos, valuationAt<=scenarioAt<=expirationAt y vencimiento de escenario coincidente con cada leg. UTC/T ACT/365F conservan transforms y banda de 1+1e-7 segundos existentes. La frontera del motor valida CONTRACT_VERSION; definitionVersion permanece metadata.

Sigma/q son fracciones anuales no negativas; r es finita y puede ser negativa. Cantidad/multiplier de opciones son enteros seguros positivos separados del lado; prima no negativa por unidad. Underlying LONG usa unidades positivas finitas, incluso fraccionarias, y costo base por unidad. PnlRequest/ScenarioInput generales conservan aceptación contractual de EXPIRY_PAYOFF y spot=0.

Quant y raíz exportan EuropeanMarkToMarketScenarioResultSchema/EuropeanMarkToMarketScenarioPayloadSchema y sus tipos. Reutilizan context/result y Availability. Payload: scenario/baseValuationAt, optionComponents (legId, PricingResult completo, entryCashFlow/scenarioValue/grossPnl), underlyingComponent, optionGrossPnl/underlyingGrossPnl, totalScenarioValue/totalEntryCashFlow, grossPnl/netPnl, fees y summary. Cada monto finito tiene disponibilidad independiente. Underlying ausente es NOT_APPLICABLE y contribuye cero. Summary proyecta PnlPayload: total neto, contribuciones brutas, fees una vez y costBasis Money firmado=-totalEntryCashFlow. CostBasis puede ser DEPENDENCY_UNAVAILABLE aunque el resumen esté disponible.

Schemas validan datos; la API operativa está en [Quant Core](../quant-core/README.md). [Consumidor público](../../../tests/typeConsumer.ts) y [contratos](../../../tests/europeanMarkToMarketContracts.test.ts).

Exports finales: @sixseven/contracts y subpaths common, quant, strategies, market-data, persistence y rest. Quant Core reutiliza estos contratos para pricing y griegas Black-Scholes-Merton EUROPEAN mediante priceEuropeanOption/calculateEuropeanOptionGreeks, con pricing/greeks IMPLEMENTED y la API calculateEuropeanImpliedVolatility IMPLEMENTED en main y validada post-merge; binomial/P&L genérico siguen NOT_IMPLEMENTED. Véase [Quant Core](../quant-core/README.md). Los [ejemplos JSON validados](../../../docs/api/contract-examples.json) y tests V-8.2 conservan ejemplos contractuales de ausencia, límite ilimitado, página y pricing UNAVAILABLE/NOT_IMPLEMENTED; no describen la disponibilidad actual del motor ni son resultados ejecutados.

Schemas Zod y tipos inferidos, ESM sin HTTP, reloj actual, red ni SDKs. Imports públicos: @sixseven/contracts y sus subpaths common, quant, strategies, market-data, persistence y rest conforme se materializan. Los exports finales se verifican en la etapa 8.

## Primitivas

- UUID y contractVersion semántica; instantes con offset se normalizan a UTC.
- Cantidades/multiplicadores/revisiones/índices requieren enteros seguros; cantidades de subyacente permiten fracciones positivas.
- Currency es explícita; USD único valor inicial. Money admite montos firmados; NonNegativeMoney expresa reservas o costos no negativos.
- Availability: AVAILABLE con value no nulo/reason nula; UNAVAILABLE con value nulo y razón tipada. Ejemplo: `{availability:"UNAVAILABLE",value:null,reason:{code:"NOT_PROVIDED"}}`.
- Bound: FINITE con magnitud no negativa o UNBOUNDED sin value. Un límite ilimitado puede estar AVAILABLE y no significa dato ausente.
- ResultContext vincula inputId/inputRef, instrumento, valuationAt, currency, contractVersion y provenance ALGORITHM/PROVIDER/FIXTURE/NONE. Solo ALGORITHM afirma una versión de algoritmo; FIXTURE/NONE no acreditan cálculo.

Las pruebas V-2.1–V-2.7 comprueban discriminantes, formatos, límites y contexto. No prueban precios financieros o conexiones.

## REST y operaciones futuras

Respuesta común: data/metadata/error. Metadata identifica requestId, timestamp UTC y contractVersion; error tiene code/message públicos y details de validación saneados. HTTP status no se duplica en body. translateFailure traduce VALIDATION, NOT_FOUND, CONFLICT, UNAUTHORIZED, FORBIDDEN, RATE_LIMIT, EXTERNAL_PROVIDER, PERSISTENCE e INTERNAL; mensajes/detalles nativos privados no se propagan.

ApiResponse, successResponse y su schema requieren data no null ni undefined para éxito; metadata se valida en el helper. Los fallos usan data null y error público.

PageRequest usa pageSize seguro 1–100 (default20) y cursor opaco. PageResult expresa items, hasMore y nextCursor con Availability; al terminar, NOT_APPLICABLE. REST ubica paginación en metadata.

BatchRequest separa envelope global de payload individual. Lote vacío/duplicado/mal formado/payload ausente es fallo global. Payload presente inválido es fallo individual futuro. BatchResult conserva un outcome por entrada en el mismo orden y correlación: SUCCESS con data/error null; FAILURE con data null/error tipado. Contadores e índices son verificables, sin ejecutor CRUD. El futuro HTTP200 del lote significa procesamiento, no éxito de todos ni atomicidad.

DraftIntent/LegIntent expresan creación/lectura/listado/reemplazo/PATCH/eliminación por ids y expectedRevision. No se registran rutas para estas operaciones. Son recursos reales previstos; snapshots/resultados históricos no justifican CRUD artificial. Los schemas JSON de forma no reemplazan las invariantes runtime.

## Estrategias, drafts y readiness

AnalysisDraft está EDITABLE y puede contener cero o más legs válidas: crear/agregar/modificar/eliminar en fixtures no exige una estrategia completa. Identidades únicas, tipos, moneda y cantidades siguen siendo obligatorios. Readiness se solicita explícitamente y devuelve INCOMPLETE o STRUCTURALLY_READY con draftRef(id/revision), scope STRUCTURAL_ONLY, eligibility NOT_ASSESSED y financialEvaluation NOT_IMPLEMENTED.

Composición no incorpora collateral ni margen. FundingContext conserva cash separado. Single Legs no incorporan acciones. F2 valida patrones, símbolo/moneda y relación de expiración/strikes de Collar; no impone cobertura 1:1 ni reserva suficiente. La revisión persistida y elegibilidad de broker quedan para versiones futuras. La edición no hereda readiness previo. PnlRequest vive en strategies para evitar ciclos con quant, y exige costos de entrada explícitos, sin calcular P&L.

## Quant

OptionContract exige CALL/PUT, estilo, strike, expiración, multiplicador y currency. ValuationInput deriva ACT/365F de instantes explícitos; T=0 es válido y expiración pasada se rechaza para nueva valuación. IV es fracción anual; tasas son fracciones continuamente compuestas (tasa libre puede ser negativa; dividend yield no negativo explícito).

Griegas unitarias corresponden a LONG por unidad: Delta por spot, Gamma por moneda, Theta por día calendario, Vega y Rho por +0.01 de IV/tasa. Exposición es un contrato separado con signo/cantidad/multiplicador. Theta apunta al avance de valuationAt con expiración fija; reduce tiempo restante y no significa aumentar T. F0.2 define sensibilidad temporal local /365 incluso con menos de un día, sin prometer una diferencia completa al cruzar expiración. NOT_APPLICABLE distingue derivadas clásicas indefinidas; INVALID_DATA rango numérico y NOT_PROVIDED ausencia de fuente. GreeksResult permite disponibilidad individual sin agregar DTO/schema/version. Contracts no ejecuta fórmulas ni exposiciones: el cálculo pertenece a Quant Core.

Pricing/Greeks/IV/P&L/ScenarioResult reutilizan ResultContext. entryPremiumPerUnit es apertura; marketPremiumPerUnit es cotización seleccionada con fuente/instante. EXPIRY_PAYOFF y MARK_TO_MARKET son distintos; reserva de cash no es gasto de P&L. Los ejemplos contractuales numéricos son FIXTURE/NONE y no algoritmos ejecutados. Quant Core conserva esas fronteras: pricing EUROPEAN usa ALGORITHM/BLACK_SCHOLES_MERTON/1.0.0 y griegas ALGORITHM/BLACK_SCHOLES_MERTON_GREEKS/1.0.0 con GREEK_UNITS; el modelo se selecciona en PricingRequest sin campo modelId nuevo en ResultContext. IV europeo usa ALGORITHM/EUROPEAN_IV_BISECTION/1.0.0 en el cálculo de volatilidad implícita; binomial y P&L general siguen NOT_IMPLEMENTED.

ScenarioInput MARK_TO_MARKET comprueba timeToExpiryYears con scenarioAt/expirationAt mediante ACT/365F y tolerancia de un segundo; normaliza el tiempo coherente y rechaza expiración anterior. EXPIRY_PAYOFF permite el instante terminal o posterior sin tratarlo como nueva valuación previa.

Quotes y OptionChain requieren marketMetadata con el schema común MarketMetadataSchema: proveedor, perfil previsto, capturedAt, marketTimestamp con Availability, asOf, maxAgeSeconds, freshness y provenance. Los timestamps del quote deben concordar con esa metadata. El puerto de brokers entrega estos contratos normalizados sin conectar proveedores.

## Contratos de escenarios terminales

`ExpiryPayoffRequestSchema` se exporta desde `@sixseven/contracts/strategies` y especializa `PnlRequestSchema`; no altera el contrato general de P&L ni MARK_TO_MARKET. `ExpiryScenarioResultSchema`, `ExpiryScenarioPayloadSchema` y `ExpiryComponentSchema` se exportan desde `@sixseven/contracts/quant`. La implementación terminal del Quant Core se describe en [su README](../quant-core/README.md); el P&L general sigue NOT_IMPLEMENTED.

Entrada: composición ReadyComposition con al menos una option leg y un único vencimiento exacto tras normalización UTC, `valuationAt <= expirationAt <= scenarioAt`, escenarios EXPIRY_PAYOFF con IDs únicos y assumptions UNAVAILABLE/NOT_APPLICABLE, moneda USD explícita y fees requerido no negativo. Prima/costo base deben estar AVAILABLE. Underlying-only, expiraciones distintas, primas negativas firmadas y campos independientes `entryCashFlow`/`signedEntryCost` se rechazan. Los contratos de readiness y sus patrones se conservan; no se amplía underlying SHORT.

`entryPremiumPerUnit` es prima no negativa sin signo por unidad de subyacente; el runtime escala por contractQuantity y multiplier explícito, sin default 100. `costBasisPerUnit` es costo no negativo sin signo por unidad de underlying, escalado solo por quantity, admitiendo fracciones. Los schemas de contratos no ejecutan fórmulas de payoff.

Salida: ResultContext/Availability comunes, una sola vez por escenario. OPTION tiene intrinsicUnit sin signo, terminalValue y entryCashFlow firmados, signedEntryCost derivado y grossPnl antes de fees; UNDERLYING usa terminalUnitValue y no tiene multiplier. Magnitudes y agregados tienen Availability individual. El costo derivado debe concordar con el flujo y el resumen debe copiar sus fuentes disponibles.

`optionGrossPnl` y `underlyingGrossPnl` son contribuciones brutas; `grossPnl` agrega todos los componentes; `netPnl` descuenta fees de composición una sola vez. `summary` reutiliza PnlPayload: total copia netPnl, optionPnl/underlyingPnl copian contribuciones brutas, fees copia el monto proporcionado y costBasis proyecta el costo firmado derivado. No segunda ruta de cálculo ni segunda resta de fees. Un componente necesario no disponible impide gross/net completos; el resumen ausente no elimina contribuciones independientes. ReservedCash vive fuera de estos contratos económicos.

Tests de contratos: `npm test -- tests/expiryContracts.test.ts` después de build. Contratos existentes de P&L/Scenario y consumidores de pricing/Greeks/IV permanecen compatibles.

## Contratos de estrategias Single Leg F1

`SingleLegRequestSchema` y su tipo `SingleLegRequest` se exportan desde `@sixseven/contracts/strategies` y desde la raíz `@sixseven/contracts`. Especializan `PnlRequestSchema` para F1:

- Requieren `composition.kind` restringido exclusivamente a las cuatro Single Legs (`LONG_CALL`, `SHORT_CALL`, `LONG_PUT`, `SHORT_PUT`).
- Validan exactamente una leg de opción (`legs.length === 1`), verificando concordancia del lado (`LONG` o `SHORT`) y del tipo de opción (`CALL` o `PUT`) con el patrón de la estrategia.
- Exigen `underlyingPosition` en estado `UNAVAILABLE` con código `NOT_APPLICABLE` según SC-05.
- Exigen prima de entrada explícitamente `AVAILABLE` en la leg de opción y comisiones no negativas con moneda coincidente.
- Admiten listas heterogéneas de escenarios `EXPIRY_PAYOFF` y/o `MARK_TO_MARKET` con `scenarioId` únicos y vencimiento coincidente con la leg de opción.
- Admiten `fundingContext` opcional que se preserva íntegramente sin afectar las métricas de la opción, con `eligibility: 'NOT_ASSESSED'`.

Pruebas de contratos: `npm test -- tests/singleLegContracts.test.ts`. Consumidor tipado independiente: `tests/typeConsumer.ts`.

El evaluador usa BoundSchema sin cambios: FINITE contiene `value` no negativo y UNBOUNDED expresa un límite ilimitado. Un límite analítico negativo se representa UNAVAILABLE/INVALID_DATA con mensaje explicativo, y un breakeven sin solución usa NO_SOLUTION. El contrato de solicitud admite AMERICAN como entrada no valorable: sus métricas y P&L son UNSUPPORTED_MODEL, conservando escenarios/identidad y fundingContext.

## Política numérica compartida de expiry

`expiryArithmetic.ts` define las primitivas puras `finiteExpiryAmount`, `mapExpiryAmount`, `scaleExpiryAmount`, `sumExpiryAmounts` y `normalizeExpiryZero`, exportadas en quant para que el schema y la fachada privada numericPolicy de Quant Core compartan el mismo orden D3. Se extrajeron de esa fachada: cantidad antes de multiplicador, finitud por operación, sumas secuenciales, dependencia ausente antes de reducir y normalización de cero. No es un motor de payoff/precio; las fórmulas de instrumentos y posiciones permanecen en Quant Core. Contracts no importa Core y no cambia dependencias npm.

El schema contrasta reducciones de gross de opciones, gross de underlying, gross total, valores terminales y flujos iniciales. El costo agregado sigue siendo únicamente el opuesto del flujo agregado validado. Overflow propio de la reducción es INVALID_DATA; sumando requerido ausente es DEPENDENCY_UNAVAILABLE. Summary sólo copia fuentes, normalizando ceros; no calcula otra estrategia ni otro P&L.

Se acreditan valor terminal desde unidad/cantidad/multiplicador/lado, dirección del flujo de apertura, costo derivado y precio unitario del underlying desde S_T. Los precios históricos unitarios `entryPremiumPerUnit`/`costBasisPerUnit` no están en el DTO de salida D5: no se recuperan por división de flujos redondeados ni se valida gross de componente con terminalValue+entryCashFlow bit a bit. Su cálculo exacto con esos inputs originales continúa en Core; agregar dichos precios a la salida sería una revisión de contrato/diseño separada. La validación de resultados aislados acredita las relaciones con datos presentes, no reconstruye inputs ausentes.

## Normalización de datos de mercado

Normalización de datos de mercado: funciones puras que convierten fixtures/payloads locales `SIXSEVEN_FIXTURE` 1.0.0 en los contratos de market-data, exportadas por `@sixseven/contracts/market-data` y la raíz. No conectan proveedores, no usan credenciales ni órdenes, no resuelven catálogos de identidad ni calculan IV, Greeks o exposiciones. Los formatos nativos de Alpaca, IBKR y Webull corresponden a la integración de cada proveedor y permanecen privados de infraestructura; su mapeo usa el envelope neutral PROVIDER descrito al final. Los datos del formato SIXSEVEN_FIXTURE son fixtures, no respuestas reales de proveedor.

- `normalizeUnderlyingQuote(raw)` y `normalizeOptionContract(raw)` devuelven `{status:'SUCCESS',data,error:null}` o `{status:'FAILURE',data:null,error}`.
- `normalizeOptionChain(raw)` devuelve además `rejections`, `received`, `accepted` y `rejected`.

### Formato y envelope

Claves exactas, sin extras. Envelope común: `payloadFormat` (`SIXSEVEN_FIXTURE`), `payloadVersion` (`1.0.0`), `fixtureId`, `provider` (`ALPACA|IBKR|WEBULL` como etiqueta), `profile` (`DEMO|PAPER|SANDBOX`), `capturedAt`, `asOf`, `maxAgeSeconds`, `currency` (`USD`), `underlyingSymbol` y `provenance` opcional (`{"kind":"FIXTURE"}`; `PROVIDER` y `ESTIMATED` se rechazan). Instantes con offset; se normalizan a UTC. Cada payload añade `quote` (subyacente), `option` (opción) o `snapshotId` y `contracts` (cadena; opcionales `marketTimestamp`, `expirationFilter`, `nextCursor`). Los UUID `contractId`, `quoteId` y `snapshotId` se suministran; nunca se generan, y el símbolo no se recorta ni cambia de mayúsculas.

```json
{
  "payloadFormat": "SIXSEVEN_FIXTURE",
  "payloadVersion": "1.0.0",
  "fixtureId": "readme-example",
  "provider": "ALPACA",
  "profile": "PAPER",
  "capturedAt": "2026-01-01T00:00:00Z",
  "asOf": "2026-01-01T00:00:30Z",
  "maxAgeSeconds": 60,
  "currency": "USD",
  "underlyingSymbol": "SPY",
  "snapshotId": "10000000-0000-4000-8000-000000000050",
  "contracts": [
    {
      "contractId": "10000000-0000-4000-8000-000000000101",
      "underlyingSymbol": "SPY",
      "currency": "USD",
      "optionType": "CALL",
      "exerciseStyle": "EUROPEAN",
      "strike": {"value": 100, "unit": "USD"},
      "expirationAt": "2027-01-01T00:00:00Z",
      "multiplier": 100,
      "nativeSymbol": "SPY270101C00100000",
      "quote": {
        "quoteId": "10000000-0000-4000-8000-000000000201",
        "bid": {"value": 1, "unit": "USD"},
        "ask": {"value": 2, "unit": "USD"},
        "marketTimestamp": "2025-12-31T23:59:50Z"
      },
      "premiumSelection": "MID",
      "iv": {"value": 25, "unit": "PERCENT"},
      "greeks": {
        "basis": "LONG_PER_UNIT_UNDERLYING",
        "delta": {"value": 0.5, "unit": "PER_UNIT_SPOT"},
        "vega": {"value": 40, "unit": "PER_ABSOLUTE_IV"},
        "theta": {"value": -36.5, "unit": "PER_YEAR", "direction": "ADVANCE_VALUATION"}
      }
    }
  ]
}
```

### Ausencia, `null` y valores inválidos

La ausencia se expresa **omitiendo la clave**: el campo queda `UNAVAILABLE` con `NOT_PROVIDED` (nunca cero ni un valor de otro campo). Un bloque `greeks` omitido es `UNAVAILABLE`; uno con algunos componentes es `AVAILABLE` con los omitidos `NOT_PROVIDED`. `null` explícito es inválido (`NULL_NOT_ALLOWED`). Un valor presente que incumple una regla (negativo, no finito, unidad ausente o desconocida, dirección o base no soportada) **rechaza el contrato completo**: nunca se convierte en ausente ni se corrige. No se validan rangos financieros que el contrato no exige.

### Unidades y conversiones

Las medidas se declaran `{"value":n,"unit":"..."}`; un número sin unidad se rechaza (`UNIT_REQUIRED`). IV y tasas son fracciones anuales continuamente compuestas; las Greeks son de una opción LONG por unidad de subyacente en USD (`basis: LONG_PER_UNIT_UNDERLYING`, sin multiplicador ni cantidad). El día es calendario de 365 por año (no 365.25 ni ACT/365F por segundos) y Theta declara `direction: ADVANCE_VALUATION`; su signo nunca se invierte.

| Medida | Unidad de entrada | Salida interna | Conversión |
|---|---|---|---|
| IV | `FRACTION` | fracción anual | sin cambio |
| IV | `PERCENT` | fracción anual | ÷ 100 |
| Delta | `PER_UNIT_SPOT` | `PER_UNIT_SPOT` | sin cambio |
| Gamma | `PER_CURRENCY` | `PER_CURRENCY` | sin cambio |
| Vega | `PER_ABSOLUTE_IV` | USD por +0.01 de IV | ÷ 100 |
| Vega | `PER_PERCENTAGE_POINT` | USD por +0.01 de IV | sin cambio |
| Rho | `PER_ABSOLUTE_RATE` | USD por +0.01 de tasa | ÷ 100 |
| Rho | `PER_PERCENTAGE_POINT` | USD por +0.01 de tasa | sin cambio |
| Theta | `PER_YEAR` | USD por día calendario | ÷ 365 |
| Theta | `PER_CALENDAR_DAY` | USD por día calendario | sin cambio |
| bid, ask, last, strike | `USD` | USD por unidad de subyacente | sin cambio |

Ejemplos: IV 25 `PERCENT` → 0.25; IV 0.25 `FRACTION` → 0.25; Vega 40 `PER_ABSOLUTE_IV` → 0.4; Vega 0.4 `PER_PERCENTAGE_POINT` → 0.4; Rho 25 `PER_ABSOLUTE_RATE` → 0.25; Theta -36.5 `PER_YEAR` → -0.1; Theta -0.1 `PER_CALENDAR_DAY` → -0.1. Rechazos: IV 25 sin unidad (`UNIT_REQUIRED`), IV -1 `FRACTION` (`INVALID_VALUE`), unidad `BPS` (`UNKNOWN_UNIT`), Theta con otra dirección (`UNSUPPORTED_THETA_DIRECTION`).

### Procedencia, frescura, calidad y prima

En `SIXSEVEN_FIXTURE`, solo procedencia `FIXTURE` (con `fixtureId`). La frescura sale solo de `asOf`, `maxAgeSeconds` y `marketTimestamp`: `FRESH` dentro del límite, `STALE` al excederlo y `UNKNOWN` sin timestamp o posterior a `asOf`; no se lee reloj. Bid mayor que ask conserva ambos valores con calidad `INVALID`. `marketPremiumPerUnit` exige `premiumSelection` (`BID|ASK|LAST|MID`); sin ella es `NOT_PROVIDED`, y con calidad `INVALID` cualquier selección es `UNAVAILABLE` con `INVALID_DATA`. `MID` es un valor **derivado** (`bid + (ask - bid) / 2`), permitido solo con bid y ask presentes y calidad `VALID`; `selection: "MID"` lo distingue de los valores observados BID/ASK/LAST, y bid y ask observados permanecen en la quote.

### Errores y rechazos

Un error de envelope devuelve `FAILURE` con `DomainFailure` `VALIDATION`: `reasonCode` `INVALID_PAYLOAD`, `UNSUPPORTED_PAYLOAD_FORMAT`, `UNSUPPORTED_PAYLOAD_VERSION` o `UNSUPPORTED_PROVENANCE`, con `details.issues` (`path` y `code`, nunca el valor crudo). Códigos de campo: `REQUIRED`, `NULL_NOT_ALLOWED`, `INVALID_VALUE`, `UNKNOWN_KEY`, `UNIT_REQUIRED`, `UNKNOWN_UNIT`, `UNSUPPORTED_THETA_DIRECTION`, `UNSUPPORTED_GREEKS_BASIS`, `EMPTY_GREEKS`, `INCONSISTENT_UNDERLYING`, `INCONSISTENT_CURRENCY` y `DUPLICATE_CONTRACT_ID`. En una cadena, un contrato inválido se excluye y se reporta como `{index, issues:[{path,code}]}` en `rejections`; un fallo de ensamblado de la salida es `INTERNAL` `OUTPUT_CONTRACT_VIOLATION`.

`SUCCESS` en una cadena significa «envelope válido y `OptionChain` válida», no «todos los contratos aceptados»: se cumple `received = accepted + rejected` y quien necesite una cadena íntegra comprueba `rejected === 0`. Una cadena con todos los contratos rechazados devuelve `contracts: []` con `received > 0`; una cadena vacía legítima tiene `received` 0.

### Compatibilidad con el paquete

El módulo vive en `src/market-data/normalization/` sin `index.ts` propio: se reexporta solo desde `market-data/index.ts`, de modo que `@sixseven/contracts/market-data/normalization` no es un subpath público. Los nombres exportados son únicos respecto de la raíz (`export *`), solo se importan `zod` y rutas relativas (sin ciclo con `market-data/index.ts`) y el código evita las operaciones impuras que `check-architecture` rechaza por texto.

## Solicitud F2 de composiciones con subyacente

`UnderlyingComboRequestSchema` especializa `PnlRequestSchema` de forma aditiva: restringe `composition.kind` a COVERED_CALL, CASH_SECURED_PUT, PROTECTIVE_PUT y COLLAR, admite escenarios `EXPIRY_PAYOFF` y `MARK_TO_MARKET` mezclados (con las reglas de cada motor delegado), exige `valuationAt` no posterior a la expiración común y añade el campo `fundingContext` obligatorio, separado del P&L. Los schemas generales (`PnlRequest`, `StrategyResult`, `ScenarioResult`) no cambian; `StrategyDescriptorSchema` solo se amplía para aceptar IMPLEMENTED (coherente en status y financialEvaluation) y admite IMPLEMENTED para F1 y F2. El catálogo `STRATEGY_CATALOG` acepta `PLANNED | IMPLEMENTED`; las ocho estrategias F1/F2 constan como IMPLEMENTED en main. La operación está en [Quant Core](../quant-core/README.md#evaluadores-f2-de-composiciones-con-subyacente); los schemas no son un motor operativo. [Contratos](../../../tests/underlyingComboContracts.test.ts) y [consumidor público](../../../tests/typeConsumer.ts).

### Envelope neutral PROVIDER y lectura

Las mismas tres funciones admiten adicionalmente `SIXSEVEN_MARKET_DATA` 1.0.0, sin modificar el formato histórico de fixtures. Exige perfil `MARKET_DATA`, procedencia PROVIDER con providerId coherente/sourceRef UUID y feed explícito; no admite fixtureId ni ESTIMATED. La infraestructura valida/mapea el payload externo antes de invocarlas. El ejemplo siguiente es sintético y no acredita acceso real:

```json
{"payloadFormat":"SIXSEVEN_MARKET_DATA","payloadVersion":"1.0.0","provider":"ALPACA","profile":"MARKET_DATA","capturedAt":"2026-01-01T00:00:00Z","asOf":"2026-01-01T00:00:01Z","maxAgeSeconds":60,"currency":"USD","underlyingSymbol":"SPY","provenance":{"kind":"PROVIDER","providerId":"ALPACA","sourceRef":"10000000-0000-4000-8000-000000000080"},"feed":{"assetClass":"EQUITY","name":"iex","origin":"SINGLE_VENUE","verification":"REQUESTED"},"quote":{"quoteId":"10000000-0000-4000-8000-000000000081","bid":{"value":100,"unit":"USD"},"ask":{"value":101,"unit":"USD"},"marketTimestamp":"2026-01-01T00:00:00.123456789Z","sourceTimestamp":"2026-01-01T00:00:00.123456789Z"}}
```

sourceTimestamp vive por quote, se preserva exactamente y debe corresponder al marketTimestamp UTC normalizado a milisegundos. Chain no inventa un instante común; conserva UNKNOWN. Feed indica nombre/origen y verification REQUESTED: indicative derivado no es OPRA consolidado; IEX no es SIP. La frescura no acredita cobertura ni permisos.

MarketDataPort admite contexto opcional (`asOf`, `maxAgeSeconds`, selección BID/ASK/LAST/MID, signal); una lectura operativa requiere contexto. MarketInstrumentRegistryPort suministra OptionContract completo y referencia nativa, más fecha de mercado para filtrar expiración. MarketDataObservationContextPort suministra captura/UUID por solicitud. No hay catálogo ni generación de identidad dentro del normalizador.

SUCCESS puede adjuntar MarketDataPageDiagnostics: scope PAGE, received/accepted/rejected/rejections por índice original y hasMore. En Alpaca chain son obligatorios y received = accepted + rejected; todos rechazados no significa cadena vacía. BrokerFailure usa EXTERNAL_PROVIDER, detalles tipados seguros y retryAfterSeconds opcional; FEED_ACCESS_DENIED exige evidencia interna DOCUMENTED_VALIDATED_ENTITLEMENT representable. Una respuesta403 genérica es ACCESS_FORBIDDEN, no prueba de entitlement.

Los descriptores fundacionales permanecen PLANNED. MarketDataDescriptorSchema añade CONFIGURED/READ_ONLY/REST sin afirmar CONNECTED ni licencia OPRA. Contratos/metadata/versiones públicas no contienen ni dependen de URLs/rutas/versiones de endpoints Alpaca; el adapter las decide privadamente. Los consumidores strict antiguos necesitan actualizar schemas/tipos para las nuevas respuestas; los fixtures previos conservan su comportamiento. OptionContract, GREEK_UNITS y versiones de contratos financieros permanecen intactos.
