# Modelos y puertos contractuales

Schemas públicos reutilizados desde @sixseven/contracts/persistence. Relational: IdentityReference, StrategyDefinition y UserConfiguration → Supabase futuro. Documentary: AnalysisDraft, MarketSnapshot y AnalysisResult → MongoDB futuro. No hay ODM, SDK, SQL, consulta, escritura ni migración.

UUID/schemaVersion/revision y referencias id/version expresan forma/correlación, no existencia remota. ownerScope y expectedRevision son precondiciones, no autenticación/concurrencia implementadas. El mapper futuro de Supabase traducirá camelCase a snake_case; MongoDB podrá usar UUID de aplicación como _id.

Draft EDITABLE admite legs incompletas con identificadores estables. Históricos declaran IMMUTABLE, sin puerto de PATCH de negocio. Copias de inputs/configuración son historia versionada, no segundo maestro editable.

Puertos por recurso usan PageRequest/PageResult y BatchRequest/BatchResult comunes, sin HTTP. Fallos tipados NOT_FOUND/REFERENCE_NOT_FOUND/REVISION_CONFLICT/PERSISTENCE_UNAVAILABLE/WRITE_FAILED no se convierten en éxito por fallback. TEST_DOUBLE únicamente verifica compatibilidad, nunca evidencia de conexión o persistencia.

OperationFlowContract representa pasos/correlación y estados posibles; no ejecuta recovery, retry, transacción distribuida, sincronización o reconciliación. Conexiones actuales DISABLED/NOT_CONFIGURED, sin isOpen verdadero. CONNECTED queda reservado a verificación real en una versión posterior.
