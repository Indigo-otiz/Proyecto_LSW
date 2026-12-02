import type { Request, Response } from 'express';
import { resolveRequestedDatastore } from '../../security/accessToken.js';
import { AlpacaAnalysisEvidenceService, AnalysisEvidenceError } from '../../services/brokers/alpacaAnalysisEvidence.js';

export class AccountAnalysisEvidenceController {
  constructor(private readonly service: AlpacaAnalysisEvidenceService) {}
  read = async (req: Request, res: Response): Promise<void> => {
    res.setHeader('Cache-Control', 'no-store');
    // The existing caller guard can mark a no-key caller unverified; this route still fails closed.
    if (res.locals.callerVerified !== true) {
      res.status(401).json({ status: 'error', error: { code: 'AUTH_REQUIRED' } }); return;
    }
    const datastore = resolveRequestedDatastore(req.headers['x-datastore-mode']);
    if (!datastore) { res.status(400).json({ status: 'error', error: { code: 'INVALID_DATASTORE' } }); return; }
    try {
      const data = await this.service.read({
        email: String(res.locals.callerEmail), accountId: String(req.params.accountId), datastore,
        symbol: typeof req.query.symbol === 'string' ? req.query.symbol : '',
      });
      res.json({ status: 'success', data });
    } catch (error) {
      const known = error instanceof AnalysisEvidenceError;
      res.status(known ? error.status : 503).json({
        status: 'error', error: { code: known ? error.code : 'BROKER_ANALYSIS_UNAVAILABLE' },
      });
    }
  };
}
