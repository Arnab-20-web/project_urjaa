import { useRef, useState, useCallback, useEffect } from 'react';
import {
  createChart,
  IChartApi,
  ISeriesApi,
  LineData,
  CandlestickData,
  Time,
  LineStyle,
  CrosshairMode,
  LineSeries,
  BaselineSeries,
  CandlestickSeries,
  createSeriesMarkers,
} from 'lightweight-charts';
import { useMarketDataStore } from '../stores/useMarketDataStore';

// ── Types ─────────────────────────────────────────────────────────────────────

interface Position {
  id: string;
  instrument: string;
  instrumentKey: string;
  strike: number;
  lotSize: number;
  totalQty: number;
  expiry: string;
  optionType: 'CE' | 'PE';
  transactionType: 'BUY' | 'SELL';
  entryLTP: number;
  currentLTP: number;
  pnl: number;
  entryDateTime: number;
}

interface ExitEvent {
  timestamp: number;
  kind: 'target' | 'sl' | 'exit';
  slAmount?: number;
}

export interface AnalyzerPnLProps {
  positions: Position[];
  allStrategies?: { name: string; positions: Position[] }[];
  strategyId?: number;
  strategyName?: string;
  exitEvent?: ExitEvent | null;
  theme?: 'light' | 'dark';
}

// ── Constants ─────────────────────────────────────────────────────────────────

const CANDLES_PER_DAY = 500;
const SCROLL_CANDLE_LIMIT = 500;

const SPOT_KEY_MAP: Record<string, string> = {
  NIFTY: 'NSE_INDEX|Nifty 50',
  BANKNIFTY: 'NSE_INDEX|Nifty Bank',
  FINNIFTY: 'NSE_INDEX|NIFTY FIN SERVICE',
  MIDCPNIFTY: 'NSE_INDEX|NIFTY MID SELECT',
  SENSEX: 'BSE_INDEX|SENSEX',
};

const SPOT_COLORS = ['#facc15', '#fb923c', '#a3e635', '#f0abfc', '#67e8f9'];

// Per-strategy MTM line colors (distinct from spot colors)
const STRATEGY_COLORS = ['#3b82f6', '#a855f7', '#06b6d4', '#f97316', '#10b981', '#f43f5e'];

// ── Helpers ───────────────────────────────────────────────────────────────────

const IST_OFFSET_SEC = 19800; // UTC+5:30 in seconds

/**
 * Round a ms timestamp down to the nearest IST minute boundary,
 * returned as UTC Unix seconds — same bucket as API candles.
 */
function msToMinuteSec(ms: number): number {
  const nowSec = Math.floor(ms / 1000);
  return Math.floor((nowSec + IST_OFFSET_SEC) / 60) * 60 - IST_OFFSET_SEC;
}

/**
 * IST 9:15 AM in Unix seconds for the IST calendar date of dateMs.
 * Uses Asia/Kolkata locale string to get the correct IST date on any machine timezone.
 * Matches the pattern used in MTMChart.tsx: getMarketOpenSecondsForDate / getLatestTradingDayOpenSeconds.
 */
