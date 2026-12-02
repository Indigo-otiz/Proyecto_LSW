import './sixseven-login-animation.css';

type SixsevenLoginAnimationProps = {
  /** false = versión estática (sin movimiento). Por defecto true. */
  animated?: boolean;
  className?: string;
};

/**
 * Ilustración animada para el lado izquierdo del login de SIXSEVEN.
 * Solo SVG + CSS: sin datos de mercado, sin llamadas a APIs, sin dependencias.
 * Respeta prefers-reduced-motion automáticamente (ver el CSS).
 * Es decorativa: aria-hidden. El contenedor define el tamaño (ancho/alto 100%).
 */
export function SixsevenLoginAnimation({
  animated = true,
  className,
}: SixsevenLoginAnimationProps) {
  const classes = ['ss-root', animated ? '' : 'ss-static', className ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    <svg
      className={classes}
      viewBox="0 0 640 760"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
      <linearGradient id="ss-bg-lin" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="640" y2="760">
        <stop offset="0" stopColor="#FFFFFF"/>
        <stop offset=".42" stopColor="#FFF2E2"/>
        <stop offset="1" stopColor="#FFF2E2"/>
      </linearGradient>
      <radialGradient id="ss-glow-1" gradientUnits="userSpaceOnUse" cx="540" cy="700" r="360">
        <stop offset="0" stopColor="#FFD9B5" stopOpacity=".75"/>
        <stop offset="1" stopColor="#FFD9B5" stopOpacity="0"/>
      </radialGradient>
      <radialGradient id="ss-glow-2" gradientUnits="userSpaceOnUse" cx="90" cy="60" r="300">
        <stop offset="0" stopColor="#FFFFFF" stopOpacity="1"/>
        <stop offset="1" stopColor="#FFFFFF" stopOpacity="0"/>
      </radialGradient>
      </defs>
      <g className="ss-bg">
        <rect x="-3000" y="-3000" width="6640" height="6760" fill="url(#ss-bg-lin)"/>
        <rect x="-3000" y="-3000" width="6640" height="6760" fill="url(#ss-glow-1)"/>
        <rect x="-3000" y="-3000" width="6640" height="6760" fill="url(#ss-glow-2)"/>
      </g>
      <g className="ss-drift-a">
        <circle cx="528" cy="112" r="122" fill="none" stroke="#FFD9B5" strokeWidth="1.5"/>
        <circle className="ss-spin ss-spin-slow" cx="528" cy="112" r="92" fill="none" stroke="#FF7F11" strokeOpacity=".4" strokeWidth="2" strokeDasharray="1 10" strokeLinecap="round"/>
      </g>
      <g className="ss-drift-b">
        <circle cx="566" cy="676" r="104" fill="#FFD9B5" fillOpacity=".5"/>
        <circle cx="566" cy="676" r="70" fill="none" stroke="#FF7F11" strokeOpacity=".28"/>
      </g>
      <path d="M36 22 H156 M36 36 H156" stroke="#1C1C1C" strokeOpacity=".28" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="0.1 12" fill="none"/>
      <path d="M40 640 H150 M40 654 H150 M40 668 H150" stroke="#FF7F11" strokeOpacity=".45" strokeWidth="2.4" strokeLinecap="round" strokeDasharray="0.1 12" fill="none"/>
      <path d="M596 330 L626 290 M610 346 L640 306 M582 314 L612 274" stroke="#1C1C1C" strokeOpacity=".18" strokeLinecap="round"/>
      <g transform="rotate(18 584 484)">
        <rect className="ss-spin ss-spin-a" x="570" y="470" width="28" height="28" rx="4" fill="none" stroke="#1C1C1C" strokeOpacity=".28"/>
      </g>
      <g transform="rotate(-14 34 340)">
        <rect className="ss-spin ss-spin-b" x="22" y="328" width="24" height="24" rx="4" fill="none" stroke="#FF7F11" strokeOpacity=".6"/>
      </g>
      <path d="M20 728 l12 -12 l12 12 l-12 12 z" fill="#1C1C1C" fillOpacity=".1"/>
      <g transform="translate(36 56)">
        <g className="ss-intro ss-intro-1">
          <g className="ss-float ss-f1">
            <rect x="-2.5" y="7" width="377" height="238" rx="22.5" fill="#1C1C1C" fillOpacity=".022"/>
            <rect x="-5" y="11" width="382" height="238" rx="25" fill="#1C1C1C" fillOpacity=".022"/>
            <rect x="-7.5" y="15" width="387" height="238" rx="27.5" fill="#1C1C1C" fillOpacity=".022"/>
            <rect x="-10" y="19" width="392" height="238" rx="30" fill="#1C1C1C" fillOpacity=".022"/>
            <rect width="372" height="238" rx="20" fill="#FFFFFF" stroke="#1C1C1C" strokeOpacity=".07"/>
            <circle cx="26" cy="26" r="4" fill="#FF7F11"/>
            <text x="40" y="30" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="13" fontWeight="600" fill="#1C1C1C">Precio</text><rect x="280" y="16" width="70" height="20" rx="10" fill="#FFF2E2" stroke="#FFD9B5" strokeOpacity="1"/>
            <text x="315.0" y="29.5" textAnchor="middle" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="10" fill="#1C1C1C" fillOpacity=".55">Ilustrativo</text><line x1="22" y1="74" x2="350" y2="74" stroke="#1C1C1C" strokeOpacity=".07"/>
            <line x1="22" y1="105" x2="350" y2="105" stroke="#1C1C1C" strokeOpacity=".07"/>
            <line x1="22" y1="136" x2="350" y2="136" stroke="#1C1C1C" strokeOpacity=".07"/>
            <line x1="22" y1="167" x2="350" y2="167" stroke="#1C1C1C" strokeOpacity=".07"/>
            <line x1="22" y1="198" x2="350" y2="198" stroke="#1C1C1C" strokeOpacity=".07"/>
            <line x1="40" y1="206" x2="40" y2="210" stroke="#1C1C1C" strokeOpacity=".18"/>
            <line x1="98.4" y1="206" x2="98.4" y2="210" stroke="#1C1C1C" strokeOpacity=".18"/>
            <line x1="156.8" y1="206" x2="156.8" y2="210" stroke="#1C1C1C" strokeOpacity=".18"/>
            <line x1="215.2" y1="206" x2="215.2" y2="210" stroke="#1C1C1C" strokeOpacity=".18"/>
            <line x1="273.6" y1="206" x2="273.6" y2="210" stroke="#1C1C1C" strokeOpacity=".18"/>
            <line x1="332" y1="206" x2="332" y2="210" stroke="#1C1C1C" strokeOpacity=".18"/>
            <g className="ss-candle ss-c0">
              <line x1="40" y1="149.6" x2="40" y2="176.9" stroke="#FF7F11" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".85"/>
              <rect x="34.5" y="155.8" width="11" height="17.4" rx="2.5" fill="#FFD9B5" fillOpacity="1" stroke="#FF7F11" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <g className="ss-candle ss-c1">
              <line x1="69.2" y1="134.8" x2="69.2" y2="162" stroke="#FF7F11" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".85"/>
              <rect x="63.7" y="139.7" width="11" height="16.1" rx="2.5" fill="#FFD9B5" fillOpacity="1" stroke="#FF7F11" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <g className="ss-candle ss-c2">
              <line x1="98.4" y1="136" x2="98.4" y2="153.4" stroke="#1C1C1C" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".8"/>
              <rect x="92.9" y="139.7" width="11" height="8.7" rx="2.5" fill="#1C1C1C" fillOpacity=".88" stroke="#1C1C1C" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <g className="ss-candle ss-c3">
              <line x1="127.6" y1="136" x2="127.6" y2="152.1" stroke="#FF7F11" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".85"/>
              <rect x="122.1" y="143.4" width="11" height="5" rx="2.5" fill="#FFD9B5" fillOpacity="1" stroke="#FF7F11" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <g className="ss-candle ss-c4">
              <line x1="156.8" y1="118.6" x2="156.8" y2="149.6" stroke="#FF7F11" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".85"/>
              <rect x="151.3" y="123.6" width="11" height="19.8" rx="2.5" fill="#FFD9B5" fillOpacity="1" stroke="#FF7F11" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <g className="ss-candle ss-c5">
              <line x1="186" y1="106.2" x2="186" y2="127.3" stroke="#FF7F11" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".85"/>
              <rect x="180.5" y="112.4" width="11" height="11.2" rx="2.5" fill="#FFD9B5" fillOpacity="1" stroke="#FF7F11" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <g className="ss-candle ss-c6">
              <line x1="215.2" y1="107.5" x2="215.2" y2="133.5" stroke="#1C1C1C" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".8"/>
              <rect x="209.7" y="112.4" width="11" height="13.6" rx="2.5" fill="#1C1C1C" fillOpacity=".88" stroke="#1C1C1C" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <g className="ss-candle ss-c7">
              <line x1="244.4" y1="122.4" x2="244.4" y2="138.5" stroke="#1C1C1C" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".8"/>
              <rect x="238.9" y="126.1" width="11" height="7.4" rx="2.5" fill="#1C1C1C" fillOpacity=".88" stroke="#1C1C1C" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <g className="ss-candle ss-c8">
              <line x1="273.6" y1="110" x2="273.6" y2="137.2" stroke="#FF7F11" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".85"/>
              <rect x="268.1" y="116.2" width="11" height="17.4" rx="2.5" fill="#FFD9B5" fillOpacity="1" stroke="#FF7F11" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <g className="ss-candle ss-c9">
              <line x1="302.8" y1="93.8" x2="302.8" y2="122.4" stroke="#FF7F11" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".85"/>
              <rect x="297.3" y="98.8" width="11" height="17.4" rx="2.5" fill="#FFD9B5" fillOpacity="1" stroke="#FF7F11" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <g className="ss-candle ss-c10">
              <line x1="332" y1="87.6" x2="332" y2="103.8" stroke="#FF7F11" strokeWidth="1.4" strokeLinecap="round" strokeOpacity=".85"/>
              <rect x="326.5" y="91.4" width="11" height="7.4" rx="2.5" fill="#FFD9B5" fillOpacity="1" stroke="#FF7F11" strokeOpacity=".9" strokeWidth="1.2"/>
            </g>
            <path className="ss-line" pathLength="1" d="M24 173.2 C26.7 170.3 32.5 161.4 40 155.8 C47.5 150.3 59.5 141 69.2 139.7 C78.9 138.5 88.7 147.8 98.4 148.4 C108.1 149 117.9 147.6 127.6 143.4 C137.3 139.3 147.1 128.8 156.8 123.6 C166.5 118.4 176.3 112 186 112.4 C195.7 112.9 205.5 122.6 215.2 126.1 C224.9 129.6 234.7 135.2 244.4 133.5 C254.1 131.9 263.9 121.9 273.6 116.2 C283.3 110.4 293.1 102.9 302.8 98.8 C312.5 94.7 327.1 92.6 332 91.4" fill="none" stroke="#FF7F11" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/>
            <g className="ss-marker">
              <line x1="332" y1="91.4" x2="350" y2="91.4" stroke="#FF7F11" strokeOpacity=".5" strokeDasharray="2 4" strokeLinecap="round"/>
              <circle className="ss-halo" cx="332" cy="91.4" r="9" fill="#FF7F11" fillOpacity=".22"/>
              <circle cx="332" cy="91.4" r="4.2" fill="#FFFFFF" stroke="#FF7F11" strokeWidth="2.2"/>
            </g>
          </g>
        </g>
      </g>
      <g transform="translate(292 236)">
        <g className="ss-intro ss-intro-2">
          <g className="ss-float ss-f2">
            <rect x="-2.5" y="7" width="317" height="182" rx="22.5" fill="#1C1C1C" fillOpacity=".022"/>
            <rect x="-5" y="11" width="322" height="182" rx="25" fill="#1C1C1C" fillOpacity=".022"/>
            <rect x="-7.5" y="15" width="327" height="182" rx="27.5" fill="#1C1C1C" fillOpacity=".022"/>
            <rect x="-10" y="19" width="332" height="182" rx="30" fill="#1C1C1C" fillOpacity=".022"/>
            <rect width="312" height="182" rx="20" fill="#FFFFFF" stroke="#1C1C1C" strokeOpacity=".07"/>
            <circle cx="26" cy="26" r="4" fill="#FF7F11"/>
            <text x="40" y="30" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="13" fontWeight="600" fill="#1C1C1C">Covered Call</text><rect x="250" y="16" width="40" height="20" rx="10" fill="#FF7F11"/>
            <text x="270.0" y="29.8" textAnchor="middle" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="10.5" fontWeight="700" letterSpacing=".8" fill="#FFFFFF">CC</text><rect x="18" y="56" width="88" height="100" rx="14" fill="#FF7F11" fillOpacity=".05"/>
            <g className="ss-nudge-a">
              <rect x="18" y="56" width="88" height="100" rx="14" fill="none" stroke="#FF7F11" strokeWidth="1.4" strokeDasharray="4 5" strokeLinecap="round"/>
              <rect x="40" y="48" width="44" height="16" rx="8" fill="#FFFFFF" stroke="#FF7F11"/>
              <text x="62" y="59.4" textAnchor="middle" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="9.5" fontWeight="600" fill="#FF7F11">Call</text></g>
            <rect x="32" y="82" width="60" height="14" rx="5" fill="#FFD9B5" stroke="#FF7F11" strokeOpacity=".45"/>
            <rect x="40" y="87" width="22" height="4" rx="2" fill="#FF7F11" fillOpacity=".55"/>
            <rect x="35" y="100" width="60" height="14" rx="5" fill="#FFD9B5" stroke="#FF7F11" strokeOpacity=".45"/>
            <rect x="43" y="105" width="22" height="4" rx="2" fill="#FF7F11" fillOpacity=".55"/>
            <rect x="30" y="118" width="60" height="14" rx="5" fill="#FFD9B5" stroke="#FF7F11" strokeOpacity=".45"/>
            <rect x="38" y="123" width="22" height="4" rx="2" fill="#FF7F11" fillOpacity=".55"/>
            <text x="62" y="148" textAnchor="middle" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="9.5" fill="#1C1C1C" fillOpacity=".55">Acciones</text><line x1="124" y1="152" x2="290" y2="152" stroke="#1C1C1C" strokeOpacity=".15"/>
            <line x1="124" y1="62" x2="124" y2="152" stroke="#1C1C1C" strokeOpacity=".15"/>
            <rect x="125" y="62" width="165" height="42" fill="#FFD9B5" fillOpacity=".3"/>
            <rect className="ss-band ss-strike-a" x="124" y="98" width="166" height="12" rx="6" fill="#FF7F11" fillOpacity=".16"/>
            <line className="ss-strike ss-strike-a" x1="124" y1="104" x2="290" y2="104" stroke="#FF7F11" strokeWidth="1.6" strokeDasharray="6 5" strokeLinecap="round"/>
            <text x="129" y="95" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="9.5" fill="#1C1C1C" fillOpacity=".55">Strike</text><path d="M128 146 C131 144.7 140.7 138.5 146 138 C151.3 137.5 154.7 144.3 160 143 C165.3 141.7 172 133.5 178 130 C184 126.5 189.7 125 196 122 C202.3 119 209.7 115 216 112 C222.3 109 226.3 108.3 234 104 C241.7 99.7 253 91.7 262 86 C271 80.3 283.7 72.7 288 70" fill="none" stroke="#1C1C1C" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            <circle cx="234" cy="104" r="4.2" fill="#FFFFFF" stroke="#FF7F11" strokeWidth="2.2"/>
          </g>
        </g>
      </g>
      <g transform="translate(40 390)">
        <g className="ss-intro ss-intro-3">
          <g className="ss-float ss-f3">
            <rect x="-2.5" y="7" width="317" height="182" rx="22.5" fill="#1C1C1C" fillOpacity=".022"/>
            <rect x="-5" y="11" width="322" height="182" rx="25" fill="#1C1C1C" fillOpacity=".022"/>
            <rect x="-7.5" y="15" width="327" height="182" rx="27.5" fill="#1C1C1C" fillOpacity=".022"/>
            <rect x="-10" y="19" width="332" height="182" rx="30" fill="#1C1C1C" fillOpacity=".022"/>
            <rect width="312" height="182" rx="20" fill="#FFFFFF" stroke="#1C1C1C" strokeOpacity=".07"/>
            <circle cx="26" cy="26" r="4" fill="#FF7F11"/>
            <text x="40" y="30" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="13" fontWeight="600" fill="#1C1C1C">Cash-Secured Put</text><rect x="246" y="16" width="44" height="20" rx="10" fill="#1C1C1C"/>
            <text x="268.0" y="29.8" textAnchor="middle" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="10.5" fontWeight="700" letterSpacing=".8" fill="#FFFFFF">CSP</text><rect x="18" y="56" width="92" height="100" rx="14" fill="#FFF2E2" stroke="#FFD9B5"/>
            <g className="ss-nudge-b">
              <rect x="30" y="68" width="64" height="22" rx="6" fill="#FFD9B5" stroke="#FF7F11" strokeOpacity=".5"/>
              <circle cx="62" cy="79" r="5" fill="none" stroke="#FF7F11" strokeOpacity=".7" strokeWidth="1.3"/>
              <rect x="36" y="77" width="8" height="4" rx="2" fill="#FF7F11" fillOpacity=".5"/>
              <rect x="80" y="77" width="8" height="4" rx="2" fill="#FF7F11" fillOpacity=".5"/>
              <rect x="35" y="84" width="64" height="22" rx="6" fill="#FFD9B5" stroke="#FF7F11" strokeOpacity=".5"/>
              <circle cx="67" cy="95" r="5" fill="none" stroke="#FF7F11" strokeOpacity=".7" strokeWidth="1.3"/>
              <rect x="41" y="93" width="8" height="4" rx="2" fill="#FF7F11" fillOpacity=".5"/>
              <rect x="85" y="93" width="8" height="4" rx="2" fill="#FF7F11" fillOpacity=".5"/>
              <rect x="27" y="100" width="64" height="22" rx="6" fill="#FFD9B5" stroke="#FF7F11" strokeOpacity=".5"/>
              <circle cx="59" cy="111" r="5" fill="none" stroke="#FF7F11" strokeOpacity=".7" strokeWidth="1.3"/>
              <rect x="33" y="109" width="8" height="4" rx="2" fill="#FF7F11" fillOpacity=".5"/>
              <rect x="77" y="109" width="8" height="4" rx="2" fill="#FF7F11" fillOpacity=".5"/>
            </g>
            <circle cx="104" cy="58" r="12" fill="#1C1C1C"/>
            <path d="M100.6 56.2 v-1.8 a3.4 3.4 0 0 1 6.8 0 v1.8" fill="none" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round"/>
            <rect x="99" y="56" width="10" height="8" rx="2" fill="#FFFFFF"/>
            <text x="64" y="148" textAnchor="middle" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="9.5" fill="#1C1C1C" fillOpacity=".55">Efectivo</text><line x1="124" y1="152" x2="266" y2="152" stroke="#1C1C1C" strokeOpacity=".15"/>
            <line x1="124" y1="62" x2="124" y2="152" stroke="#1C1C1C" strokeOpacity=".15"/>
            <rect x="125" y="108" width="141" height="44" fill="#FFD9B5" fillOpacity=".5"/>
            <text x="130" y="141" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="9.5" fill="#1C1C1C" fillOpacity=".5">Respaldo</text><rect className="ss-band ss-strike-b" x="124" y="102" width="142" height="12" rx="6" fill="#FF7F11" fillOpacity=".16"/>
            <line className="ss-strike ss-strike-b" x1="124" y1="108" x2="266" y2="108" stroke="#FF7F11" strokeWidth="1.6" strokeDasharray="6 5" strokeLinecap="round"/>
            <text x="129" y="99" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="9.5" fill="#1C1C1C" fillOpacity=".55">Strike</text><path d="M128 72 C131 73.3 140.7 79.3 146 80 C151.3 80.7 154.3 74.3 160 76 C165.7 77.7 173.7 86.2 180 90 C186.3 93.8 192.3 96.7 198 99 C203.7 101.3 209 102.8 214 104 C219 105.2 223.3 106.8 228 106 C232.7 105.2 237.7 101.5 242 99 C246.3 96.5 250 93.3 254 91 C258 88.7 264 86 266 85" fill="none" stroke="#1C1C1C" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            <circle cx="228" cy="106" r="4.2" fill="#FFFFFF" stroke="#FF7F11" strokeWidth="2.2"/>
          </g>
        </g>
      </g>
      <g transform="translate(316 520)">
        <g className="ss-intro ss-intro-4">
          <g className="ss-float ss-f4">
            <rect x="-2.5" y="7" width="277" height="200" rx="22.5" fill="#1C1C1C" fillOpacity=".05"/>
            <rect x="-5" y="11" width="282" height="200" rx="25" fill="#1C1C1C" fillOpacity=".05"/>
            <rect x="-7.5" y="15" width="287" height="200" rx="27.5" fill="#1C1C1C" fillOpacity=".05"/>
            <rect x="-10" y="19" width="292" height="200" rx="30" fill="#1C1C1C" fillOpacity=".05"/>
            <rect width="272" height="200" rx="20" fill="#1C1C1C" stroke="#1C1C1C" strokeOpacity="1"/>
            <circle cx="26" cy="26" r="4" fill="#FF7F11"/>
            <text x="40" y="30" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="13" fontWeight="600" fill="#FFF2E2">Análisis</text><rect x="180" y="16" width="70" height="20" rx="10" fill="none" stroke="#FFF2E2" strokeOpacity=".3"/>
            <text x="215.0" y="29.5" textAnchor="middle" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="10" fill="#FFF2E2" fillOpacity=".7">Ilustrativo</text><line x1="20" y1="154" x2="138" y2="154" stroke="#FFF2E2" strokeOpacity=".15"/>
            <rect className="ss-bar ss-b0" x="26" y="118" width="14" height="36" rx="4" fill="#FFD9B5" fillOpacity=".9"/>
            <rect className="ss-bar ss-b1" x="49" y="96" width="14" height="58" rx="4" fill="#FFD9B5" fillOpacity=".9"/>
            <rect className="ss-bar ss-b2" x="72" y="110" width="14" height="44" rx="4" fill="#FFD9B5" fillOpacity=".9"/>
            <rect className="ss-bar ss-b3" x="95" y="78" width="14" height="76" rx="4" fill="#FF7F11" fillOpacity="1"/>
            <rect className="ss-bar ss-b4" x="118" y="92" width="14" height="62" rx="4" fill="#FFD9B5" fillOpacity=".9"/>
            <circle cx="206" cy="98" r="32" fill="none" stroke="#FFF2E2" strokeOpacity=".12" strokeWidth="9"/>
            <circle className="ss-ring" cx="206" cy="98" r="32" fill="none" stroke="#FF7F11" strokeWidth="9" strokeLinecap="round" strokeDasharray="130 201" transform="rotate(-90 206 98)"/>
            <text x="206" y="103.5" textAnchor="middle" fontFamily="Inter, 'SF Pro Text', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" fontSize="16" fontWeight="600" fill="#FFF2E2">%</text><rect x="164" y="146" width="40" height="18" rx="9" fill="#FFF2E2" fillOpacity=".08" stroke="#FFF2E2" strokeOpacity=".2"/>
            <path d="M174 155.4 l4 -5 l4 5 z" fill="#FF7F11"/>
            <rect x="187" y="153" width="12" height="4" rx="2" fill="#FFF2E2" fillOpacity=".3"/>
            <rect x="212" y="146" width="40" height="18" rx="9" fill="#FFF2E2" fillOpacity=".08" stroke="#FFF2E2" strokeOpacity=".2"/>
            <path d="M222 150.6 l4 5 l4 -5 z" fill="#FFD9B5"/>
            <rect x="235" y="153" width="12" height="4" rx="2" fill="#FFF2E2" fillOpacity=".3"/>
            <rect x="26" y="170" width="86" height="5" rx="2.5" fill="#FFF2E2" fillOpacity=".16"/>
            <rect x="26" y="181" width="54" height="5" rx="2.5" fill="#FFF2E2" fillOpacity=".1"/>
          </g>
        </g>
      </g>
      <g className="ss-drift-b">
        <circle cx="420" cy="70" r="5" fill="#FF7F11"/>
      </g>
      <g className="ss-drift-a">
        <circle cx="620" cy="470" r="9" fill="none" stroke="#FF7F11" strokeWidth="1.6"/>
      </g>
      <g className="ss-drift-b">
        <path d="M300 744 l7 -7 l7 7 l-7 7 z" fill="#1C1C1C" fillOpacity=".85"/>
      </g>
    </svg>
  );
}

export default SixsevenLoginAnimation;
