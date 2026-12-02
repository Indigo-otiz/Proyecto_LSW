import type { Request, Response } from 'express';
import { z } from 'zod';
import { resolveRequestedDatastore } from '../../security/accessToken.js';
import type { AccountVerificationService } from '../../services/brokers/accountVerificationService.js';

const Body = z.strictObject({ channel: z.enum(['TWS', 'GATEWAY']).optional() });
const datastoreOf = (req: Request) => resolveRequestedDatastore(req.headers['x-datastore-mode']);
const INVALID_DS = { status: 'error', error: { message: 'almacén no válido' } };
const HTTP: Record<string, number> = {
  ACCOUNT_NOT_OWNED: 404, CREDENTIALS_NOT_STORED: 409, IBKR_CHANNEL_REQUIRED: 400, BROKER_NOT_SUPPORTED: 400,
  VAULT_UNAVAILABLE: 503, STORE_UNAVAILABLE: 503,
};

// Verificación de solo lectura de la cuenta del usuario autenticado (res.locals.callerEmail lo fija el guardia).
export class AccountVerificationController {
  constructor(private readonly service: AccountVerificationService) {}

  verify = async (req: Request, res: Response): Promise<void> => {
    const datastore = datastoreOf(req);
    if (!datastore) { res.status(400).json(INVALID_DS); return; }
    const body = Body.safeParse(req.body && typeof req.body === 'object' ? { channel: (req.body as any).channel } : {});
    if (!body.success) { res.status(400).json({ status: 'error', error: { message: 'channel debe ser TWS o GATEWAY' } }); return; }
    const record = await this.service.verify({
      email: String(res.locals.callerEmail), accountId: String(req.params.accountId), datastore,
      ...(body.data.channel ? { channel: body.data.channel } : {}),
    });
    if (record.status === 'VERIFIED') { res.status(200).json({ status: 'success', data: record }); return; }
    const reason = record.reasonCode ?? 'VERIFICATION_FAILED';
    // Un fallo del broker (credenciales rechazadas, inalcanzable...) es un resultado de la verificación, no un error del servidor.
    res.status(HTTP[reason] ?? 200).json({ status: HTTP[reason] ? 'error' : 'success', ...(HTTP[reason] ? { error: { code: reason } } : { data: record }) });
  };

  last = async (req: Request, res: Response): Promise<void> => {
    const datastore = datastoreOf(req);
    if (!datastore) { res.status(400).json(INVALID_DS); return; }
    const record = await this.service.last({ email: String(res.locals.callerEmail), accountId: String(req.params.accountId), datastore });
    res.status(200).json({ status: 'success', data: record ?? { status: 'NOT_VERIFIED' } });
  };
}