function ist915ForDate(dateMs: number): number {
  const istDate = new Date(new Date(dateMs).toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  // 9:15 AM IST = UTC 3:45 AM (subtract 5h30m = 330 min)
  const marketOpenUTC = new Date(Date.UTC(istDate.getFullYear(), istDate.getMonth(), istDate.getDate(), 9, 15, 0) - 330 * 60 * 1000);
  return Math.floor(marketOpenUTC.getTime() / 1000);
}

async function fetchCandlesForKey(
  instrumentKey: string,
  from: number,
  untilMs: number,
  pageLimit = CANDLES_PER_DAY,
): Promise<{ candles: any[]; prevTimestamp: number | null }> {
  let allCandles: any[] = [];
  let currentFrom = from;
  let lastPrevTimestamp: number | null = null;

  for (let page = 0; page < 20; page++) {
    const url = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(instrumentKey)}&interval=I1&from=${currentFrom}&limit=${pageLimit}`;
    const res = await fetch(url);
    const data = await res.json();
    const candles: any[] = data.data?.data?.candles || data.data?.candles || [];
    const prevTs: number | null = data.data?.data?.meta?.prevTimestamp || data.data?.meta?.prevTimestamp || null;

    allCandles = [...candles, ...allCandles];
    lastPrevTimestamp = prevTs;

    if (!prevTs) break;
    const oldestTs = candles.length > 0 ? Math.min(...candles.map((c: any) => c[0])) : 0;
    if (oldestTs > 0 && oldestTs <= untilMs) break;
    currentFrom = prevTs;
  }

  return { candles: allCandles, prevTimestamp: lastPrevTimestamp };
}

/**
 * Build per-minute cumulative MTM P&L line data.
 * Starts at 9:15 AM with value 0, stays flat until entry, then tracks real MTM.
 */
function calcMTMLineData(
  candlesMap: Map<string, any[]>,
  positions: Position[],
): LineData[] {
  if (positions.length === 0) return [];

  const earliestEntry = Math.min(...positions.map(p => p.entryDateTime));
  const startSec = ist915ForDate(earliestEntry);

  // Build pnlMap: minute-ts (seconds) -> cumulative pnl across all positions
  const pnlMap = new Map<number, number>();

  positions.forEach(pos => {
    const candles = candlesMap.get(pos.instrumentKey);
    if (!candles || candles.length === 0) return;
    const sorted = candles.slice().sort((a, b) => a[0] - b[0]);
    const entryMinSec = msToMinuteSec(pos.entryDateTime);
    const ref = pos.entryLTP;
    const qty = pos.totalQty || pos.lotSize;

    sorted.forEach((c: any[]) => {
      const candleSec = Math.floor(c[0] / 1000);
      if (candleSec < entryMinSec) return;
      const pnl = pos.transactionType === 'BUY' ? (c[4] - ref) * qty : (ref - c[4]) * qty;
      pnlMap.set(candleSec, (pnlMap.get(candleSec) || 0) + pnl);
    });
  });

  // Collect all minute timestamps that appear in candles, from 9:15 onward
  const allCandleSecs = new Set<number>();
  positions.forEach(pos => {
    const candles = candlesMap.get(pos.instrumentKey);
    if (!candles) return;
    candles.forEach((c: any[]) => {
      const sec = Math.floor(c[0] / 1000);
      if (sec >= startSec) allCandleSecs.add(sec);
    });
  });

  const sortedSecs = Array.from(allCandleSecs).sort((a, b) => a - b);
  if (sortedSecs.length === 0) return [];

  // Ensure 9:15 anchor exists
  if (sortedSecs[0] > startSec) sortedSecs.unshift(startSec);

  // Earliest entry minute sec — before this all values are 0
  const entryMinSec = msToMinuteSec(earliestEntry);

  const result: LineData[] = [];
  for (const sec of sortedSecs) {
    const value = sec < entryMinSec ? 0 : (pnlMap.get(sec) ?? result[result.length - 1]?.value ?? 0);
    result.push({ time: sec as Time, value });
  }

  return result;
}

/**
 * Convert per-minute MTM LineData into OHLC CandlestickData.
 * Each candle = 1 minute. open = prev close (or 0), close = current value.
 */
function lineDataToCandleData(lineData: LineData[]): CandlestickData[] {
  return lineData.map((pt, i) => {
    const open = i === 0 ? 0 : (lineData[i - 1].value as number);
    const close = pt.value as number;
    return {
      time: pt.time,
      open,
      high: Math.max(open, close),
      low: Math.min(open, close),
      close,
    };
  });
}

function spotCandlesToLine(candles: any[], startSec: number): LineData[] {
  return candles
    .map((c: any[]) => ({ time: Math.floor(c[0] / 1000) as Time, value: c[4] }))
    .filter(p => (p.time as number) >= startSec)
    .sort((a, b) => (a.time as number) - (b.time as number));
}

/** Current IST minute boundary as UTC Unix seconds — matches API candle timestamps. */
function istMinuteSec(): number {
  const nowSec = Math.floor(Date.now() / 1000);
  return Math.floor((nowSec + IST_OFFSET_SEC) / 60) * 60 - IST_OFFSET_SEC;
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function AnalyzerPnL({ positions, allStrategies, strategyId, strategyName, exitEvent: _exitEvent, theme = 'dark' }: AnalyzerPnLProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  // Chart refs
  const chartRef = useRef<IChartApi | null>(null);
  // index -> strategy baseline series (one per strategy in allStrategies)
  const strategySeriesRef = useRef<ISeriesApi<'Line'>[]>([]);
  // total MTM series (only when >1 strategy)
  const totalSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  // spotKey -> series
  const spotSeriesRef = useRef<Map<string, ISeriesApi<'Line'>>>(new Map());

  // Data refs
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const allStrategiesRef = useRef(allStrategies);
  allStrategiesRef.current = allStrategies;
  const prevLTPsRef = useRef<Map<string, number>>(new Map());
  const lastMinuteSecRef = useRef(0);
  const prevTimestampsRef = useRef<Map<string, number>>(new Map());
  const isFetchingRef = useRef(false);
  const chartLoadedRef = useRef(false);
  const prevStrategyIdRef = useRef(strategyId);

  // Per-series specs (positions + label) — kept in sync by fetchAndBuild for WS updates
  type SeriesSpec = { label: string; positions: Position[]; color: string; lineWidth: number; priceLineVisible: boolean };
  const seriesSpecsRef = useRef<SeriesSpec[]>([]);

  // Per-series MTM line data (for live append): index mirrors strategySeriesRef
  const strategyMtmDataRef = useRef<LineData[][]>([]);
  // Total MTM line data (unused but kept for compat)
  const totalMtmDataRef = useRef<LineData[]>([]);

  // Candlestick series refs (parallel to strategySeriesRef)
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'>[]>([]);

  const [chartMode, setChartMode] = useState<'live' | 'history'>('live');
  const [mtmViewMode, setMtmViewMode] = useState<'baseline' | 'candle'>('baseline');
  const mtmViewModeRef = useRef(mtmViewMode);
  mtmViewModeRef.current = mtmViewMode;
  const [isLoading, setIsLoading] = useState(false);
  const chartModeRef = useRef(chartMode);
  chartModeRef.current = chartMode;

  // ── Series visibility toggles ─────────────────────────────────────────────
  type SeriesToggle = { label: string; color: string; kind: 'mtm' | 'spot'; idx: number; visible: boolean };
  const [seriesToggle, setSeriesToggle] = useState<SeriesToggle[]>([]);

  const isDark = theme === 'dark';

  // ── Init chart ───────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      layout: {
        background: { color: isDark ? '#0a0a0a' : '#ffffff' },
        textColor: isDark ? '#9ca3af' : '#6b7280',
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)' },
        horzLines: { color: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)' },
      },
      crosshair: { mode: CrosshairMode.Normal },
      leftPriceScale: { visible: false },
      rightPriceScale: { visible: true, borderColor: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)' },
      localization: {
        timeFormatter: (timestamp: number) =>
          new Date(timestamp * 1000).toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          }),
        dateFormat: 'dd MMM yyyy',
      },
      timeScale: {
        borderColor: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)',
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (timestamp: number, tickMarkType: number) => {
          const date = new Date(timestamp * 1000);
          if (tickMarkType === 2) {
            return date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
          }
          return date.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
        },
      },
      width: containerRef.current.clientWidth,
      height: containerRef.current.clientHeight,
    });

    chartRef.current = chart;

    // Resize observer
    const ro = new ResizeObserver(() => {
      if (containerRef.current && chartRef.current) {
        chartRef.current.applyOptions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight,
        });
      }
    });
    ro.observe(containerRef.current);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      strategySeriesRef.current = [];
      totalSeriesRef.current = null;
      spotSeriesRef.current.clear();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Clear all series ─────────────────────────────────────────────────────────
  const clearSeries = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    strategySeriesRef.current.forEach(s => { try { chart.removeSeries(s); } catch {} });
    strategySeriesRef.current = [];
    candleSeriesRef.current.forEach(s => { try { chart.removeSeries(s); } catch {} });
    candleSeriesRef.current = [];
    if (totalSeriesRef.current) {
      try { chart.removeSeries(totalSeriesRef.current); } catch {}
      totalSeriesRef.current = null;
    }
    spotSeriesRef.current.forEach(s => { try { chart.removeSeries(s); } catch {} });
    spotSeriesRef.current.clear();
    prevTimestampsRef.current.clear();
    prevLTPsRef.current.clear();
    lastMinuteSecRef.current = 0;
    strategyMtmDataRef.current = [];
    totalMtmDataRef.current = [];
    seriesSpecsRef.current = [];
  }, []);

  // ── Fetch & build ────────────────────────────────────────────────────────────
  const fetchAndBuild = useCallback(async () => {
    const pos = positionsRef.current;
    const chart = chartRef.current;
    if (pos.length === 0 || !chart) return;
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    setIsLoading(true);
    clearSeries();

    try {
      const mode = chartModeRef.current;
      const todayEnd = new Date(); todayEnd.setHours(23, 59, 59, 999);
      const from = todayEnd.getTime();

      // Use allStrategies if available (multi-strategy), else fall back to single positions
      const strategies = (allStrategiesRef.current && allStrategiesRef.current.length > 0)
        ? allStrategiesRef.current
        : [{ name: strategyName || 'MTM P&L', positions: pos }];

      const allPos = strategies.flatMap(s => s.positions);
      const earliestEntry = Math.min(...allPos.map(p => p.entryDateTime));
      const untilMs = mode === 'history' ? earliestEntry : from;

      // Collect all unique keys to fetch
      const allOptionKeys = [...new Set(allPos.map(p => p.instrumentKey))];
      const instrumentNames = [...new Set(allPos.map(p => p.instrument))];
      const spotEntries = instrumentNames
        .filter(n => SPOT_KEY_MAP[n])
        .map((n, i) => ({ name: n, key: SPOT_KEY_MAP[n], color: SPOT_COLORS[i % SPOT_COLORS.length] }));
      const spotKeys = spotEntries.map(e => e.key).filter(k => !allOptionKeys.includes(k));
      const allFetchKeys = [...allOptionKeys, ...spotKeys];

      const results = await Promise.all(
        allFetchKeys.map(k => fetchCandlesForKey(k, from, untilMs).then(r => ({ key: k, result: r })))
      );

      const candlesMap = new Map<string, any[]>();
      results.forEach(({ key, result }) => {
        candlesMap.set(key, result.candles);
        if (result.prevTimestamp) prevTimestampsRef.current.set(key, result.prevTimestamp);
      });

      chart.applyOptions({ rightPriceScale: { visible: true, borderColor: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)' } });

      const mtmScaleMargins = { top: 0.30, bottom: 0.05 };

      // ── Build flat list of series to render ───────────────────────────────
      // Groups: per strategy × per instrument, then per-strategy total (if >1 instrument),
      // then grand total (if >1 strategy).
      const seriesSpecs: SeriesSpec[] = [];

      const multiStrategy = strategies.length > 1;
      let colorIdx = 0;

      strategies.forEach((strat) => {
        if (strat.positions.length === 0) return;
        const instrNames = [...new Set(strat.positions.map(p => p.instrument))];
        const multiInstr = instrNames.length > 1;

        instrNames.forEach(instrName => {
          const instrPos = strat.positions.filter(p => p.instrument === instrName);
          const color = STRATEGY_COLORS[colorIdx % STRATEGY_COLORS.length];
          colorIdx++;
          const label = multiStrategy
            ? `${strat.name} — ${instrName}`
            : instrName;
          seriesSpecs.push({ label, positions: instrPos, color, lineWidth: 2, priceLineVisible: false });
        });

        // Per-strategy total (only if >1 instrument in this strategy)
        if (multiInstr) {
          seriesSpecs.push({
            label: multiStrategy ? `${strat.name} Total` : 'Total MTM',
            positions: strat.positions,
            color: '#f59e0b',
            lineWidth: 3,
            priceLineVisible: !multiStrategy,
          });
        }
      });

      // Grand total (only if >1 strategy)
      if (multiStrategy) {
        seriesSpecs.push({
          label: 'Grand Total',
          positions: allPos,
          color: '#22c55e',
          lineWidth: 3,
          priceLineVisible: true,
        });
      }

      // ── Render series ──────────────────────────────────────────────────────
      strategyMtmDataRef.current = [];
      strategySeriesRef.current = [];
      candleSeriesRef.current = [];

      const isCandle = mtmViewModeRef.current === 'candle';

      seriesSpecs.forEach((spec, idx) => {
        const mtmData = calcMTMLineData(candlesMap, spec.positions);
        strategyMtmDataRef.current[idx] = mtmData;

        // ── Baseline series ──
        const series = chart.addSeries(BaselineSeries, {
          baseValue: { type: 'price', price: 0 },
          topLineColor: '#22c55e',
          topFillColor1: 'rgba(34,197,94,0.25)',
          topFillColor2: 'rgba(34,197,94,0.05)',
          bottomLineColor: '#ef4444',
          bottomFillColor1: 'rgba(239,68,68,0.05)',
          bottomFillColor2: 'rgba(239,68,68,0.25)',
          lineWidth: spec.lineWidth as 1 | 2 | 3 | 4,
          title: spec.label,
          priceScaleId: 'right',
          lastValueVisible: true,
          priceLineVisible: spec.priceLineVisible,
          crosshairMarkerVisible: true,
          visible: !isCandle,
        });
        series.setData(mtmData);
        series.priceScale().applyOptions({ scaleMargins: mtmScaleMargins });
        strategySeriesRef.current[idx] = series as unknown as ISeriesApi<'Line'>;

        // ── Candlestick series ──
        const candleSeries = chart.addSeries(CandlestickSeries, {
          upColor: '#22c55e',
          downColor: '#ef4444',
          borderUpColor: '#22c55e',
          borderDownColor: '#ef4444',
          wickUpColor: '#22c55e',
          wickDownColor: '#ef4444',
          title: spec.label,
          priceScaleId: 'right',
          lastValueVisible: true,
          priceLineVisible: spec.priceLineVisible,
          visible: isCandle,
        });
        candleSeries.setData(lineDataToCandleData(mtmData));
        candleSeries.priceScale().applyOptions({ scaleMargins: mtmScaleMargins });
        candleSeriesRef.current[idx] = candleSeries;

        // Entry marker on baseline series
        const entryMinSec = msToMinuteSec(Math.min(...spec.positions.map(p => p.entryDateTime)));
        createSeriesMarkers(series, [{
          time: entryMinSec as Time,
          position: 'belowBar',
          color: spec.color,
          shape: 'arrowUp',
          text: spec.label,
          size: 1,
        }]);
      });

      // Store specs ref for WS updates
      seriesSpecsRef.current = seriesSpecs;
      totalSeriesRef.current = null; // grand total is now in strategySeriesRef (last entry if multiStrategy)
      totalMtmDataRef.current = [];

      // Set visible range: entry - 5min → now + 5min (so chart opens zoomed into actual trades)
      const entryStartSec = msToMinuteSec(earliestEntry) - 300; // 5 min before first entry
      chart.timeScale().setVisibleRange({
        from: entryStartSec as Time,
        to: (istMinuteSec() + 300) as Time,
      });

      // ── Spot line series (overlay, no axis) ───────────────────────────────
      const startSec = ist915ForDate(earliestEntry);
      const builtSpotToggles: SeriesToggle[] = [];
      spotEntries.forEach(({ name, key, color }, index) => {
        const candles = candlesMap.get(key);
        if (!candles || candles.length === 0) return;
        const spotData = spotCandlesToLine(candles, startSec);
        if (spotData.length === 0) return;

        const spotSeries = chart.addSeries(LineSeries, {
          color,
          lineWidth: 1,
          title: `${name} Spot`,
          priceScaleId: `spot_${index}`,
          lastValueVisible: true,
          priceLineVisible: false,
          crosshairMarkerVisible: true,
          lineStyle: LineStyle.Solid,
        });
        spotSeries.setData(spotData);
        spotSeries.priceScale().applyOptions({ scaleMargins: { top: 0.02, bottom: 0.65 } });
        spotSeriesRef.current.set(key, spotSeries);
        builtSpotToggles.push({ label: `${name} Spot`, color, kind: 'spot', idx: index, visible: true });
      });

      // Populate toggle state
      const builtMtmToggles: SeriesToggle[] = seriesSpecs.map((spec, idx) => ({
        label: spec.label,
        color: spec.color,
        kind: 'mtm' as const,
        idx,
        visible: true,
      }));
      setSeriesToggle([...builtMtmToggles, ...builtSpotToggles]);

      chartLoadedRef.current = true;
    } catch (e) {
      console.error('AnalyzerPnL fetch error:', e);
    } finally {
      setIsLoading(false);
      isFetchingRef.current = false;
    }
  }, [clearSeries, strategyName, isDark]);

  const fetchRef = useRef(fetchAndBuild);
  useEffect(() => { fetchRef.current = fetchAndBuild; }, [fetchAndBuild]);

  // ── Toggle series visibility ──────────────────────────────────────────────
  const toggleSeries = useCallback((t: SeriesToggle) => {
    const nextVisible = !t.visible;
    if (t.kind === 'mtm') {
      const series = strategySeriesRef.current[t.idx];
      if (series) series.applyOptions({ visible: nextVisible });
    } else {
      // find spot series by its index (order they were added)
      let i = 0;
      spotSeriesRef.current.forEach(series => {
        if (i === t.idx) series.applyOptions({ visible: nextVisible });
        i++;
      });
    }
    setSeriesToggle(prev => prev.map(s => s === t ? { ...s, visible: nextVisible } : s));
  }, []);

  // ── Auto-load when positions first arrive ────────────────────────────────────
  useEffect(() => {
    if (positions.length === 0) return;
    if (chartLoadedRef.current) return;
    chartLoadedRef.current = true;
    setTimeout(() => fetchRef.current(), 100);
  }, [positions.length]);

  // ── Reset on strategy tab change ─────────────────────────────────────────────
  if (strategyId !== undefined && prevStrategyIdRef.current !== strategyId) {
    prevStrategyIdRef.current = strategyId;
    chartLoadedRef.current = false;
  }
  useEffect(() => {
    if (positions.length === 0) return;
    if (chartLoadedRef.current) return;
    chartLoadedRef.current = true;
    setTimeout(() => fetchRef.current(), 100);
  }, [strategyId, positions.length]);

  // ── Reload on mode change ────────────────────────────────────────────────────
  useEffect(() => {
    if (!chartLoadedRef.current) return;
    fetchRef.current();
  }, [chartMode]);

  // ── Reload when strategies are added/removed ──────────────────────────────────
  const allStrategiesCount = allStrategies?.length ?? 0;
  const allStrategiesPositionsCount = allStrategies?.reduce((n, s) => n + s.positions.length, 0) ?? 0;
  useEffect(() => {
    if (!chartLoadedRef.current) return;
    fetchRef.current();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allStrategiesCount, allStrategiesPositionsCount]);

  // ── Real-time WebSocket updates (rAF-buffered for 60fps smooth rendering) ───
  useEffect(() => {
    // Buffer latest computed values — flushed once per animation frame
    const pendingMtm = new Map<number, { point: LineData; candleOpen: number }>();
    const pendingSpot = new Map<string, number>();
    let rafId: number | null = null;

    const flush = () => {
      rafId = null;
      const minuteSec = istMinuteSec();

      pendingMtm.forEach(({ point, candleOpen }, idx) => {
        const series = strategySeriesRef.current[idx];
        if (series) (series as any).update(point);
        const cSeries = candleSeriesRef.current[idx];
        if (cSeries) {
          const close = point.value as number;
          cSeries.update({
            time: minuteSec as Time,
            open: candleOpen,
            high: Math.max(candleOpen, close),
            low: Math.min(candleOpen, close),
            close,
          });
        }
      });
      pendingMtm.clear();

      pendingSpot.forEach((ltp, spotKey) => {
        const series = spotSeriesRef.current.get(spotKey);
        if (series) series.update({ time: minuteSec as Time, value: ltp });
      });
      pendingSpot.clear();
    };

    const unsubscribe = useMarketDataStore.subscribe(state => {
      const specs = seriesSpecsRef.current;
      if (specs.length === 0 || strategySeriesRef.current.length === 0) return;

      const liveLTPs = new Map<string, number>();
      let hasChange = false;
      specs.forEach(spec => {
        spec.positions.forEach(p => {
          const d = state.marketData.get(p.instrumentKey);
          if (d && d.ltp > 0) {
            liveLTPs.set(p.instrumentKey, d.ltp);
            if (prevLTPsRef.current.get(p.instrumentKey) !== d.ltp) hasChange = true;
          }
        });
      });
      if (!hasChange || liveLTPs.size === 0) return;
      liveLTPs.forEach((ltp, key) => prevLTPsRef.current.set(key, ltp));

      const minuteSec = istMinuteSec();
      if (lastMinuteSecRef.current === 0) lastMinuteSecRef.current = minuteSec;
      if (minuteSec > lastMinuteSecRef.current) lastMinuteSecRef.current = minuteSec;

      // Compute latest values and store in buffer — no chart calls here
      specs.forEach((spec, idx) => {
        let pnl = 0;
        for (const p of spec.positions) {
          const ltp = liveLTPs.get(p.instrumentKey);
          if (ltp === undefined) return;
          const qty = p.totalQty || p.lotSize;
          pnl += p.transactionType === 'BUY' ? (ltp - p.entryLTP) * qty : (p.entryLTP - ltp) * qty;
        }
        const point: LineData = { time: minuteSec as Time, value: pnl };
        const data = strategyMtmDataRef.current[idx] ?? [];
        const last = data[data.length - 1];
        if (!last || (last.time as number) < minuteSec) {
          strategyMtmDataRef.current[idx] = [...data, point];
        } else {
          strategyMtmDataRef.current[idx] = [...data.slice(0, -1), point];
        }
        const dataArr = strategyMtmDataRef.current[idx];
        const candleOpen = dataArr.length > 1 ? (dataArr[dataArr.length - 2].value as number) : 0;
        pendingMtm.set(idx, { point, candleOpen });
      });

      spotSeriesRef.current.forEach((_, spotKey) => {
        const d = state.marketData.get(spotKey);
        if (d && d.ltp > 0) pendingSpot.set(spotKey, d.ltp);
      });

      // Schedule a single paint — if one is already pending, it will pick up the latest buffer
      if (rafId === null) rafId = requestAnimationFrame(flush);
    });

    return () => {
      unsubscribe();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  // ── Infinite scroll — load older candles ─────────────────────────────────────
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    let loading = false;
    const handle = () => {
      if (loading || prevTimestampsRef.current.size === 0) return;
      const range = chart.timeScale().getVisibleLogicalRange();
      if (!range || range.from > 10) return; // only near left edge
      loading = true;

      const pos = positionsRef.current;
      const allKeys = [
        ...[...new Set(pos.map(p => p.instrumentKey))],
        ...[...new Set(pos.map(p => p.instrument))]
          .filter(n => SPOT_KEY_MAP[n])
          .map(n => SPOT_KEY_MAP[n])
          .filter(k => ![...new Set(pos.map(p => p.instrumentKey))].includes(k)),
      ].filter(k => prevTimestampsRef.current.has(k));

      Promise.all(allKeys.map(async k => {
        const fromTs = prevTimestampsRef.current.get(k)!;
        const url = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(k)}&interval=I1&from=${fromTs}&limit=${SCROLL_CANDLE_LIMIT}`;
        const r = await fetch(url); const d = await r.json();
        return {
          key: k,
          candles: d.data?.data?.candles || d.data?.candles || [],
          prevTs: d.data?.data?.meta?.prevTimestamp || d.data?.meta?.prevTimestamp || null,
        };
      })).then(results => {
        const pos2 = positionsRef.current;
        const earliestEntry = Math.min(...pos2.map(p => p.entryDateTime));
        const startSec = ist915ForDate(earliestEntry);

        results.forEach(({ key, candles, prevTs }) => {
          if (prevTs) prevTimestampsRef.current.set(key, prevTs);
          else prevTimestampsRef.current.delete(key);
          if (candles.length === 0) return;

          const spotSeries = spotSeriesRef.current.get(key);
          if (spotSeries) {
            const newPoints = spotCandlesToLine(candles, startSec);
            newPoints.forEach(p => { try { spotSeries.update(p); } catch {} });
          }
        });
      }).catch(e => console.error('AnalyzerPnL scroll error:', e))
        .finally(() => { loading = false; });
    };

    const interval = setInterval(handle, 500);
    return () => clearInterval(interval);
  }, []);

  // ── JSX ──────────────────────────────────────────────────────────────────────
  const subtle = isDark ? '#9ca3af' : '#6b7280';
  const bg = isDark ? '#1f2937' : '#f3f4f6';
  const border = isDark ? '#374151' : '#e5e7eb';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }}>
      {/* Toolbar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem', flexShrink: 0 }}>
        {positions.length === 0 ? (
          <div style={{ fontSize: '12px', color: subtle, textAlign: 'center', width: '100%' }}>
            Add positions to view P&amp;L chart
          </div>
        ) : (
          <>
            {/* Mode toggle */}
            <div style={{ display: 'flex', gap: '4px', background: bg, padding: '4px', borderRadius: '6px', border: `1px solid ${border}` }}>
              {(['live', 'history'] as const).map(m => (
                <button key={m} onClick={() => setChartMode(m)} style={{
                  padding: '6px 12px', borderRadius: '4px', fontSize: '11px',
                  fontWeight: chartMode === m ? '600' : '500', cursor: 'pointer', transition: 'all 0.2s',
                  background: chartMode === m ? 'rgba(59,130,246,0.2)' : 'transparent',
                  border: chartMode === m ? '1px solid rgba(59,130,246,0.4)' : '1px solid transparent',
                  color: chartMode === m ? '#3b82f6' : subtle,
                }}>
                  {m === 'live' ? 'Live' : 'History'}
                </button>
              ))}
            </div>

            {/* Chart type toggle: Baseline ↔ Candlestick */}
            <div style={{ display: 'flex', gap: '4px', background: bg, padding: '4px', borderRadius: '6px', border: `1px solid ${border}` }}>
              {([['baseline', '📈 Line'], ['candle', '🕯 Candle']] as const).map(([mode, label]) => (
                <button key={mode} onClick={() => {
                  const next = mode;
                  setMtmViewMode(next);
                  mtmViewModeRef.current = next;
                  const toCandle = next === 'candle';
                  strategySeriesRef.current.forEach(s => { try { s.applyOptions({ visible: !toCandle }); } catch {} });
                  candleSeriesRef.current.forEach(s => { try { s.applyOptions({ visible: toCandle }); } catch {} });
                }} style={{
                  padding: '6px 10px', borderRadius: '4px', fontSize: '11px',
                  fontWeight: mtmViewMode === mode ? '600' : '500', cursor: 'pointer', transition: 'all 0.2s',
                  background: mtmViewMode === mode ? 'rgba(59,130,246,0.2)' : 'transparent',
                  border: mtmViewMode === mode ? '1px solid rgba(59,130,246,0.4)' : '1px solid transparent',
                  color: mtmViewMode === mode ? '#3b82f6' : subtle,
                }}>
                  {label}
                </button>
              ))}
            </div>

            {/* Reload button */}
            <button onClick={() => { chartLoadedRef.current = false; fetchRef.current(); }} disabled={isLoading} style={{
              padding: '6px 14px', background: 'rgba(59,130,246,0.15)', border: '1px solid rgba(59,130,246,0.3)',
              borderRadius: '6px', color: '#3b82f6', fontSize: '12px', fontWeight: '600',
              cursor: isLoading ? 'wait' : 'pointer',
            }}>
              {isLoading ? 'Loading…' : `P&L Chart (${chartMode === 'live' ? 'Live' : 'History'})`}
            </button>

            {/* Series visibility toggles */}
            {seriesToggle.length > 0 && (
              <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center' }}>
                {seriesToggle.map((t, i) => (
                  <button key={i} onClick={() => toggleSeries(t)} style={{
                    display: 'flex', alignItems: 'center', gap: '5px',
                    padding: '4px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: '500',
                    cursor: 'pointer', transition: 'all 0.15s',
                    background: t.visible ? `${t.color}22` : 'transparent',
                    border: `1px solid ${t.visible ? t.color : (isDark ? '#374151' : '#d1d5db')}`,
                    color: t.visible ? t.color : (isDark ? '#6b7280' : '#9ca3af'),
                    opacity: t.visible ? 1 : 0.5,
                  }}>
                    <span style={{
                      width: '8px', height: '8px', borderRadius: '50%',
                      background: t.visible ? t.color : 'transparent',
                      border: `1.5px solid ${t.color}`,
                      flexShrink: 0,
                    }} />
                    {t.label}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {/* Chart container */}
      <div style={{ flex: 1, minHeight: 0, width: '100%' }}>
        <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
      </div>
    </div>
  );
}
