import React, { useEffect, useRef, useState, memo } from 'react';
import { useApp } from '../context/AppContext';

export interface TradingViewChartProps {
  symbol: string;
  defaultHeight?: number;
  showTitle?: boolean;
}

const SIZE_OPTIONS = [
  { label: '550px', val: 550 },
  { label: '680px', val: 680 },
  { label: '850px', val: 850 },
  { label: '1000px', val: 1000 },
];

export const TradingViewChart: React.FC<TradingViewChartProps> = memo(({
  symbol,
  defaultHeight = 680,
  showTitle = true,
}) => {
  const { theme } = useApp();
  const containerRef = useRef<HTMLDivElement>(null);
  const [chartHeight, setChartHeight] = useState<number>(defaultHeight);

  const cleanSym = (symbol || 'AAPL').toUpperCase().trim();

  useEffect(() => {
    if (!containerRef.current) return;

    // Clear previous widget
    containerRef.current.innerHTML = '';

    const widgetContainer = document.createElement('div');
    widgetContainer.className = 'tradingview-widget-container__widget';
    widgetContainer.style.height = `${chartHeight}px`;
    widgetContainer.style.minHeight = `${chartHeight}px`;
    widgetContainer.style.width = '100%';
    containerRef.current.appendChild(widgetContainer);

    const script = document.createElement('script');
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.type = 'text/javascript';
    script.async = true;

    // Map common index/etf symbols or default to standard US equity
    let tvSymbol = cleanSym;
    if (['SPY', 'IWM', 'DIA'].includes(cleanSym)) {
      tvSymbol = `AMEX:${cleanSym}`;
    } else if (['QQQ', 'AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'GOOGL', 'META', 'AMD'].includes(cleanSym)) {
      tvSymbol = `NASDAQ:${cleanSym}`;
    }

    const isLight = theme === 'light';

    script.innerHTML = JSON.stringify({
      autosize: false,
      width: '100%',
      height: chartHeight,
      symbol: tvSymbol,
      interval: 'D',
      timezone: 'America/New_York',
      theme: isLight ? 'light' : 'dark',
      style: '1',
      locale: 'es',
      enable_publishing: false,
      allow_symbol_change: true,
      calendar: false,
      support_host: 'https://www.tradingview.com',
      backgroundColor: isLight ? 'rgba(255, 255, 255, 1)' : 'rgba(15, 23, 42, 1)',
      gridColor: isLight ? 'rgba(226, 232, 240, 0.8)' : 'rgba(30, 41, 59, 0.4)',
      hide_top_toolbar: false,
      hide_legend: false,
      save_image: false,
      studies: [
        'MASimple@tv-basicstudies',
        'RSI@tv-basicstudies',
      ],
    });

    containerRef.current.appendChild(script);
  }, [cleanSym, chartHeight, theme]);

  return (
    <div className="bg-ss-panel border border-ss-border rounded-lg p-4 space-y-3">
      {showTitle ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ss-border/60 pb-2">
          <div className="flex items-center gap-2">
            <span className="text-xs tabular-nums font-bold text-ss-text uppercase tracking-wider">
              Análisis Técnico en Vivo · TradingView
            </span>
            <span className="text-[10px] tabular-nums px-2 py-0.5 rounded bg-ss-raised text-ss-brand border border-ss-border">
              {cleanSym}
            </span>
            <span className="text-[10px] tabular-nums text-ss-subtle hidden sm:inline">
              Velas Diarias + RSI + SMA
            </span>
          </div>

          {/* Size controls */}
          <div className="flex items-center gap-1.5 text-[11px] tabular-nums">
            <span className="text-ss-subtle text-[10px] mr-1">Altura:</span>
            {SIZE_OPTIONS.map((size) => (
              <button
                key={size.val}
                type="button"
                onClick={() => setChartHeight(size.val)}
                className={`px-2 py-0.5 rounded transition-colors ${
                  chartHeight === size.val
                    ? 'bg-ss-brand text-ss-onBrand font-bold'
                    : 'bg-ss-bg text-ss-muted hover:text-ss-text border border-ss-border'
                }`}
              >
                {size.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div
        ref={containerRef}
        className="tradingview-widget-container rounded overflow-hidden relative w-full"
        style={{ height: `${chartHeight}px`, minHeight: `${chartHeight}px`, width: '100%' }}
      />
      <style>{`
        .tradingview-widget-container iframe {
          height: ${chartHeight}px !important;
          min-height: ${chartHeight}px !important;
          width: 100% !important;
        }
      `}</style>
    </div>
  );
});
