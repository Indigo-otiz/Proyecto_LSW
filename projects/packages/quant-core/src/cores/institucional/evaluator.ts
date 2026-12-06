import { CoreResultDTOSchema, type CoreEvaluationContext, type CoreEvidence, type CoreEvidenceOutcome, type CoreResultDTO } from '@sixseven/contracts';
import { marketCloseOf, marketDateOf, validateInstitutionalInput } from './input.js';
import { computeMaxPain } from './maxPain.js';
import {
  FAIL_SCORE_CEILING,
  computePcr,
  pcrOpenInterestRule,
  pcrVolumeRule,
  policyRequired,
  positioningRule,
  unusualVolumeRule,
  type PcrResult,
  type Rule,
  type RuleCheck,
} from './rules.js';
import { USER_MODIFIED_POLICY_SUFFIX, USER_MODIFIED_POLICY_THRESHOLD } from '../policies/academicC05.js';

export const INSTITUCIONAL_VERSION = '1.0.0';

const BASE_LIMITATIONS = [
  'El Put/Call Ratio y la concentración de Open Interest describen la distribución transaccional en derivados públicos y no constituyen pruebas definitivas de flujos institucionales privados ni de ausencia de manipulación de mercado.',
  'El modelo de Max Pain es una aproximación teórica de liquidación en vencimiento y no representa una fuerza gravitatoria certera ni una predicción garantizada sobre el precio spot futuro.',
  'Score y confidence miden cumplimiento de perfil analítico y completitud/frescura de datos; no representan la Probabilidad de Beneficio (PoP), reservada para el Core 7 Monte Carlo.',
  'Los umbrales provienen de la política suministrada por el llamador; el evaluador no puede autenticar su aprobación y no aplica valores predeterminados. No se simulan flujos dark pool ni órdenes institucionales sin datos verificables.',
  // INS-13-C: calendario NYSE verificado solo para 2026–2027 (marketCalendar.ts); fuera de esa cobertura rige el horario regular.
  'La sesión bursátil de referencia usa el calendario NYSE de festivos y cierres anticipados cubierto únicamente entre 2026-01-01 y 2027-12-31; fuera de esa cobertura se resuelve con el horario regular de Nueva York, SIN calendario de festivos ni cierres anticipados, y un festivo entre semana puede señalar como referencia un día sin sesión.',
];

/**
 * Pure evaluation of an explicit option-chain snapshot for a single expiration:
 * no clock, network or persistence. Precedence UNAVAILABLE > FAIL > PASS.
 * Identity errors throw (C00 cannot represent a DTO without a valid identity).
 */
