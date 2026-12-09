# API REST de SIXSEVEN

Servidor Express del proyecto. Se arranca junto a la interfaz con `npm run dev` desde la raíz, o solo con `npm run build:api` y `npm start`. La configuración se toma del archivo `.env` de esta carpeta ([ejemplo](.env.example), [variables](../../../docs/configuracion.md)).

- Rutas: [API REST](../../../docs/api-rest.md); contrato: [OpenAPI](../../../docs/api/openapi.json); petición de ejemplo: [health.http](requests/health.http).
- Estado del proceso: GET http://127.0.0.1:3000/api/v1/health. Responde `UP` con `scope: PROCESS`; no comprueba bases ni proveedores.
- Cuerpo JSON máximo: 1 MiB (`JSON_PAYLOAD_MAX_BYTES`). Errores uniformes: 400 `MALFORMED_JSON`, 413 `PAYLOAD_TOO_LARGE`, 422 `VALIDATION_FAILED`, 404 `NOT_FOUND` y 500 `INTERNAL_ERROR`, sin detalles privados.
- Capas: Routes → Controllers → Services; la lectura del entorno y la composición ocurren al arrancar ([arquitectura](../../../docs/arquitectura.md)).
- Detalle interno: [configuración](src/config/README.md), [brokers y datos de mercado](src/adapters/brokers/README.md) y [modelos](src/models/README.md).

## Lectura de datos de Alpaca

`createAlpacaMarketDataAdapter` entrega a los servicios datos normalizados de Alpaca, sin exponer URLs ni credenciales. Con el perfil `MARKET_DATA_READ_ONLY` solo permite lecturas; las pruebas usan un transporte simulado, sin internet ni claves reales:

```bash
npm test -- tests/alpaca-market-data tests/market-normalization
```
