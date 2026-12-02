import { randomUUID } from 'node:crypto';
import type {
  CspSimulationInput,
  CspSimulationResult,
  CoveredCallSimulationInput,
  CoveredCallSimulationResult,
  SimulationSnapshot,
} from '@sixseven/contracts';
import {
  calculateCspSimulationMetrics,
  calculateCoveredCallSimulationMetrics,
} from '@sixseven/quant-core/f2a';
import type { F2ASimulationRepositoryPort } from '../../repositories/f2a/ports.js';

export class SimulationService {
  constructor(
    private readonly repo?: F2ASimulationRepositoryPort,
    private readonly clock: () => string = () => new Date().toISOString(),
    private readonly idGenerator: () => string = () => randomUUID()
  ) {}

  calculateCsp(input: CspSimulationInput): CspSimulationResult {
    return calculateCspSimulationMetrics(input);
  }

  calculateCoveredCall(input: CoveredCallSimulationInput): CoveredCallSimulationResult {
    return calculateCoveredCallSimulationMetrics(input);
  }

  async saveSnapshot(
    ownerRef: string,
    strategyType: 'CASH_SECURED_PUT' | 'COVERED_CALL',
    symbol: string,
    input: Record<string, unknown>,
    result: Record<string, unknown>,
    note?: string
  ): Promise<SimulationSnapshot> {
    if (!this.repo) {
      throw new Error('Repositorio de simulaciones no configurado');
    }

    const snapshot: SimulationSnapshot = {
      id: this.idGenerator(),
      ownerRef,
      strategyType,
      symbol: symbol.toUpperCase(),
      input,
      result,
      ...(note ? { note } : {}),
      createdAt: this.clock(),
    };

    return this.repo.saveSnapshot(snapshot);
  }

  async getSnapshotById(id: string): Promise<SimulationSnapshot | null> {
    if (!this.repo) return null;
    return this.repo.findById(id);
  }

  async listSnapshots(ownerRef: string): Promise<SimulationSnapshot[]> {
    if (!this.repo) return [];
    return this.repo.listByOwner(ownerRef);
  }
}