export function evaluateInstitucional(context: CoreEvaluationContext): CoreResultDTO {
  const input = validateInstitutionalInput(context);
  const { identity, market, policy, contractVolume, issues, ageSeconds, session } = input;

  const rules: Rule[] = [];
  const extra: RuleCheck[] = [];
  /**
   * INS-12: checks de la familia INS-04. Entran en la EVIDENCIA con su motivo, pero NO en el cálculo de
   * `incomplete`: la alerta de volumen inusual es analítica, no interviene en el `score` y ninguna regla de
   * estrategia la requiere, de modo que su ausencia no puede decidir por sí sola el estado global (INS-10).
   * Se guardan por identidad, no por nombre de métrica, y se insertan en el mismo orden de siempre.
   */
  const ins04Checks: RuleCheck[] = [];
  /** Registra un check de INS-04 conservando su posición en la evidencia y marcándolo como no bloqueante. */
  const pushIns04 = (check: RuleCheck) => {
    ins04Checks.push(check);
    extra.push(check);
  };
  /** Limitación explícita cuando un agregado se construyó sobre un universo parcial declarado (INS-08, INS-10-C). */
  const coverageLimitations: string[] = [];
  let maxPain: ReturnType<typeof computeMaxPain> | undefined;
  let unusual: ReturnType<typeof unusualVolumeRule> | undefined;
  let ins04Scope: 'PER_CONTRACT' | undefined;
  let sessionFinal = false;
  let legacyAggregateRatio: number | undefined;

  if (market) {
    // Cobertura DECLARADA por métrica (INS-08/INS-09): el agregado se define sobre el universo publicado, que se
    // declara, y su suficiencia la decide el mínimo de la política. Las dos coberturas son independientes.
    // El interés abierto se mide sobre los STRIKES UTILIZABLES, que es el universo del que salen Max Pain y el PCR
    // de interés abierto; el volumen, sobre los contratos con barra publicada.
    const coverage = (published: number, total: number, min: number | undefined): 'SUFFICIENT' | 'BELOW_MINIMUM' | 'POLICY_REQUIRED' | 'NOT_DECLARED' =>
      min === undefined ? 'POLICY_REQUIRED' : total === 0 ? 'NOT_DECLARED' : published / total >= min ? 'SUFFICIENT' : 'BELOW_MINIMUM';
    const oiCov = market.oiCoverage;
    const volCov = market.volumeCoverage;
    const oiState = oiCov === undefined ? 'NOT_DECLARED' : coverage(oiCov.usableStrikes, oiCov.totalStrikes, policy?.minOiCoverageFraction);
    const volState = volCov === undefined ? 'NOT_DECLARED' : coverage(volCov.publishedContracts, volCov.totalContracts, policy?.minVolumeCoverageFraction);
    const volumeDeclared = market.putVolume !== undefined && market.callVolume !== undefined;
    const coverageCheck = (metric: string, state: string, observed: string, min: number | undefined): RuleCheck => ({
      metric, observedValue: observed,
      thresholdValue: min === undefined ? 'EXPLICIT_APPROVED_POLICY_REQUIRED' : `>= ${min}`,
      interpretation: state === 'POLICY_REQUIRED'
        ? 'La política aprobada no declara la cobertura mínima de esta métrica; no se asume ningún valor'
        : state === 'NOT_DECLARED'
          ? 'La cobertura de esta métrica no viene declarada en el snapshot; no se infiere que lo recibido sea el vencimiento completo'
          : state === 'AGGREGATE_NOT_PROVIDED'
            ? 'La cobertura viene declarada pero el agregado no: el snapshot es incoherente y no se completa con ceros'
            : state === 'NO_VOLUME_PUBLISHED'
              ? 'Ningún contrato del vencimiento publica volumen de la sesión; la ausencia de barra no es volumen cero'
              : 'La cobertura declarada no alcanza el mínimo de la política aprobada',
      outcome: 'UNAVAILABLE',
    });
    const volumeUsable = volState === 'SUFFICIENT' && volumeDeclared;
    // Las limitaciones describen lo que SÍ se calculó. Anunciar la cobertura de una métrica que no se calculó
    // induciría a leer un número que no existe, de modo que cada una se emite solo si su métrica se construyó.
    const listedOi = market.strikes.reduce((total, item) => total + item.callOi + item.putOi, 0);
    if (oiCov !== undefined && oiCov.usableStrikes < oiCov.totalStrikes && listedOi > 0) {
      coverageLimitations.push(`Max Pain y el PCR de interés abierto se calcularon sobre ${oiCov.usableStrikes} de ${oiCov.totalStrikes} strikes del vencimiento (${oiCov.publishedContracts} de ${oiCov.totalContracts} contratos publican interés abierto). El resultado que daría la cadena completa puede diferir y esa diferencia no es estimable con los datos disponibles.`);
    }
    if (volumeUsable && volCov !== undefined && volCov.publishedContracts < volCov.totalContracts) {
      coverageLimitations.push(`El PCR de volumen corresponde a ${volCov.publishedContracts} de ${volCov.totalContracts} contratos con barra publicada en la sesión; la ausencia de barra no es volumen cero.`);
    }
    // INS-14-E: el volumen y la cotización pueden no ser del mismo día. Si la sesión ELEGIDA para el agregado —la de
    // mayor cobertura publicada, no la más reciente— es anterior a la sesión de referencia que juzga la frescura, la
    // diferencia se declara en lugar de presentarse como actual.
    if (volCov?.sessionDate !== undefined && volCov.sessionDate < session.date) {
      coverageLimitations.push(`El volumen de la cadena procede de la sesión ${volCov.sessionDate}, anterior a la sesión de referencia ${session.date}: no describe la negociación de la sesión de referencia.`);
    }
    const pcrVolume: PcrResult = volumeUsable ? computePcr(market.putVolume!, market.callVolume!) : { kind: 'ZERO_BOTH' };
    const pcrOi = computePcr(market.putOpenInterest, market.callOpenInterest);
    const volumeRule: Rule = volumeUsable
      ? pcrVolumeRule(pcrVolume, policy)
      : {
          id: 'INS-02.volume', outcome: 'UNAVAILABLE',
          checks: [coverageCheck(
            'PCR_VOLUME.coverage',
            // Cobertura cero con agregado ausente es COHERENTE (ningún contrato negoció); declararla y no entregar el
            // agregado, en cambio, es una incoherencia del snapshot. Son dos motivos distintos y se nombran distinto.
            volCov === undefined ? 'NOT_DECLARED'
              : volumeDeclared ? volState
                : volCov.publishedContracts === 0 ? 'NO_VOLUME_PUBLISHED' : 'AGGREGATE_NOT_PROVIDED',
            volCov === undefined ? 'NOT_DECLARED'
              : volumeDeclared ? `${volCov.publishedContracts}/${volCov.totalContracts}`
                : volCov.publishedContracts === 0 ? `0/${volCov.totalContracts}` : 'AGGREGATE_NOT_PROVIDED',
            policy?.minVolumeCoverageFraction,
          )],
        };
    if (oiState !== 'SUFFICIENT') {
      extra.push(coverageCheck(
        'PCR_OI.coverage',
        oiState,
        oiCov === undefined ? 'NOT_DECLARED' : `${oiCov.usableStrikes}/${oiCov.totalStrikes}`,
        policy?.minOiCoverageFraction,
      ));
    }
    const oiRule = pcrOpenInterestRule(pcrOi, policy);
    // INS-04: SOLO por contrato (volumen final de la sesión del contrato OCC seleccionado vs su media sobre las
    // sesiones previas publicadas, que INS-11 declara y que puede ser menor que las 20 solicitadas).
    if (contractVolume) {
      ins04Scope = 'PER_CONTRACT';
      // INS-11: la línea base se calcula sobre las sesiones PUBLICADAS, declaradas en `sessionCoverage`, y su
      // suficiencia la decide el mínimo de la política, no el evaluador. Sin cobertura declarada rige el contrato
      // anterior —las 20 sesiones completas—, que la validación de entrada ya garantiza.
      const histCov = contractVolume.sessionCoverage;
      const histState = histCov === undefined
        ? 'SUFFICIENT'
        : coverage(histCov.publishedSessions, histCov.requestedSessions, policy?.minVolumeHistoryCoverageFraction);
      if (histState !== 'SUFFICIENT') {
        pushIns04(coverageCheck(
          'INS-04.sessionCoverage',
          histState,
          histCov ? `${histCov.publishedSessions}/${histCov.requestedSessions} sesiones publicadas` : 'NOT_DECLARED',
          policy?.minVolumeHistoryCoverageFraction,
        ));
      } else if (contractVolume.currentVolume === undefined) {
        pushIns04({
          metric: 'INS-04.currentContractVolume', observedValue: 'NOT_PROVIDED', thresholdValue: 'volume of the selected contract',
          interpretation: 'La fuente no publica volumen del contrato en la sesión actual (ausencia de dato ≠ volumen cero); la razón no es calculable', outcome: 'UNAVAILABLE',
        });
      } else {
        unusual = unusualVolumeRule(contractVolume.currentVolume, contractVolume.avgDailyVolume20D, policy);
        const sessionDate = contractVolume.currentSessionDate ?? marketDateOf(identity.asOf);
        sessionFinal = Date.parse(identity.asOf) >= marketCloseOf(sessionDate);
      }
      // La limitación se emite solo cuando la línea base SÍ se usó sobre un universo parcial, es decir cuando hay
      // razón calculada: anunciar la cobertura de una métrica que no se calculó induciría a leer un número que no
      // existe (mismo criterio que INS-08). La condición es la MISMA que publica `INS-11.baselineAverage`: de
      // madrugada llega el historial pero no el volumen de la sesión, y entonces ni la media ni esta limitación
      // describen nada que el veredicto use.
      if (unusual !== undefined && histCov !== undefined && histCov.publishedSessions < histCov.requestedSessions) {
        coverageLimitations.push(
          `INS-04 usa una línea base de ${histCov.publishedSessions} de las ${histCov.requestedSessions} sesiones previas solicitadas del contrato: la media se calculó sobre el universo publicado y no equivale a la de un historial completo.`,
        );
      }
    } else {
      pushIns04({
        metric: 'INS-04.baseline', observedValue: 'NO_CONTRACT_BASELINE', thresholdValue: '20 prior sessions of the selected contract',
        interpretation: 'Sin ninguna sesión previa publicada del contrato seleccionado; INS-04 por contrato no es calculable. El promedio agregado, si existe, no la sustituye', outcome: 'UNAVAILABLE',
      });
      if (market.avgDailyVolume20D !== undefined && market.currentTotalVolume !== undefined) {
        // Solo informativo y aislado: no pertenece a INS-04 por contrato ni participa en el resultado.
        legacyAggregateRatio = market.currentTotalVolume / market.avgDailyVolume20D;
      }
    }

    const chainOi = market.strikes.reduce((sum, item) => sum + item.callOi + item.putOi, 0);
    // Max Pain se calcula siempre que haya interés abierto: es determinista y no necesita umbral, de modo que su
    // valor se conserva como EVIDENCIA incluso sin cobertura suficiente o sin política. Lo que la cobertura decide
    // es si ese valor sostiene un veredicto, y de eso se encarga el check PCR_OI.coverage, que mantiene UNAVAILABLE.
    if (chainOi === 0) {
      extra.push({
        metric: 'INS-03.maxPainStrike', observedValue: 'INSUFFICIENT_OPEN_INTEREST', thresholdValue: 'Open Interest > 0',
        interpretation: 'La cadena no tiene Open Interest; Max Pain no es calculable', outcome: 'UNAVAILABLE',
      });
    } else {
      maxPain = computeMaxPain(market.strikes, market.spotPrice);
    }
    const positioning = maxPain
      ? positioningRule({
          strategy: identity.strategy,
          spotPrice: market.spotPrice,
          selectedStrike: market.selectedStrike,
          maxPainStrike: maxPain.maxPainStrike,
          pcrVolume,
          strikes: market.strikes,
          callOpenInterest: market.callOpenInterest,
          policy,
        })
      : undefined;
    rules.push(volumeRule, oiRule, ...(positioning ? [positioning] : []));
  }
  if (policy?.maxObservationAgeSeconds === undefined) extra.push(policyRequired('INS-01.maxObservationAgeSeconds'));

  const checks: RuleCheck[] = [...rules.flatMap(rule => rule.checks), ...(unusual?.rule.checks ?? []), ...extra];
  // INS-12: los checks de INS-04 —incluidos los de la propia regla de volumen inusual, que quedan UNAVAILABLE sin
  // umbral aprobado— se excluyen del cálculo de `incomplete` por IDENTIDAD, no por nombre. El resto de la
  // precedencia UNAVAILABLE > FAIL > PASS no cambia: una métrica que la estrategia requiere sigue bloqueando.
  const ins04 = new Set<RuleCheck>([...ins04Checks, ...(unusual?.rule.checks ?? [])]);
  const incomplete = issues.length > 0 || !market || !maxPain
    || checks.some(check => check.outcome === 'UNAVAILABLE' && !ins04.has(check));
  const failed = !incomplete && rules.some(rule => rule.outcome === 'FAIL');
  const status = incomplete ? 'UNAVAILABLE' : failed ? 'FAIL' : 'PASS';

  let score = 0;
  if (status === 'PASS') score = 1;
  else if (status === 'FAIL') {
    score = (FAIL_SCORE_CEILING * rules.filter(rule => rule.outcome === 'PASS').length) / rules.length;
  }

  // Confidence = completeness (all required data valid) scaled by observation freshness.
  // INS-12-C: la completitud observada es la FRACCIÓN de familias de métricas del core que sí se calcularon
  // —Max Pain, PCR de volumen, PCR de interés abierto, posicionamiento y la alerta de INS-04—. Es un recuento de
  // lo observado, no un factor de política: no introduce ningún umbral ni constante nueva. Un veredicto emitido
  // sin la alerta de INS-04 es legítimo (INS-12) pero descansa en menos información, y la confianza lo refleja.
  const ins04Available = unusual !== undefined && unusual.rule.outcome !== 'UNAVAILABLE';
  const totalFamilies = rules.length + 2; // las reglas evaluadas, más Max Pain y la alerta de INS-04
  const availableFamilies =
    rules.filter(rule => rule.outcome !== 'UNAVAILABLE').length + (maxPain ? 1 : 0) + (ins04Available ? 1 : 0);
  const completeness = totalFamilies > 0 ? availableFamilies / totalFamilies : 0;
  const maxAge = policy?.maxObservationAgeSeconds;
  const sourceDated = policy?.freshnessBasis === 'SOURCE_DATES';
  const sourceOutsideSession = sourceDated && !session.isOpen;
  let confidence = 0;
  if (!incomplete && ageSeconds !== undefined && maxAge !== undefined) {
    // INS-07-C: fuera de sesión el límite intradía NO se aplica, y tampoco puede gobernar la confianza. Dividir la
    // antigüedad desde el cierre entre un umbral de una hora anulaba la confianza de cualquier cotización anterior a
    // la última hora de la sesión, que es justo el caso de los contratos ilíquidos que motivan este Change. La
    // condición fuera de sesión es de PERTENENCIA y ya está verificada en la entrada: el factor de frescura no
    // penaliza, y lo que sigue modulando la confianza es la completitud observada.
    // Solo con frescura por fechas de la fuente: en la ruta heredada por captura, «fuera de sesión» no significa
    // nada y la antigüedad se sigue midiendo contra el reloj, como siempre.
    const freshness = sourceOutsideSession
      ? 1
      : maxAge > 0 ? Math.min(1, Math.max(0, 1 - ageSeconds / maxAge)) : ageSeconds === 0 ? 1 : 0;
    confidence = freshness * completeness;
  }

  const evidence: CoreEvidence[] = checks.map(item => ({ ...item }));
  const record = (metric: string, value: number | string | undefined, threshold: number | string, interpretation: string, outcome?: CoreEvidenceOutcome) =>
    evidence.push({ metric, observedValue: value ?? 'NOT_PROVIDED', thresholdValue: threshold, interpretation,
      ...(outcome === undefined ? {} : { outcome }) });
  const ageOutcome: CoreEvidenceOutcome = ageSeconds === undefined || !Number.isFinite(ageSeconds) || ageSeconds < 0 || maxAge === undefined
    ? 'UNAVAILABLE'
    : sourceOutsideSession
      ? issues.some(issue => issue.path === 'market.quoteAsOf') ? 'UNAVAILABLE' : 'NOT_APPLICABLE'
      : ageSeconds > maxAge ? 'FAIL' : 'PASS';

  record('INS-01.asOf', identity.asOf, `<= ${identity.evaluatedAt}`, 'Corte del snapshot; no se consulta el reloj del sistema');
  record('INS-01.observedAt', input.observedAt, `<= ${identity.asOf}`, 'Instante de CAPTURA de la cadena (no prueba que el dato subyacente sea reciente)');
  if (market) {
    record('INS-01.quoteAsOf', market.quoteAsOf, `<= ${identity.asOf}`, 'Cotización intradía fechada por la fuente');
    record('INS-01.openInterestDate', market.openInterestDate, '<= market date of asOf', 'Fecha OFICIAL del interés abierto (último cierre disponible); no se somete a la regla intradía');
  }
  record('INS-01.freshnessBasis', policy?.freshnessBasis ?? 'CAPTURE', 'SOURCE_DATES | CAPTURE', sourceDated ? 'La antigüedad se mide desde la cotización fechada por la fuente' : 'La antigüedad se mide desde la captura (heredado)');
  record('INS-13.referenceSession', session.date, 'última sesión regular en o antes de asOf', 'Sesión bursátil de referencia al corte asOf');
  record('INS-13.marketState', session.isOpen ? 'OPEN' : 'CLOSED', 'OPEN | CLOSED', session.isOpen
    ? 'Sesión regular abierta en el corte'
    : 'Sesión regular cerrada en el corte');
  const ageThreshold = maxAge === undefined ? 'EXPLICIT_APPROVED_POLICY_REQUIRED'
    : sourceOutsideSession ? 'NOT_APPLICABLE_OUT_OF_SESSION' : `<= ${maxAge}`;
  const ageInterpretation = sourceOutsideSession
    ? 'Antigüedad desde el cierre de la sesión de referencia. El límite intradía no se aplica fuera de sesión'
    : sourceDated ? 'Antigüedad de la cotización al corte asOf' : 'Antigüedad de la captura al corte asOf';
  record('INS-01.ageSeconds', ageSeconds, ageThreshold, ageInterpretation, ageOutcome);
  record('INS-01.source', input.source, 'explicit source', 'Procedencia del snapshot');
  record('INS-01.policyId', policy?.id, policy?.id?.endsWith(USER_MODIFIED_POLICY_SUFFIX) ? USER_MODIFIED_POLICY_THRESHOLD : 'explicit approved policy', 'Política suministrada por el llamador');
  record('INS-01.approvalRef', policy?.approvalRef, 'approval reference', 'Referencia de aprobación; el evaluador offline no puede autenticarla');
  if (market) {
    record('INS-01.expirationDate', market.expirationDate, 'YYYY-MM-DD', 'Vencimiento único evaluado');
    record('INS-01.spotPrice', market.spotPrice, '> 0', 'Precio spot del snapshot');
    record('INS-01.strikeCount', market.strikes.length, '>= 3', 'Strikes con Open Interest');
    // Cobertura DECLARADA en números absolutos (INS-08): el agregado no se presenta como cadena completa.
    record('INS-08.oiCoverage',
      market.oiCoverage === undefined ? undefined : `${market.oiCoverage.usableStrikes}/${market.oiCoverage.totalStrikes} strikes utilizables; ${market.oiCoverage.publishedContracts}/${market.oiCoverage.totalContracts} contratos con interés abierto publicado`,
      policy?.minOiCoverageFraction === undefined ? 'EXPLICIT_APPROVED_POLICY_REQUIRED' : `>= ${policy.minOiCoverageFraction} de strikes utilizables`,
      'Universo sobre el que se construyen Max Pain y el PCR de interés abierto; lo no publicado no se cuenta como cero');
    // INS-14: la sesión del volumen se declara junto a su cobertura; sin ella el agregado no es interpretable.
    record('INS-14.volumeSession', market.volumeCoverage?.sessionDate, 'sesión de mayor cobertura publicada en la ventana, no posterior al corte; a igualdad, la más reciente',
      'Única sesión de la que proceden todas las barras del agregado de volumen; puede no ser la sesión de referencia');
    record('INS-08.volumeCoverage',
      market.volumeCoverage === undefined ? undefined : `${market.volumeCoverage.publishedContracts}/${market.volumeCoverage.totalContracts} contratos con barra de la sesión declarada`,
      policy?.minVolumeCoverageFraction === undefined ? 'EXPLICIT_APPROVED_POLICY_REQUIRED' : `>= ${policy.minVolumeCoverageFraction} de contratos`,
      'Universo del PCR de volumen, independiente de la cobertura de interés abierto');
  }
  if (maxPain) {
    record(
      'INS-03.maxPainStrike', maxPain.maxPainStrike, 'minimum cash loss',
      maxPain.tiedStrikes.length > 1
        ? `Empate entre ${maxPain.tiedStrikes.join(', ')}; desempate por cercanía al spot y luego strike inferior`
        : 'Strike de pérdida acumulada mínima',
    );
    record('INS-03.cashLoss', maxPain.cashLoss, 'sum(OI x intrinsic value)', 'Pérdida teórica acumulada en Max Pain');
  }
  // INS-11: la cobertura del historial se declara SIEMPRE que haya línea base, alcance o no el mínimo, en números
  // absolutos y junto al valor cuyo universo describe.
  if (contractVolume) {
    const histCov = contractVolume.sessionCoverage;
    const histRango = histCov?.firstSessionDate && histCov?.lastSessionDate ? ` (${histCov.firstSessionDate} a ${histCov.lastSessionDate})` : '';
    record('INS-11.sessionCoverage',
      histCov === undefined ? 'NOT_DECLARED' : `${histCov.publishedSessions}/${histCov.requestedSessions} sesiones previas publicadas${histRango}`,
      policy?.minVolumeHistoryCoverageFraction === undefined ? 'EXPLICIT_APPROVED_POLICY_REQUIRED' : `>= ${policy.minVolumeHistoryCoverageFraction} de las sesiones solicitadas`,
      'Universo real de la línea base de INS-04; lo no publicado no se cuenta como volumen cero');
    // La media solo se publica si la línea base SE USÓ, es decir si hay razón calculada: anunciar el número de una
    // métrica que no sostiene veredicto induce a leerlo como si lo hiciera (mismo criterio que las limitaciones de
    // cobertura). La condición es `unusual`, lo único que consume la media: que la cobertura no alcance el mínimo y
    // que la fuente no publique el volumen de la sesión son dos motivos distintos de que no exista razón, y en
    // ninguno de los dos se usa.
    if (ins04Scope && unusual !== undefined) {
      record('INS-11.baselineAverage', contractVolume.avgDailyVolume20D, 'media sobre las sesiones publicadas',
        'Media del volumen diario del contrato sobre el universo declarado en INS-11.sessionCoverage, no necesariamente 20 sesiones');
    }
  }
  record('INS-12.completeness', `${availableFamilies}/${totalFamilies} familias de métricas calculadas`, 'recuento observado, no umbral de política',
    'Completitud observada que escala la confianza junto a la frescura; un veredicto con menos familias calculadas pesa menos');
  if (ins04Scope) record('INS-04.scope', ins04Scope, 'numerator and denominator of the same contract', 'Volumen de la sesión del contrato OCC seleccionado frente a su propia media sobre las sesiones declaradas en INS-11.sessionCoverage; alerta de actividad, no señal direccional ni probabilidad de ganancia');
  if (unusual && ins04Available) {
    record('INS-04.sessionStatus', sessionFinal ? 'FINAL' : 'PROVISIONAL', 'FINAL after the regular close', sessionFinal ? 'Volumen final de la sesión' : 'Sesión abierta: el volumen es parcial y la razón es PROVISIONAL');
    // Volumen parcial ≥ umbral ya es alerta (el volumen solo crece); por debajo no se concluye «normal» con un dato parcial.
    record('INS-04.alert', unusual.alert ? 'UNUSUAL_VOLUME' : sessionFinal ? 'NORMAL' : 'PROVISIONAL_INCONCLUSIVE', 'alert when ratio >= threshold',
      unusual.alert ? (sessionFinal ? 'Alerta analítica con volumen final de la sesión' : 'Alerta analítica sobre volumen parcial (el volumen final solo puede ser mayor)') : sessionFinal ? 'Volumen final en rango normal' : 'Razón provisional por debajo del umbral: no se concluye volumen normal con un dato parcial');
  }
  if (legacyAggregateRatio !== undefined) record('INS-04.legacyAggregate.ratio', legacyAggregateRatio, 'informativo', 'AISLADO (compatibilidad histórica): razón con el promedio agregado de la cadena; NO es INS-04 por contrato y no interviene en el resultado');
  for (const issue of issues) record(`INS-01.issue.${issue.path}`, issue.code, 'required valid input', issue.message);

  const explanation =
    status === 'UNAVAILABLE'
      ? 'UNAVAILABLE: datos o política insuficientes, inválidos u obsoletos; revisar evidencia y limitaciones.'
      : status === 'FAIL'
        ? 'FAIL: datos completos pero el posicionamiento de derivados incumple al menos una regla.'
        : 'PASS: el flujo de opciones y el posicionamiento respecto a Max Pain cumplen la política suministrada.';

  return CoreResultDTOSchema.parse({
    coreId: 'INSTITUCIONAL',
    version: INSTITUCIONAL_VERSION,
    symbol: identity.symbol,
    strategy: identity.strategy,
    timeframe: identity.timeframe,
    evaluatedAt: identity.evaluatedAt,
    asOf: identity.asOf,
    source: input.source ?? 'LocalEngine',
    freshnessSeconds: Math.max(0, (Date.parse(identity.evaluatedAt) - Date.parse(identity.asOf)) / 1000),
    status,
    signal: status === 'PASS' ? 'BUY' : 'NONE',
    score,
    confidence,
    explanation,
    limitations: [...BASE_LIMITATIONS, ...coverageLimitations, ...issues.map(issue => `${issue.path}: ${issue.code} — ${issue.message}`)],
    evidence,
  });
}
