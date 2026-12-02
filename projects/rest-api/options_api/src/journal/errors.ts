// Errores clasificados y saneados (OJP-11): sin direcciones, usuarios, claves ni datos de otro dueño.
export type JournalErrorCode = 'JOURNAL_UNAVAILABLE' | 'JOURNAL_CONFLICT' | 'JOURNAL_CONTRACT' | 'JOURNAL_NOT_READY';

const MESSAGES: Record<JournalErrorCode, string> = {
  JOURNAL_UNAVAILABLE: 'journal no disponible',
  JOURNAL_CONFLICT: 'conflicto de registro en el journal',
  JOURNAL_CONTRACT: 'solicitud o dato fuera del contrato del journal',
  JOURNAL_NOT_READY: 'journal no listo',
};

export class JournalError extends Error {
  readonly code: JournalErrorCode;
  /** `detail` es una etiqueta fija y propia (nunca texto de un error ajeno). */
  constructor(code: JournalErrorCode, detail?: string) {
    super(detail ? `${MESSAGES[code]}: ${detail}` : MESSAGES[code]);
    this.name = 'JournalError';
    this.code = code;
  }
}

export const isJournalError = (e: unknown): e is JournalError => e instanceof JournalError;
