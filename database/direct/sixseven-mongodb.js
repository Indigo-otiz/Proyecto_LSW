// ============================================================================
// SIXSEVEN 1.0.0 - preparacion directa de MongoDB (Atlas u otro MongoDB compatible), para mongosh
// Archivo GENERADO desde database/ (colecciones, indices, semillas y manifiesto del instalador). No se edita a mano:
// se regenera con `node scripts/direct-scripts/generate.mjs --write` y se comprueba con `--check`.
//
// SOLO para una base NUEVA y VACIA. Si la base ya contiene colecciones, una instalacion previa u objetos ajenos,
// el script se detiene con un error ANTES de escribir. No borra, no sobrescribe y no repara.
// No contiene credenciales ni datos operativos. No crea usuarios ni roles.
//
// ANTES DE EJECUTAR
//   0. Compruebe la suma SHA-256 del archivo ORIGINAL descargado (SHA256SUMS.txt) y luego trabaje sobre una COPIA: edite solo la copia.
//   1. Elija el nombre de su base nueva (ejemplo: mi_base_sixseven) y escribalo en DATABASE_NAME (en la copia).
//   2. Escriba en CONFIRMACION exactamente:  CONFIRMO_INSTALAR_SIXSEVEN_1.0.0_EN_<nombre de la base>
//   3. Conectese al cluster con una cuenta con permisos de dbAdmin y readWrite SOLO sobre esa base y ejecute:
//        mongosh "<cadena de conexion de su cluster>" --file sixseven-mongodb.js
//      (la cadena la define usted; no la escriba en este archivo ni la comparta).
//
// El registro es compatible con el instalador (coleccion sixseven_schema_migrations): la fase COMPLETE se escribe solo despues de
// comprobar estructura y semillas. Si el script se interrumpe, queda una instalacion PARCIAL que el instalador reconoce
// (npm run db:resume); nunca se declara COMPLETE antes de tiempo. Si el proceso muere sin poder liberar el bloqueo, el instalador lo rechaza
// (LOCK_ACTIVE) mientras haya actividad en los ultimos 60 s; el script la renueva en cada paso. Despues puede liberarse con resume --release-stale-lock.
// Huellas: manifiesto 0faa567ec3daddf82ecb90d345e60397a9d0a68454b8f321aee397b47c09452f
//          esquema    86595a11974833aeb92c7cf90e776fd722011027dfc0a906621757b865340375
//          semillas   7653d861421aa96f09302b04f7982e0dd9b008ee901bc439e3290d48074c1566
// ============================================================================

const DATABASE_NAME = 'CAMBIE_POR_EL_NOMBRE_DE_SU_BASE';
const CONFIRMACION = 'CAMBIE_ESTE_TEXTO';

