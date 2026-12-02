import type { Request, Response } from 'express';
import {
  CreateBilateralSessionInputSchema,
  VerifyBilateralSessionInputSchema,
} from '@sixseven/contracts';
import { isDatastore, issueAccessToken, issueAccessTokenV2, resolveRequestedDatastore } from '../../security/accessToken.js';
import type { BilateralAuthService } from '../../services/f2a/bilateralAuthService.js';

export class BilateralAuthController {
  constructor(private readonly service: BilateralAuthService, private readonly sessionSigningKey?: string | undefined) {}

  register = async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, password, displayName } = req.body;
      if (!email || !password) {
        res.status(400).json({ status: 'error', error: { message: 'Email y contraseña son obligatorios' } });
        return;
      }

      const result = await this.service.registerBilateral(email, password, displayName || 'Trader');
      res.status(201).json({ status: 'success', data: result });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  login = async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, password, chosenDatastore, chosenBroker } = req.body;
      if (!email || !password) {
        res.status(400).json({ status: 'error', error: { message: 'Email y contraseña son obligatorios' } });
        return;
      }

      // STV-03: un almacén indicado e inválido se rechaza antes de validar credenciales; si no se indica, se conserva
      // el comportamiento legado (PostgreSQL y token v1) y NUNCA se inventa un `ds` en un v2.
      const datastoreGiven = chosenDatastore !== undefined && chosenDatastore !== null && chosenDatastore !== '';
      if (datastoreGiven && !isDatastore(chosenDatastore)) {
        res.status(400).json({ status: 'error', error: { code: 'INVALID_DATASTORE', message: 'Almacén de datos inválido.' } });
        return;
      }

      const result = await this.service.loginUser(
        email,
        password,
        datastoreGiven ? chosenDatastore : 'POSTGRES_SUPABASE',
        chosenBroker || 'ALPACA_PAPER'
      );

      if (!result.success) {
        res.status(401).json({ status: 'error', error: { message: result.message } });
        return;
      }

      // Token firmado aditivo: el cliente lo envía como Bearer en las rutas de cuentas.
      // Con almacén explícito y credenciales validadas en él: v2 con ese `ds`. Sin almacén explícito: v1 legado.
      const accessToken = !this.sessionSigningKey
        ? undefined
        : datastoreGiven
          ? issueAccessTokenV2(String(email), chosenDatastore, this.sessionSigningKey)
          : issueAccessToken(String(email), this.sessionSigningKey);
      res.status(200).json({ status: 'success', data: accessToken ? { ...result, accessToken } : result });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  getBrokerAccounts = async (req: Request, res: Response): Promise<void> => {
    try {
      const email = String(req.query.email || req.headers['x-user-email'] || '');
      const datastore = resolveRequestedDatastore(req.headers['x-datastore-mode']);
      if (!datastore) {
        res.status(400).json({ status: 'error', error: { message: 'almacén no válido' } });
        return;
      }
      if (!email) {
        res.status(400).json({ status: 'error', error: { message: 'Email de usuario requerido' } });
        return;
      }
      const accounts = await this.service.getUserBrokerAccounts(email, datastore);
      res.status(200).json({ status: 'success', data: accounts });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  addBrokerAccount = async (req: Request, res: Response): Promise<void> => {
    try {
      const { email, broker, accountNumber, alias, environment, totalCashUSD, apiKey, secretKey } = req.body;
      const datastore = resolveRequestedDatastore(req.headers['x-datastore-mode'], req.body.datastore);
      if (!datastore) {
        res.status(400).json({ status: 'error', error: { message: 'almacén no válido' } });
        return;
      }
      if (!email || !broker || !accountNumber) {
        res.status(400).json({ status: 'error', error: { message: 'email, broker y accountNumber son requeridos' } });
        return;
      }
      const result = await this.service.addBrokerAccount({
        email,
        datastore,
        broker,
        accountNumber,
        alias: alias || `${broker} Paper`,
        environment: environment || 'PAPER',
        totalCashUSD: totalCashUSD !== undefined && totalCashUSD !== '' ? Number(totalCashUSD) : 0,
        apiKey,
        secretKey,
      });
      if (!result.success) {
        res.status(400).json({ status: 'error', error: { message: result.message } });
        return;
      }
      res.status(201).json({ status: 'success', data: result.account });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  deleteBrokerAccount = async (req: Request, res: Response): Promise<void> => {
    try {
      const accountId = req.params.accountId as string;
      const email = String(req.query.email || req.headers['x-user-email'] || '');
      const datastore = resolveRequestedDatastore(req.headers['x-datastore-mode']);
      if (!datastore) {
        res.status(400).json({ status: 'error', error: { message: 'almacén no válido' } });
        return;
      }
      if (!accountId || !email) {
        res.status(400).json({ status: 'error', error: { message: 'accountId y email son requeridos' } });
        return;
      }
      const result = await this.service.deleteBrokerAccount({ email, accountId, datastore });
      res.status(200).json({ status: 'success', data: result });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  clearDefaultAccounts = async (req: Request, res: Response): Promise<void> => {
    try {
      const email = String(req.body.email || req.headers['x-user-email'] || '');
      const datastore = resolveRequestedDatastore(req.headers['x-datastore-mode'], req.body.datastore);
      if (!datastore) {
        res.status(400).json({ status: 'error', error: { message: 'almacén no válido' } });
        return;
      }
      if (!email) {
        res.status(400).json({ status: 'error', error: { message: 'email es requerido' } });
        return;
      }
      // Una operación de borrado nunca degrada un valor desconocido al otro almacén.
      if (datastore !== 'POSTGRES_SUPABASE' && datastore !== 'MONGODB') {
        res.status(400).json({ status: 'error', error: { message: 'almacén no válido' } });
        return;
      }
      const result = await this.service.clearDefaultBrokerAccounts({ email, datastore });
      res.status(200).json({ status: 'success', data: result });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  seedDemoAccounts = async (req: Request, res: Response): Promise<void> => {
    try {
      const email = String(req.body.email || req.headers['x-user-email'] || '');
      const datastore = resolveRequestedDatastore(req.headers['x-datastore-mode'], req.body.datastore);
      if (!datastore) {
        res.status(400).json({ status: 'error', error: { message: 'almacén no válido' } });
        return;
      }
      if (!email) {
        res.status(400).json({ status: 'error', error: { message: 'email es requerido' } });
        return;
      }
      // P0: la carga demo es por almacén; un valor desconocido no debe caer en el otro almacén.
      if (datastore !== 'POSTGRES_SUPABASE' && datastore !== 'MONGODB') {
        res.status(400).json({ status: 'error', error: { message: 'almacén no válido' } });
        return;
      }
      const result = await this.service.seedDemoBrokerAccounts({ email, datastore });
      res.status(200).json({ status: 'success', data: result });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  createSession = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = CreateBilateralSessionInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const session = await this.service.createSession(parsed.data);
      res.status(201).json({ status: 'success', data: session });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  verifySession = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = VerifyBilateralSessionInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const result = await this.service.verifySession(parsed.data.sessionId, parsed.data.token);
      if (!result.valid) {
        res.status(401).json({
          status: 'error',
          error: { code: 'AUTH_FAILED', reason: result.reason },
        });
        return;
      }

      res.status(200).json({ status: 'success', data: result.session });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  getSession = async (req: Request, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id);
      const session = await this.service.getSession(id);
      if (!session) {
        res.status(404).json({
          status: 'error',
          error: { code: 'SESSION_NOT_FOUND', message: `Sesión ${id} no encontrada` },
        });
        return;
      }
      res.status(200).json({ status: 'success', data: session });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  revokeSession = async (req: Request, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id);
      const revoked = await this.service.revokeSession(id);
      if (!revoked) {
        res.status(404).json({
          status: 'error',
          error: { code: 'SESSION_NOT_FOUND', message: `Sesión ${id} no encontrada` },
        });
        return;
      }
      res.status(200).json({ status: 'success', message: 'Sesión revocada exitosamente' });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };
}
