import { describe, expect, it, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { MarketCredentialsRepository } from '../../projects/rest-api/options_api/src/persistence/marketCredentialsRepository.js';
import { CspMarketService } from '../../projects/rest-api/options_api/src/services/f2a/cspMarketService.js';
import { CspMarketController } from '../../projects/rest-api/options_api/src/controllers/f2a/cspMarketController.js';
import { createMarketRouter } from '../../projects/rest-api/options_api/src/routes/f2a/marketRouter.js';

describe('POST /market/providers/:code/credentials — Integración HTTP con validación live de solo lectura', () => {
  const stores = ['MONGODB', 'POSTGRES_SUPABASE'] as const;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe.each(stores)('Almacén %s', (store) => {
    it('Valida en vivo con consulta de solo lectura, persiste credenciales y no retorna secretos', async () => {
      vi.stubGlobal('fetch', async (url: string) => {
        if (url.includes('alpaca.markets')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ snapshot: { latestTrade: { p: 150 } } }),
          } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(async (code: string, _creds: any, ds: string) => {
          return { success: true, message: `Credenciales de ${code} actualizadas correctamente en ${ds}.` };
        }),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/ALPACA/credentials')
        .set('x-datastore-mode', store)
        .send({
          apiKey: 'SECRET_API_KEY_VALUE_123',
          secretKey: 'VERY_SECRET_KEY_VALUE_456',
          baseUrl: 'https://data.alpaca.markets',
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.code).toBe('ALPACA');
      expect(res.body.data.configured).toBe(true);
      expect(res.body.data.verified).toBe(true);

      // Verificación de seguridad CRÍTICA: La respuesta NO debe contener los secretos
      const responseString = JSON.stringify(res.body);
      expect(responseString).not.toContain('SECRET_API_KEY_VALUE_123');
      expect(responseString).not.toContain('VERY_SECRET_KEY_VALUE_456');

      expect(mockRepo.updateProviderCredentials).toHaveBeenCalledWith(
        'ALPACA',
        expect.objectContaining({
          apiKey: 'SECRET_API_KEY_VALUE_123',
          secretKey: 'VERY_SECRET_KEY_VALUE_456',
          baseUrl: 'https://data.alpaca.markets',
        }),
        store
      );
    });

    it('Rechaza con 400 y motivo INVALID_CREDENTIALS cuando el proveedor devuelve 401/403, sin persistir', async () => {
      vi.stubGlobal('fetch', async (url: string) => {
        if (url.includes('alpaca.markets')) {
          return {
            ok: false,
            status: 401,
            json: async () => ({ message: 'forbidden' }),
          } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/ALPACA/credentials')
        .set('x-datastore-mode', store)
        .send({
          apiKey: 'BAD_KEY',
          secretKey: 'BAD_SECRET',
        });

      expect(res.status).toBe(400);
      expect(res.body.status).toBe('error');
      expect(res.body.error.reasonCode).toBe('INVALID_CREDENTIALS');
      expect(res.body.error.verified).toBe(false);
      expect(mockRepo.updateProviderCredentials).not.toHaveBeenCalled();
    });

    it('Rechaza con 429 y motivo RATE_LIMITED cuando la verificación excede cuota, sin persistir', async () => {
      vi.stubGlobal('fetch', async (url: string) => {
        if (url.includes('alpaca.markets')) {
          return {
            ok: false,
            status: 429,
            headers: new Headers(),
            json: async () => ({ message: 'Too many requests' }),
          } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/ALPACA/credentials')
        .set('x-datastore-mode', store)
        .send({
          apiKey: 'VALID_KEY_BUT_RATE_LIMITED',
          secretKey: 'SECRET',
        });

      expect(res.status).toBe(429);
      expect(res.body.status).toBe('error');
      expect(['RATE_LIMITED', 'PROVIDER_QUOTA_EXHAUSTED']).toContain(res.body.error.reasonCode);
      expect(mockRepo.updateProviderCredentials).not.toHaveBeenCalled();
    });

    it('Rechaza con 502 y motivo PROVIDER_UNREACHABLE cuando el proveedor falla o está caído, sin persistir', async () => {
      vi.stubGlobal('fetch', async () => {
        throw new Error('Connection refused');
      });

      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/ALPACA/credentials')
        .set('x-datastore-mode', store)
        .send({
          apiKey: 'KEY',
          secretKey: 'SECRET',
        });

      expect(res.status).toBe(502);
      expect(res.body.status).toBe('error');
      expect(res.body.error.reasonCode).toBe('PROVIDER_UNREACHABLE');
      expect(mockRepo.updateProviderCredentials).not.toHaveBeenCalled();
    });

    it('SEC EDGAR: operatorAuthorized:true enviado anónimamente no equivale a aprobación acreditada (WARNING 1)', async () => {
      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({ authType: 'PUBLIC_NO_AUTH' })),
        updateProviderCredentials: vi.fn(async (code: string, _creds: any, ds: string) => {
          return { success: true, message: `Credenciales de ${code} actualizadas correctamente en ${ds}.` };
        }),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);
      delete process.env.SEC_EDGAR_DESIGNATED_CONTACT;

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      // Cliente anónimo intenta autoatribuirse operatorAuthorized: true
      const res = await request(app)
        .post('/market/providers/SEC_EDGAR/credentials')
        .set('x-datastore-mode', store)
        .send({
          contact: 'compliance@realinstitution.org',
          operatorAuthorized: true,
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.code).toBe('SEC_EDGAR');
      expect(res.body.data.saved).toBe(true);
      expect(res.body.data.configured).toBe(true);
      expect(res.body.data.verified).toBe(false);
      expect(res.body.data.keyVerified).toBeNull();
      // Debe quedar en estado declarado, NO acreditado:
      expect(res.body.data.contactStatus).toBe('DECLARED_NOT_ACCREDITED');
      expect(res.body.data.operatorAuthorized).toBe(false);

      expect(mockRepo.updateProviderCredentials).toHaveBeenCalledWith(
        'SEC_EDGAR',
        expect.objectContaining({
          contact: 'compliance@realinstitution.org',
          authType: 'PUBLIC_NO_AUTH',
          operatorAuthorized: false,
          contactStatus: 'DECLARED_NOT_ACCREDITED',
        }),
        store
      );
    });

    it('SEC EDGAR: Contacto acreditado si coincide con designación explícita del equipo en el servidor (WARNING 1)', async () => {
      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({ authType: 'PUBLIC_NO_AUTH' })),
        updateProviderCredentials: vi.fn(async (code: string, _creds: any, ds: string) => {
          return { success: true, message: `Configuración guardada en ${ds}.` };
        }),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);
      process.env.SEC_EDGAR_DESIGNATED_CONTACT = 'designated-operator@realinstitution.org';

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/SEC_EDGAR/credentials')
        .set('x-datastore-mode', store)
        .send({
          contact: 'designated-operator@realinstitution.org',
        });

      delete process.env.SEC_EDGAR_DESIGNATED_CONTACT;

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.contactStatus).toBe('OPERATOR_APPROVED');
      expect(res.body.data.operatorAuthorized).toBe(true);
      expect(res.body.data.verified).toBe(false);
      expect(res.body.data.keyVerified).toBeNull();
    });

    it('SEC EDGAR: Contacto válido sin designación queda en estado DECLARED_NOT_ACCREDITED y verified:false (WARNING 1)', async () => {
      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({ authType: 'PUBLIC_NO_AUTH' })),
        updateProviderCredentials: vi.fn(async (code: string, _creds: any, ds: string) => {
          return { success: true, message: `Configuración guardada en ${ds}.` };
        }),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);
      delete process.env.SEC_EDGAR_DESIGNATED_CONTACT;

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/SEC_EDGAR/credentials')
        .set('x-datastore-mode', store)
        .send({
          contact: 'compliance@some-plausible-domain.net',
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.code).toBe('SEC_EDGAR');
      expect(res.body.data.saved).toBe(true);
      expect(res.body.data.configured).toBe(true);
      expect(res.body.data.verified).toBe(false);
      expect(res.body.data.keyVerified).toBeNull();
      expect(res.body.data.contactStatus).toBe('DECLARED_NOT_ACCREDITED');
      expect(res.body.data.operatorAuthorized).toBe(false);
    });

    it('SEC EDGAR: Rechaza con 400 y INVALID_CONTACT contactos ficticios o de prueba, sin persistir', async () => {
      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({ authType: 'PUBLIC_NO_AUTH' })),
        updateProviderCredentials: vi.fn(),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/SEC_EDGAR/credentials')
        .set('x-datastore-mode', store)
        .send({
          contact: 'test@example.com',
        });

      expect(res.status).toBe(400);
      expect(res.body.status).toBe('error');
      expect(res.body.error.reasonCode).toBe('INVALID_CONTACT');
      expect(mockRepo.updateProviderCredentials).not.toHaveBeenCalled();
    });

    it('Modificación de solo metadatos con clave existente no ejecuta sondeo de red y reporta verified:false (WARNING 2 & W-94-FIRST-SAVE)', async () => {
      const fetchSpy = vi.fn();
      vi.stubGlobal('fetch', fetchSpy);

      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({
          apiKey: 'EXISTING_ALPACA_API_KEY',
          secretKey: 'EXISTING_ALPACA_SECRET',
          baseUrl: 'https://data.alpaca.markets',
        })),
        updateProviderCredentials: vi.fn(async (code: string, creds: any, ds: string) => {
          return { success: true, message: `Credenciales de ${code} actualizadas correctamente en ${ds}.` };
        }),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      // Se envía únicamente un nuevo baseUrl sin cambiar apiKey ni secretKey
      const res = await request(app)
        .post('/market/providers/ALPACA/credentials')
        .set('x-datastore-mode', store)
        .send({
          baseUrl: 'https://new-endpoint.alpaca.markets',
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');
      expect(res.body.data.saved).toBe(true);
      expect(res.body.data.configured).toBe(true);
      // WARNING 2: Al ser actualización de solo metadatos, verified debe ser false y keyVerified null
      expect(res.body.data.verified).toBe(false);
      expect(res.body.data.keyVerified).toBeNull();
      // Garantizar que NO se realizó llamada de red externa para validar
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(mockRepo.updateProviderCredentials).toHaveBeenCalledWith(
        'ALPACA',
        expect.objectContaining({
          apiKey: 'EXISTING_ALPACA_API_KEY',
          secretKey: 'EXISTING_ALPACA_SECRET',
          baseUrl: 'https://new-endpoint.alpaca.markets',
        }),
        store
      );
    });

    it('Conflicto concurrente en guardado retorna 409 y motivo CONCURRENCY_CONFLICT (CRITICAL 2)', async () => {
      vi.stubGlobal('fetch', async (url: string) => {
        if (url.includes('alpaca.markets')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ snapshot: { latestTrade: { p: 150 } } }),
          } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(async () => {
          return {
            success: false,
            conflict: true,
            reasonCode: 'CONCURRENCY_CONFLICT',
            message: 'Conflicto de concurrencia al actualizar credenciales: la revisión fue modificada concurrentemente.',
          };
        }),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/ALPACA/credentials')
        .set('x-datastore-mode', store)
        .send({
          apiKey: 'PK_CONCURRENT_1',
          secretKey: 'SK_CONCURRENT_1',
        });

      expect(res.status).toBe(409);
      expect(res.body.status).toBe('error');
      expect(res.body.error.reasonCode).toBe('CONCURRENCY_CONFLICT');
      expect(res.body.error.conflict).toBe(true);
    });

    it('Rechaza HTTP 200 con error semántico { error: ... } o cotización nula (W-94-VERIFICATION-SEMANTICS)', async () => {
      // Proveedor responde HTTP 200 pero con error semántico en el cuerpo
      vi.stubGlobal('fetch', async (url: string) => {
        if (url.includes('finnhub.io')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ error: 'Invalid API key or unauthorized' }),
          } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/FINNHUB/credentials')
        .set('x-datastore-mode', store)
        .send({
          apiKey: 'SYNTHETIC_INVALID_KEY_WITH_200_ERROR',
        });

      expect(res.status).toBe(400);
      expect(res.body.status).toBe('error');
      expect(res.body.error.reasonCode).toBe('INVALID_CREDENTIALS');
      expect(res.body.error.verified).toBe(false);
      expect(mockRepo.updateProviderCredentials).not.toHaveBeenCalled();
    });

    it('No filtra secretos ni tokens en mensajes de excepción de transporte (W-94-SECRET-DIAGNOSTICS)', async () => {
      const secretToProtect = 'SUPER_SECRET_TOKEN_XYZ_987654321';
      vi.stubGlobal('fetch', async () => {
        throw new Error(`fetch failed for https://api.provider.com/quote?token=${secretToProtect} (socket hang up)`);
      });

      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/FINNHUB/credentials')
        .set('x-datastore-mode', store)
        .send({
          apiKey: secretToProtect,
        });

      expect(res.status).toBe(502);
      expect(res.body.status).toBe('error');
      const fullResponseString = JSON.stringify(res.body);
      // Garantizar que el secreto nunca se filtre en el JSON de respuesta ni en el mensaje
      expect(fullResponseString).not.toContain(secretToProtect);
      expect(mockRepo.updateProviderCredentials).not.toHaveBeenCalled();
    });

    it('Fallo de lectura en actualización falla cerrado sin borrar credenciales existentes (W-94-PATCH-READ)', async () => {
      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => {
          throw new Error('Database read timeout');
        }),
        updateProviderCredentials: vi.fn(async () => ({
          success: false,
          message: 'Error de persistencia',
        })),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/FINNHUB/credentials')
        .set('x-datastore-mode', store)
        .send({
          baseUrl: 'https://new-proxy.com',
        });

      // Debe fallar cerrado con error 500/503 y STORE_UNAVAILABLE sin intentar persistir
      expect(res.status).toBe(500);
      expect(res.body.status).toBe('error');
      expect(res.body.error.reasonCode).toBe('STORE_UNAVAILABLE');
      expect(mockRepo.updateProviderCredentials).not.toHaveBeenCalled();
    });

    it('Actualización parcial conserva campos omitidos (W-94-UPDATE-PARCIAL)', async () => {
      vi.stubGlobal('fetch', async (url: string) => {
        if (url.includes('finnhub.io')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ c: 175.5, d: 1.2, dp: 0.69 }),
          } as any;
        }
        return { ok: false, status: 404 } as any;
      });

      // El repositorio ya tiene apiKey guardada
      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({
          apiKey: 'EXISTING_FINNHUB_API_KEY',
          baseUrl: 'https://finnhub.io/api/v1',
        })),
        updateProviderCredentials: vi.fn(async (code: string, creds: any, ds: string) => {
          return { success: true, message: `Credenciales de ${code} actualizadas correctamente en ${ds}.` };
        }),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      // Se envía únicamente un nuevo baseUrl sin enviar apiKey
      const res = await request(app)
        .post('/market/providers/FINNHUB/credentials')
        .set('x-datastore-mode', store)
        .send({
          baseUrl: 'https://custom-finnhub-proxy.org/v1',
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('success');

      // Se comprueba que la apiKey existente se conservó en el merge enviado al repositorio
      expect(mockRepo.updateProviderCredentials).toHaveBeenCalledWith(
        'FINNHUB',
        expect.objectContaining({
          apiKey: 'EXISTING_FINNHUB_API_KEY',
          baseUrl: 'https://custom-finnhub-proxy.org/v1',
        }),
        store
      );
    });

    it('Retorna 400 con mensaje si el proveedor no existe o no es soportado', async () => {
      const mockRepo = {
        getGeneralMarketCredentials: vi.fn(async () => ({})),
        updateProviderCredentials: vi.fn(),
      };

      vi.spyOn(MarketCredentialsRepository, 'getInstance').mockReturnValue(mockRepo as any);

      const service = new CspMarketService({} as any);
      const controller = new CspMarketController(service, 'test');
      const app = express();
      app.use(express.json());
      app.use('/market', createMarketRouter(controller));

      const res = await request(app)
        .post('/market/providers/NON_EXISTENT/credentials')
        .set('x-datastore-mode', store)
        .send({ apiKey: 'KEY' });

      expect(res.status).toBe(400);
      expect(res.body.status).toBe('error');
      expect(res.body.error.message).toContain('no encontrado o no soportado');
    });
  });
});
