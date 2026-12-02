import type {BrokerType} from '../../projects/frontend/options-ui/src/types.js';
// A new or missing UI variant breaks this exhaustive independent consumer.
const variants:Record<BrokerType,true>={ALPACA_PAPER:true,WEBULL_PAPER:true,IBKR_GATEWAY:true,IBKR_TWS:true};
// @ts-expect-error An unsupported broker must remain outside the closed catalog.
const unsupported:BrokerType='UNAPPROVED_BROKER';
void variants;void unsupported;
