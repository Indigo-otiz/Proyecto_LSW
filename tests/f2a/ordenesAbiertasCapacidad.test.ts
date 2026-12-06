// Órdenes abiertas de IBKR y Webull: ya no invalidan la capacidad; reservan colateral/efectivo. Sin brokers reales.
import { describe, expect, it } from 'vitest';
import { ibkrToReads, webullToReads } from '../../projects/rest-api/options_api/src/services/f2a/brokerPreflightReaders.js';
import { computeAlpacaCapacity } from '../../projects/rest-api/options_api/src/services/brokers/alpacaCapacity.js';

const cap = (reads: any) => computeAlpacaCapacity(reads, 'IWM', { normalizeOpenOptionOrders: true });
const ibkrAccount = { accountId: 'DU1', currency: 'USD', TotalCashValue: '100000.00' };
const gOOGLput = { action: 'SELL', secType: 'OPT', symbol: 'GOOGL', lastTradeDateOrContractMonth: '20270108', right: 'P', strike: 265, totalQuantity: 1, filled: 0, status: 'PreSubmitted', orderType: 'LMT', lmtPrice: 5.17, currency: 'USD', multiplier: '100' };
const aaplBuy = { action: 'BUY', secType: 'STK', symbol: 'AAPL', totalQuantity: 1, filled: 0, status: 'Submitted', orderType: 'LMT', lmtPrice: 345, currency: 'USD', multiplier: '' };

describe('IBKR · órdenes abiertas', () => {
  it('venta de put y compra de acciones a límite reservan colateral y efectivo', () => {
    const c = cap(ibkrToReads({ account: ibkrAccount, positions: { items: [] }, orders: { items: [gOOGLput, aaplBuy] } }));
    expect(c.obligationsKnown).toBe(true);
    expect(c.reserveCents).toBe(26_500_00 + 345_00);
    expect(c.cashCents).toBe(100_000_00 - 26_845_00);
  });
  it('una orden a mercado o una venta de acciones sigue bloqueando', () => {
    const market = { ...aaplBuy, orderType: 'MKT', lmtPrice: null };
    expect(cap(ibkrToReads({ account: ibkrAccount, positions: { items: [] }, orders: { items: [market] } })).obligationsKnown).toBe(false);
    const sell = { ...aaplBuy, action: 'SELL' };
    expect(cap(ibkrToReads({ account: ibkrAccount, positions: { items: [] }, orders: { items: [sell] } })).obligationsKnown).toBe(false);
  });
  it('sin divisa USD explícita o con multiplicador distinto de 100 bloquea (no reserva una cifra equivocada)', () => {
    const reads = (o: any) => cap(ibkrToReads({ account: ibkrAccount, positions: { items: [] }, orders: { items: [o] } })).obligationsKnown;
    expect(reads({ ...aaplBuy, currency: 'KWD', totalQuantity: 1000, lmtPrice: 1 })).toBe(false);
    expect(reads({ ...aaplBuy, currency: '' })).toBe(false);
    expect(reads({ ...aaplBuy, currency: undefined })).toBe(false);
    expect(reads({ ...gOOGLput, multiplier: '10' })).toBe(false);
    expect(reads({ ...gOOGLput, multiplier: '' })).toBe(false);
    expect(reads({ ...gOOGLput, currency: 'EUR' })).toBe(false);
  });
  it('las órdenes terminales no cuentan', () => {
    const c = cap(ibkrToReads({ account: ibkrAccount, positions: { items: [] }, orders: { items: [{ ...gOOGLput, status: 'Cancelled' }] } }));
    expect(c.obligationsKnown).toBe(true);
    expect(c.reserveCents).toBe(0);
  });
});

