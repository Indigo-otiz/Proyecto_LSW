// Existing private Core facade shares its computational policy with the schema.
// No runtime API/order changes; contracts remain independent of Core.
export { finiteExpiryAmount as finiteAmount, mapExpiryAmount as mapAmount,
  scaleExpiryAmount as scaleAmount, sumExpiryAmounts as sumAmounts } from '@sixseven/contracts/quant';
