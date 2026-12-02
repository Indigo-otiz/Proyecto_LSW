# Demostración SIXSEVEN V2 — solo pruebas

Batería de pruebas de extremo a extremo con datos sintéticos. No modifica producción, instalación ni credenciales. Sin despliegue ni operaciones PAPER/LIVE.

La batería reutiliza Vitest, React Testing Library/JSDOM, el recorrido HTTP real de `syntheticPipeline.test.ts`, los fixtures existentes y los evaluadores reales. Los casos nuevos de `coreMatrix` y `modes` no sustituyen votos de cores por PASS. La fase separada `ui-regresiones-dobles` reutiliza suites de interacción que sí contienen evaluadores simulados con DTO PASS: acreditan presentación/selección, no resultados financieros ni funciones pendientes. Las pruebas de interfaz no equivalen a una ejecución en Chromium ni a una conexión con proveedores o bases reales.

Cobertura implementada:

- Los tres modos: activación individual de los siete cores, combinaciones y cero seleccionados.
- Las 127 selecciones no vacías: evaluadores reales y confluencia, sin exigir que todos los análisis financieros resulten favorables.
- Ausencia de contratos, UNAVAILABLE y diagnósticos de proveedor; errores de carga/transporte.
- Cadena de opciones `UNAVAILABLE` con `runStagedScan` real (CC y CSP): selecciones mixtas (`TECNICO+ESTRATEGIA_PROPIA`, `TECNICO+INSTITUCIONAL+MONTE_CARLO`) dan una fila diagnóstica sin contrato (derivados `UNAVAILABLE`/`DEPENDENCY_UNAVAILABLE`, Monte Carlo `NOT_RUN`, nada inventado); selecciones solo de opciones y los siete cores con cadena declarada `chainUnavailable` se **omiten** (fail-closed). Sin esa declaración (cadena vacía sin metadatos o cobertura INCOMPLETE) los siete cores producen una fila no operable, no una omisión; la prueba `CONTRASTE` lo fija. No crea órdenes ni usa red.
- Selección PostgreSQL/MongoDB: propagación del almacén y separación mediante puertos sintéticos explícitos, sin acreditar persistencia real ni aislamiento de órdenes.
- Datos de prueba rotulados SINTÉTICOS / SIMULADOS; ninguna orden ni credencial real.

Correcciones de #99/#103 (feeds sin vencimiento, recuperación de cores sin contrato, diagnóstico de transporte) integradas en `main`: ahora se verifican como regresiones estrictas `[REGRESION #103 ...]`, sin reproducciones del comportamiento anterior. PAPER/LIVE, RLS remoto, journal aislado y migraciones quedan fuera.

