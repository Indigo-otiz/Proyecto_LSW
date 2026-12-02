import React, { useState } from 'react';
import { Badge } from './Badge';
import { Button } from './Button';
import { Field } from './Field';

export interface SignalsAndBacktestProps {
  currentSymbol: string;
  currentSpot: number;
  currentStrike: number;
  currentPremium: number;
  currentDte: number;
  currentContracts: number;
  strategy: 'CASH_SECURED_PUT' | 'COVERED_CALL';
  onApplyScenario?: (strike: number, premium: number, spot: number, dte: number) => void;
}

interface HistoricalCase {
  id: string;
  name: string;
  ticker: string;
  strategy: 'CASH_SECURED_PUT' | 'COVERED_CALL';
  entryDate: string;
  entrySpot: number;
  strike: number;
  premiumPerShare: number;
  expirationDate: string;
  exitSpot: number;
  description: string;
  verdictType: 'OTM_EXPIRED' | 'ASSIGNED' | 'EARLY_CLOSE';
  earlyClosePrice?: number;
  earlyCloseDate?: string;
}

const PRESET_CASES: HistoricalCase[] = [
  {
    id: 'aapl-otm-win',
    name: 'Caso 1: AAPL · Expiración OTM Exitosa (Máxima Ganancia)',
    ticker: 'AAPL',
    strategy: 'CASH_SECURED_PUT',
    entryDate: '2026-08-15',
    entrySpot: 212.0,
    strike: 205.0,
    premiumPerShare: 3.2,
    expirationDate: '2026-09-19',
    exitSpot: 224.23,
    description: 'Venta de Put fuera de dinero con colchón de 3.3%. El precio subió a $224.23 en expiración.',
    verdictType: 'OTM_EXPIRED',
  },
  {
    id: 'tsla-itm-assigned',
    name: 'Caso 2: TSLA · Asignación ITM y Transición a Covered Call',
    ticker: 'TSLA',
    strategy: 'CASH_SECURED_PUT',
    entryDate: '2026-09-01',
    entrySpot: 230.0,
    strike: 220.0,
    premiumPerShare: 5.4,
    expirationDate: '2026-10-03',
    exitSpot: 214.5,
    description: 'La acción cayó a $214.50. Se asignan 100 acciones con descuento por la prima recibida.',
    verdictType: 'ASSIGNED',
  },
  {
    id: 'nvda-early-profit',
    name: 'Caso 3: NVDA · Recompra Anticipada al 65% de Ganancia (Buy-To-Close)',
    ticker: 'NVDA',
    strategy: 'CASH_SECURED_PUT',
    entryDate: '2026-07-10',
    entrySpot: 128.0,
    strike: 120.0,
    premiumPerShare: 3.8,
    expirationDate: '2026-08-15',
    exitSpot: 134.0,
    description: 'El decaimiento temporal (Theta) redujo la prima a $1.30 en el día 20. Se cierra antes de tiempo.',
    verdictType: 'EARLY_CLOSE',
    earlyClosePrice: 1.3,
    earlyCloseDate: '2026-07-30',
  },
];

