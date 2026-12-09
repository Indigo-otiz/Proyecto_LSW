# Observaciones de estrategia

Módulo puro neutral exportado desde `@sixseven/quant-core/cores`. No registra
un core, no recibe selección de casillas y no añade votos o pesos. ESTRATEGIA_PROPIA sigue
recibiendo sobres explícitos sin importar este módulo.

La superficie de ejecución nueva consta de observeCspSupport,
observeFundamentalEligibility y observeCcTrend. analyzeTechnical y los tipos
TechnicalAnalysis/TechnicalLevel/TechnicalPolicy/ClosedBar no se reexportan por
el barrel general: permanecen en el índice local TECNICO. El consumidor reutiliza
analysis devuelto e infiere su tipo, sin necesitar otro cálculo o nombre TECNICO
en la superficie pública del paquete.

## Identidad inválida y resultados ausentes

Las tres proyecciones validan la identidad con safeParse. Símbolo, estrategia,
corte/evaluatedAt o timeframe inválidos producen UNAVAILABLE/INVALID_DATA con
traza de rutas y motivos de validación; no lanzan por esos datos ni inventan
una identidad del contrato base de cores. Soporte solo admite los timeframes TECNICO 1Hour/1Day y aplica
la misma política al resto.

Si la identidad impide calcular, analysis en soporte y result en fundamental
son null. El consumidor debe comprobarlos antes de acceder al DTO; las fechas
no se completan con reloj ni se adelantan. La ausencia de una última barra
cerrada elegible también tiene guarda explícita UNAVAILABLE, sin desreferenciar
un valor inexistente. Esta política no convierte fallos inesperados de
programación en aprobaciones ni cambia el contrato aislado de los plugins.

## Soporte CSP

`observeCspSupport(context, maxObservationAgeSeconds)` recibe el contexto TECNICO
explícito y el máximo de edad ESTRATEGIA_PROPIA del llamador. Ejecuta `analyzeTechnical` una
vez y devuelve `{analysis, observation, trace}`; el integrador puede reutilizar
`analysis.result` para TÉCNICO oficial sin repetir el detector. No admite un
DTO PASS o un análisis preparado sin validar como sustituto del contexto.

Se proyectan el precio TECNICO de todos los miembros y el conteo de touches vigentes.
La traza conserva nivel, decisiones, política/serie/ajuste/rango, cotización,
fuentes, edades, validFrom, priceDefinedAt y availableAt. observedAt es el menor
entre último cierre elegible y cotización. Un análisis completo y fresco sin
soporte produce NO_VALID_SUPPORT con analysisRef, nunca precio cero. Un faltante,
invalidez o dato antiguo mantiene UNAVAILABLE con la causa original.

El histórico completo se valida en TECNICO; solo su prefijo cerrado al corte participa.
No hay reloj, transporte, inferencia de cierres ni parámetros predeterminados.

`trace` es CoreEvidence[]: el llamador lo adjunta a result.evidence por campos del contrato base de cores
y revalida CoreResultDTOSchema. Los schemas ESTRATEGIA_PROPIA pueden descartar campos extras del
sobre; no confiar en que la traza sobreviva dentro de strategyInput. Adjuntarla
no modifica score, status, signal o confidence.

## EP-15 en ESTRATEGIA_PROPIA

La variante negativa requiere symbol/source/observedAt y
`supportAssessment: 'NO_VALID_SUPPORT'`, con analysisRef:
`{id, symbol, timeframe, asOf, policyId, policyVersion, lastClosedAt, quoteObservedAt}`.
La identidad/corte deben coincidir y observedAt debe ser el mínimo de los dos
tiempos originales, ninguno futuro. No admite precio/conteo simultáneos.
ESTRATEGIA_PROPIA valida estructura/fechas y la política de edad; la completitud del análisis
es responsabilidad trazable del llamador, no una autenticación de proveedor.
Con las demás entradas completas la ausencia calculada incumple soporte;
con otro faltante prevalece UNAVAILABLE y conserva el rechazo conocido.

## Elegibilidad fundamental CSP

`await observeFundamentalEligibility(context, maxObservationAgeSeconds)` recibe
fundamentalInput con policy ya compuesta por el llamador. Invoca el evaluador
público FUNDAMENTAL una vez, sin defaults, helpers UI o copia de sus reglas. Devuelve
`{result, observation, trace}`: result permite compartir ese mismo cálculo si
FUNDAMENTAL es visible. La proyección no conoce casillas ni cuenta.

Solo PASS completo CSP da eligibleToOwn=true y FAIL completo da false; otro
estado conserva la dependencia no disponible. No usa score/confidence como
elegibilidad ni admite excepciones CC. Fuente, obtención, publicación, período,
política/referencia y evidencia FUNDAMENTAL se preservan; SOURCE_DATES sigue aplicándose
en FUNDAMENTAL, además de la edad desde obtención exigida por ESTRATEGIA_PROPIA. Un contexto/booleano
prevalidado sin snapshot reproducible no es una vía alternativa a ese cálculo.

## Tendencia CC explícita

`observeCcTrend(context, rawObservation, maxObservationAgeSeconds)` valida
`{observationId, symbol, source, observedAt, method, version, trend}` recibido.
trend admite NEUTRAL, SLIGHTLY_BULLISH u OTHER determinado. Canal, niveles, PASS
o voto de otro core no son una tendencia. Método identificado no autentica
aprobación; los fixtures TEST solo prueban el contrato explícito vigente.

No hay clasificador automático de tendencia ni correspondencia con EMA/ADX: sin una
observación de tendencia explícita, la regla correspondiente de Covered Call queda
UNAVAILABLE. La condición de Cash-Secured Put «tendencia no bajista profunda» no está
implementada.
