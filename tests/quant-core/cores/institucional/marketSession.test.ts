import { describe, expect, it } from 'vitest';
import {
  marketCloseOf,
  marketOpenOf,
  referenceSessionOf,
} from '../../../../projects/packages/quant-core/src/cores/institucional/input.js';

const iso = (instant: number) => new Date(instant).toISOString();

describe('C05 sesión bursátil — apertura regular (INS-13)', () => {
  it('resuelve 09:30 de Nueva York en horario de verano (EDT) como 13:30Z', () => {
    expect(iso(marketOpenOf('2026-07-15'))).toBe('2026-07-15T13:30:00.000Z');
  });

  it('resuelve 09:30 de Nueva York en horario de invierno (EST) como 14:30Z', () => {
    expect(iso(marketOpenOf('2026-01-15'))).toBe('2026-01-15T14:30:00.000Z');
    // El día de la medición real que originó el Change ya estaba en horario de invierno.
    expect(iso(marketOpenOf('2026-11-24'))).toBe('2026-11-24T14:30:00.000Z');
  });

  it.each([
    ['víspera del cambio a horario de verano', '2026-03-07'],
    ['día del cambio a horario de verano', '2026-03-08'],
    ['día siguiente al cambio', '2026-03-09'],
    ['víspera del regreso a horario de invierno', '2026-10-31'],
    ['día del regreso a horario de invierno', '2026-11-01'],
    ['día siguiente al regreso', '2026-11-02'],
    ['mitad de verano', '2026-07-15'],
    ['mitad de invierno', '2026-01-15'],
  ])('la apertura siempre precede al cierre del mismo día: %s', (_nombre, fecha) => {
    const open = marketOpenOf(fecha);
    const close = marketCloseOf(fecha);
    expect(Number.isFinite(open)).toBe(true);
    expect(open).toBeLessThan(close);
    // La sesión regular dura seis horas y media exactas cuando no hay cierre anticipado.
    expect(close - open).toBe(6.5 * 60 * 60 * 1000);
  });
});

describe('C05 sesión de referencia (INS-07, INS-13)', () => {
  it('con la sesión abierta, la referencia es esa misma sesión', () => {
    // Martes 2026-11-24, 15:00Z = 10:00 en Nueva York (EST): dentro del horario regular.
    expect(referenceSessionOf('2026-11-24T15:00:00.000Z')).toEqual({ date: '2026-11-24', isOpen: true });
  });

  it('tras el cierre, la referencia es la sesión que acaba de cerrar', () => {
    // El instante real de la medición que originó el Change: 23:55 del martes en Nueva York.
    expect(referenceSessionOf('2026-11-25T04:55:00.000Z')).toEqual({ date: '2026-11-24', isOpen: false });
    expect(referenceSessionOf('2026-11-24T21:00:00.000Z')).toEqual({ date: '2026-11-24', isOpen: false });
  });

  it('antes de la apertura, la referencia es la sesión hábil anterior', () => {
    // Miércoles 2026-11-25 a las 12:00Z = 07:00 en Nueva York, antes de abrir.
    expect(referenceSessionOf('2026-11-25T12:00:00.000Z')).toEqual({ date: '2026-11-24', isOpen: false });
  });

  it('en fin de semana, la referencia es el viernes anterior', () => {
    expect(referenceSessionOf('2026-11-21T18:00:00.000Z')).toEqual({ date: '2026-11-20', isOpen: false });
    expect(referenceSessionOf('2026-11-22T18:00:00.000Z')).toEqual({ date: '2026-11-20', isOpen: false });
  });

  it('el lunes de madrugada retrocede hasta el viernes, saltando el fin de semana', () => {
    // Lunes 2026-11-23 a las 11:00Z = 06:00 en Nueva York, antes de abrir.
    expect(referenceSessionOf('2026-11-23T11:00:00.000Z')).toEqual({ date: '2026-11-20', isOpen: false });
  });

  it('la apertura es inclusiva y el cierre exclusivo', () => {
    const abre = marketOpenOf('2026-11-24');
    const cierra = marketCloseOf('2026-11-24');
    expect(referenceSessionOf(new Date(abre).toISOString()).isOpen).toBe(true);
    expect(referenceSessionOf(new Date(abre - 1).toISOString()).isOpen).toBe(false);
    expect(referenceSessionOf(new Date(cierra - 1).toISOString()).isOpen).toBe(true);
    expect(referenceSessionOf(new Date(cierra).toISOString()).isOpen).toBe(false);
  });

  it('también resuelve en horario de verano', () => {
    expect(referenceSessionOf('2026-07-15T15:00:00.000Z')).toEqual({ date: '2026-07-15', isOpen: true });
    expect(referenceSessionOf('2026-07-13T12:00:00.000Z')).toEqual({ date: '2026-07-10', isOpen: false });
  });
});

describe('C05 sesión bursátil — calendario NYSE 2026–2027 (INS-13-C)', () => {
  it('Acción de Gracias 2026-11-26 no es sesión: la referencia es el 25 y el mercado figura cerrado', () => {
    expect(referenceSessionOf('2026-11-26T15:00:00.000Z')).toEqual({ date: '2026-11-25', isOpen: false });
    expect(referenceSessionOf('2026-11-26T20:30:00.000Z')).toEqual({ date: '2026-11-25', isOpen: false });
  });
  it('el viernes 2026-11-27 cierra a las 13:00 ET (18:00Z) y deja de estar abierto después', () => {
    expect(iso(marketCloseOf('2026-11-27'))).toBe('2026-11-27T18:00:00.000Z');
    expect(referenceSessionOf('2026-11-27T17:59:00.000Z')).toEqual({ date: '2026-11-27', isOpen: true });
    expect(referenceSessionOf('2026-11-27T18:00:00.000Z')).toEqual({ date: '2026-11-27', isOpen: false });
  });
  it('un lunes posterior a un festivo retrocede al viernes hábil (2026-01-19 → 2026-01-16)', () => {
    expect(referenceSessionOf('2026-01-19T15:00:00.000Z')).toEqual({ date: '2026-01-16', isOpen: false });
    expect(referenceSessionOf('2026-01-20T13:00:00.000Z')).toEqual({ date: '2026-01-16', isOpen: false });
  });
  it('Navidad y su víspera: 12-24 cierra 13:00 ET (18:00Z) y 12-25 no es sesión', () => {
    expect(iso(marketCloseOf('2026-12-24'))).toBe('2026-12-24T18:00:00.000Z');
    expect(referenceSessionOf('2026-12-25T15:00:00.000Z')).toEqual({ date: '2026-12-24', isOpen: false });
  });
  it('un día normal conserva el cierre regular y fuera de la cobertura rige el horario regular', () => {
    expect(iso(marketCloseOf('2026-11-25'))).toBe('2026-11-25T21:00:00.000Z');
    expect(iso(marketCloseOf('2028-11-24'))).toBe('2028-11-24T21:00:00.000Z');
    expect(referenceSessionOf('2028-01-17T15:00:00.000Z')).toEqual({ date: '2028-01-17', isOpen: true });
  });
});
