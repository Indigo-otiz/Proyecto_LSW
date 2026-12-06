import React, { useEffect, useId, useRef, useState } from 'react';
import { IconInfo } from './icons';

/**
 * Nota de ayuda flotante con el mismo aspecto y la misma interacción que las ayudas de umbrales de los cores
 * (icono ⓘ + `role="tooltip"`): se abre con clic o Enter/Espacio, se cierra con Escape, con otro clic o al pulsar fuera.
 * No ocupa espacio permanente.
 */
export const HelpTip: React.FC<{ label: string; text: string }> = ({ label, text }) => {
  const [open, setOpen] = useState(false);
  const id = useId();
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  return (
    <span ref={ref} className="relative inline-flex shrink-0 align-middle">
      <button type="button" aria-label={label} aria-expanded={open} aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
        className="rounded-full text-ss-subtle hover:text-ss-brand focus-visible:outline focus-visible:outline-2 focus-visible:outline-ss-brand">
        <IconInfo className="h-3.5 w-3.5" />
      </button>
      <span id={id} role="tooltip" hidden={!open}
        className="absolute left-0 top-full z-30 mt-1 w-64 max-w-[80vw] rounded-md border border-ss-border bg-ss-panel p-2 text-[11px] font-normal leading-snug text-ss-text shadow-lg [overflow-wrap:anywhere]">
        {text}
      </span>
    </span>
  );
};
