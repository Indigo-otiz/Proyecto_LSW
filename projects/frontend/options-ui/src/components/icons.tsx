// VID-07: catálogo mínimo de iconos propios (solo los que usa la interfaz). Trazo de 1.5 px en `currentColor`, así heredan
// el color del texto en ambos temas. Son decorativos por defecto (aria-hidden): el nombre accesible lo lleva el texto
// visible o el `aria-label` del control que los contiene.
import React from 'react';

type IconProps = { className?: string };

const Svg: React.FC<IconProps & { children: React.ReactNode }> = ({ className = 'h-4 w-4', children }) => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round"
    className={`inline-block shrink-0 ${className}`} aria-hidden="true" focusable="false" data-icon="">
    {children}
  </svg>
);

export const IconLock: React.FC<IconProps> = (p) => <Svg {...p}><rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" /></Svg>;
export const IconAlert: React.FC<IconProps> = (p) => <Svg {...p}><path d="M8 2.5 14 13H2L8 2.5Z" /><path d="M8 6.5v3" /><path d="M8 11.5h.01" /></Svg>;
export const IconCheck: React.FC<IconProps> = (p) => <Svg {...p}><path d="m3.5 8.5 3 3 6-7" /></Svg>;
export const IconCircle: React.FC<IconProps> = (p) => <Svg {...p}><circle cx="8" cy="8" r="4.5" /></Svg>;
export const IconClose: React.FC<IconProps> = (p) => <Svg {...p}><path d="m4 4 8 8M12 4l-8 8" /></Svg>;
export const IconChevronDown: React.FC<IconProps> = (p) => <Svg {...p}><path d="m4.5 6.5 3.5 3.5 3.5-3.5" /></Svg>;
export const IconArrowLeft: React.FC<IconProps> = (p) => <Svg {...p}><path d="M13 8H3M7 4 3 8l4 4" /></Svg>;
export const IconExternal: React.FC<IconProps> = (p) => <Svg {...p}><path d="M9.5 3H13v3.5M13 3 7.5 8.5M11 9.5V13H3V5h3.5" /></Svg>;
export const IconStar: React.FC<IconProps> = (p) => <Svg {...p}><path d="m8 2.5 1.7 3.5 3.8.5-2.8 2.6.7 3.8L8 11.1l-3.4 1.8.7-3.8-2.8-2.6 3.8-.5L8 2.5Z" /></Svg>;
export const IconRefresh: React.FC<IconProps> = (p) => <Svg {...p}><path d="M13 8a5 5 0 1 1-1.5-3.5M13 3v3h-3" /></Svg>;
export const IconSun: React.FC<IconProps> = (p) => <Svg {...p}><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" /></Svg>;
export const IconMoon: React.FC<IconProps> = (p) => <Svg {...p}><path d="M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5Z" /></Svg>;

// v2-bui-navegacion-clara (NAV-01, NAV-02, NAV-04): destinos de la navegación y controles del menú.
export const IconUser: React.FC<IconProps> = (p) => <Svg {...p}><circle cx="8" cy="5.5" r="2.5" /><path d="M3 13.5c.6-2.6 2.6-4 5-4s4.4 1.4 5 4" /></Svg>;
export const IconList: React.FC<IconProps> = (p) => <Svg {...p}><path d="M6 4h7M6 8h7M6 12h7" /><path d="M3 4h.01M3 8h.01M3 12h.01" /></Svg>;
export const IconTable: React.FC<IconProps> = (p) => <Svg {...p}><rect x="2.5" y="3" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M6.5 6.5V13M10 6.5V13" /></Svg>;
export const IconChart: React.FC<IconProps> = (p) => <Svg {...p}><path d="M2.5 13.5h11" /><path d="m3.5 10.5 3-3 2 2 4-4.5" /></Svg>;
export const IconReceipt: React.FC<IconProps> = (p) => <Svg {...p}><path d="M4 2.5h8v11l-2-1-2 1-2-1-2 1v-11Z" /><path d="M6 6h4M6 8.5h4" /></Svg>;
export const IconWallet: React.FC<IconProps> = (p) => <Svg {...p}><rect x="2.5" y="4" width="11" height="9" rx="1.5" /><path d="M10.5 8.5h3M4.5 4l5-1.5" /></Svg>;
export const IconPlug: React.FC<IconProps> = (p) => <Svg {...p}><path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0v-2ZM8 11v2.5" /></Svg>;
export const IconMenu: React.FC<IconProps> = (p) => <Svg {...p}><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" /></Svg>;
export const IconChevronsLeft: React.FC<IconProps> = (p) => <Svg {...p}><path d="m8 4-4 4 4 4M12 4 8 8l4 4" /></Svg>;
export const IconChevronsRight: React.FC<IconProps> = (p) => <Svg {...p}><path d="m4 4 4 4-4 4M8 4l4 4-4 4" /></Svg>;
export const IconInfo: React.FC<IconProps> = (p) => <Svg {...p}><circle cx="8" cy="8" r="5.5" /><path d="M8 7.5v3.5M8 5h.01" /></Svg>;

// v2-marcas-cumplimiento-umbrales (UMB-UI-01..07): resultado de umbral en las fichas de cores. Distinto de IconClose,
// que significa «cerrar» y solo vive dentro de botones con nombre accesible (VID-07).
export const IconPass: React.FC<IconProps> = (p) => <Svg {...p}><path d="m3.5 8.5 3 3 6-7" /></Svg>;
export const IconFail: React.FC<IconProps> = (p) => <Svg {...p}><path d="m4.5 4.5 7 7M11.5 4.5l-7 7" /></Svg>;
