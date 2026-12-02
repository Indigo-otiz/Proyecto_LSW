import React, { useMemo, useRef, useState } from 'react';
import type {
  BacktestAutoResult,
  BacktestContractsResponse,
  BacktestMarker,
  BacktestResult,
  Candle,
  PremiumPolicy,
} from '@sixseven/contracts';
import { useApp } from '../../context/AppContext';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { LightweightCandleChart } from '../charts/LightweightCandleChart';
import { buildMarkers } from '../charts/markerAdapter';
import type { AnalyticMarkerEvent } from '../charts/chartTypes';
import type { BacktestCallError } from '../../services/api';

/**
 * Simulación histórica (historical-backtesting, BKT-18 y BKT-26): solo cálculo sobre datos pasados,
 * sin órdenes ni escritura. Ubicación decidida en la tarea 1.2; B-UI puede reubicarla.
 */
type Strategy = 'CASH_SECURED_PUT' | 'COVERED_CALL';
type Tab = 'SINGLE' | 'AUTO';

const usd = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 });
const pct = (value: number | null | undefined) => (value === null || value === undefined ? 'N/D' : `${value.toFixed(2)} %`);
const signed = (value: number) => `${value >= 0 ? '+' : ''}${usd.format(value)}`;

// [BKT-33] «Real» significa cierre diario observado del contrato, no un precio de ejecución.
const POLICY_LABELS: Record<PremiumPolicy, string> = {
  REAL_OR_ESTIMATED: 'Cierre observado o estimada',
  REAL_ONLY: 'Solo cierre observado',
  ESTIMATED_ONLY: 'Solo estimada',
};
const PREMIUM_SOURCE_LABEL = { REAL: 'cierre diario observado', ESTIMATED: 'estimada (Black-Scholes)' } as const;
const PREMIUM_HELP = 'El cierre diario observado es el último precio negociado del contrato ese día: no es un precio de ejecución garantizado. El deslizamiento configurado aproxima el diferencial entre compra y venta. La prima estimada se calcula con Black-Scholes y la volatilidad disponible en esa fecha.';

/**
 * [BKT-32] Supuestos de costos: 0 explícito inicial (comisión y deslizamiento simulados PAPER), nunca valores confirmados
 * por el broker. Rev. 3: los campos viven en una sección avanzada cerrada por defecto; el usuario común no la necesita.
 */
type CostTexts = { feePerContract: string; assignmentFee: string; slippagePerShare: string };
const ZERO_COSTS: CostTexts = { feePerContract: '0', assignmentFee: '0', slippagePerShare: '0' };
const COST_LABELS: Record<keyof CostTexts, string> = {
  feePerContract: 'Comisión por contrato (USD, supuesto)',
  assignmentFee: 'Comisión de asignación (USD, supuesto)',
  slippagePerShare: 'Deslizamiento por acción (USD, supuesto)',
};
function parseCosts(texts: CostTexts): { values: Record<keyof CostTexts, number> | null; invalid: (keyof CostTexts)[] } {
  const invalid = (Object.keys(texts) as (keyof CostTexts)[]).filter((k) => {
    const t = texts[k].trim();
    const n = Number(t);
    return t === '' || !Number.isFinite(n) || n < 0;
  });
  if (invalid.length > 0) return { values: null, invalid };
  return { values: { feePerContract: Number(texts.feePerContract), assignmentFee: Number(texts.assignmentFee), slippagePerShare: Number(texts.slippagePerShare) }, invalid };
}

