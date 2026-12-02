import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CoreStrategy } from '@sixseven/contracts';
import { ContainedText } from '../../components/ContainedText';
import { IconInfo } from '../../components/icons';
import { useApp } from '../../context/AppContext';
import type { AccountEvidence, AccountField, StrategyObservations } from '../confluence/coreProvider';
import type { AccountAnalysisFailureKind, AccountAnalysisRead, AccountAnalysisResult } from '../../services/api';

const currentTime = () => new Date().toISOString();

/**
 * [M1UX-05], [M2UX-06] Estrategia propia se incluye como cualquier otro core: evalúa el símbolo y el contrato de la
 * oportunidad (Modo 1) o el activo y contrato elegidos (Modo 2) con la cuenta de la sesión. No pide ningún dato manual:
 * - rev. 6 (`[EP-10]`/`[EP-11]`): la aceptación de asignación CSP pertenece a la confirmación de la orden (`willingToOwn` null);
 * - rev. 7 (`[D1-05]`): la tendencia CC se deriva del historial diario verificado dentro de Estrategia propia;
 * - rev. 7: la comisión simulada PAPER es 0 USD por defecto (supuesto de la simulación, no la tarifa real del broker).
 * Solo analiza: nunca crea ni envía órdenes.
 */

/** [EP-10] rev. 6: la aceptación CSP es una condición de la orden; no se pide ni se registra en el análisis ni condiciona su resultado. */
export const OWN_EP10_CSP_PENDING = 'Aceptación de asignación del Put (comprar 100 acciones por contrato al strike): no forma parte del análisis ni se registra aquí: es una condición de la orden, no del resultado de Estrategia propia, que depende solo de las reglas financieras.';
/** [D1-05] rev. 7: la tendencia CC es automática, a partir de las velas diarias verificadas. */
export const OWN_CC_TREND_AUTO = 'Tendencia CC automática: rendimiento de las últimas 20 sesiones y media de 50 sesiones de las velas diarias verificadas. Sin historial suficiente, Estrategia propia queda «sin datos»; nunca se inventa una tendencia.';
export const OWN_ANALYSIS_ONLY = 'Estrategia propia solo analiza: no crea ni envía órdenes.';
/** Rev. 7: comisión simulada PAPER fija en 0 USD para el análisis (Estrategia propia, Monte Carlo y prima neta). */
export const PAPER_SIMULATED_FEE_USD = 0;
export const PAPER_FEE_NOTE = 'Comisión simulada PAPER: $0.00. Es un supuesto de la simulación, no certifica que el broker no cobre tarifas.';

/** Único lector de cartera implementado hasta ahora: Alpaca PAPER (analysis-evidence). */
export const hasAnalysisReader = (broker: string) => broker.toUpperCase().startsWith('ALPACA');

/** Mensaje genérico solo cuando la causa no puede clasificarse (cliente de pruebas sin la lectura clasificada). */
const UNCLASSIFIED_READ_TEXT = 'Evidencia analítica no disponible para la cuenta seleccionada. Alpaca PAPER es el único lector implementado; no se sustituyen holdings por el journal.';

/** [EPC-UI-01] Explicación comprensible de cada causa de una lectura de cartera fallida (sin datos sensibles). */
export function accountReadFailureText(kind: AccountAnalysisFailureKind): string {
  switch (kind) {
    case 'SERVER_WITHOUT_SESSION_SIGNING': return 'El servidor no verifica sesiones firmadas (falta SESSION_SIGNING_KEY): no se leen carteras sin una identidad verificada.';
    case 'SESSION_MISSING_OR_EXPIRED': return 'La sesión falta o venció: inicia sesión de nuevo para leer la cartera.';
    case 'FORBIDDEN': return 'La sesión no corresponde a la persona que pide la lectura: no se lee la cartera.';
    case 'INVALID_REQUEST': return 'La petición de lectura no es válida (símbolo o almacén).';
    case 'ACCOUNT_NOT_FOUND': return 'La cuenta no existe, no es tuya o no es una cuenta PAPER activa.';
    case 'CONFLICT': return 'El almacén o la identidad de la cuenta no coinciden con la sesión o con el broker.';
    case 'BROKER_WITHOUT_READER': return 'Ese broker no tiene lector de cartera en esta versión (solo Alpaca PAPER); no se lee otra cuenta.';
    case 'BROKER_UNAVAILABLE': return 'El broker no respondió o respondió de forma no válida: saldo y acciones no disponibles.';
    case 'INVALID_RESPONSE': return 'La respuesta de lectura no corresponde a la cuenta, al símbolo o a un saldo BROKER: no se usa.';
    case 'NETWORK': return 'Sin conexión con el servidor: no se pudo leer la cartera.';
    default: return UNCLASSIFIED_READ_TEXT;
  }
}

