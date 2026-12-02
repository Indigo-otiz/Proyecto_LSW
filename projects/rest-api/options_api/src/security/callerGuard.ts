import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { effectiveDatastore, verifyAccessToken } from './accessToken.js';

// Identifica quién llama a las rutas de cuentas. Con SESSION_SIGNING_KEY: solo vale un token firmado y vigente,
// y el correo pedido debe ser el del token (nadie opera cuentas ajenas). Sin clave (entorno local controlado)
// se acepta el correo declarado como antes, y el guardia lo marca como NO verificado en res.locals.
export function createCallerGuard(signingKey: string | undefined): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const claimed = String(req.query?.email || req.body?.email || req.headers['x-user-email'] || '').toLowerCase();
    const bearer = /^Bearer (.+)$/i.exec(String(req.headers.authorization ?? ''))?.[1];
    if (signingKey) {
      const verified = bearer ? verifyAccessToken(bearer, signingKey) : null;
      if (!verified) { res.status(401).json({ status: 'error', error: { message: 'Sesión requerida o expirada.' } }); return; }
      // Identidad única (VERIFY de #96): con un token firmado se validan TODAS las fuentes de correo presentes (query, body
      // y encabezado), no solo la primera, porque los controladores leen el correo de fuentes distintas. Cualquier valor
      // presente que no sea exactamente el `sub` firmado (o que no sea texto) es 403 antes de cualquier I/O.
      const sources: unknown[] = [req.query?.email, req.body?.email, req.headers['x-user-email']];
      const foreign = sources.some((v) => v !== undefined && v !== null && v !== '' && (typeof v !== 'string' || v.toLowerCase() !== verified.email));
      if (foreign) { res.status(403).json({ status: 'error', error: { message: 'El token no corresponde a ese usuario.' } }); return; }
      // Sesión v2 (STV-04): el almacén lo fija el `ds` firmado; un encabezado que lo contradiga es 409 antes de cualquier I/O.
      const store = effectiveDatastore(verified, req.headers['x-datastore-mode']);
      if (store.conflict) { res.status(409).json({ status: 'error', error: { code: 'DATASTORE_MISMATCH', message: 'El almacén indicado no corresponde al de la sesión.' } }); return; }
      res.locals.callerEmail = verified.email; res.locals.callerVerified = true;
      req.headers['x-user-email'] = verified.email; // los controladores existentes leen el correo de aquí
      if (store.datastore) {
        req.headers['x-datastore-mode'] = store.datastore; // ... y el almacén de aquí (siempre el ds firmado)
        res.locals.callerDatastore = store.datastore; res.locals.callerSid = verified.sid;
      }
    } else {
      if (!claimed) { res.status(400).json({ status: 'error', error: { message: 'email es requerido' } }); return; }
      res.locals.callerEmail = claimed; res.locals.callerVerified = false;
    }
    next();
  };
}
