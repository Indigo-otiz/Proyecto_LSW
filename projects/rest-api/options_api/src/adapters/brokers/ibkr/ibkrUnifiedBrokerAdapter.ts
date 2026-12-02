import type {
  BrokerAdapterPort,
  BrokerCredentials,
  BrokerAccountSnapshot,
  BrokerPreflightResult,
  BrokerOrderSubmissionResult,
  BrokerOrderStatusResult,
  BrokerOrderIntent,
  BrokerPosition,
  BrokerListedOrder,
  BrokerReadPort,
  BrokerProvenance,
} from '@sixseven/contracts';
import { IbkrGatewayBrokerAdapter } from './ibkrGatewayAdapter.js';
import { IbkrTwsBrokerAdapter } from './ibkrTwsBrokerAdapter.js';

export class IbkrChannelRequiredError extends Error {
  readonly code = 'IBKR_CHANNEL_REQUIRED';
  constructor() { super('IBKR_CHANNEL_REQUIRED: elija TWS o Client Portal Gateway.'); }
}

export interface IbkrUnifiedBrokerAdapterOptions {
  twsAdapter?: IbkrTwsBrokerAdapter | undefined;
  gatewayAdapter?: IbkrGatewayBrokerAdapter | undefined;
}

export class IbkrUnifiedBrokerAdapter implements BrokerAdapterPort, BrokerReadPort {
  readonly brokerId = 'IBKR' as const;
  readonly twsAdapter: IbkrTwsBrokerAdapter;
  readonly gatewayAdapter: IbkrGatewayBrokerAdapter;

  constructor(options: IbkrUnifiedBrokerAdapterOptions = {}) {
    this.twsAdapter = options.twsAdapter ?? new IbkrTwsBrokerAdapter();
    this.gatewayAdapter = options.gatewayAdapter ?? new IbkrGatewayBrokerAdapter();
  }

  /** El canal lo elige el usuario (`ibkrChannel`); nunca se adivina por puerto, URL o texto. */
  public resolveTarget(credentials: BrokerCredentials): BrokerAdapterPort & BrokerReadPort {
    if (credentials.ibkrChannel === 'GATEWAY') return this.gatewayAdapter;
    if (credentials.ibkrChannel === 'TWS') return this.twsAdapter;
    throw new IbkrChannelRequiredError();
  }

  async getAccount(credentials: BrokerCredentials): Promise<BrokerAccountSnapshot> {
    return this.resolveTarget(credentials).getAccount(credentials);
  }

  async preflightOrder(
    intent: BrokerOrderIntent,
    credentials: BrokerCredentials
  ): Promise<BrokerPreflightResult> {
    return this.resolveTarget(credentials).preflightOrder(intent, credentials);
  }

  async submitOrder(
    intent: BrokerOrderIntent,
    credentials: BrokerCredentials
  ): Promise<BrokerOrderSubmissionResult> {
    return this.resolveTarget(credentials).submitOrder(intent, credentials);
  }

  async getOrderStatus(
    clientOrderId: string,
    credentials: BrokerCredentials,
    brokerOrderId?: string | null
  ): Promise<BrokerOrderStatusResult> {
    return this.resolveTarget(credentials).getOrderStatus(clientOrderId, credentials, brokerOrderId);
  }

  async cancelOrder(
    brokerOrderId: string,
    credentials: BrokerCredentials
  ): Promise<boolean> {
    return this.resolveTarget(credentials).cancelOrder(brokerOrderId, credentials);
  }

  async getPositions(credentials: BrokerCredentials): Promise<{ provenance: BrokerProvenance; positions: BrokerPosition[] }> {
    return this.resolveTarget(credentials).getPositions(credentials);
  }

  async listOrders(credentials: BrokerCredentials): Promise<{ provenance: BrokerProvenance; orders: BrokerListedOrder[] }> {
    return this.resolveTarget(credentials).listOrders(credentials);
  }
}
