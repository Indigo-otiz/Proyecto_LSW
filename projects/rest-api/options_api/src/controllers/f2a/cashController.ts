import type { Request, Response, NextFunction } from 'express';
import type { CashService } from '../../services/f2a/cashService.js';

export class CashController {
  constructor(private readonly service: CashService) {}

  getAccountCash = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const param = req.params.accountId;
      const accountId = Array.isArray(param) ? param[0] : param;
      if (!accountId) {
        res.status(400).json({
          success: false,
          error: { code: 'ACCOUNT_ID_REQUIRED', message: 'accountId requerido en ruta' },
        });
        return;
      }

      // Una cuenta inexistente es 404: nunca se sustituye por los datos de otra cuenta.
      const summary = await this.service.getAccountCashSummary(accountId);
      if (!summary) {
        res.status(404).json({
          success: false,
          error: { code: 'ACCOUNT_NOT_FOUND', message: `Cuenta '${accountId}' no encontrada` },
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: summary,
      });
    } catch (err) {
      next(err);
    }
  };

  listLedger = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const param = req.params.accountId;
      const accountId = Array.isArray(param) ? param[0] : param;
      if (!accountId) {
        res.status(400).json({
          success: false,
          error: { code: 'ACCOUNT_ID_REQUIRED', message: 'accountId requerido' },
        });
        return;
      }

      if (!(await this.service.getAccountCashSummary(accountId))) {
        res.status(404).json({
          success: false,
          error: { code: 'ACCOUNT_NOT_FOUND', message: `Cuenta '${accountId}' no encontrada` },
        });
        return;
      }
      const entries = await this.service.listLedgerEntries(accountId);
      res.status(200).json({
        success: true,
        data: entries ?? [],
      });
    } catch (err) {
      next(err);
    }
  };
}
