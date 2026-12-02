# Options API — fundación

Desde la raíz del repositorio: npm ci --ignore-scripts --cache .cache/npm, npm run build y npm start. Requiere Node24/npm11, ESM. Configuración local opcional en esta carpeta .env, basada en .env.example y excluida del versionado. Para detener el servidor usar SIGINT/SIGTERM; cierre acotado a10s.

El estado del proceso está en GET http://127.0.0.1:3000/api/v1/health; el resto de rutas (84 en el router por defecto) está en [docs/api-rest.md](../../../docs/api-rest.md). La respuesta de estado data={status:UP,scope:PROCESS}, error=null, metadata con requestId/timestamp UTC/contractVersion. X-Request-ID coincide con metadata. No incluye readiness externa.

Body JSON descomprimido default1 MiB: JSON_PAYLOAD_MAX_BYTES ajusta configuración inyectada. Errores uniformes:400 MALFORMED_JSON,413 PAYLOAD_TOO_LARGE,422 VALIDATION_FAILED,404 NOT_FOUND y500 INTERNAL_ERROR; categorías futuras comparten el traductor. No se filtran objetos/mensajes privados.

App configura middlewares/router/404/error handler sin listen o lectura env; Index carga/valida y compone. Routes→Controllers→Services; servicios usan puertos cuando corresponda. Health no consulta bases ni calcula finanzas.

bootstrap devuelve started con LISTENING o FAILED. START se emite únicamente al confirmar listening; un error de arranque se diagnostica como START_FAILED/INTERNAL_ERROR sin stack ni datos nativos. El ejecutable finaliza con código 1 si no puede escuchar.

Contrato API: ../../../docs/api/openapi.json. Petición reproducible: requests/health.http. Puertos y modelos están en src/models, src/repositories, src/database y src/adapters/brokers; el arranque no abre conexiones externas ni ofrece CRUD persistente. Las lecturas Alpaca requieren el opt-in y las llamadas explícitas descritas debajo.

## Market Data de lectura, sin rutas HTTP nuevas

La infraestructura expone createAlpacaMarketDataAdapter desde dist/adapters/brokers/alpaca.js después de build. Servicios consumen su MarketDataPort; no DTOs, URLs/versiones proveedor ni credenciales. La configuración se carga una vez y se inyecta; el default CONTRACT_ONLY permanece sin red. MARKET_DATA_READ_ONLY habilita únicamente las lecturas Alpaca; construir la fábrica tampoco ejecuta HTTP.

```ts
// configuration, registry y observations son dependencias suministradas por composición.
const market = createAlpacaMarketDataAdapter({configuration, registry, observations});
// Un consumidor usa contratos SIXSEVEN, sin seleccionar endpoints del proveedor.
const page = await market.getOptionChain(query, {asOf, maxAgeSeconds:60, premiumSelection:'MID'});
if (page.status === 'SUCCESS') {
  // scope PAGE: consultar tanto diagnostics.rejections como data.nextCursor.
  const accepted = page.diagnostics?.accepted;
}
```

El ejemplo describe consumo futuro, no una llamada que el arranque efectúe automáticamente. Inputs de composición incluyen descriptor contractual completo, captura/UUID y fecha de mercado cuando se filtra expiración. Las listas expirations/strikes y LAST quedan no soportadas. El máximo100 es política interna, una página/call; token proveedor literal en cursor acotado/ligado/sin secretos. Los cuatro feeds permitidos son iex/sip para stocks e indicative/opra para options. Sin fallback/retries ni inferencia OPRA ante403; 401/403 permanecen diferenciados.

Configuración segura y límites: src/config/README.md; fachada y metadata: src/adapters/brokers/README.md. Suite: npm test -- tests/alpaca-market-data tests/market-normalization, después de build; transporte simulado, sin Internet/claves reales. Sin WebSocket/históricos/Trading API/BD/frontend/motores. Un futuro smoke manual es opt-in, omitido sin configuración/registro, fuera de CI y sin logs privados; no hay runner ni llamadas live.

Correcciones de seguridad: construcción/getters/proxies/callbacks están bajo una frontera que descarta excepciones originales y emite ConfigurationError seguro. Toda salida atraviesa un snapshot y guard por procedencia: constantes de protocolo en posiciones internas conservadas, campos libres/metadata/captura/token/errores no confiables protegidos, sin fallback undefined. El cursor privado usa MAC/digest de scope y HKDF con framing inequívoco/lossless de las credenciales, sin consulta en claro ni configuración nueva. Cambiar token/scope/tag/capability o credenciales invalida el cursor antes de HTTP. Cursor vacío/malformado/superior a2048 es INVALID_PAGINATION; pageSize inválido conserva INVALID_REQUEST. Se admite Unicode bien formado en tokens y se rechazan surrogates aislados sin sustituirlos. El provider token se reenvía literalmente.

Para evidencia de esta integración, `node scripts/build-alpaca-evidence.mjs` desde raíz ejecuta el build existente y registra fingerprint de fuentes/JS/declaraciones/maps en .cache. `check-alpaca-traceability.mjs --prepare` exige ese registro vigente; validación comprueba que no cambiaron fuentes, compilados ni procedencia desde las pruebas. Después ejecutar suites offline y seleccionar explícitamente su reporte/revisión. Esto mejora la evidencia de compilación y no añade dependencias funcionales. Recompilar/preparar de nuevo si cambian fuentes o documentación cubierta por el fingerprint.