(function sixsevenInstall() {
  const P = {
   "version": "1.0.0",
   "hashes": {
    "manifestSha256": "0faa567ec3daddf82ecb90d345e60397a9d0a68454b8f321aee397b47c09452f",
    "schemaSha256": "86595a11974833aeb92c7cf90e776fd722011027dfc0a906621757b865340375",
    "seedsSha256": "7653d861421aa96f09302b04f7982e0dd9b008ee901bc439e3290d48074c1566"
   },
   "registry": {
    "collection": "sixseven_schema_migrations",
    "lockId": "installation-lock",
    "validator": {
     "$or": [
      {
       "$jsonSchema": {
        "bsonType": "object",
        "required": [
         "_id",
         "runId",
         "startedAt"
        ],
        "properties": {
         "_id": {
          "enum": [
           "installation-lock"
          ]
         },
         "runId": {
          "bsonType": "string"
         },
         "startedAt": {
          "bsonType": "date"
         },
         "heartbeatAt": {
          "bsonType": "date"
         }
        }
       }
      },
      {
       "$jsonSchema": {
        "bsonType": "object",
        "required": [
         "_id",
         "manifestSha256",
         "schemaSha256",
         "seedsSha256",
         "phase",
         "completedSteps",
         "updatedAt"
        ],
        "properties": {
         "_id": {
          "bsonType": "string"
         },
         "manifestSha256": {
          "bsonType": "string",
          "pattern": "^[0-9a-f]{64}$"
         },
         "schemaSha256": {
          "bsonType": "string",
          "pattern": "^[0-9a-f]{64}$"
         },
         "seedsSha256": {
          "bsonType": "string",
          "pattern": "^[0-9a-f]{64}$"
         },
         "phase": {
          "enum": [
           "IN_PROGRESS",
           "COMPLETE"
          ]
         },
         "completedSteps": {
          "bsonType": "array",
          "items": {
           "bsonType": "string"
          }
         },
         "updatedAt": {
          "bsonType": "date"
         }
        }
       }
      }
     ]
    }
   },
   "collections": [
    {
     "name": "users",
     "indexes": [
      {
       "name": "idx_users_email",
       "key": {
        "email": 1
       },
       "unique": true
      },
      {
       "name": "idx_users_global_user_id",
       "key": {
        "globalUserId": 1
       },
       "unique": true,
       "partialFilterExpression": {
        "globalUserId": {
         "$exists": true,
         "$type": "string"
        }
       }
      }
     ]
    },
    {
     "name": "syncOperations",
     "indexes": [
      {
       "name": "idx_sync_operations_id",
       "key": {
        "operationId": 1
       },
       "unique": true
      },
      {
       "name": "idx_sync_operations_idempotency",
       "key": {
        "idempotencyKey": 1
       }
      }
     ]
    },
    {
     "name": "brokerCredentials",
     "indexes": [
      {
       "name": "idx_broker_credentials_account",
       "key": {
        "accountId": 1
       },
       "unique": true
      }
     ]
    },
    {
     "name": "brokerVerifications",
     "indexes": [
      {
       "name": "idx_broker_verifications_account",
       "key": {
        "accountId": 1
       },
       "unique": true
      }
     ]
    },
    {
     "name": "orderIntents",
     "indexes": [
      {
       "name": "idx_order_intents_client_order",
       "key": {
        "clientOrderId": 1
       },
       "unique": true
      },
      {
       "name": "idx_order_intents_account_status",
       "key": {
        "accountId": 1,
        "status": 1
       }
      },
      {
       "name": "idx_order_intents_owner",
       "key": {
        "ownerRef": 1,
        "createdAt": -1
       }
      }
     ]
    },
    {
     "name": "marketDataProviders",
     "indexes": [
      {
       "name": "idx_market_providers_code",
       "key": {
        "code": 1
       },
       "unique": true
      }
     ]
    },
    {
     "name": "marketDataDefaults",
     "indexes": [
      {
       "name": "idx_market_defaults_capability",
       "key": {
        "capability": 1
       },
       "unique": true
      }
     ]
    },
    {
     "name": "catalogs",
     "indexes": [
      {
       "name": "idx_catalogs_key",
       "key": {
        "key": 1
       },
       "unique": true
      },
      {
       "name": "idx_catalogs_id",
       "key": {
        "id": 1
       },
       "unique": true
      }
     ]
    }
   ],
   "seeds": {
    "providers": [
     {
      "code": "WEBULL",
      "displayName": "Webull OpenAPI (Paper / Quotes & Greeks)",
      "enabled": true,
      "adapterKey": "webull-adapter",
      "capabilities": [
       "QUOTE",
       "OPTION_CHAIN",
       "GREEKS",
       "IV"
      ]
     },
     {
      "code": "ALPACA",
      "displayName": "Alpaca Market Data",
      "enabled": true,
      "adapterKey": "alpaca-adapter",
      "capabilities": [
       "QUOTE",
       "OPTION_CHAIN",
       "BARS",
       "NEWS",
       "OPTION_VOLUME_HISTORY",
       "CONTRACT"
      ]
     },
     {
      "code": "YAHOO_FINANCE",
      "displayName": "Yahoo Finance",
      "enabled": true,
      "adapterKey": "yahoo-adapter",
      "capabilities": [
       "QUOTE",
       "OPTION_CHAIN"
      ]
     },
     {
      "code": "FINNHUB",
      "displayName": "Finnhub",
      "enabled": true,
      "adapterKey": "finnhub-adapter",
      "capabilities": [
       "FUNDAMENTALS",
       "CORPORATE_ACTIONS",
       "QUOTE",
       "NEWS"
      ]
     },
     {
      "code": "TRADIER",
      "displayName": "Tradier",
      "enabled": true,
      "adapterKey": "tradier-adapter",
      "capabilities": [
       "OPTION_VOLUME_HISTORY"
      ]
     },
     {
      "code": "SEC_EDGAR",
      "displayName": "SEC EDGAR (Métricas Fundamentales)",
      "enabled": true,
      "adapterKey": "sec-edgar-adapter",
      "capabilities": [
       "FUNDAMENTALS"
      ],
      "connectionConfig": {
       "authType": "PUBLIC_NO_AUTH"
      }
     },
     {
      "code": "FRED",
      "displayName": "FRED (Federal Reserve Economic Data)",
      "enabled": true,
      "adapterKey": "fred-adapter",
      "capabilities": [
       "MACRO_SERIES"
      ],
      "connectionConfig": {
       "authType": "API_KEY"
      }
     },
     {
      "code": "ALPHA_VANTAGE",
      "displayName": "Alpha Vantage (Quotes, Bars & Fundamentals)",
      "enabled": true,
      "adapterKey": "alpha-vantage-adapter",
      "capabilities": [
       "QUOTE",
       "BARS",
       "FUNDAMENTALS"
      ],
      "connectionConfig": {
       "authType": "API_KEY"
      }
     },
     {
      "code": "FMP",
      "displayName": "Financial Modeling Prep (Fundamentals & Earnings)",
      "enabled": true,
      "adapterKey": "fmp-adapter",
      "capabilities": [
       "FUNDAMENTALS",
       "CORPORATE_ACTIONS",
       "QUOTE"
      ],
      "connectionConfig": {
       "authType": "API_KEY"
      }
     }
    ],
    "defaults": [
     {
      "capability": "BARS",
      "provider": "ALPACA"
     },
     {
      "capability": "CONTRACT",
      "provider": "ALPACA"
     },
     {
      "capability": "CORPORATE_ACTIONS",
      "provider": "FINNHUB"
     },
     {
      "capability": "FUNDAMENTALS",
      "provider": "FINNHUB"
     },
     {
      "capability": "GREEKS",
      "provider": "WEBULL"
     },
     {
      "capability": "MACRO_SERIES",
      "provider": "FRED"
     },
     {
      "capability": "NEWS",
      "provider": "ALPACA"
     },
     {
      "capability": "OPTION_CHAIN",
      "provider": "ALPACA"
     },
     {
      "capability": "OPTION_VOLUME_HISTORY",
      "provider": "ALPACA"
     },
     {
      "capability": "QUOTE",
      "provider": "ALPACA"
     }
    ]
   },
   "catalogs": [
    {
     "id": "76d7d29a-650d-5bce-a535-b6fbb0143c95",
     "key": "DATOS_DE_MERCADO",
     "label": "Datos de mercado",
     "description": "Datos de mercado",
     "collection": "catalogs",
     "section": "MARKET",
     "sequence": 1,
     "imageUrl": null,
     "route": null,
     "active": true,
     "createdAt": "2026-11-18T00:00:00.000Z",
     "updatedAt": "2026-11-18T00:00:00.000Z",
     "values": [
      {
       "id": "d85b1432-4e4f-5835-a3c3-15950de382b4",
       "parentId": null,
       "code": "QUOTE",
       "value": "QUOTE",
       "alias": null,
       "sequence": 1,
       "imageUrl": null,
       "description": "QUOTE",
       "active": true
      },
      {
       "id": "fac55b62-4cbb-53d2-a6ed-cba4e59ad701",
       "parentId": "d85b1432-4e4f-5835-a3c3-15950de382b4",
       "code": "QUOTE:ALPACA",
       "value": "ALPACA",
       "alias": null,
       "sequence": 2,
       "imageUrl": null,
       "description": "QUOTE:ALPACA",
       "active": true
      },
      {
       "id": "58dd5909-084f-5c6c-a794-bf889854da3d",
       "parentId": "d85b1432-4e4f-5835-a3c3-15950de382b4",
       "code": "QUOTE:WEBULL",
       "value": "WEBULL",
       "alias": null,
       "sequence": 3,
       "imageUrl": null,
       "description": "QUOTE:WEBULL",
       "active": true
      },
      {
       "id": "ea1ee83b-cb3b-56dc-aa9a-0b77e43b10c6",
       "parentId": "d85b1432-4e4f-5835-a3c3-15950de382b4",
       "code": "QUOTE:YAHOO_FINANCE",
       "value": "YAHOO_FINANCE",
       "alias": null,
       "sequence": 4,
       "imageUrl": null,
       "description": "QUOTE:YAHOO_FINANCE",
       "active": true
      },
      {
       "id": "67faec9a-677d-5a09-aebf-5fa313df5bd7",
       "parentId": "d85b1432-4e4f-5835-a3c3-15950de382b4",
       "code": "QUOTE:FINNHUB",
       "value": "FINNHUB",
       "alias": null,
       "sequence": 5,
       "imageUrl": null,
       "description": "QUOTE:FINNHUB",
       "active": true
      },
      {
       "id": "93911eaa-cef1-5bf1-aa4b-2fcbb01ff3f6",
       "parentId": null,
       "code": "BARS",
       "value": "BARS",
       "alias": null,
       "sequence": 6,
       "imageUrl": null,
       "description": "BARS",
       "active": true
      },
      {
       "id": "88eb7375-a8ad-53ad-ab74-69abfc2ff9f6",
       "parentId": "93911eaa-cef1-5bf1-aa4b-2fcbb01ff3f6",
       "code": "BARS:ALPACA",
       "value": "ALPACA",
       "alias": null,
       "sequence": 7,
       "imageUrl": null,
       "description": "BARS:ALPACA",
       "active": true
      },
      {
       "id": "70e89922-1b33-58b3-a8b8-48acebca3013",
       "parentId": null,
       "code": "OPTION_CHAIN",
       "value": "OPTION_CHAIN",
       "alias": null,
       "sequence": 8,
       "imageUrl": null,
       "description": "OPTION_CHAIN",
       "active": true
      },
      {
       "id": "06d27ec4-0e10-5029-a7f4-ea4ccc4f2195",
       "parentId": "70e89922-1b33-58b3-a8b8-48acebca3013",
       "code": "OPTION_CHAIN:ALPACA",
       "value": "ALPACA",
       "alias": null,
       "sequence": 9,
       "imageUrl": null,
       "description": "OPTION_CHAIN:ALPACA",
       "active": true
      },
      {
       "id": "d020d4fd-33e9-5cb4-a1e3-e6b4032d4f85",
       "parentId": "70e89922-1b33-58b3-a8b8-48acebca3013",
       "code": "OPTION_CHAIN:WEBULL",
       "value": "WEBULL",
       "alias": null,
       "sequence": 10,
       "imageUrl": null,
       "description": "OPTION_CHAIN:WEBULL",
       "active": true
      },
      {
       "id": "d5dc4695-1b12-5d95-a706-c83a49aade37",
       "parentId": "70e89922-1b33-58b3-a8b8-48acebca3013",
       "code": "OPTION_CHAIN:YAHOO_FINANCE",
       "value": "YAHOO_FINANCE",
       "alias": null,
       "sequence": 11,
       "imageUrl": null,
       "description": "OPTION_CHAIN:YAHOO_FINANCE",
       "active": true
      },
      {
       "id": "ac3fabfc-c371-5e0d-af29-06452e02d992",
       "parentId": null,
       "code": "FUNDAMENTALS",
       "value": "FUNDAMENTALS",
       "alias": null,
       "sequence": 12,
       "imageUrl": null,
       "description": "FUNDAMENTALS",
       "active": true
      },
      {
       "id": "d6419aa5-afb5-5595-aa4e-9e1ba9f3ef25",
       "parentId": "ac3fabfc-c371-5e0d-af29-06452e02d992",
       "code": "FUNDAMENTALS:FINNHUB",
       "value": "FINNHUB",
       "alias": null,
       "sequence": 13,
       "imageUrl": null,
       "description": "FUNDAMENTALS:FINNHUB",
       "active": true
      },
      {
       "id": "7c31bdc7-d64c-5370-a17d-2d4822292214",
       "parentId": "ac3fabfc-c371-5e0d-af29-06452e02d992",
       "code": "FUNDAMENTALS:SEC_EDGAR",
       "value": "SEC_EDGAR",
       "alias": null,
       "sequence": 14,
       "imageUrl": null,
       "description": "FUNDAMENTALS:SEC_EDGAR",
       "active": true
      },
      {
       "id": "b0429408-8b44-5d04-a27b-78a729ec5fdd",
       "parentId": null,
       "code": "NEWS",
       "value": "NEWS",
       "alias": null,
       "sequence": 15,
       "imageUrl": null,
       "description": "NEWS",
       "active": true
      },
      {
       "id": "e4cdd06c-9798-5b3e-af07-9ba2b827016f",
       "parentId": "b0429408-8b44-5d04-a27b-78a729ec5fdd",
       "code": "NEWS:ALPACA",
       "value": "ALPACA",
       "alias": null,
       "sequence": 16,
       "imageUrl": null,
       "description": "NEWS:ALPACA",
       "active": true
      },
      {
       "id": "bd548790-7c3f-54b8-a1c1-7673a22adeb2",
       "parentId": "b0429408-8b44-5d04-a27b-78a729ec5fdd",
       "code": "NEWS:FINNHUB",
       "value": "FINNHUB",
       "alias": null,
       "sequence": 17,
       "imageUrl": null,
       "description": "NEWS:FINNHUB",
       "active": true
      },
      {
       "id": "1191547f-bbc6-5775-a6ce-d69f0a90c4ad",
       "parentId": null,
       "code": "CORPORATE_ACTIONS",
       "value": "Eventos Corporativos (Dividendos / Earnings)",
       "alias": "EARNINGS",
       "sequence": 18,
       "imageUrl": null,
       "description": "CORPORATE_ACTIONS",
       "active": true
      },
      {
       "id": "4c87a238-f663-594d-a4b6-9b704939f03c",
       "parentId": "1191547f-bbc6-5775-a6ce-d69f0a90c4ad",
       "code": "CORPORATE_ACTIONS:FINNHUB",
       "value": "FINNHUB",
       "alias": null,
       "sequence": 19,
       "imageUrl": null,
       "description": "CORPORATE_ACTIONS:FINNHUB",
       "active": true
      },
      {
       "id": "cdadf270-3a0e-54b9-a2df-e47ee17bc17e",
       "parentId": null,
       "code": "OPTION_VOLUME_HISTORY",
       "value": "OPTION_VOLUME_HISTORY",
       "alias": null,
       "sequence": 20,
       "imageUrl": null,
       "description": "OPTION_VOLUME_HISTORY",
       "active": true
      },
      {
       "id": "03833f8c-aefb-5909-ad83-c70cfbd65a06",
       "parentId": "cdadf270-3a0e-54b9-a2df-e47ee17bc17e",
       "code": "OPTION_VOLUME_HISTORY:ALPACA",
       "value": "ALPACA",
       "alias": null,
       "sequence": 21,
       "imageUrl": null,
       "description": "OPTION_VOLUME_HISTORY:ALPACA",
       "active": true
      },
      {
       "id": "f2f9f018-f4c2-5d2b-a5f2-53e9de8b6374",
       "parentId": "cdadf270-3a0e-54b9-a2df-e47ee17bc17e",
       "code": "OPTION_VOLUME_HISTORY:TRADIER",
       "value": "TRADIER",
       "alias": null,
       "sequence": 22,
       "imageUrl": null,
       "description": "OPTION_VOLUME_HISTORY:TRADIER",
       "active": true
      },
      {
       "id": "2cf40e32-82fd-5760-a423-3a33a9ae48b3",
       "parentId": null,
       "code": "MACRO_SERIES",
       "value": "MACRO_SERIES",
       "alias": null,
       "sequence": 23,
       "imageUrl": null,
       "description": "MACRO_SERIES",
       "active": true
      },
      {
       "id": "4d91c4d7-cbb1-57df-ad3a-92cc8f119e22",
       "parentId": "2cf40e32-82fd-5760-a423-3a33a9ae48b3",
       "code": "MACRO_SERIES:FRED",
       "value": "FRED",
       "alias": null,
       "sequence": 24,
       "imageUrl": null,
       "description": "MACRO_SERIES:FRED",
       "active": true
      },
      {
       "id": "ec49f071-7f27-5165-a97d-2a3791366761",
       "parentId": null,
       "code": "IV",
       "value": "IV",
       "alias": null,
       "sequence": 25,
       "imageUrl": null,
       "description": "IV",
       "active": true
      },
      {
       "id": "73cc2b08-6b2d-56f0-a3e2-3b5a19a43af5",
       "parentId": null,
       "code": "GREEKS",
       "value": "GREEKS",
       "alias": null,
       "sequence": 26,
       "imageUrl": null,
       "description": "GREEKS",
       "active": true
      }
     ]
    },
    {
     "id": "c00dc6fc-b59d-5349-afcc-d83a7d5bf2c1",
     "key": "INSTRUMENTOS",
     "label": "Instrumentos",
     "description": "Instrumentos",
     "collection": "catalogs",
     "section": "TRADING",
     "sequence": 2,
     "imageUrl": null,
     "route": null,
     "active": true,
     "createdAt": "2026-11-18T00:00:00.000Z",
     "updatedAt": "2026-11-18T00:00:00.000Z",
     "values": [
      {
       "id": "5eff02b1-8f43-5496-acfc-f6d4e6c6079b",
       "parentId": null,
       "code": "STOCK",
       "value": "STOCK",
       "alias": null,
       "sequence": 1,
       "imageUrl": null,
       "description": "STOCK",
       "active": true
      },
      {
       "id": "f14f52ca-5c61-5257-ad5d-497622803844",
       "parentId": null,
       "code": "OPTION",
       "value": "OPTION",
       "alias": null,
       "sequence": 2,
       "imageUrl": null,
       "description": "OPTION",
       "active": true
      },
      {
       "id": "29f7310c-a0eb-5a77-aba8-1b225eb06fda",
       "parentId": "f14f52ca-5c61-5257-ad5d-497622803844",
       "code": "CASH_SECURED_PUT",
       "value": "CASH_SECURED_PUT",
       "alias": null,
       "sequence": 3,
       "imageUrl": null,
       "description": "CASH_SECURED_PUT",
       "active": true
      },
      {
       "id": "5b811942-2bf5-59b5-a0e6-2f2d6000f344",
       "parentId": "f14f52ca-5c61-5257-ad5d-497622803844",
       "code": "COVERED_CALL",
       "value": "COVERED_CALL",
       "alias": null,
       "sequence": 4,
       "imageUrl": null,
       "description": "COVERED_CALL",
       "active": true
      }
     ]
    },
    {
     "id": "3aa5bde2-48f8-572e-a35a-09f70d96eed6",
     "key": "ACCIONES_DE_ORDEN",
     "label": "Acciones de orden",
     "description": "Acciones de orden",
     "collection": "catalogs",
     "section": "TRADING",
     "sequence": 3,
     "imageUrl": null,
     "route": null,
     "active": true,
     "createdAt": "2026-11-18T00:00:00.000Z",
     "updatedAt": "2026-11-18T00:00:00.000Z",
     "values": [
      {
       "id": "f3bfb015-8e30-52c7-add2-4bdd9bd62f75",
       "parentId": null,
       "code": "STOCK",
       "value": "STOCK",
       "alias": null,
       "sequence": 1,
       "imageUrl": null,
       "description": "STOCK",
       "active": true
      },
      {
       "id": "4df74248-ca51-50b6-aa4d-e09741ff7744",
       "parentId": null,
       "code": "OPTION",
       "value": "OPTION",
       "alias": null,
       "sequence": 2,
       "imageUrl": null,
       "description": "OPTION",
       "active": true
      },
      {
       "id": "cf61c1ec-482f-5661-a0c1-02b42a0539f4",
       "parentId": "f3bfb015-8e30-52c7-add2-4bdd9bd62f75",
       "code": "BUY",
       "value": "BUY",
       "alias": null,
       "sequence": 3,
       "imageUrl": null,
       "description": "BUY",
       "active": true
      },
      {
       "id": "b717cb9e-2cde-546b-a40c-1879ffa9be94",
       "parentId": "f3bfb015-8e30-52c7-add2-4bdd9bd62f75",
       "code": "SELL",
       "value": "SELL",
       "alias": null,
       "sequence": 4,
       "imageUrl": null,
       "description": "SELL",
       "active": true
      },
      {
       "id": "e3a0f2de-115b-5021-a00d-30037adec40a",
       "parentId": "4df74248-ca51-50b6-aa4d-e09741ff7744",
       "code": "SELL_TO_OPEN",
       "value": "SELL_TO_OPEN",
       "alias": null,
       "sequence": 5,
       "imageUrl": null,
       "description": "SELL_TO_OPEN",
       "active": true
      },
      {
       "id": "962243c7-e6eb-58ed-a0f0-be8d7786bbdb",
       "parentId": "4df74248-ca51-50b6-aa4d-e09741ff7744",
       "code": "BUY_TO_CLOSE",
       "value": "BUY_TO_CLOSE",
       "alias": null,
       "sequence": 6,
       "imageUrl": null,
       "description": "BUY_TO_CLOSE",
       "active": true
      }
     ]
    },
    {
     "id": "b2cdd60a-8935-5880-aedf-7dcd9c298dde",
     "key": "ESTADOS_DE_ORDEN",
     "label": "Estados de orden",
     "description": "Estados de orden",
     "collection": "catalogs",
     "section": "TRADING",
     "sequence": 4,
     "imageUrl": null,
     "route": null,
     "active": true,
     "createdAt": "2026-11-18T00:00:00.000Z",
     "updatedAt": "2026-11-18T00:00:00.000Z",
     "values": [
      {
       "id": "64099867-7328-515b-aa84-ef1ecbb54363",
       "parentId": null,
       "code": "NO_TERMINALES",
       "value": "NO_TERMINALES",
       "alias": null,
       "sequence": 1,
       "imageUrl": null,
       "description": "NO_TERMINALES",
       "active": true
      },
      {
       "id": "c14960b9-0285-51db-af15-164019f7c31c",
       "parentId": null,
       "code": "TERMINALES",
       "value": "TERMINALES",
       "alias": null,
       "sequence": 2,
       "imageUrl": null,
       "description": "TERMINALES",
       "active": true
      },
      {
       "id": "ca4f3c68-0a19-5504-a288-d6d4e11168b3",
       "parentId": "64099867-7328-515b-aa84-ef1ecbb54363",
       "code": "CREATED",
       "value": "CREATED",
       "alias": null,
       "sequence": 3,
       "imageUrl": null,
       "description": "CREATED",
       "active": true
      },
      {
       "id": "af6bb096-3fa6-5386-aeb3-314e66091d77",
       "parentId": "64099867-7328-515b-aa84-ef1ecbb54363",
       "code": "SUBMITTED",
       "value": "SUBMITTED",
       "alias": null,
       "sequence": 4,
       "imageUrl": null,
       "description": "SUBMITTED",
       "active": true
      },
      {
       "id": "50f55ccf-4bd2-590e-a004-120be606bb31",
       "parentId": "64099867-7328-515b-aa84-ef1ecbb54363",
       "code": "ACCEPTED",
       "value": "ACCEPTED",
       "alias": null,
       "sequence": 5,
       "imageUrl": null,
       "description": "ACCEPTED",
       "active": true
      },
      {
       "id": "d6e602f6-b746-5aeb-a227-444e01af19fe",
       "parentId": "64099867-7328-515b-aa84-ef1ecbb54363",
       "code": "UNKNOWN",
       "value": "UNKNOWN",
       "alias": null,
       "sequence": 6,
       "imageUrl": null,
       "description": "UNKNOWN",
       "active": true
      },
      {
       "id": "5683ec5e-d5ed-57ba-a32d-1732486ddaae",
       "parentId": "c14960b9-0285-51db-af15-164019f7c31c",
       "code": "FILLED",
       "value": "FILLED",
       "alias": null,
       "sequence": 7,
       "imageUrl": null,
       "description": "FILLED",
       "active": true
      },
      {
       "id": "71fc8df9-fa33-5fbd-a232-500ebce5d0d3",
       "parentId": "c14960b9-0285-51db-af15-164019f7c31c",
       "code": "REJECTED",
       "value": "REJECTED",
       "alias": null,
       "sequence": 8,
       "imageUrl": null,
       "description": "REJECTED",
       "active": true
      },
      {
       "id": "8387819f-865d-5760-a435-28cbbf88b528",
       "parentId": "c14960b9-0285-51db-af15-164019f7c31c",
       "code": "CANCELLED",
       "value": "CANCELLED",
       "alias": null,
       "sequence": 9,
       "imageUrl": null,
       "description": "CANCELLED",
       "active": true
      }
     ]
    },
    {
     "id": "c85f1a1d-41cb-5854-a8b4-090c3c6c6c87",
     "key": "BROKERS",
     "label": "Brokers",
     "description": "Brokers",
     "collection": "catalogs",
     "section": "TRADING",
     "sequence": 5,
     "imageUrl": null,
     "route": null,
     "active": true,
     "createdAt": "2026-11-18T00:00:00.000Z",
     "updatedAt": "2026-11-18T00:00:00.000Z",
     "values": [
      {
       "id": "08eae1c5-b29c-5ccf-a230-db00f3c5aef1",
       "parentId": null,
       "code": "ALPACA",
       "value": "ALPACA",
       "alias": null,
       "sequence": 1,
       "imageUrl": null,
       "description": "ALPACA",
       "active": true
      },
      {
       "id": "23ff4930-111a-58cb-a980-c14a67e98aab",
       "parentId": null,
       "code": "WEBULL",
       "value": "WEBULL",
       "alias": null,
       "sequence": 2,
       "imageUrl": null,
       "description": "WEBULL",
       "active": true
      },
      {
       "id": "dca5b882-122b-58b6-a4da-3cc57b210967",
       "parentId": null,
       "code": "IBKR",
       "value": "IBKR",
       "alias": null,
       "sequence": 3,
       "imageUrl": null,
       "description": "IBKR",
       "active": true
      },
      {
       "id": "8d7ebc8a-b2e3-5df7-af5a-e72dfea93cd1",
       "parentId": "dca5b882-122b-58b6-a4da-3cc57b210967",
       "code": "GATEWAY",
       "value": "GATEWAY",
       "alias": null,
       "sequence": 4,
       "imageUrl": null,
       "description": "GATEWAY",
       "active": true
      },
      {
       "id": "098b955b-5ff9-5551-a0c3-796a0b753473",
       "parentId": "dca5b882-122b-58b6-a4da-3cc57b210967",
       "code": "TWS",
       "value": "TWS",
       "alias": null,
       "sequence": 5,
       "imageUrl": null,
       "description": "TWS",
       "active": true
      }
     ]
    },
    {
     "id": "1e1c09a4-8b23-5e73-a29a-51d9b8183047",
     "key": "MODOS",
     "label": "Modos",
     "description": "Modos",
     "collection": "catalogs",
     "section": "ANALYSIS",
     "sequence": 6,
     "imageUrl": null,
     "route": null,
     "active": true,
     "createdAt": "2026-11-18T00:00:00.000Z",
     "updatedAt": "2026-11-18T00:00:00.000Z",
     "values": [
      {
       "id": "5d26ad83-af36-5d29-a6c8-2b862db04e18",
       "parentId": null,
       "code": "mode1",
       "value": "Modo 1 · Screener",
       "alias": null,
       "sequence": 1,
       "imageUrl": null,
       "description": "mode1",
       "active": true
      },
      {
       "id": "618586ec-23f5-54c2-ab13-b6d4ce2317e4",
       "parentId": null,
       "code": "mode2",
       "value": "Modo 2 · Detalle de activo",
       "alias": null,
       "sequence": 2,
       "imageUrl": null,
       "description": "mode2",
       "active": true
      },
      {
       "id": "471c5a92-4d83-50d9-ab16-e372972768c2",
       "parentId": null,
       "code": "mode3",
       "value": "Modo 3 · Recomendador de estrategia",
       "alias": null,
       "sequence": 3,
       "imageUrl": null,
       "description": "mode3",
       "active": true
      }
     ]
    },
    {
     "id": "d0e9ab22-a767-59d2-ad6b-88ec0bf0edc3",
     "key": "CORES",
     "label": "Cores",
     "description": "Cores",
     "collection": "catalogs",
     "section": "ANALYSIS",
     "sequence": 7,
     "imageUrl": null,
     "route": null,
     "active": true,
     "createdAt": "2026-11-18T00:00:00.000Z",
     "updatedAt": "2026-11-18T00:00:00.000Z",
     "values": [
      {
       "id": "f31c7f63-7d0e-539f-af3e-835d3e6593fd",
       "parentId": null,
       "code": "ESTRATEGIA_PROPIA",
       "value": "ESTRATEGIA_PROPIA",
       "alias": null,
       "sequence": 1,
       "imageUrl": null,
       "description": "ESTRATEGIA_PROPIA",
       "active": true
      },
      {
       "id": "4ec6becd-fe47-5c55-a354-2def60fe6ac8",
       "parentId": null,
       "code": "TECNICO",
       "value": "TECNICO",
       "alias": null,
       "sequence": 2,
       "imageUrl": null,
       "description": "TECNICO",
       "active": true
      },
      {
       "id": "9c3134ab-8bd6-598c-a56d-c0047bb83a07",
       "parentId": null,
       "code": "INDICADORES",
       "value": "INDICADORES",
       "alias": null,
       "sequence": 3,
       "imageUrl": null,
       "description": "INDICADORES",
       "active": true
      },
      {
       "id": "d98ae902-7eae-56f0-abf9-9bf9456023eb",
       "parentId": null,
       "code": "FUNDAMENTAL",
       "value": "FUNDAMENTAL",
       "alias": null,
       "sequence": 4,
       "imageUrl": null,
       "description": "FUNDAMENTAL",
       "active": true
      },
      {
       "id": "533ce5c0-5cda-565f-af64-61a116665d4a",
       "parentId": null,
       "code": "INSTITUCIONAL",
       "value": "INSTITUCIONAL",
       "alias": null,
       "sequence": 5,
       "imageUrl": null,
       "description": "INSTITUCIONAL",
       "active": true
      },
      {
       "id": "304954aa-928d-5fee-a501-b1d89cc5a1be",
       "parentId": null,
       "code": "NOTICIAS",
       "value": "NOTICIAS",
       "alias": null,
       "sequence": 6,
       "imageUrl": null,
       "description": "NOTICIAS",
       "active": true
      },
      {
       "id": "12f4a39b-a494-516a-a8d8-40b6345c6876",
       "parentId": null,
       "code": "MONTE_CARLO",
       "value": "MONTE_CARLO",
       "alias": null,
       "sequence": 7,
       "imageUrl": null,
       "description": "MONTE_CARLO",
       "active": true
      }
     ]
    }
   ]
  };

  // ---- Destino y confirmacion explicita (antes de cualquier lectura o escritura) ----
  if (typeof DATABASE_NAME !== 'string' || DATABASE_NAME.startsWith('CAMBIE_POR_') || !/^[A-Za-z0-9_-]{1,38}$/.test(DATABASE_NAME)) {
    throw new Error('Defina DATABASE_NAME con el nombre explicito de la base nueva (letras, numeros, guion y guion bajo). No se modifico nada.');
  }
  if (['admin', 'local', 'config'].includes(DATABASE_NAME)) throw new Error('DATABASE_NAME no puede ser una base interna del servidor. No se modifico nada.');
  const esperado = 'CONFIRMO_INSTALAR_SIXSEVEN_' + P.version + '_EN_' + DATABASE_NAME;
  if (CONFIRMACION !== esperado) throw new Error('Confirmacion incorrecta. Escriba exactamente: ' + esperado + '. No se modifico nada.');

  const d = db.getSiblingDB(DATABASE_NAME);
  const reg = P.registry;
  const stable = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const indexSpec = (i) => stable({ key: Object.entries(i.key), unique: i.unique === true, partial: i.partialFilterExpression ?? null });
  const describe = (list) => list.slice(0, 8).join(', ') + (list.length > 8 ? ', ...' : '');

  // ---- Deteccion de solo lectura: solo se escribe en una base vacia ----
  const names = d.getCollectionNames();
  const appNames = P.collections.map((c) => c.name);
  const present = names.filter((n) => n !== reg.collection && !n.startsWith('system.'));
  if (names.includes(reg.collection)) {
    const versions = d.getCollection(reg.collection).find({ _id: { $ne: reg.lockId } }).toArray().map((v) => v._id + ' (fase ' + v.phase + ')');
    throw new Error('El destino ya tiene un registro de instalacion (' + (versions.length ? describe(versions) : 'sin version registrada: una ejecucion anterior se interrumpio al inicio') + '). Este script es solo para bases nuevas y no repara ni reinstala; use npm run db:verify, db:status o db:resume. No se modifico nada.');
  }
  if (present.length > 0) {
    throw new Error('Destino incompatible: la base ' + DATABASE_NAME + ' contiene colecciones (' + describe(present) + '). Use una base nueva y vacia. No se modifico nada.');
  }

  // ---- Instalacion por pasos, con el mismo registro y bloqueo que el instalador ----
  const runId = 'directo-' + new Date().toISOString();
  const regCol = () => d.getCollection(reg.collection);
  d.createCollection(reg.collection, { validator: reg.validator });
  regCol().insertOne({ _id: reg.lockId, runId, startedAt: new Date(), heartbeatAt: new Date() });
  try {
    regCol().insertOne({ _id: P.version, manifestSha256: P.hashes.manifestSha256, schemaSha256: P.hashes.schemaSha256, seedsSha256: P.hashes.seedsSha256, phase: 'IN_PROGRESS', completedSteps: ['registry'], updatedAt: new Date() });
    // El bloqueo renueva heartbeatAt en cada paso (igual criterio que el instalador): una ejecucion en curso no parece abandonada.
    const beat = () => regCol().updateOne({ _id: reg.lockId, runId }, { $set: { heartbeatAt: new Date() } });
    const done = (step) => { regCol().updateOne({ _id: P.version }, { $addToSet: { completedSteps: step }, $set: { updatedAt: new Date() } }); beat(); };
    for (const c of P.collections) {
      d.createCollection(c.name);
      done('collection:' + c.name);
      for (const i of c.indexes) {
        const { key, name, ...opts } = i;
        d.getCollection(c.name).createIndex(key, { name, ...opts });
        done('index:' + c.name + ':' + name);
      }
    }
    for (const p of P.seeds.providers) {
      beat();
      d.marketDataProviders.updateOne({ code: p.code }, { $setOnInsert: { code: p.code, displayName: p.displayName, enabled: p.enabled, adapterKey: p.adapterKey, capabilities: p.capabilities, revision: 1, ...(p.connectionConfig ? { connectionConfig: p.connectionConfig } : {}) } }, { upsert: true });
    }
    done('seed:providers');
    for (const x of P.seeds.defaults) {
      d.marketDataDefaults.updateOne({ capability: x.capability }, { $setOnInsert: { capability: x.capability, activeProviderCode: x.provider } }, { upsert: true });
    }
    done('seed:defaults');
    for (const c of P.catalogs) { beat(); d.catalogs.updateOne({ key: c.key }, { $setOnInsert: c }, { upsert: true }); }
    done('seed:catalogs');

    // ---- Comprobacion ANTES de declarar COMPLETE: estructura y semillas ----
    const f = [];
    const cols = d.getCollectionInfos();
    for (const c of P.collections) {
      const info = cols.find((x) => x.name === c.name);
      if (!info) { f.push(c.name + ': coleccion ausente'); continue; }
      if (info.options && info.options.validator) f.push(c.name + ': tiene un validador; las colecciones de aplicacion no lo tienen');
      const live = d.getCollection(c.name).getIndexes();
      for (const w of [{ name: '_id_', key: { _id: 1 } }, ...c.indexes]) {
        const l = live.find((i) => i.name === w.name);
        if (!l) f.push(c.name + '.' + w.name + ': indice ausente');
        else if (indexSpec(l) !== indexSpec(w)) f.push(c.name + '.' + w.name + ': indice distinto');
      }
      for (const l of live) if (![{ name: '_id_' }, ...c.indexes].some((w) => w.name === l.name)) f.push(c.name + '.' + l.name + ': indice adicional');
    }
    const rInfo = cols.find((x) => x.name === reg.collection);
    if (!rInfo || stable(rInfo.options && rInfo.options.validator) !== stable(reg.validator)) f.push(reg.collection + ': el validador del registro difiere');
    for (const c of cols) if (!appNames.includes(c.name) && c.name !== reg.collection && !c.name.startsWith('system.')) f.push(c.name + ': coleccion no prevista');
    const provs = d.marketDataProviders.find({}).toArray();
    for (const p of P.seeds.providers) if (!provs.some((x) => x.code === p.code)) f.push('proveedor ausente: ' + p.code);
    if (provs.length !== P.seeds.providers.length) f.push('proveedores: cantidad distinta de la semilla');
    const defs = d.marketDataDefaults.find({}).toArray();
    for (const x of P.seeds.defaults) { const l = defs.find((y) => y.capability === x.capability); if (!l || l.activeProviderCode !== x.provider) f.push('preferencia ausente o distinta: ' + x.capability); }
    if (defs.length !== P.seeds.defaults.length) f.push('preferencias: cantidad distinta de la semilla');
    const cats = d.catalogs.find({}).toArray();
    for (const c of P.catalogs) {
      const l = cats.find((x) => x.key === c.key);
      if (!l) { f.push('catalogo ausente: ' + c.key); continue; }
      const codes = new Set((l.values || []).map((v) => v.code));
      for (const v of c.values) if (!codes.has(v.code)) f.push(c.key + '/' + v.code + ': nodo ausente');
      if ((l.values || []).length !== c.values.length) f.push(c.key + ': cantidad de valores distinta de la semilla');
    }
    if (cats.length !== P.catalogs.length) f.push('catalogos: cantidad distinta de la semilla');
    for (const n of ['users', 'syncOperations', 'brokerCredentials', 'brokerVerifications', 'orderIntents']) if (d.getCollection(n).countDocuments({}) !== 0) f.push(n + ': contiene datos operativos');
    if (f.length) throw new Error('La comprobacion previa a COMPLETE fallo; la instalacion queda PARCIAL y no se declara COMPLETE: ' + describe(f));

    regCol().updateOne({ _id: P.version }, { $set: { phase: 'COMPLETE', updatedAt: new Date() } });
    print('SIXSEVEN ' + P.version + ': instalacion COMPLETE en la base ' + DATABASE_NAME + ' (' + P.collections.length + ' colecciones de aplicacion).');
  } finally {
    regCol().deleteOne({ _id: reg.lockId, runId });
  }
})();
