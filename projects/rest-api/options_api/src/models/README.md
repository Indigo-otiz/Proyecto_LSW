# Modelos y puertos contractuales

Los esquemas públicos se toman de `@sixseven/contracts/persistence`. Describen la forma de los datos: **relacionales** (IdentityReference, StrategyDefinition, UserConfiguration) y **documentales** (AnalysisDraft, MarketSnapshot, AnalysisResult). Estos contratos preceden a la persistencia actual: se redactaron para un «Supabase futuro» y un «MongoDB futuro», sin ODM, SQL ni consultas, y suponen no existencia remota. Las tablas y colecciones que la aplicación usa hoy se describen en [persistencia](../../../../../docs/persistencia.md).

UUID, schemaVersion, revision y las referencias id/version expresan forma y correlación. ownerScope y expectedRevision son precondiciones, no un mecanismo de autenticación o concurrencia.

Un borrador editable admite posiciones incompletas con identificadores estables; los históricos son inmutables. Los puertos usan PageRequest/PageResult y BatchRequest/BatchResult, sin HTTP. Los fallos tipados (NOT_FOUND, REVISION_CONFLICT, PERSISTENCE_UNAVAILABLE, WRITE_FAILED…) no se convierten en éxito. Las implementaciones TEST_DOUBLE solo comprueban compatibilidad: no prueban conexión ni persistencia. OperationFlowContract representa pasos y estados; no ejecuta reintentos, transacciones distribuidas, sincronización o reconciliación.
