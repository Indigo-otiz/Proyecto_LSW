export const THETA_CONVENTION = {
direction:'ADVANCE_VALUATION_DATE_ONE_CALENDAR_DAY',
heldConstant:['spot','volatilityAnnual','riskFreeRateAnnual','dividendYieldAnnual','expirationAt'],
timeToExpiryChangeYears:-1/365,
boundary:'MODEL_DEFINED_WHEN_DAY_CROSSES_EXPIRATION'
} as const;