function CostInputs({ value, onChange }: { value: CostTexts; onChange: (next: CostTexts) => void }) {
  const { invalid, values } = parseCosts(value);
  const allZero = !!values && values.feePerContract === 0 && values.assignmentFee === 0 && values.slippagePerShare === 0;
  return (
    <details className="min-w-0 rounded border border-ss-border/70 p-3" data-testid="backtest-costs-advanced" open={invalid.length > 0 ? true : undefined}>
      <summary className="cursor-pointer text-xs text-ss-text" data-testid="backtest-costs-summary">
        {allZero ? 'Comisión y deslizamiento simulados PAPER: $0.00 (supuesto)' : 'Costos simulados personalizados (supuesto)'} · Avanzado
      </summary>
    <fieldset className="mt-2 min-w-0 space-y-2" data-testid="backtest-costs">
      <legend className="px-1 text-xs font-medium text-ss-text">Costos supuestos (opcional, para reproducir escenarios)</legend>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {(Object.keys(COST_LABELS) as (keyof CostTexts)[]).map((k) => (
          <Field key={k} label={COST_LABELS[k]} type="number" min={0} step="0.01" value={value[k]}
            aria-invalid={invalid.includes(k)} onChange={(e) => onChange({ ...value, [k]: e.target.value })} />
        ))}
      </div>
      <p className="text-xs text-ss-muted">Supuestos de la simulación, no confirmados por el broker. Con 0 la simulación no incluye ese costo; no certifica que las operaciones reales no tengan tarifas.</p>
      {invalid.length > 0 ? (
        <p role="alert" data-testid="backtest-costs-invalid" className="text-xs text-ss-warning">
          Valores no válidos en: {invalid.map((k) => COST_LABELS[k]).join(', ')}. Deben ser números no negativos.
        </p>
      ) : null}
    </fieldset>
    </details>
  );
}

/** [BKT-32] Costos que el servidor declara como aplicados en el resultado (`appliedParameters`). */
function AppliedCosts({ parameters }: { parameters: Record<string, unknown> }) {
  const num = (k: string) => (typeof parameters[k] === 'number' ? (parameters[k] as number) : null);
  const fee = num('feePerContract');
  const assignment = num('assignmentFee');
  const slippage = num('slippagePerShare');
  if (fee === null && assignment === null && slippage === null) return null;
  const allZero = fee === 0 && assignment === 0 && slippage === 0;
  return (
    <p data-testid="backtest-applied-costs" className="text-xs text-ss-muted">
      Costos aplicados (supuestos, no confirmados por el broker): comisión {usd.format(fee ?? 0)} por contrato · asignación {usd.format(assignment ?? 0)} · deslizamiento {usd.format(slippage ?? 0)} por acción.
      {allZero ? ' Comisión y deslizamiento simulados en $0.00: el resultado no descuenta tarifas reales del broker y no es una rentabilidad neta real.' : ''}
    </p>
  );
}

/** Ayuda accesible de la procedencia de la prima ([BKT-33]). */
function PremiumHelp() {
  return (
    <details className="text-xs text-ss-muted" data-testid="backtest-premium-help">
      <summary className="cursor-pointer">¿Qué es el cierre diario observado?</summary>
      <p className="mt-1">{PREMIUM_HELP}</p>
    </details>
  );
}

/** [BKT-34] Reglas de la estrategia propia que el automático aplica y las que no aplica. */
function StrategyRules({ parameters }: { parameters: Record<string, unknown> }) {
  const rules = parameters.strategyRules as { applied?: unknown; notApplied?: unknown } | undefined;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const applied = list(rules?.applied);
  const notApplied = list(rules?.notApplied);
  if (applied.length === 0 && notApplied.length === 0) return null;
  return (
    <section aria-label="Reglas de la estrategia propia en el automático" data-testid="auto-strategy-rules" className="space-y-1 rounded border border-ss-border/70 p-3 text-xs">
      <p className="font-medium text-ss-text">El automático no es una evaluación completa de Estrategia propia: aplica solo parte de sus reglas.</p>
      <p className="text-ss-muted">Aplica: {applied.join(' · ')}</p>
      <p className="text-ss-muted">No aplica: {notApplied.join(' · ')}</p>
    </section>
  );
}
const EXIT_LABELS: Record<string, string> = { EXPIRED: 'Expiró sin valor', ASSIGNED: 'Asignación', TAKE_PROFIT: 'Recompra por objetivo', EXIT_DATE: 'Cierre en fecha' };