/** Texto comprensible de cada limitación que el lector declara (las desconocidas se muestran con su código). */
const LIMITATION_TEXT: Record<string, string> = {
  OPEN_ORDER_COMMITMENTS_NOT_NORMALIZED: 'hay órdenes abiertas en la cuenta: efectivo y acciones no se acreditan (AAE-04)',
  OPEN_ORDER_COVERAGE_INCOMPLETE: 'demasiadas órdenes abiertas para revisarlas todas: efectivo y acciones no se acreditan',
  SHORT_OR_NON_EQUITY_OBLIGATIONS_NOT_NORMALIZED: 'hay posiciones no reconocidas: efectivo y acciones no se acreditan',
  UNCOVERED_SHORT_CALL: 'hay una call corta descubierta: efectivo y acciones no se acreditan',
  SHARE_AVAILABILITY_QTY_AVAILABLE_NOT_PROVIDED: 'el broker no informó acciones disponibles; las acciones en propiedad no las sustituyen',
  AVERAGE_COST_NOT_PROVIDED_FOR_SYMBOL: 'sin costo promedio para el símbolo',
  NONNEGATIVE_USD_CASH_NOT_VERIFIED: 'efectivo USD no verificado',
  OPTIONS_BUYING_POWER_NOT_PROVIDED: 'poder de compra de opciones no informado',
  CASH_NET_OF_SHORT_PUT_COLLATERAL: 'efectivo neto del colateral de puts cortos',
  LONG_OPTIONS_NOT_USED_AS_HEDGE: 'las opciones largas no se cuentan como cobertura',
};
export const describeLimitation = (code: string) => LIMITATION_TEXT[code] ?? code;

/**
 * [EPC-UI-02] Evidencia sin campos del broker que conserva la declaración del usuario (fuente y fecha originales) y la
 * causa por la que la cartera no se pudo leer. Nunca contiene cifras de otra cuenta ni saldos supuestos.
 */
export function declarationOnlyEvidence(accountId: string, symbol: string, willingToOwn: AccountField<boolean> | null,
  reason: string): AccountEvidence {
  const upper = symbol.toUpperCase();
  return {
    snapshotId: `analysis-unavailable-${accountId}-${upper}`, accountId, symbol: upper, currency: 'USD', origin: 'CONNECTED_ACCOUNT',
    availableShares: null, averageCostPerShare: null, availableCash: null, willingToOwn, unavailableReason: reason,
  };
}

/** Lectura clasificada; con un cliente que solo ofrece la lectura antigua, la causa queda sin clasificar. */
export async function readAnalysisEvidence(
  api: { readAccountAnalysisEvidence?: (id: string, symbol: string) => Promise<AccountAnalysisResult>;
    getAccountAnalysisEvidence?: (id: string, symbol: string) => Promise<AccountAnalysisRead | null> } | null | undefined,
  accountId: string, symbol: string,
): Promise<AccountAnalysisResult> {
  try {
    if (api?.readAccountAnalysisEvidence) return await api.readAccountAnalysisEvidence(accountId, symbol);
    const data = await api?.getAccountAnalysisEvidence?.(accountId, symbol);
    return data ? { ok: true, data } : { ok: false, kind: 'UNKNOWN' };
  } catch { return { ok: false, kind: 'UNKNOWN' }; }
}

/** Causa por campo cuando la lectura respondió pero dejó campos sin valor (solo texto; nunca cifras). */
export function fieldReasons(read: AccountAnalysisRead): string | undefined {
  const empty = (['availableCash', 'availableShares', 'averageCostPerShare'] as const)
    .filter(k => read.evidence[k] === null || read.evidence[k]?.value === null || read.evidence[k]?.value === undefined);
  if (empty.length === 0) return undefined;
  const why = read.limitations.map(describeLimitation).join('; ');
  return `Sin valor del broker para ${empty.join(', ')}${why ? `: ${why}` : ''}.`;
}


