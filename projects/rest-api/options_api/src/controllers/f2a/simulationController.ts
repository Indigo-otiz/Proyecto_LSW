import type { Request, Response, NextFunction } from 'express';
import {
  CspSimulationInputSchema,
  CoveredCallSimulationInputSchema,
} from '@sixseven/contracts';
import { SimulationService } from '../../services/f2a/simulationService.js';

export class SimulationController {
  constructor(private readonly service: SimulationService) {}

  calculate = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const strategyType = req.body?.strategyType;

      if (strategyType === 'CASH_SECURED_PUT') {
        const parsed = CspSimulationInputSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Parámetros de simulación CSP inválidos',
              details: parsed.error.issues,
            },
          });
          return;
        }

        const result = this.service.calculateCsp(parsed.data);
        res.status(200).json({
          success: true,
          data: result,
        });
        return;
      }

      if (strategyType === 'COVERED_CALL') {
        const parsed = CoveredCallSimulationInputSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({
            success: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Parámetros de simulación Covered Call inválidos',
              details: parsed.error.issues,
            },
          });
          return;
        }

        const result = this.service.calculateCoveredCall(parsed.data);
        res.status(200).json({
          success: true,
          data: result,
        });
        return;
      }

      res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_STRATEGY_TYPE',
          message: "strategyType debe ser 'CASH_SECURED_PUT' o 'COVERED_CALL'",
        },
      });
    } catch (err) {
      next(err);
    }
  };

  saveSnapshot = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { strategyType, symbol, input, result, note } = req.body ?? {};
      if (!strategyType || !symbol || !input || !result) {
        res.status(400).json({
          success: false,
          error: {
            code: 'MISSING_FIELDS',
            message: 'strategyType, symbol, input y result son campos obligatorios',
          },
        });
        return;
      }

      const ownerRef = (req as any).context?.ownerRef ?? 'default-user';
      const snapshot = await this.service.saveSnapshot(
        ownerRef,
        strategyType,
        symbol,
        input,
        result,
        note
      );

      res.status(201).json({
        success: true,
        data: snapshot,
      });
    } catch (err) {
      next(err);
    }
  };

  getSnapshot = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const param = req.params.id;
      const id = Array.isArray(param) ? param[0] : param;
      if (!id) {
        res.status(400).json({
          success: false,
          error: { code: 'INVALID_ID', message: 'id de snapshot requerido' },
        });
        return;
      }

      const snapshot = await this.service.getSnapshotById(id);
      if (!snapshot) {
        res.status(404).json({
          success: false,
          error: { code: 'SNAPSHOT_NOT_FOUND', message: `Snapshot con ID '${id}' no encontrado` },
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: snapshot,
      });
    } catch (err) {
      next(err);
    }
  };

  listSnapshots = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ownerRef = (req as any).context?.ownerRef ?? 'default-user';
      const list = await this.service.listSnapshots(ownerRef);
      res.status(200).json({
        success: true,
        data: list,
      });
    } catch (err) {
      next(err);
    }
  };
}
