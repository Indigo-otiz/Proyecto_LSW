import type { Request, Response } from 'express';
import { CoveredCallSimulationInputSchema } from '@sixseven/contracts';
import { z } from 'zod';
import type { CcPortfolioService } from '../../services/f2a/ccPortfolioService.js';

const CreateCcSnapshotBodySchema = z.strictObject({
  ownerRef: z.string().min(1),
  input: CoveredCallSimulationInputSchema,
  note: z.string().optional(),
});

const DepositBodySchema = z.strictObject({
  accountId: z.string().uuid(),
  amountCents: z.number().int().positive(),
  description: z.string().max(255).optional(),
});

export class CcPortfolioController {
  constructor(private readonly service: CcPortfolioService) {}

  calculateCoveredCall = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = CoveredCallSimulationInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const metrics = this.service.calculateCoveredCall(parsed.data);
      res.status(200).json({ status: 'success', data: metrics });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  createSnapshot = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = CreateCcSnapshotBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const snapshot = await this.service.saveSnapshot(
        parsed.data.ownerRef,
        parsed.data.input,
        parsed.data.note
      );
      res.status(201).json({ status: 'success', data: snapshot });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  getSnapshot = async (req: Request, res: Response): Promise<void> => {
    try {
      const id = String(req.params.id);
      const snapshot = await this.service.getSnapshotById(id);
      if (!snapshot) {
        res.status(404).json({
          status: 'error',
          error: { code: 'SNAPSHOT_NOT_FOUND', message: `Snapshot '${id}' no encontrado` },
        });
        return;
      }

      res.status(200).json({ status: 'success', data: snapshot });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  listOwnerSnapshots = async (req: Request, res: Response): Promise<void> => {
    try {
      const ownerRef = String(req.params.ownerRef);
      const snapshots = await this.service.listSnapshotsByOwner(ownerRef);
      res.status(200).json({ status: 'success', data: snapshots });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  getSummary = async (req: Request, res: Response): Promise<void> => {
    try {
      const accountId = String(req.params.accountId);
      const summary = await this.service.getPortfolioSummary(accountId);
      if (!summary) {
        res.status(404).json({
          status: 'error',
          error: { code: 'ACCOUNT_NOT_FOUND', message: `Cuenta '${accountId}' no encontrada` },
        });
        return;
      }

      res.status(200).json({ status: 'success', data: summary });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  getPositions = async (req: Request, res: Response): Promise<void> => {
    try {
      const accountId = String(req.params.accountId);
      const positions = await this.service.getPositions(accountId);
      res.status(200).json({
        status: 'success', data: positions,
        provenance: { recordKind: 'ORDER_INTENTS', source: 'PLATFORM_ORDER_JOURNAL', includesUnderlyingHoldings: false, brokerHoldingsVerified: false },
      });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  depositCash = async (req: Request, res: Response): Promise<void> => {
    try {
      const parsed = DepositBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          status: 'error',
          error: { code: 'INVALID_INPUT', issues: parsed.error.issues },
        });
        return;
      }

      const result = await this.service.depositCash(
        parsed.data.accountId,
        parsed.data.amountCents,
        parsed.data.description
      );
      res.status(200).json({ status: 'success', data: result });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };

  getLedger = async (req: Request, res: Response): Promise<void> => {
    try {
      const accountId = String(req.params.accountId);
      const entries = await this.service.getLedger(accountId);
      res.status(200).json({ status: 'success', data: entries });
    } catch (err: any) {
      res.status(500).json({ status: 'error', error: { message: err.message } });
    }
  };
}
