// v2-bui-pantalla-acceso (ACX-03…06, ACX-08): contenedor del arte aprobado. El componente y su CSS se usan tal como se
// entregaron (src/components/auth/approved/, SHA-256 en el Change); aquí solo se añaden la región decorativa oculta, la
// pausa externa, la elección estática/animada y el aislamiento de fallos. No llama APIs ni lee datos.
import React, { useEffect, useState } from 'react';
import SixsevenLoginAnimation from './approved/SixsevenLoginAnimation';
import { FONT_FAMILY_SANS } from '../../theme/tokens';
import './login-visual.css';

/** Coincidencia de una media query, actualizada si cambia (ancho, movimiento reducido). Sin matchMedia: `fallback`. */
export function useMediaQuery(query: string, fallback = false): boolean {
  const read = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : fallback);
  const [matches, setMatches] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, [query]);
  return matches;
}

/** Si el dibujo falla, se conserva solo el fondo del área: marca, textos y formulario no dependen de él (ACX-06). */
class VisualBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { /* decorativo: no se registra ni se reintenta */ }
  render() { return this.state.failed ? <div data-testid="login-visual-fallback" className="h-full w-full" /> : this.props.children; }
}

export const LoginVisual: React.FC<{ className?: string }> = ({ className = '' }) => {
  const twoColumns = useMediaQuery('(min-width: 1024px)');
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [paused, setPaused] = useState(false);
  // Movimiento solo en escritorio y sin preferencia de movimiento reducido; en móvil, la escena estática completa (ACX-05).
  const animated = twoColumns;
  const motionAvailable = animated && !reducedMotion;
  return (
    <div
      data-testid="login-visual"
      data-paused={motionAvailable && paused ? 'true' : 'false'}
      className={`login-visual relative overflow-hidden ${className}`}
      style={{ ['--login-visual-font' as string]: FONT_FAMILY_SANS }}
    >
      <div className="login-visual__art" aria-hidden="true">
        <VisualBoundary>
          <SixsevenLoginAnimation animated={animated} />
        </VisualBoundary>
      </div>
      {motionAvailable && (
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          className="absolute bottom-4 left-4 rounded-md border border-ss-border bg-ss-panel px-3 py-1.5 text-xs font-medium text-ss-text shadow-sm hover:border-ss-brand"
        >
          {paused ? 'Reanudar animación' : 'Pausar animación'}
        </button>
      )}
    </div>
  );
};