/** Identificador del propietario de una activación: persona, cuenta y almacén de la sesión. */
export const activationOwner = (userId: string | undefined, accountId: string | undefined, datastore: string) =>
  `${userId ?? 'SIN_USUARIO'}|${accountId ?? 'SIN_CUENTA'}|${datastore}`;

/**
 * Insumos de Estrategia propia compartidos por los Modos 1 y 2: supuestos educativos, lectura de la cartera de la cuenta
 * de la sesión ([RSC-ACC-01]). Sin declaraciones manuales (rev. 7); la evidencia del broker conserva sus fechas y su procedencia.
 */
export function useAccountAnalysisInputs({
  showAccountSelector = true,
}: {
  now?: (() => string) | undefined; showAccountSelector?: boolean;
} = {}) {
  const { api, userProfile, broker, datastore, sessionAccountId } = useApp();
  const accounts = userProfile?.brokerAccounts ?? [];
  // [RSC-ACC-01] Cuentas del broker elegido al entrar. La cuenta concreta es la que identifica la sesión; sin ella, la
  // única de ese broker. Con varias y sin identificación no se elige ninguna por la persona: se pide elegirla.
  const sessionBroker = accounts.filter(a => a.broker === broker || a.accountNumber === String(broker));
  const sessionAccount = sessionAccountId ? accounts.find(a => a.id === sessionAccountId)
    : sessionBroker.length === 1 ? sessionBroker[0] : undefined;
  const [chosenId, setChosenId] = useState<string>('');
  const chosen = sessionBroker.find(a => a.id === chosenId);
  const active = chosen ?? sessionAccount;
  const analysisAccount = active && hasAnalysisReader(String(active.broker)) ? active : undefined;
  const activeWithoutReader = !!active && !hasAnalysisReader(String(active.broker));
  const ambiguous = !active && sessionBroker.length > 1;

  const [quantityText, setQuantityText] = useState('1');

  // El mensaje de lectura recuerda a qué cuenta pertenece: tras cambiar de cuenta no se presenta como lectura vigente.
  const [readStatus, setReadStatus] = useState<{ accountId: string | undefined; text: string } | null>(null);
  // Estado de presentación (RSC-UI-01): fuera de `identity` y de las dependencias de load/observations/assumptions.
  const [editing, setEditing] = useState(false);
  const editorId = useId();
  const editButtonRef = useRef<HTMLButtonElement | null>(null);
  const quantityInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { if (editing) quantityInputRef.current?.focus(); }, [editing]);
  const label = (a: { broker: unknown; accountNumber?: unknown }) => String(a.broker) + (a.accountNumber ? ' …' + String(a.accountNumber).slice(-4) : '');
  const noAccountText = activeWithoutReader && active
    ? `Tu cuenta activa (${label(active)}) no tiene lector de cartera: saldo y acciones no disponibles; no se consultan los de otro broker.`
    : ambiguous
      ? `La sesión no identifica cuál de las ${sessionBroker.length} cuentas ${String(broker)} usar: no se lee ninguna. Elígela con «Editar».`
      : 'Sin cuenta de análisis: conecta una cuenta Alpaca PAPER (único lector de cartera implementado).';

  /**
   * Lee la cartera de la cuenta de la sesión y devuelve SIEMPRE la evidencia para C02: con la lectura válida, los campos
   * del broker; si falla o no hay lector, solo la declaración del usuario y la causa ([EPC-UI-01], [EPC-UI-02]).
   */
  const load = useCallback(async (symbol: string, accountId?: string): Promise<{ evidence: AccountEvidence; read: AccountAnalysisRead | null }> => {
    const upper = symbol.toUpperCase();
    // [EP-10] El análisis nunca aporta la aceptación de asignación CSP: pertenece a la confirmación de la orden.
    const willingToOwn: AccountField<boolean> | null = null;
    const id = accountId ?? analysisAccount?.id;
    if (!id) {
      setReadStatus({ accountId: undefined, text: noAccountText });
      return { evidence: declarationOnlyEvidence(active?.id ?? 'NO_ANALYSIS_ACCOUNT', upper, willingToOwn, noAccountText), read: null };
    }
    const result = await readAnalysisEvidence(api, id, symbol);
    if (!result.ok) {
      const cause = accountReadFailureText(result.kind);
      setReadStatus({ accountId: id, text: result.kind === 'UNKNOWN' ? cause : 'Lectura de cartera no disponible: ' + cause });
      return { evidence: declarationOnlyEvidence(id, upper, willingToOwn, cause), read: null };
    }
    const read = result.data;
    const reasons = fieldReasons(read);
    setReadStatus({ accountId: id, text: 'Lectura de cuenta: ' + read.source + ' · ' + read.observedAt
      + (read.limitations.length ? ' · ' + read.limitations.join(', ') : '') + (reasons ? ' · ' + reasons : '') });
    return { read, evidence: { ...read.evidence, willingToOwn, ...(reasons ? { unavailableReason: reasons } : {}) } };
  }, [api, analysisAccount?.id, active?.id, noAccountText, datastore, userProfile?.globalUserId]);
  // Rev. 7: sin observaciones manuales; la tendencia CC la deriva el proveedor del historial verificado.
  const observations = useCallback((_symbol: string): StrategyObservations | undefined => undefined, []);
  const assumptions = useMemo(() => ({
    totalFees: PAPER_SIMULATED_FEE_USD,
    contractQuantity: quantityText.trim() === '' ? Number.NaN : Number(quantityText),
  }), [quantityText]);
  // Cambiar de persona, cuenta, almacén o contratos invalida los resultados de un escaneo previo.
  const identity = [datastore, userProfile?.globalUserId, analysisAccount?.id, quantityText].join('|');
  const inputClass = 'rounded border border-ss-border bg-ss-bg px-2 py-1 text-ss-text';
  // RSC-UI-01: barra compacta de supuestos sobre el contenido de los Modos 1 y 2. Solo presentación: el estado de
  // apertura y el foco no forman parte de `identity` ni de los callbacks analíticos, así que abrir o cerrar no invalida,
  // no evalúa cores ni lee cuentas o mercado. Los controles son JSX (no un componente nuevo por render): escribir no
  // remonta los campos ni pierde el foco.
  const closeEditor = () => { setEditing(false); editButtonRef.current?.focus(); };
  const contractsSummary = quantityText.trim() === '' ? 'Contratos: sin valor' : `${quantityText} ${quantityText.trim() === '1' ? 'contrato' : 'contratos'}`;
  const feesSummary = 'Comisión simulada PAPER: $0.00 (supuesto)';
  const renderControls = (_strategy: CoreStrategy, part: 'all' | 'assumptions' = 'all') => <section
    aria-label="Supuestos del análisis"
    className="min-w-0 rounded border border-ss-border bg-ss-panel p-3 text-xs space-y-2">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <h4 className="text-xs font-semibold text-ss-text">Supuestos del análisis</h4>
      <span className="text-[11px] text-ss-subtle">Editables · la cuenta se lee en solo lectura</span>
    </div>
    <div data-testid="assumptions-summary" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-ss-text">
      <span className="tabular-nums">{contractsSummary}</span>
      <span aria-hidden="true" className="text-ss-subtle">·</span>
      <span className="tabular-nums">{feesSummary}</span>
      <button ref={editButtonRef} type="button" aria-expanded={editing} aria-controls={editorId}
        onClick={() => (editing ? closeEditor() : setEditing(true))}
        className="rounded border border-ss-border bg-ss-bg px-2 py-0.5 text-ss-text hover:border-ss-brand">Editar</button>
    </div>
    {editing && <div id={editorId} role="group" aria-label="Editar supuestos del análisis"
      onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); closeEditor(); } }}
      className="min-w-0 space-y-2 rounded border border-ss-border/60 p-2">
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1">Contratos (CC o CSP) <input ref={quantityInputRef} className={inputClass}
          aria-label="Contratos de análisis" type="number" min="1" step="1"
          value={quantityText} onChange={e => setQuantityText(e.target.value)} /></label>
        {showAccountSelector && sessionBroker.length > 1 && hasAnalysisReader(String(sessionBroker[0]!.broker)) && <label className="flex min-w-0 flex-col gap-1">Cuenta {String(sessionBroker[0]!.broker)} para el análisis (solo lectura) <select className={`${inputClass} max-w-full`}
          aria-label="Cuenta para el análisis" value={active?.id ?? ''} onChange={e => setChosenId(e.target.value)}>
          {!active && <option value="" disabled>Elegir…</option>}
          {sessionBroker.map(a => <option key={a.id} value={a.id}>{label(a)}</option>)}
        </select></label>}
      </div>
      <p className="text-ss-muted">Contratos: cada uno equivale a 100 acciones, en Covered Call o en Cash-Secured Put. {PAPER_FEE_NOTE}</p>
      <button type="button" onClick={closeEditor} className="rounded border border-ss-border bg-ss-bg px-2 py-0.5 text-ss-text hover:border-ss-brand">Cerrar edición</button>
    </div>}
    {showAccountSelector && ambiguous && <p role="note" className="text-ss-warning" data-testid="account-ambiguous">{noAccountText}</p>}
    {part === 'all' || part === 'assumptions' ? <>
    {readStatus && <div role="status" data-testid="account-read-status" className="text-ss-muted"><ContainedText label="Lectura de cuenta"
      text={readStatus.accountId === analysisAccount?.id ? readStatus.text : `Mensaje anterior de otra cuenta, no vigente para la cuenta elegida: ${readStatus.text}`} /></div>}
    <details className="text-ss-muted" data-testid="assumptions-details">
      <summary className="cursor-pointer text-ss-text">De dónde salen estos datos</summary>
      <p className="mt-1">Contratos y comisión son supuestos de la simulación: los usan Estrategia propia, Monte Carlo y la prima neta. {PAPER_FEE_NOTE} No equivale a una comisión real verificada y la plataforma no consulta los cargos efectivos del broker: revisa sus tarifas en tu broker.</p>
      <p className="mt-1">Los datos de cartera (efectivo, acciones y costo) se leen en solo lectura de la cuenta con la que iniciaste sesión, solo para Estrategia propia. Hoy solo Alpaca PAPER tiene lector de cartera: con otro broker esos datos quedan no disponibles; no se usan los de otra cuenta ni se envían órdenes.</p>
      <p className="mt-1">Estrategia propia usa el símbolo y el contrato analizados. La aceptación de asignación CSP no se pide ni se registra aquí ni cambia el resultado del análisis: es una condición de la orden. La tendencia CC se calcula dentro de Estrategia propia con las velas diarias verificadas; no es el veredicto de TECNICO ni de INDICADORES.</p>
      <p className="mt-1">La cuenta se lee en solo lectura al evaluar; nunca se envían órdenes desde aquí.</p>
    </details>
    </> : null}
  </section>;

  /**
   * Estado de Estrategia propia ([M1UX-05], [M2UX-06], rev. 7): qué evalúa, siempre de forma automática. Sin selectores.
   */
  const renderOwnStatus = ({ strategy, symbol }: { strategy: CoreStrategy; symbol?: string | undefined }) => {
    const isCc = strategy === 'COVERED_CALL';
    const upper = symbol?.trim().toUpperCase() ?? '';
    return (
      <section aria-label="Estado de Estrategia propia" className="min-w-0 space-y-2 text-xs" data-testid="own-status">
        <p className="text-ss-text [overflow-wrap:anywhere]" data-testid="own-auto-scope">
          {upper ? `Evalúa ${upper} con el contrato seleccionado` : 'Evalúa cada oportunidad con su símbolo y su contrato'} y la cuenta de tu sesión (solo lectura). No hace falta escribir símbolos, cantidades ni saldos.</p>
        {isCc && <p className="text-ss-muted [overflow-wrap:anywhere]" data-testid="own-cc-trend-auto">{OWN_CC_TREND_AUTO}</p>}
        {!isCc && <p className="text-ss-warning [overflow-wrap:anywhere]" data-testid="own-ep10-pending">{OWN_EP10_CSP_PENDING}</p>}
        <p className="text-ss-muted" data-testid="own-analysis-only">{OWN_ANALYSIS_ONLY}</p>
      </section>
    );
  };

  /** Procedencia de los datos de cartera para mostrarla junto a Estrategia propia. */
  const portfolioReader = analysisAccount ? { status: 'OK' as const, label: label(analysisAccount) }
    : activeWithoutReader && active ? { status: 'NO_READER' as const, label: label(active) }
      : ambiguous ? { status: 'AMBIGUOUS' as const, label: String(broker) } : { status: 'NO_ACCOUNT' as const, label: null };
  return { load, observations, assumptions, renderControls, renderOwnStatus, identity, portfolioReader, activeAccountId: active?.id,
    /** Cuenta que lee `load` sin id explícito (Modos 1 y 2): la de la sesión; el Modo 3 conserva su propia selección. */
    analysisAccountId: analysisAccount?.id };
}