**Fuera de alcance de esta batería:** los saldos, cuentas y cash sintéticos y el correctivo P0 de primer acceso sin cuenta ni saldo inventado (#109) **no están acreditados aquí**; solo lo estaría una prueba específica, y no existe. Un PASS de esta batería no dice nada sobre ellos.

**Limitaciones conocidas de la cobertura de cadena `UNAVAILABLE`** (conservan el comportamiento productivo actual; no se cambia producción):
- `chainCoverage.status='UNAVAILABLE'` **no** equivale a `chainUnavailable`. `chainStateOf` solo reconoce `COMPLETE` e `INCOMPLETE` en `chainCoverage`; cualquier otro estado (incluido `'UNAVAILABLE'`) se presenta como `UNKNOWN`, y entonces no se activa el fail-closed de `selectionFailsClosedOnUnavailableChain`. Solo el campo `chainUnavailable` (el que rellena `marketLoader`) declara la cadena como no disponible. La prueba `CONTRASTE` fija la diferencia con cadena vacía y cobertura `INCOMPLETE`; el caso `chainCoverage.status='UNAVAILABLE'` se observó en una sonda no versionada y no tiene prueba propia.
- Las pruebas de `chainUnavailable` usan `reasonCode: 'RATE_LIMITED'`. El otro origen de `chainUnavailable` en `marketLoader` (`SPOT_UNAVAILABLE`, sin cotización, la cadena no se consulta) **no tiene cobertura explícita**: por lectura de código asigna el mismo campo y recorre la misma ruta, pero no se probó con el cargador real. Se deja como limitación; se cubriría con una prueba adicional si #103 o el cargador cambian.

## Ejecutar

Desde la raíz del repositorio, Node 24 y npm 11:

```sh
npm ci --ignore-scripts --cache .cache/npm
npm run build:api
node scripts/demo-v2.mjs
```

Sin variables opt-in, los 9 casos PostgreSQL/PostgREST/MongoDB quedan SKIP. Para ejecutarlos en recursos propios nuevos (Docker y curl, sin `.env`):

```sh
bash scripts/demo-v2-local.sh
```

En Windows usar Git Bash: `& 'C:/Program Files/Git/bin/bash.exe' scripts/demo-v2-local.sh`. El driver comprueba nombres libres, enlaza puertos HTTP/Mongo solo en 127.0.0.1, crea fixtures versionados en una base `ci_demo_market` y elimina solo recursos con su etiqueta de ejecución. Imágenes: PostgreSQL 15.14, MongoDB 7.0.24, PostgREST v12.2.3. Mongo habilita `enableTestCommands=1` exclusivamente en este contenedor para los fallos controlados existentes. No crea órdenes ni ejecuta migraciones remotas.

Reportes derivados: `.cache/demo-v2/results.json`, `summary.md`, un JSON Vitest y log por fase. Incluyen SHA, estado dirty, versión Node, comandos, exit codes y casos individuales. Un fallo o reporte ausente causa exit 1; una prueba omitida no se cuenta como PASS. Los reportes antiguos se eliminan antes de cada fase.

`results.json` incluye `success` (sin FAIL/ERROR), `skippedCases` y `complete`: `success=true` con `complete=false` significa que hubo casos omitidos (típicamente los 9 de almacenes sin `demo-v2-local.sh`); quien consuma el reporte o el exit code debe exigir `complete=true` si necesita la cobertura total. Las comparaciones de la matriz de 127 selecciones se hacen contra la **misma implementación** de los evaluadores: un cambio coherente del evaluador no las haría fallar, por diseño (la batería no fija resultados financieros); un PASS no significa «cores correctos». Los nombres de recursos Docker son fijos (`sixseven-demo-v2*`) y su comprobación/creación no es atómica: no ejecutar dos corridas simultáneas; la segunda se detiene con exit 2 sin tocar los recursos ajenos.

## Interpretar

- **PASS de test ≠ core financiero PASS.** Los evaluadores reales pueden emitir FAIL o UNAVAILABLE: eso es correcto si faltan datos o no se cumplen las reglas. No se reemplazan sus resultados por votos favorables.
- `[REGRESION #103 ...]` verifica un comportamiento ya corregido e integrado en `main` (H1/H2 feeds sin vencimiento, H3 diagnósticos de transporte, H5 activo sin contrato); su PASS acredita la regresión estricta, no un voto financiero. Un caso `[LIMITACION ACTUAL ...]`, si se añadiera, reproduciría un problema real aún no corregido y su PASS no acreditaría solución. Actualmente no quedan SKIP vinculados a #103; los únicos SKIP esperados son los casos de almacenes opt-in cuando no se usa `demo-v2-local.sh`.
- Los fixtures llevan el manifiesto `DEMO` y el reporte lleva el aviso **DATOS SINTETICOS / PROVEEDORES SIMULADOS / NO OPERAR**. El campo `candles.source='ALPACA'` reutilizado del helper indica el perfil de formato requerido por el adaptador, no una conexión Alpaca real. No se atribuye a producción una etiqueta que el test haya añadido.
- HTTP/cores usa servidor Express en puerto efímero real y ApiClient real, con puertos de proveedor/persistencia simulados. UI usa React/JSDOM, gráfico y transporte simulados; no es prueba Chromium. La fase opt-in sí usa PostgreSQL/PostgREST y MongoDB reales sobre un extracto de esquema versionado, sin acreditar Supabase/RLS remoto.
- Cubre 127 subconjuntos de cores (7 individuales, 21 pares y todas las demás combinaciones), 9 selecciones por cada modo (7 individuales, un par y los siete), cero cores en cada modo, ausencia de contrato y errores. Reutiliza `coresIndependence`, `marketDataIntegration`, `connectionsMarket`, `feedProviderResolver`, `syntheticPipeline`, `defaultStartup`, `marketProvidersLocal` y `catalogsPostgresLocal`.

Los resultados publicados en la PR distinguen cada capa y SHA. El alcance se limita a esta carpeta y los dos scripts de demo; sin cambios a B/C/D, specs, configuración, dependencias ni política de negocio.
