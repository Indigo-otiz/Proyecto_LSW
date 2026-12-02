# Contratos de intercambio

schemas.json se genera desde los schemas públicos mediante scripts/export-schemas.mjs; JSON Schema de entrada (draft2020-12), sin convertir tipos no representables a any. Las transformaciones de instantes UTC se aplican en runtime, no en el documento JSON.

Validación JSON de forma no acredita todas las invariantes: tiempo contra fechas, unicidad de legs/correlaciones, composición/readiness, dirección/unidades, asociación de input/result, frescura, contadores/orden de outcomes y precondiciones declaradas requieren los schemas/validadores runtime y sus pruebas.

BatchEnvelope permite payload unknown deliberadamente hasta validación individual; no es degradación de una regla no representable. No publica endpoints CRUD, readiness o evaluadores. contract-examples.json solo contiene ejemplos de contrato sin algoritmo ejecutado.
