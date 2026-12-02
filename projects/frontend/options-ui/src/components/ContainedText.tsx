import React, { useState } from 'react';

/** Longitud a partir de la cual el texto se resume y el completo queda en un detalle expandible. */
export const CONTAINED_TEXT_MAX_CHARS = 240;
const WRAP = 'min-w-0 break-words [overflow-wrap:anywhere]';

export interface ContainedTextProps {
  text: string;
  /** Etiqueta accesible del detalle (p. ej. «Explicación»). */
  label?: string;
  maxChars?: number;
  className?: string;
}

/**
 * Texto de diagnóstico contenido: ajuste seguro de texto largo; si supera `maxChars` muestra un resumen y el texto
 * COMPLETO bajo un `<details>` (altura máxima con scroll interno, copiable). Nunca descarta datos.
 */
export const ContainedText: React.FC<ContainedTextProps> = ({ text, label = 'Detalle', maxChars = CONTAINED_TEXT_MAX_CHARS, className = '' }) => {
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  if (text.length <= maxChars) return <span className={`${WRAP} ${className}`}>{text}</span>;
  const copy = () => {
    const done = (r: 'ok' | 'fail') => { setCopied(r); setTimeout(() => setCopied(null), 1500); };
    // Sin Clipboard API (o si falla/rechaza) NO se declara «Copiado».
    try { void navigator.clipboard.writeText(text).then(() => done('ok'), () => done('fail')); } catch { done('fail'); }
  };
  return (
    <span className={`block ${WRAP} ${className}`} data-testid="contained-text">
      <span className={WRAP}>{text.slice(0, maxChars)}…</span>
      <details className="mt-1">
        <summary className="cursor-pointer text-ss-subtle">{label}: ver completo ({text.length} caracteres)</summary>
        <pre
          tabIndex={0}
          aria-label={`${label} completo`}
          className={`mt-1 max-h-48 overflow-auto rounded border border-ss-border bg-ss-raised/60 p-2 tabular-nums text-[11px] whitespace-pre-wrap ${WRAP}`}
          data-testid="contained-text-full"
        >{text}</pre>
        <button type="button" onClick={copy} className="mt-1 rounded border border-ss-border px-2 py-0.5 text-[11px] text-ss-muted hover:text-ss-text focus:outline-none focus-visible:ring-2 focus-visible:ring-ss-brand">
          {copied === 'ok' ? 'Copiado' : copied === 'fail' ? 'No se pudo copiar' : 'Copiar'}
        </button>
      </details>
    </span>
  );
};