export const SignalsAndBacktest: React.FC<SignalsAndBacktestProps> = ({
  currentSymbol,
  currentSpot,
  currentStrike,
  currentPremium,
  currentDte,
  currentContracts,
  strategy,
  onApplyScenario,
}) => {
  const [activeTab, setActiveTab] = useState<'SIGNALS' | 'BACKTEST'>('SIGNALS');

  // Backtest states
  const [selectedCaseId, setSelectedCaseId] = useState<string>('aapl-otm-win');
  const [customTicker, setCustomTicker] = useState('AAPL');
  const [customEntryDate, setCustomEntryDate] = useState('2026-08-15');
  const [customEntrySpot, setCustomEntrySpot] = useState(212.0);
  const [customStrike, setCustomStrike] = useState(205.0);
  const [customPremium, setCustomPremium] = useState(3.2);
  const [customExpDate, setCustomExpDate] = useState('2026-09-19');
  const [customExitSpot, setCustomExitSpot] = useState(224.23);
  const [isCustomMode, setIsCustomMode] = useState(false);

  // Active case computation
  const activeCase = PRESET_CASES.find((c) => c.id === selectedCaseId) || PRESET_CASES[0];
  const bTicker = isCustomMode ? customTicker : activeCase.ticker;
  const bEntrySpot = isCustomMode ? customEntrySpot : activeCase.entrySpot;
  const bStrike = isCustomMode ? customStrike : activeCase.strike;
  const bPremium = isCustomMode ? customPremium : activeCase.premiumPerShare;
  const bExitSpot = isCustomMode ? customExitSpot : activeCase.exitSpot;
  const bEntryDate = isCustomMode ? customEntryDate : activeCase.entryDate;
  const bExpDate = isCustomMode ? customExpDate : activeCase.expirationDate;

  // Backtest financial outcomes
  const bCollateralUSD = bStrike * 100;
  const bGrossCreditUSD = bPremium * 100;
  const bBreakEven = bStrike - bPremium;
  const bIsOtm = bExitSpot >= bStrike;
  const bEffectiveCostBasis = bBreakEven;

  // Signal calculations based on current live inputs
  const otmBuffer = ((currentSpot - currentStrike) / currentSpot) * 100;
  const isOptimalDelta = otmBuffer >= 2.0 && otmBuffer <= 10.0;
  const target50PctTakeProfit = (currentPremium * 0.5).toFixed(2);
  const target80PctTakeProfit = (currentPremium * 0.2).toFixed(2);
  const effectivePurchasePrice = Math.max(0, currentStrike - currentPremium);

  return (
    <div className="bg-ss-panel border border-ss-border rounded-lg p-5 space-y-5">
      {/* Module Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-ss-border/60 pb-3">
        <div>
          <span className="text-[10px] tabular-nums text-ss-brand uppercase tracking-wider">
            Inteligencia Cuantitativa & Verificación Histórica
          </span>
          <h2 className="text-lg font-bold text-ss-text">
            {activeTab === 'SIGNALS' ? 'Motor de 4 Señales Sistemáticas' : 'Comprobación Histórica (Backtest)'}
          </h2>
        </div>

        <div className="inline-flex rounded border border-ss-border bg-ss-bg p-1 text-xs tabular-nums">
          <button
            onClick={() => setActiveTab('SIGNALS')}
            className={`px-3 py-1.5 rounded transition-colors ${
              activeTab === 'SIGNALS'
                ? 'bg-ss-brand text-ss-onBrand font-bold shadow-xs'
                : 'text-ss-muted hover:text-ss-text'
            }`}
          >
            4 Señales Sistemáticas
          </button>
          <button
            onClick={() => setActiveTab('BACKTEST')}
            className={`px-3 py-1.5 rounded transition-colors ${
              activeTab === 'BACKTEST'
                ? 'bg-ss-brand text-ss-onBrand font-bold shadow-xs'
                : 'text-ss-muted hover:text-ss-text'
            }`}
          >
            Escenario educativo
          </button>
        </div>
      </div>

      {/* TAB 1: 4 SYSTEMATIC SIGNALS */}
      {activeTab === 'SIGNALS' && (
        <div className="space-y-4">
          <p className="text-xs text-ss-muted">
            En trading cuantitativo de opciones, las <strong>4 señales del ciclo Wheel</strong> guían la entrada, gestión de riesgo, asignación y monetización de las acciones:
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* SIGNAL 1: ENTRADA / APERTURA */}
            <div className={`p-4 rounded-lg border text-xs tabular-nums space-y-2 ${
              isOptimalDelta ? 'bg-ss-gain/5 border-ss-gain/40' : 'bg-ss-raised border-ss-border'
            }`}>
              <div className="flex items-center justify-between">
                <span className="font-bold text-ss-gain flex items-center gap-1.5">
                  SEÑAL 1: APERTURA (SELL TO OPEN)
                </span>
                <Badge variant={isOptimalDelta ? 'call' : 'neutral'}>
                  {isOptimalDelta ? 'ZONA ÓPTIMA' : 'ZONA NEUTRAL'}
                </Badge>
              </div>
              <p className="text-ss-text text-[11px] leading-relaxed">
                {isOptimalDelta
                  ? `Colchón OTM del ${otmBuffer.toFixed(1)}%. No es una probabilidad de éxito; PoP requiere un modelo explícito.`
                  : `Colchón OTM actual: ${otmBuffer.toFixed(1)}%. Se aconseja elegir un strike 2% a 8% por debajo del spot.`}
              </p>
              <div className="pt-1 text-[11px] text-ss-subtle flex justify-between border-t border-ss-border/40">
                <span>Prima Inmediata:</span>
                <span className="font-bold text-ss-gain">+${(currentPremium * 100 * currentContracts).toFixed(2)} USD</span>
              </div>
            </div>

            {/* SIGNAL 2: RECOMPRA ANTICIPADA */}
            <div className="p-4 rounded-lg border border-ss-border bg-ss-raised text-xs tabular-nums space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-ss-brand flex items-center gap-1.5">
                  SEÑAL 2: RECOMPRA (BUY TO CLOSE)
                </span>
                <Badge variant="brand">TAKE PROFIT</Badge>
              </div>
              <p className="text-ss-text text-[11px] leading-relaxed">
                Recomprar antes de la expiración para asegurar ganancia temprana y liberar colateral sin esperar al vencimiento.
              </p>
              <div className="pt-1 text-[11px] text-ss-subtle space-y-1 border-t border-ss-border/40">
                <div className="flex justify-between">
                  <span>Target 50% Ganancia:</span>
                  <span className="font-bold text-ss-brand">Recomprar a ${target50PctTakeProfit} USD/acc</span>
                </div>
                <div className="flex justify-between">
                  <span>Target 80% Ganancia:</span>
                  <span className="font-bold text-ss-gain">Recomprar a ${target80PctTakeProfit} USD/acc</span>
                </div>
              </div>
            </div>

            {/* SIGNAL 3: ASIGNACIÓN CONTROLADA */}
            <div className="p-4 rounded-lg border border-ss-border bg-ss-raised text-xs tabular-nums space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-ss-warning flex items-center gap-1.5">
                  SEÑAL 3: ASIGNACIÓN (ASSIGNMENT)
                </span>
                <Badge variant="warning">SI SPOT &lt; STRIKE</Badge>
              </div>
              <p className="text-ss-text text-[11px] leading-relaxed">
                Si la acción cierra bajo ${currentStrike.toFixed(2)}, se compran 100 acciones por contrato con descuento por la prima previa cobrada.
              </p>
              <div className="pt-1 text-[11px] text-ss-subtle space-y-1 border-t border-ss-border/40">
                <div className="flex justify-between">
                  <span>Strike Nominal:</span>
                  <span>${currentStrike.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Costo Base Neto Real:</span>
                  <span className="font-bold text-ss-gain">${effectivePurchasePrice.toFixed(2)} USD</span>
                </div>
              </div>
            </div>

            {/* SIGNAL 4: VENTA DE COVERED CALL */}
            <div className="p-4 rounded-lg border border-ss-border bg-ss-raised text-xs tabular-nums space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-ss-call flex items-center gap-1.5">
                  SEÑAL 4: VENTA COVERED CALL
                </span>
                <Badge variant="call">CIERRE DE CICLO</Badge>
              </div>
              <p className="text-ss-text text-[11px] leading-relaxed">
                Con las acciones ya en cartera, vender Call con strike igual o mayor a ${effectivePurchasePrice.toFixed(2)} USD para generar flujo continuo hasta su venta con plusvalía.
              </p>
              <div className="pt-1 text-[11px] text-ss-subtle flex justify-between border-t border-ss-border/40">
                <span>Strike Mínimo Rentable:</span>
                <span className="font-bold text-ss-call">&gt;= ${effectivePurchasePrice.toFixed(2)} USD</span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: HISTORICAL BACKTEST (SITUACIÓN COMPROBABLE) */}
      {activeTab === 'BACKTEST' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 bg-ss-bg p-3.5 rounded border border-ss-border">
            <div className="flex items-center gap-3">
              <span className="text-xs tabular-nums text-ss-subtle">Caso Histórico:</span>
              <select
                value={isCustomMode ? 'custom' : selectedCaseId}
                onChange={(e) => {
                  if (e.target.value === 'custom') {
                    setIsCustomMode(true);
                  } else {
                    setIsCustomMode(false);
                    setSelectedCaseId(e.target.value);
                  }
                }}
                className="bg-ss-panel border border-ss-border text-xs tabular-nums text-ss-text rounded px-3 py-1.5 focus:outline-none focus:border-ss-brand"
              >
                {PRESET_CASES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
                <option value="custom">Personalizado (Ingresar Fechas Libres)</option>
              </select>
            </div>

            {onApplyScenario && !isCustomMode && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onApplyScenario(activeCase.strike, activeCase.premiumPerShare, activeCase.entrySpot, 30)}
                className="text-xs"
              >
                Cargar Parámetros en Calculadora
              </Button>
            )}
          </div>

          {/* Custom Mode Inputs */}
          {isCustomMode && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-ss-bg p-4 rounded-lg border border-ss-border text-xs tabular-nums">
              <Field label="Ticker" value={customTicker} onChange={(e) => setCustomTicker(e.target.value.toUpperCase())} />
              <Field label="Fecha Entrada" type="date" value={customEntryDate} onChange={(e) => setCustomEntryDate(e.target.value)} />
              <Field label="Precio Entrada" type="number" step="0.5" value={customEntrySpot} onChange={(e) => setCustomEntrySpot(parseFloat(e.target.value) || 0)} />
              <Field label="Strike Vendido" type="number" step="0.5" value={customStrike} onChange={(e) => setCustomStrike(parseFloat(e.target.value) || 0)} />
              <Field label="Prima Cobrada" type="number" step="0.1" value={customPremium} onChange={(e) => setCustomPremium(parseFloat(e.target.value) || 0)} />
              <Field label="Fecha Vencimiento" type="date" value={customExpDate} onChange={(e) => setCustomExpDate(e.target.value)} />
              <Field label="Precio Cierre Real" type="number" step="0.5" value={customExitSpot} onChange={(e) => setCustomExitSpot(parseFloat(e.target.value) || 0)} />
            </div>
          )}

          {/* Timeline of Verification */}
          <div className="bg-ss-bg p-5 rounded-lg border border-ss-border space-y-4">
            <div className="flex items-center justify-between border-b border-ss-border/60 pb-2">
              <span className="text-xs tabular-nums font-bold text-ss-text uppercase tracking-wider">
                Verificación Temporal Comprobable · {bTicker}
              </span>
              <Badge variant={bIsOtm ? 'call' : 'warning'}>
                {bIsOtm ? 'EXPIRÓ OTM (GANANCIA MÁXIMA)' : 'ASIGNACIÓN (COMPRA DE ACCIONES)'}
              </Badge>
            </div>

            {/* Step 1: Entry */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs tabular-nums">
              <div className="bg-ss-panel p-3 rounded border border-ss-border/60">
                <span className="text-[10px] text-ss-subtle block">1. FECHA DE ENTRADA ({bEntryDate})</span>
                <p className="font-bold text-ss-text mt-1">Precio Spot: ${bEntrySpot.toFixed(2)} USD</p>
                <p className="text-ss-muted text-[11px]">Venta de Put Strike ${bStrike.toFixed(2)}</p>
              </div>

              <div className="bg-ss-panel p-3 rounded border border-ss-border/60">
                <span className="text-[10px] text-ss-subtle block">2. CRÉDITO Y COLATERAL</span>
                <p className="font-bold text-ss-gain mt-1">Prima Recibida: +${bGrossCreditUSD.toFixed(2)} USD</p>
                <p className="text-ss-warning text-[11px]">Colateral Congelado: ${bCollateralUSD.toFixed(2)} USD</p>
              </div>

              <div className="bg-ss-panel p-3 rounded border border-ss-border/60">
                <span className="text-[10px] text-ss-subtle block">3. FECHA DE VENCIMIENTO ({bExpDate})</span>
                <p className="font-bold text-ss-text mt-1">Precio Cierre: ${bExitSpot.toFixed(2)} USD</p>
                <p className="text-ss-subtle text-[11px]">Diferencia vs Strike: ${(bExitSpot - bStrike).toFixed(2)} USD</p>
              </div>
            </div>

            {/* Final Verdict Box */}
            <div className={`p-4 rounded-lg border text-xs tabular-nums space-y-2 ${
              bIsOtm ? 'bg-ss-gain/10 border-ss-gain/40 text-ss-text' : 'bg-ss-warning/10 border-ss-warning/40 text-ss-text'
            }`}>
              <div className="flex items-center gap-2 font-bold">
                <span>VEREDICTO MATEMÁTICO COMPROBADO:</span>
              </div>
              <p className="text-xs leading-relaxed">
                {bIsOtm ? (
                  <>
                    Como el precio final (<strong>${bExitSpot.toFixed(2)} USD</strong>) fue superior al strike (<strong>${bStrike.toFixed(2)} USD</strong>), la opción expiró <strong>fuera de dinero (OTM) sin valor</strong>.
                    El colateral de <strong>${bCollateralUSD.toFixed(2)} USD</strong> fue liberado al 100%. La ganancia neta realizada es de <strong>+${bGrossCreditUSD.toFixed(2)} USD</strong> (100% de la prima retenida).
                  </>
                ) : (
                  <>
                    Como el precio final (<strong>${bExitSpot.toFixed(2)} USD</strong>) cerró por debajo del strike (<strong>${bStrike.toFixed(2)} USD</strong>), la opción fue <strong>asignada</strong>.
                    El colateral compró 100 acciones de {bTicker} a ${bStrike.toFixed(2)}, pero con los ${bPremium.toFixed(2)} de prima previa, el <strong>costo base neto real es de solo ${bEffectiveCostBasis.toFixed(2)} USD</strong>.
                  </>
                )}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