function toChartMarkers(markers: readonly BacktestMarker[], candles: readonly Candle[]) {
  const events: AnalyticMarkerEvent[] = markers.map((m) => ({ category: m.type, asOf: `${m.date}T20:00:00.000Z`, label: m.text }));
  return buildMarkers(events, candles, '1Day', () => {}).markers;
}

function Unavailable({ result }: { result: { status: 'UNAVAILABLE'; reasonCode: string; message: string } | BacktestCallError }) {
  return (
    <p role="alert" data-testid="backtest-unavailable" className="rounded border border-ss-warning/40 bg-ss-warning/10 p-3 text-xs text-ss-warning">
      {result.status === 'UNAVAILABLE' ? `${result.reasonCode}: ` : 'Solicitud no válida: '}
      {result.message}
    </p>
  );
}

function Limitations({ items }: { items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <details className="text-xs text-ss-muted">
      <summary className="cursor-pointer">Limitaciones ({items.length})</summary>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">{items.map((l) => <li key={l}>{l}</li>)}</ul>
    </details>
  );
}

/** Curva del resultado acumulado día a día (BKT-12, BKT-18-A). */
function PnlCurve({ points }: { points: readonly { date: string; totalPnl: number }[] }) {
  if (points.length < 2) return null;
  const values = points.map((p) => p.totalPnl);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const w = 600;
  const h = 120;
  const x = (i: number) => (i / (points.length - 1)) * w;
  const y = (v: number) => h - ((v - min) / span) * h;
  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.totalPnl).toFixed(1)}`).join(' ');
  const last = values[values.length - 1]!;
  return (
    <figure aria-label="Resultado acumulado diario" data-testid="pnl-curve" className="rounded border border-ss-border p-2">
      <svg viewBox={`0 0 ${w} ${h}`} className="h-28 w-full" role="img" aria-label={`Resultado acumulado: ${signed(last)}`}>
        <line x1={0} x2={w} y1={y(0)} y2={y(0)} stroke="currentColor" strokeOpacity={0.3} strokeDasharray="4 4" />
        <path d={path} fill="none" stroke="currentColor" strokeWidth={2} className={last >= 0 ? 'text-ss-gain' : 'text-ss-loss'} />
      </svg>
      <figcaption className="text-xs text-ss-muted">Resultado acumulado de la posición, valorada al cierre de cada sesión.</figcaption>
    </figure>
  );
}

function SingleTab() {
  const { api } = useApp();
  const [symbol, setSymbol] = useState('AAPL');
  const [strategy, setStrategy] = useState<Strategy>('COVERED_CALL');
  const [entryDate, setEntryDate] = useState('');
  const [policy, setPolicy] = useState<PremiumPolicy>('REAL_OR_ESTIMATED');
  const [list, setList] = useState<BacktestContractsResponse | BacktestCallError | null>(null);
  const [expiration, setExpiration] = useState('');
  const [strike, setStrike] = useState<number | null>(null);
  const [contracts, setContracts] = useState(1);
  const [exitDate, setExitDate] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [costs, setCosts] = useState<CostTexts>(ZERO_COSTS);
  const parsedCosts = parseCosts(costs);
  const [result, setResult] = useState<BacktestResult | BacktestCallError | null>(null);
  const [busy, setBusy] = useState(false);
  // Identificador de la última solicitud: una respuesta que llega tras cambiar los campos se descarta.
  const requestSeq = useRef(0);
  // Parámetros con los que se cargó la lista; la simulación usa estos y no los campos editados después.
  const [listQuery, setListQuery] = useState<{ symbol: string; strategy: Strategy; entryDate: string; premiumPolicy: PremiumPolicy } | null>(null);

  const okList = list?.status === 'OK' ? list : null;
  const current = okList?.expirations.find((e) => e.expiration === expiration);

  /** Cualquier cambio en símbolo, estrategia, fecha o prima invalida la lista, el contrato elegido y el resultado. */
  const invalidate = () => {
    requestSeq.current += 1;
    setList(null);
    setListQuery(null);
    setExpiration('');
    setStrike(null);
    setResult(null);
    setBusy(false);
  };

  const loadContracts = async () => {
    const seq = ++requestSeq.current;
    const query = { symbol, strategy, entryDate, premiumPolicy: policy };
    setBusy(true);
    setResult(null);
    setList(null);
    setExpiration('');
    setStrike(null);
    const response = await api.getBacktestContracts(query);
    if (seq !== requestSeq.current) return;
    setList(response);
    setListQuery(response.status === 'OK' ? query : null);
    if (response.status === 'OK' && response.expirations[0]) {
      setExpiration(response.expirations[0].expiration);
      setStrike(response.expirations[0].suggestedStrike);
    }
    setBusy(false);
  };

  const simulate = async () => {
    if (!strike || !expiration || !listQuery || !parsedCosts.values) return;
    const seq = ++requestSeq.current;
    setBusy(true);
    const request = {
      ...listQuery,
      expiration,
      strike,
      contracts,
      ...parsedCosts.values,
      ...(exitDate ? { exitDate } : {}),
      ...(takeProfit ? { takeProfit: Number(takeProfit) / 100 } : {}),
    };
    const response = await api.runBacktest(request);
    if (seq !== requestSeq.current) return;
    setResult(response);
    setBusy(false);
  };

  return (
    <div className="space-y-4" data-testid="backtest-single">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <Field label="Símbolo" value={symbol} onChange={(e) => { setSymbol(e.target.value.toUpperCase()); invalidate(); }} />
        <label className="flex flex-col gap-1.5 text-xs font-medium text-ss-muted">
          Estrategia
          <select aria-label="Estrategia" value={strategy} onChange={(e) => { setStrategy(e.target.value as Strategy); invalidate(); }} className="rounded border border-ss-border bg-ss-bg p-2 text-sm text-ss-text">
            <option value="COVERED_CALL">Covered Call</option>
            <option value="CASH_SECURED_PUT">Cash-Secured Put</option>
          </select>
        </label>
        <Field label="Fecha de entrada" type="date" value={entryDate} onChange={(e) => { setEntryDate(e.target.value); invalidate(); }} />
        <label className="flex flex-col gap-1.5 text-xs font-medium text-ss-muted">
          Prima
          <select aria-label="Política de prima" value={policy} onChange={(e) => { setPolicy(e.target.value as PremiumPolicy); invalidate(); }} className="rounded border border-ss-border bg-ss-bg p-2 text-sm text-ss-text">
            {Object.entries(POLICY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      <Button onClick={loadContracts} disabled={busy || !symbol || !entryDate}>Buscar contratos de ese día</Button>

      {list && list.status !== 'OK' ? <Unavailable result={list} /> : null}
      {okList ? (
        <div className="space-y-3 rounded border border-ss-border p-3" data-testid="backtest-contracts">
          <p className="text-xs text-ss-muted">
            Sesión {okList.entrySession} · cierre {usd.format(okList.spot)}
            {okList.hasOptionHistory ? '' : ' · sin historia de opciones: contratos sintéticos con prima estimada'}
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-ss-muted">
              Vencimiento
              <select aria-label="Vencimiento" value={expiration} onChange={(e) => { setExpiration(e.target.value); setStrike(okList.expirations.find((x) => x.expiration === e.target.value)?.suggestedStrike ?? null); }} className="rounded border border-ss-border bg-ss-bg p-2 text-sm text-ss-text">
                {okList.expirations.map((e) => <option key={e.expiration} value={e.expiration}>{e.expiration} ({e.dte} días)</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1.5 text-xs font-medium text-ss-muted">
              Strike
              <select aria-label="Strike" value={strike ?? ''} onChange={(e) => setStrike(Number(e.target.value))} className="rounded border border-ss-border bg-ss-bg p-2 text-sm text-ss-text">
                {(current?.strikes ?? []).map((s) => (
                  <option key={s.strike} value={s.strike}>
                    {s.strike}{s.strike === current?.suggestedStrike ? ' (sugerido)' : ''}{s.premiumPerShare !== null ? ` · ${s.premiumPerShare.toFixed(2)}` : ''}{s.premiumSource === 'ESTIMATED' ? ' (estimada)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <Field label="Contratos" type="number" min={1} max={10} value={contracts} onChange={(e) => setContracts(Number(e.target.value))} />
            <Field label="Cierre anticipado (opcional)" type="date" value={exitDate} onChange={(e) => setExitDate(e.target.value)} />
            <Field label="Recompra al % de ganancia (opcional)" type="number" min={1} max={99} value={takeProfit} onChange={(e) => setTakeProfit(e.target.value)} />
          </div>
          <CostInputs value={costs} onChange={setCosts} />
          <Button onClick={simulate} disabled={busy || !strike || !expiration || !parsedCosts.values}>Simular</Button>
        </div>
      ) : null}

      {result && result.status !== 'OK' ? <Unavailable result={result} /> : null}
      {result?.status === 'OK' ? <SingleResult result={result} /> : null}
    </div>
  );
}

function SingleResult({ result }: { result: Extract<BacktestResult, { status: 'OK' }> }) {
  const s = result.summary;
  const markers = useMemo(() => toChartMarkers(result.markers, result.candles), [result]);
  const estimatedDays = result.daily.filter((d) => d.optionValueSource === 'ESTIMATED').length;
  return (
    <section aria-label="Resultado de la simulación" data-testid="backtest-result" className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Badge variant={s.outcome === 'WIN' ? 'gain' : s.outcome === 'LOSS' ? 'error' : 'neutral'} size="md">
          {s.outcome === 'WIN' ? 'Ganó' : s.outcome === 'LOSS' ? 'Perdió' : 'Sin ganancia ni pérdida'}
        </Badge>
        <span className="text-2xl font-semibold tabular-nums" data-testid="backtest-total">{signed(s.totalPnl)}</span>
        <span className="text-xs text-ss-muted">{EXIT_LABELS[s.exitReason]} · {s.entrySession} → {s.exitSession}</span>
        {s.premiumSource === 'ESTIMATED' ? <Badge variant="warning">Prima estimada</Badge> : null}
      </div>
      <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        <div><dt className="text-ss-muted">Prima de entrada</dt><dd className="tabular-nums" data-testid="backtest-premium">{usd.format(s.premiumPerShare)} por acción ({PREMIUM_SOURCE_LABEL[s.premiumSource]})</dd></div>
        <div><dt className="text-ss-muted">Opción / acciones</dt><dd className="tabular-nums">{signed(s.optionPnl)} / {signed(s.stockPnl)}</dd></div>
        <div><dt className="text-ss-muted">Retorno sobre colateral</dt><dd className="tabular-nums">{pct(s.returnOnCollateralPct)} (anualizado {pct(s.annualizedReturnPct)})</dd></div>
        <div><dt className="text-ss-muted">Punto de equilibrio</dt><dd className="tabular-nums">{usd.format(s.breakEven)}</dd></div>
        {s.holdOnlyPnl !== null ? <div><dt className="text-ss-muted">Solo mantener acciones</dt><dd className="tabular-nums">{signed(s.holdOnlyPnl)}</dd></div> : null}
        <div><dt className="text-ss-muted">Peor / mejor momento</dt><dd className="tabular-nums">{signed(s.worstPnl)} / {signed(s.bestPnl)}</dd></div>
      </dl>
      {estimatedDays > 0 ? (
        <p data-testid="backtest-estimated-note" className="text-xs text-ss-warning">
          {estimatedDays} de {result.daily.length} valoraciones diarias son estimadas (Black-Scholes).
        </p>
      ) : null}
      <AppliedCosts parameters={result.appliedParameters} />
      <PremiumHelp />
      <LightweightCandleChart
        candles={result.candles}
        timeframe="1Day"
        markers={markers}
        source={result.candlesSource === 'FIXTURE' ? undefined : result.candlesSource}
        strikePrice={result.levels.strike}
        breakevenPrice={result.levels.breakEven}
        height={360}
      />
      <PnlCurve points={result.daily} />
      <Limitations items={result.limitations} />
    </section>
  );
}

function AutoTab() {
  const { api } = useApp();
  const [symbol, setSymbol] = useState('AAPL');
  const [strategy, setStrategy] = useState<Strategy>('CASH_SECURED_PUT');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [contracts, setContracts] = useState(1);
  const [policy, setPolicy] = useState<PremiumPolicy>('REAL_OR_ESTIMATED');
  const [useCores, setUseCores] = useState(true);
  const [threshold, setThreshold] = useState(60);
  const [costs, setCosts] = useState<CostTexts>(ZERO_COSTS);
  const parsedCosts = parseCosts(costs);
  const [result, setResult] = useState<BacktestAutoResult | BacktestCallError | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    if (!parsedCosts.values) return;
    setBusy(true);
    setResult(await api.runAutoBacktest({
      symbol, strategy, start, end, contracts, premiumPolicy: policy, ...parsedCosts.values,
      confluence: { enabled: useCores, cores: ['TECNICO', 'INDICADORES'], weights: { TECNICO: 1, INDICADORES: 1 }, thresholdPct: threshold },
    }));
    setBusy(false);
  };

  return (
    <div className="space-y-4" data-testid="backtest-auto">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
        <Field label="Símbolo de la ventana" value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} />
        <label className="flex flex-col gap-1.5 text-xs font-medium text-ss-muted">
          Estrategia
          <select aria-label="Estrategia automática" value={strategy} onChange={(e) => setStrategy(e.target.value as Strategy)} className="rounded border border-ss-border bg-ss-bg p-2 text-sm text-ss-text">
            <option value="CASH_SECURED_PUT">Cash-Secured Put</option>
            <option value="COVERED_CALL">Covered Call</option>
          </select>
        </label>
        <Field label="Desde" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
        <Field label="Hasta" type="date" value={end} onChange={(e) => setEnd(e.target.value)} />
        <Field label="Contratos por operación" type="number" min={1} max={10} value={contracts} onChange={(e) => setContracts(Number(e.target.value))} />
        <label className="flex flex-col gap-1.5 text-xs font-medium text-ss-muted">
          Prima
          <select aria-label="Política de prima automática" value={policy} onChange={(e) => setPolicy(e.target.value as PremiumPolicy)} className="rounded border border-ss-border bg-ss-bg p-2 text-sm text-ss-text">
            {Object.entries(POLICY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-xs text-ss-muted">
          <input type="checkbox" checked={useCores} onChange={(e) => setUseCores(e.target.checked)} />
          Filtrar con los cores técnico e indicadores
        </label>
        <Field label="Umbral de confluencia (%)" type="number" min={0} max={100} value={threshold} disabled={!useCores} onChange={(e) => setThreshold(Number(e.target.value))} />
      </div>
      <CostInputs value={costs} onChange={setCosts} />
      <Button onClick={run} disabled={busy || !symbol || !start || !end || !parsedCosts.values}>Ejecutar backtest automático</Button>
      {result && result.status !== 'OK' ? <Unavailable result={result} /> : null}
      {result?.status === 'OK' ? <AutoResult result={result} /> : null}
    </div>
  );
}

function AutoResult({ result }: { result: Extract<BacktestAutoResult, { status: 'OK' }> }) {
  const s = result.summary;
  const markers = useMemo(() => toChartMarkers(result.markers, result.candles), [result]);
  return (
    <section aria-label="Resultado del backtest automático" data-testid="backtest-auto-result" className="space-y-3">
      <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-5">
        <div><dt className="text-ss-muted">Operaciones</dt><dd className="text-lg tabular-nums" data-testid="auto-trades">{s.trades}</dd></div>
        <div><dt className="text-ss-muted">Ganadoras / perdedoras</dt><dd className="text-lg tabular-nums">{s.wins} / {s.losses}</dd></div>
        <div><dt className="text-ss-muted">Tasa de acierto</dt><dd className="text-lg tabular-nums">{pct(s.winRatePct)}</dd></div>
        <div><dt className="text-ss-muted">Total</dt><dd className="text-lg tabular-nums" data-testid="auto-total">{signed(s.totalPnl)} ({pct(s.totalReturnPct)})</dd></div>
        <div><dt className="text-ss-muted">Primas estimadas</dt><dd className="text-lg tabular-nums">{s.estimatedPremiumTrades} de {s.trades}</dd></div>
      </dl>
      {s.trades > 0 && s.estimatedPremiumTrades * 2 > s.trades ? (
        <p className="text-xs text-ss-warning" data-testid="auto-estimated-warning">Más de la mitad de las operaciones usaron primas estimadas.</p>
      ) : null}
      <StrategyRules parameters={result.appliedParameters} />
      <AppliedCosts parameters={result.appliedParameters} />
      <PremiumHelp />
      <LightweightCandleChart candles={result.candles} timeframe="1Day" markers={markers} source={result.candlesSource === 'FIXTURE' ? undefined : result.candlesSource} height={360} />
      <div className="overflow-x-auto">
        <table className="w-full text-xs tabular-nums" data-testid="auto-trades-table">
          <thead className="text-ss-muted">
            <tr><th className="text-left">Entrada</th><th className="text-left">Vencimiento</th><th>Strike</th><th>Prima (cierre observado o estimada)</th><th>Salida</th><th>Resultado</th><th>%</th></tr>
          </thead>
          <tbody>
            {result.trades.map((t) => (
              <tr key={t.tradeId}>
                <td>{t.entryDate}</td>
                <td>{t.expiration}</td>
                <td className="text-center">{t.strike}</td>
                <td className="text-center">{t.premiumPerShare.toFixed(2)}{t.premiumSource === 'ESTIMATED' ? <Badge variant="warning" className="ml-1">estimada</Badge> : null}</td>
                <td className="text-center">{EXIT_LABELS[t.exitReason]}</td>
                <td className={`text-center ${t.totalPnl >= 0 ? 'text-ss-gain' : 'text-ss-loss'}`}>{signed(t.totalPnl)}</td>
                <td className="text-center">{pct(t.returnOnCollateralPct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Limitations items={result.limitations} />
    </section>
  );
}

export const HistoricalSimulationPanel: React.FC = () => {
  const [tab, setTab] = useState<Tab>('SINGLE');
  return (
    <section aria-label="Simulación histórica" className="space-y-4 rounded-lg border border-ss-border bg-ss-panel p-5">
      <header className="space-y-1">
        <h2 className="text-lg font-semibold text-ss-text">Simulación histórica</h2>
        <p className="text-xs text-ss-muted">
          Cómo se habría comportado la estrategia en el pasado, usando solo los datos conocidos hasta cada día. Solo cálculo: no envía órdenes.
        </p>
      </header>
      <div role="tablist" className="inline-flex rounded border border-ss-border p-1 text-xs">
        <button role="tab" aria-selected={tab === 'SINGLE'} onClick={() => setTab('SINGLE')} className={`rounded px-3 py-1.5 ${tab === 'SINGLE' ? 'bg-ss-brand text-ss-onBrand' : 'text-ss-muted'}`}>Posición única</button>
        <button role="tab" aria-selected={tab === 'AUTO'} onClick={() => setTab('AUTO')} className={`rounded px-3 py-1.5 ${tab === 'AUTO' ? 'bg-ss-brand text-ss-onBrand' : 'text-ss-muted'}`}>Automático</button>
      </div>
      {tab === 'SINGLE' ? <SingleTab /> : <AutoTab />}
    </section>
  );
};
