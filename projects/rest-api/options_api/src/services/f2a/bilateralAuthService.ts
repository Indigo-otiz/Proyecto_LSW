import {UNCONFIGURED_SHARED_PERSISTENCE,type SharedPersistencePort,type ListedOrder} from './sharedPersistencePort.js';
import crypto from 'node:crypto';
import type {
  BilateralSession,
  CreateBilateralSessionInput,
} from '@sixseven/contracts';
import type { F2ABilateralSessionRepositoryPort } from '../../repositories/f2a/ports.js';

export class BilateralAuthService {
  constructor(private readonly repository: F2ABilateralSessionRepositoryPort, private readonly persistence: SharedPersistencePort = UNCONFIGURED_SHARED_PERSISTENCE) {}

  registerBilateral(...args: Parameters<SharedPersistencePort['registerBilateral']>) { return this.persistence.registerBilateral(...args); }
  loginUser(...args: Parameters<SharedPersistencePort['loginUser']>) { return this.persistence.loginUser(...args); }
  getUserBrokerAccounts(...args: Parameters<SharedPersistencePort['getUserBrokerAccounts']>) { return this.persistence.getUserBrokerAccounts(...args); }
  addBrokerAccount(...args: Parameters<SharedPersistencePort['addBrokerAccount']>) { return this.persistence.addBrokerAccount(...args); }
  deleteBrokerAccount(...args: Parameters<SharedPersistencePort['deleteBrokerAccount']>) { return this.persistence.deleteBrokerAccount(...args); }
  clearDefaultBrokerAccounts(...args: Parameters<SharedPersistencePort['clearDefaultBrokerAccounts']>) { return this.persistence.clearDefaultBrokerAccounts(...args); }
  seedDemoBrokerAccounts(...args: Parameters<SharedPersistencePort['seedDemoBrokerAccounts']>) { return this.persistence.seedDemoBrokerAccounts(...args); }

  async createSession(input: CreateBilateralSessionInput): Promise<BilateralSession> {
    const sessionId = crypto.randomUUID();
    const token = crypto.randomBytes(24).toString('hex');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000); // 24 hours

    const session: BilateralSession = {
      sessionId,
      traderId: input.traderId,
      bilateralToken: token,
      allowedBrokers: ['ALPACA_PAPER', 'WEBULL_PAPER', 'IBKR_GATEWAY'],
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      isActive: true,
    };

    return this.repository.createSession(session);
  }

  async verifySession(sessionId: string, token: string): Promise<{ valid: boolean; session?: BilateralSession; reason?: string }> {
    const session = await this.repository.findSessionById(sessionId);
    if (!session) {
      return { valid: false, reason: 'SESION_NO_ENCONTRADA' };
    }

    if (!session.isActive) {
      return { valid: false, reason: 'SESION_REVOCADA' };
    }

    if (new Date(session.expiresAt).getTime() < Date.now()) {
      return { valid: false, reason: 'SESION_EXPIRADA' };
    }

    if (session.bilateralToken !== token) {
      return { valid: false, reason: 'TOKEN_INVALIDO' };
    }

    return { valid: true, session };
  }

  async getSession(sessionId: string): Promise<BilateralSession | null> {
    return this.repository.findSessionById(sessionId);
  }

  async revokeSession(sessionId: string): Promise<boolean> {
    return this.repository.invalidateSession(sessionId);
  }
}