describe('Webull · órdenes abiertas (envoltorio { combo_type, orders:[...] })', () => {
  const account = { accountNumber: 'DEL1', currency: 'USD', cashCents: 100_000_00 };
  const wrap = (...orders: any[]) => ({ combo_type: 'NORMAL', orders });
  const optionSell = {
    client_order_id: 'c1', order_id: 'o1', combo_type: 'NORMAL', entrust_type: 'QTY', instrument_type: 'OPTION', side: 'SELL', order_type: 'LIMIT', status: 'SUBMITTED',
    total_quantity: '1', filled_quantity: '0', limit_price: '3.16', position_intent: 'SELL_TO_OPEN', symbol: 'IWM',
    legs: [{ side: 'SELL', quantity: '1', symbol: 'IWM', instrument_type: 'OPTION', option_type: 'PUT', strike_price: '264.0', option_expire_date: '2027-01-08', option_contract_multiplier: '100' }],
  };
  const stockBuy = { combo_type: 'NORMAL', entrust_type: 'QTY', instrument_type: 'EQUITY', side: 'BUY', order_type: 'LIMIT', status: 'SUBMITTED', total_quantity: '2', filled_quantity: '0', limit_price: '180.00', symbol: 'AAPL' };
  const reads = (orders: any[]) => webullToReads({ account, positions: [], orders });

  it('una venta de put reserva su colateral', () => {
    const c = cap(reads([wrap(optionSell)]));
    expect(c.obligationsKnown).toBe(true);
    expect(c.reserveCents).toBe(264_00 * 100);
  });
  it('una compra de acciones a límite reserva efectivo', () => {
    const c = cap(reads([wrap(stockBuy)]));
    expect(c.obligationsKnown).toBe(true);
    expect(c.reserveCents).toBe(360_00);
  });
  it('estrategias combinadas, patas múltiples o formas desconocidas siguen bloqueando', () => {
    expect(cap(reads([{ combo_type: 'OTO', orders: [stockBuy] }])).obligationsKnown).toBe(false);
    expect(cap(reads([wrap({ ...optionSell, legs: [...optionSell.legs, ...optionSell.legs] })])).obligationsKnown).toBe(false);
    expect(cap(reads([{ id: 1 }])).obligationsKnown).toBe(false);
  });
  it('las órdenes terminales no cuentan', () => {
    expect(cap(reads([wrap({ ...optionSell, status: 'FILLED' })])).reserveCents).toBe(0);
  });
  it('si la cantidad de la pata y la total no coinciden, bloquea (no infravalora la reserva)', () => {
    const mismatch = { ...optionSell, total_quantity: '3', legs: [{ ...optionSell.legs[0], quantity: '1' }] };
    expect(cap(reads([wrap(mismatch)])).obligationsKnown).toBe(false);
    const equal = { ...optionSell, total_quantity: '3', legs: [{ ...optionSell.legs[0], quantity: '3' }] };
    expect(cap(reads([wrap(equal)])).reserveCents).toBe(3 * 264_00 * 100);
  });
  it('sin combo_type o entrust_type explícitos, bloquea (esquema sin contrastar con una orden real)', () => {
    const { combo_type: _c, ...noCombo } = stockBuy as any;
    expect(cap(reads([{ orders: [noCombo] }])).obligationsKnown).toBe(false);
    const { entrust_type: _e, ...noEntrust } = stockBuy as any;
    expect(cap(reads([wrap(noEntrust)])).obligationsKnown).toBe(false);
  });
  it('un multiplicador de opción distinto de 100 bloquea', () => {
    expect(cap(reads([wrap({ ...optionSell, legs: [{ ...optionSell.legs[0], option_contract_multiplier: '10' }] })])).obligationsKnown).toBe(false);
  });
});

describe('reserva de compras de acciones: redondeo hacia arriba', () => {
  it('con precios de sub-centavo nunca se infravalora la reserva', () => {
    const c = cap(ibkrToReads({ account: ibkrAccount, positions: { items: [] }, orders: { items: [{ ...aaplBuy, totalQuantity: 3, lmtPrice: 10.003 }] } }));
    expect(c.obligationsKnown).toBe(true);
    expect(c.reserveCents).toBe(3001); // 3 x 10.003 = 30.009 USD = 3000.9 centavos -> 3001
  });
});
