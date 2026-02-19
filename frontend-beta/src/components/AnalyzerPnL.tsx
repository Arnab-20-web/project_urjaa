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
import { wsManager } from '../lib/WebSocketManager';

// ── Tooltip Types ──────────────────────────────────────────────────────────────

interface TooltipPosLTP {
  instrument: string;
  optionType: 'CE' | 'PE';
  strike: number;
  transactionType: 'BUY' | 'SELL';
  entryLTP: number;
  ltpAtTime: number;   // LTP at crosshair time
  change: number;      // ltpAtTime - entryLTP
  changePct: number;
}

interface TooltipRow {
  label: string;
  color: string;
  entryLTP: number;
  currentLTP: number;
  pnl: number;
  posLTPs: TooltipPosLTP[];
}

interface TooltipState {
  visible: boolean;
  x: number;
  y: number;
  time: string;
  mtmRows: TooltipRow[];
  spotRows: { label: string; color: string; price: number }[];
}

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

const SPOT_COLORS = ['#e2e8f0', '#fb923c', '#818cf8', '#34d399', '#f472b6', '#facc15', '#38bdf8', '#f43f5e'];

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

/** Market close (15:30 IST) as UTC Unix seconds for today's IST date. */
function marketCloseSec(): number {
  const istDate = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  const closeUTC = new Date(Date.UTC(istDate.getFullYear(), istDate.getMonth(), istDate.getDate(), 15, 30, 0) - 330 * 60 * 1000);
  return Math.floor(closeUTC.getTime() / 1000);
}

/** Returns true if current IST time is within market hours (9:15–15:30). */
function isMarketOpen(): boolean {
  return istMinuteSec() < marketCloseSec();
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
  // Candles map kept for tooltip lookups (instrumentKey -> sorted candles)
  const candlesMapRef = useRef<Map<string, any[]>>(new Map());
  const prevStrategyIdRef = useRef(strategyId);

  // Per-series specs (positions + label) — kept in sync by fetchAndBuild for WS updates
  type SeriesSpec = { label: string; positions: Position[]; color: string; lineWidth: number; priceLineVisible: boolean };
  const seriesSpecsRef = useRef<SeriesSpec[]>([]);

  // High / Low price lines for the primary MTM series
  const highLineRef = useRef<ReturnType<IChartApi['addSeries']> | null>(null);
  const lowLineRef = useRef<ReturnType<IChartApi['addSeries']> | null>(null);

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

  // ── Strategy Chart tab ────────────────────────────────────────────────────
  const [chartTab, setChartTab] = useState<'pnl' | 'strategy'>('pnl');
  const chartTabRef = useRef(chartTab);
  chartTabRef.current = chartTab;
  // instrumentKey → line series (one per leg)
  const strategyLegSeriesRef = useRef<Map<string, ISeriesApi<'Line'>>>(new Map());
  // spot line for strategy tab
  const strategySpotSeriesRef = useRef<ISeriesApi<'Line'> | null>(null);
  // instrumentKey → LineData[] for live append
  const strategyLegDataRef = useRef<Map<string, LineData[]>>(new Map());

  // ── Tooltip state ─────────────────────────────────────────────────────────
  const [tooltip, setTooltip] = useState<TooltipState>({
    visible: false, x: 0, y: 0, time: '', mtmRows: [], spotRows: [],
  });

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
    if (highLineRef.current) { try { chart.removeSeries(highLineRef.current); } catch {} highLineRef.current = null; }
    if (lowLineRef.current) { try { chart.removeSeries(lowLineRef.current); } catch {} lowLineRef.current = null; }
    prevTimestampsRef.current.clear();
    prevLTPsRef.current.clear();
    lastMinuteSecRef.current = 0;
    strategyMtmDataRef.current = [];
    totalMtmDataRef.current = [];
    seriesSpecsRef.current = [];
  }, []);

  // ── Clear strategy chart series ───────────────────────────────────────────
  const clearStrategyChart = useCallback(() => {
    const chart = chartRef.current;
    if (!chart) return;
    strategyLegSeriesRef.current.forEach(s => { try { chart.removeSeries(s); } catch {} });
    strategyLegSeriesRef.current.clear();
    if (strategySpotSeriesRef.current) {
      try { chart.removeSeries(strategySpotSeriesRef.current); } catch {}
      strategySpotSeriesRef.current = null;
    }
    strategyLegDataRef.current.clear();
  }, []);

  // ── Build strategy chart ──────────────────────────────────────────────────
  const buildStrategyChart = useCallback(async () => {
    const pos = positionsRef.current;
    const chart = chartRef.current;
    if (pos.length === 0 || !chart) return;
    if (isFetchingRef.current) return;
    isFetchingRef.current = true;
    setIsLoading(true);
    clearStrategyChart();

    try {
      const todayEnd = new Date(); todayEnd.setHours(23, 59, 59, 999);
      const from = todayEnd.getTime();
      const earliestEntry = Math.min(...pos.map(p => p.entryDateTime));
      const untilMs = earliestEntry;
      const startSec = ist915ForDate(earliestEntry);

      // Unique option leg keys
      const legKeys = [...new Set(pos.map(p => p.instrumentKey))];

      // Spot key (first instrument found in SPOT_KEY_MAP)
      const instrName = pos[0]?.instrument;
      const spotKey = instrName ? SPOT_KEY_MAP[instrName] : undefined;
      const allFetchKeys = spotKey ? [...legKeys, spotKey] : legKeys;

      const results = await Promise.all(
        allFetchKeys.map(k => fetchCandlesForKey(k, from, untilMs).then(r => ({ key: k, candles: r.candles })))
      );
      const candlesMap = new Map<string, any[]>();
      results.forEach(({ key, candles }) => candlesMap.set(key, candles));

      const stratScaleMargins = { top: 0.45, bottom: 0.02 };
      const spotScaleMargins = { top: 0.02, bottom: 0.60 };

      // ── Build single combined line: Σ(BUY ltp×lots) − Σ(SELL ltp×lots) ───
      // Collect all unique minute timestamps across all legs (from earliest entry onward)
      const earliestEntryMinSec = msToMinuteSec(earliestEntry);
      const allTimeSecs = new Set<number>();
      pos.forEach(p => {
        const candles = candlesMap.get(p.instrumentKey);
        if (!candles) return;
        candles.forEach((c: any[]) => {
          const sec = Math.floor(c[0] / 1000);
          if (sec >= earliestEntryMinSec) allTimeSecs.add(sec);
        });
      });

      // Build a price map per leg: timeSec → close price (carry forward)
      const legPriceAtTime = (instrumentKey: string, timeSec: number): number => {
        const candles = candlesMap.get(instrumentKey);
        if (!candles) return 0;
        const sorted = candles.slice().sort((a: any[], b: any[]) => a[0] - b[0]);
        let best = 0;
        for (const c of sorted) {
          const sec = Math.floor(c[0] / 1000);
          if (sec <= timeSec) best = c[4];
          else break;
        }
        return best;
      };

      const sortedSecs = Array.from(allTimeSecs).sort((a, b) => a - b);
      const combinedData: LineData[] = sortedSecs.map(sec => {
        let value = 0;
        pos.forEach(p => {
          const entryMinSec = msToMinuteSec(p.entryDateTime);
          if (sec < entryMinSec) return; // leg not yet entered
          const ltp = legPriceAtTime(p.instrumentKey, sec);
          if (ltp === 0) return;
          if (p.transactionType === 'BUY') {
            value += ltp * p.lotSize;
          } else {
            value -= ltp * p.lotSize;
          }
        });
        return { time: sec as Time, value };
      }).filter(d => d.value !== 0);

      if (combinedData.length > 0) {
        const combinedSeries = chart.addSeries(LineSeries, {
          color: '#3b82f6',
          lineWidth: 2,
          title: 'Strategy',
          priceScaleId: 'right',
          lastValueVisible: true,
          priceLineVisible: true,
          crosshairMarkerVisible: true,
        });
        combinedSeries.setData(combinedData);
        combinedSeries.priceScale().applyOptions({ scaleMargins: stratScaleMargins });
        // Store under a fixed key so live updates can find it
        strategyLegSeriesRef.current.set('__combined__', combinedSeries);
        strategyLegDataRef.current.set('__combined__', combinedData);
      }

      // ── Spot series (upper half) ───────────────────────────────────────────
      if (spotKey) {
        const spotCandles = candlesMap.get(spotKey);
        if (spotCandles && spotCandles.length > 0) {
          const spotData = spotCandlesToLine(spotCandles, startSec);
          const spotSeries = chart.addSeries(LineSeries, {
            color: SPOT_COLORS[0],
            lineWidth: 1,
            title: instrName ? `${instrName} Spot` : 'Spot',
            priceScaleId: 'spot_strat',
            lastValueVisible: true,
            priceLineVisible: false,
            crosshairMarkerVisible: true,
          });
          spotSeries.setData(spotData);
          spotSeries.priceScale().applyOptions({ scaleMargins: spotScaleMargins });
          strategySpotSeriesRef.current = spotSeries;
        }
      }

      // Set visible range
      const entryStartSec = msToMinuteSec(earliestEntry) - 300;
      const entryIstDate = new Date(new Date(earliestEntry).toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
      const marketCloseUTC = new Date(Date.UTC(entryIstDate.getFullYear(), entryIstDate.getMonth(), entryIstDate.getDate(), 15, 30, 0) - 330 * 60 * 1000);
      const mktCloseSec = Math.floor(marketCloseUTC.getTime() / 1000);
      const toSec = Math.min(istMinuteSec() + 300, mktCloseSec);
      chart.timeScale().setVisibleRange({ from: entryStartSec as Time, to: toSec as Time });

    } catch (e) {
      console.error('AnalyzerPnL strategy chart error:', e);
    } finally {
      setIsLoading(false);
      isFetchingRef.current = false;
    }
  }, [clearStrategyChart]);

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
      const todayEnd = new Date(); todayEnd.setHours(23, 59, 59, 999);
      const from = todayEnd.getTime();

      // Use allStrategies if available (multi-strategy), else fall back to single positions
      const strategies = (allStrategiesRef.current && allStrategiesRef.current.length > 0)
        ? allStrategiesRef.current
        : [{ name: strategyName || 'MTM P&L', positions: pos }];

      const allPos = strategies.flatMap(s => s.positions);
      const earliestEntry = Math.min(...allPos.map(p => p.entryDateTime));
      // Always paginate back to entry time so historical positions always have candle data.
      // In history mode we go back further (to the entry day); live mode also needs this
      // when the entry was placed on a previous day.
      const untilMs = earliestEntry;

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
      // Keep a ref copy for crosshair tooltip lookups
      candlesMapRef.current = candlesMap;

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
          topLineColor: '#26c6da',
          topFillColor1: 'rgba(38,198,218,0.28)',
          topFillColor2: 'rgba(38,198,218,0.06)',
          bottomLineColor: '#ef4444',
          bottomFillColor1: 'rgba(239,68,68,0.06)',
          bottomFillColor2: 'rgba(239,68,68,0.28)',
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

      // Set visible range: entry - 5min → 15:30 IST (market close), capped at now
      const entryStartSec = msToMinuteSec(earliestEntry) - 300; // 5 min before first entry

      // Market close = 15:30 IST of the entry date, as UTC Unix seconds
      const entryIstDate = new Date(new Date(earliestEntry).toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
      const marketCloseUTC = new Date(Date.UTC(entryIstDate.getFullYear(), entryIstDate.getMonth(), entryIstDate.getDate(), 15, 30, 0) - 330 * 60 * 1000);
      const marketCloseSec = Math.floor(marketCloseUTC.getTime() / 1000);
      const toSec = Math.min(istMinuteSec() + 300, marketCloseSec);

      chart.timeScale().setVisibleRange({
        from: entryStartSec as Time,
        to: toSec as Time,
      });

      // ── Spot line series (overlay, no axis) ───────────────────────────────
      const startSec = ist915ForDate(earliestEntry);
      const builtSpotToggles: SeriesToggle[] = [];
      spotEntries.forEach(({ name, key }, index) => {
        const candles = candlesMap.get(key);
        if (!candles || candles.length === 0) return;
        const spotData = spotCandlesToLine(candles, startSec);
        if (spotData.length === 0) return;

        const spotColor = SPOT_COLORS[index % SPOT_COLORS.length];
        const spotSeries = chart.addSeries(LineSeries, {
          color: spotColor,
          lineWidth: 1,
          title: `${name} Spot`,
          priceScaleId: `spot_${index}`,
          lastValueVisible: true,
          priceLineVisible: false,
          crosshairMarkerVisible: true,
          lineStyle: LineStyle.Dashed,
        });
        spotSeries.setData(spotData);
        spotSeries.priceScale().applyOptions({ scaleMargins: { top: 0.02, bottom: 0.65 } });
        spotSeriesRef.current.set(key, spotSeries);
        builtSpotToggles.push({ label: `${name} Spot`, color: spotColor, kind: 'spot', idx: index, visible: true });
      });

      // ── High / Low horizontal price lines ────────────────────────────────
      // Use the first (primary) MTM series data to find session high and low
      const primaryMtmData = strategyMtmDataRef.current[0] ?? [];
      if (primaryMtmData.length > 0) {
        const allValues = primaryMtmData.map(d => d.value as number);
        const sessionHigh = Math.max(...allValues);
        const sessionLow = Math.min(...allValues);

        // High line — teal dashed
        if (highLineRef.current) { try { chart.removeSeries(highLineRef.current); } catch {} highLineRef.current = null; }
        if (lowLineRef.current) { try { chart.removeSeries(lowLineRef.current); } catch {} lowLineRef.current = null; }

        const highSeries = chart.addSeries(LineSeries, {
          color: '#26c6da',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          priceScaleId: 'right',
          lastValueVisible: true,
          priceLineVisible: false,
          crosshairMarkerVisible: false,
          title: 'High',
        });
        highSeries.setData([
          { time: primaryMtmData[0].time, value: sessionHigh },
          { time: primaryMtmData[primaryMtmData.length - 1].time, value: sessionHigh },
        ]);
        highSeries.priceScale().applyOptions({ scaleMargins: mtmScaleMargins });
        highLineRef.current = highSeries as unknown as ReturnType<IChartApi['addSeries']>;

        const lowSeries = chart.addSeries(LineSeries, {
          color: '#ef4444',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          priceScaleId: 'right',
          lastValueVisible: true,
          priceLineVisible: false,
          crosshairMarkerVisible: false,
          title: 'Low',
        });
        lowSeries.setData([
          { time: primaryMtmData[0].time, value: sessionLow },
          { time: primaryMtmData[primaryMtmData.length - 1].time, value: sessionLow },
        ]);
        lowSeries.priceScale().applyOptions({ scaleMargins: mtmScaleMargins });
        lowLineRef.current = lowSeries as unknown as ReturnType<IChartApi['addSeries']>;
      }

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

  // ── Crosshair tooltip ─────────────────────────────────────────────────────
  useEffect(() => {
    const chart = chartRef.current;
    const el = containerRef.current;
    if (!chart || !el) return;

    const handler = (param: any) => {
      if (!param.time || !param.point) {
        setTooltip(t => ({ ...t, visible: false }));
        return;
      }

      const rect = el.getBoundingClientRect();
      const x = rect.left + param.point.x;
      const y = rect.top + param.point.y;

      const timeLabel = new Date(param.time * 1000).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit', minute: '2-digit', hour12: false,
        day: '2-digit', month: 'short',
      });

      // MTM rows — one per strategy series
      const specs = seriesSpecsRef.current;
      const candlesMap = candlesMapRef.current;

      // Helper: find closest candle close at or before timeSec for a given key
      const ltpAtTime = (key: string, timeSec: number): number => {
        const candles = candlesMap.get(key);
        if (!candles || candles.length === 0) return 0;
        const sorted = candles.slice().sort((a, b) => a[0] - b[0]);
        let best: number | null = null;
        for (const c of sorted) {
          const sec = Math.floor(c[0] / 1000);
          if (sec <= timeSec) best = c[4];
          else break;
        }
        return best ?? 0;
      };

      const mtmRows: TooltipRow[] = specs.map((spec, idx) => {
        const data = strategyMtmDataRef.current[idx] ?? [];
        const filtered = data.filter(d => (d.time as number) <= param.time);
        const pt = data.find(d => (d.time as number) === param.time)
          ?? (filtered.length > 0 ? filtered[filtered.length - 1] : undefined);
        const pnl = pt ? (pt.value as number) : 0;

        // Per-position LTP at hovered time
        const posLTPs: TooltipPosLTP[] = spec.positions.map(p => {
          const ltp = ltpAtTime(p.instrumentKey, param.time as number);
          const change = ltp > 0 ? ltp - p.entryLTP : 0;
          const changePct = p.entryLTP > 0 ? (change / p.entryLTP) * 100 : 0;
          return {
            instrument: p.instrument,
            optionType: p.optionType,
            strike: p.strike,
            transactionType: p.transactionType,
            entryLTP: p.entryLTP,
            ltpAtTime: ltp,
            change,
            changePct,
          };
        });

        // weighted avg entry/current LTP across positions
        let totalQty = 0;
        let entryWSum = 0;
        let currentWSum = 0;
        spec.positions.forEach(p => {
          const qty = p.totalQty || p.lotSize;
          totalQty += qty;
          entryWSum += p.entryLTP * qty;
          currentWSum += p.currentLTP * qty;
        });
        const entryLTP = totalQty > 0 ? entryWSum / totalQty : 0;
        const currentLTP = totalQty > 0 ? currentWSum / totalQty : 0;

        return { label: spec.label, color: spec.color, entryLTP, currentLTP, pnl, posLTPs };
      });

      // Spot rows
      const spotRows: { label: string; color: string; price: number }[] = [];
      let spotColorIdx = 0;
      spotSeriesRef.current.forEach((series, _key) => {
        const toggle = seriesToggle.find(t => t.kind === 'spot' && t.idx === spotColorIdx);
        const label = toggle?.label ?? _key;
        const color = toggle?.color ?? SPOT_COLORS[spotColorIdx % SPOT_COLORS.length];
        // get value from param.seriesData
        const seriesValue = param.seriesData?.get(series);
        const price = seriesValue?.value ?? seriesValue?.close ?? 0;
        spotRows.push({ label, color, price });
        spotColorIdx++;
      });

      setTooltip({ visible: true, x, y, time: timeLabel, mtmRows, spotRows });
    };

    chart.subscribeCrosshairMove(handler);
    return () => { chart.unsubscribeCrosshairMove(handler); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seriesToggle]);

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

  const buildStrategyRef = useRef(buildStrategyChart);
  useEffect(() => { buildStrategyRef.current = buildStrategyChart; }, [buildStrategyChart]);

  // ── Auto-load when positions first arrive ────────────────────────────────────
  useEffect(() => {
    if (positions.length === 0) return;
    if (chartLoadedRef.current) return;
    chartLoadedRef.current = true;
    if (chartTabRef.current === 'strategy') {
      setTimeout(() => buildStrategyRef.current(), 100);
    } else {
      setTimeout(() => fetchRef.current(), 100);
    }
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
    if (chartTabRef.current === 'strategy') {
      setTimeout(() => buildStrategyRef.current(), 100);
    } else {
      setTimeout(() => fetchRef.current(), 100);
    }
  }, [strategyId, positions.length]);

  // ── Reload on mode change (P&L tab only) ─────────────────────────────────────
  useEffect(() => {
    if (!chartLoadedRef.current) return;
    if (chartTabRef.current === 'strategy') return;
    fetchRef.current();
  }, [chartMode]);

  // ── Reload when strategies are added/removed (P&L tab only) ──────────────────
  const allStrategiesCount = allStrategies?.length ?? 0;
  const allStrategiesPositionsCount = allStrategies?.reduce((n, s) => n + s.positions.length, 0) ?? 0;
  useEffect(() => {
    if (!chartLoadedRef.current) return;
    if (chartTabRef.current === 'strategy') return;
    fetchRef.current();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allStrategiesCount, allStrategiesPositionsCount]);

  // ── Real-time WebSocket updates (rAF-buffered for 60fps smooth rendering) ───
  useEffect(() => {
    // P&L tab buffers
    const pendingMtm = new Map<number, { point: LineData; candleOpen: number }>();
    const pendingSpot = new Map<string, number>();
    // Strategy tab buffers
    const pendingStratLeg = new Map<string, LineData>(); // instrumentKey → point
    let pendingStratSpotLtp: number | null = null;
    let rafId: number | null = null;

    const flush = () => {
      rafId = null;
      const minuteSec = istMinuteSec();

      if (chartTabRef.current === 'strategy') {
        // Flush strategy leg updates
        pendingStratLeg.forEach((point, key) => {
          const series = strategyLegSeriesRef.current.get(key);
          if (series) series.update(point);
        });
        pendingStratLeg.clear();
        // Flush strategy spot update
        if (pendingStratSpotLtp !== null && strategySpotSeriesRef.current) {
          strategySpotSeriesRef.current.update({ time: minuteSec as Time, value: pendingStratSpotLtp });
          pendingStratSpotLtp = null;
        }
      } else {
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
        // Update High / Low lines from primary (idx=0) MTM data
        const primaryData = strategyMtmDataRef.current[0];
        if (primaryData && primaryData.length > 0 && (highLineRef.current || lowLineRef.current)) {
          const vals = primaryData.map(d => d.value as number);
          const hi = Math.max(...vals);
          const lo = Math.min(...vals);
          const firstT = primaryData[0].time;
          const lastT = primaryData[primaryData.length - 1].time;
          if (highLineRef.current) {
            try { (highLineRef.current as any).setData([{ time: firstT, value: hi }, { time: lastT, value: hi }]); } catch {}
          }
          if (lowLineRef.current) {
            try { (lowLineRef.current as any).setData([{ time: firstT, value: lo }, { time: lastT, value: lo }]); } catch {}
          }
        }
        pendingMtm.clear();
        pendingSpot.forEach((ltp, sk) => {
          const series = spotSeriesRef.current.get(sk);
          if (series) series.update({ time: minuteSec as Time, value: ltp });
        });
        pendingSpot.clear();
      }
    };

    const unsubscribe = wsManager.subscribeAll(() => {
      if (chartTabRef.current === 'strategy') {
        // ── Strategy Chart live updates ──────────────────────────────────
        if (!isMarketOpen()) return;
        const minuteSec = istMinuteSec();
        const pos = positionsRef.current;
        let hasChange = false;
        pos.forEach(p => {
          const d = wsManager.get(p.instrumentKey);
          if (d && d.ltp && prevLTPsRef.current.get(p.instrumentKey) !== d.ltp) hasChange = true;
        });
        if (!hasChange) return;
        // Compute combined value: Σ(BUY ltp×lots) − Σ(SELL ltp×lots)
        let combinedValue = 0;
        let allHaveLtp = true;
        pos.forEach(p => {
          const d = wsManager.get(p.instrumentKey);
          if (!d || !d.ltp) { allHaveLtp = false; return; }
          prevLTPsRef.current.set(p.instrumentKey, d.ltp);
          if (p.transactionType === 'BUY') combinedValue += d.ltp * p.lotSize;
          else combinedValue -= d.ltp * p.lotSize;
        });
        if (allHaveLtp && combinedValue !== 0) {
          const point: LineData = { time: minuteSec as Time, value: combinedValue };
          pendingStratLeg.set('__combined__', point);
        }
        // Spot
        const instrName = pos[0]?.instrument;
        const sKey = instrName ? SPOT_KEY_MAP[instrName] : undefined;
        if (sKey) {
          const sd = wsManager.get(sKey);
          if (sd && sd.ltp > 0) pendingStratSpotLtp = sd.ltp;
        }
        if (rafId === null) rafId = requestAnimationFrame(flush);
        return;
      }

      // ── P&L Chart live updates (existing) ────────────────────────────────
      const specs = seriesSpecsRef.current;
      if (specs.length === 0 || strategySeriesRef.current.length === 0) return;

      const liveLTPs = new Map<string, number>();
      let hasChange = false;
      specs.forEach(spec => {
        spec.positions.forEach(p => {
          const d = wsManager.get(p.instrumentKey);
          if (d && d.ltp > 0) {
            liveLTPs.set(p.instrumentKey, d.ltp);
            if (prevLTPsRef.current.get(p.instrumentKey) !== d.ltp) hasChange = true;
          }
        });
      });
      if (!hasChange || liveLTPs.size === 0) return;
      // Stop pushing live data points after market close (15:30 IST)
      if (!isMarketOpen()) return;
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
        const d = wsManager.get(spotKey);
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

  // ── High / Low lines — auto-adjust to visible time range ─────────────────────
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    const updateHighLow = () => {
      const highSeries = highLineRef.current as any;
      const lowSeries = lowLineRef.current as any;
      if (!highSeries || !lowSeries) return;

      const primaryData = strategyMtmDataRef.current[0];
      if (!primaryData || primaryData.length === 0) return;

      // Get the currently visible time range (in UTC seconds)
      const visibleRange = chart.timeScale().getVisibleRange();
      if (!visibleRange) return;

      const fromSec = visibleRange.from as number;
      const toSec = visibleRange.to as number;

      // Filter MTM data to only points within the visible window
      const visible = primaryData.filter(d => {
        const t = d.time as number;
        return t >= fromSec && t <= toSec;
      });
      if (visible.length === 0) return;

      const vals = visible.map(d => d.value as number);
      const hi = Math.max(...vals);
      const lo = Math.min(...vals);
      const firstT = visible[0].time;
      const lastT = visible[visible.length - 1].time;

      try { highSeries.setData([{ time: firstT, value: hi }, { time: lastT, value: hi }]); } catch {}
      try { lowSeries.setData([{ time: firstT, value: lo }, { time: lastT, value: lo }]); } catch {}
    };

    chart.timeScale().subscribeVisibleTimeRangeChange(updateHighLow);
    return () => { chart.timeScale().unsubscribeVisibleTimeRangeChange(updateHighLow); };
  }, []);

  // ── JSX ──────────────────────────────────────────────────────────────────────
  const subtle = isDark ? '#6b7280' : '#9ca3af';
  const headerBg = isDark ? '#0f1117' : '#ffffff';
  const headerBorder = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.08)';
  const pillBg = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)';
  const pillBorder = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.1)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', width: '100%' }}>
      {/* ── Professional chart header ── */}
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        padding: '0 12px', height: '38px', flexShrink: 0,
        background: headerBg,
        borderBottom: `1px solid ${headerBorder}`,
        gap: '8px',
      }}>
        {positions.length === 0 ? (
          <span style={{ fontSize: '12px', color: subtle }}>Add positions to view chart</span>
        ) : (
          <>
            {/* Left: chart type tabs */}
            <div style={{ display: 'flex', alignItems: 'center', height: '100%', gap: '0' }}>
              {([['pnl', 'P&L'], ['strategy', 'Strategy']] as const).map(([tab, label]) => (
                <button key={tab} onClick={() => {
                  if (chartTabRef.current === tab) return;
                  setChartTab(tab);
                  chartTabRef.current = tab;
                  if (tab === 'strategy') {
                    clearSeries(); clearStrategyChart(); buildStrategyChart();
                  } else {
                    clearStrategyChart(); chartLoadedRef.current = false; fetchAndBuild();
                  }
                }} style={{
                  position: 'relative', height: '100%', padding: '0 14px',
                  fontSize: '12px', fontWeight: chartTab === tab ? '600' : '400',
                  color: chartTab === tab ? (isDark ? '#f1f5f9' : '#111827') : subtle,
                  background: 'transparent', border: 'none',
                  borderBottom: chartTab === tab ? '2px solid #3b82f6' : '2px solid transparent',
                  cursor: 'pointer', transition: 'color 0.15s, border-color 0.15s',
                  whiteSpace: 'nowrap',
                }}>
                  {label}
                </button>
              ))}
            </div>

            {/* Divider */}
            <div style={{ width: '1px', height: '18px', background: headerBorder, flexShrink: 0 }} />

            {/* Center: mode + view toggles (P&L tab only) */}
            {chartTab === 'pnl' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                {/* Live / History pill */}
                <div style={{
                  display: 'flex', alignItems: 'center',
                  background: pillBg, border: `1px solid ${pillBorder}`,
                  borderRadius: '6px', padding: '2px', gap: '2px',
                }}>
                  {(['live', 'history'] as const).map(m => (
                    <button key={m} onClick={() => setChartMode(m)} style={{
                      padding: '3px 10px', borderRadius: '4px', fontSize: '11px',
                      fontWeight: '500', cursor: 'pointer', transition: 'all 0.15s',
                      background: chartMode === m ? (isDark ? '#1e293b' : '#ffffff') : 'transparent',
                      border: chartMode === m ? `1px solid ${isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'}` : '1px solid transparent',
                      color: chartMode === m ? (isDark ? '#e2e8f0' : '#111827') : subtle,
                      boxShadow: chartMode === m ? '0 1px 3px rgba(0,0,0,0.2)' : 'none',
                    }}>
                      {m === 'live' ? 'Live' : 'History'}
                    </button>
                  ))}
                </div>

                {/* Line / Candle pill */}
                <div style={{
                  display: 'flex', alignItems: 'center',
                  background: pillBg, border: `1px solid ${pillBorder}`,
                  borderRadius: '6px', padding: '2px', gap: '2px',
                }}>
                  {([['baseline', 'Line'], ['candle', 'Candle']] as const).map(([mode, lbl]) => (
                    <button key={mode} onClick={() => {
                      setMtmViewMode(mode); mtmViewModeRef.current = mode;
                      const toCandle = mode === 'candle';
                      strategySeriesRef.current.forEach(s => { try { s.applyOptions({ visible: !toCandle }); } catch {} });
                      candleSeriesRef.current.forEach(s => { try { s.applyOptions({ visible: toCandle }); } catch {} });
                    }} style={{
                      padding: '3px 10px', borderRadius: '4px', fontSize: '11px',
                      fontWeight: '500', cursor: 'pointer', transition: 'all 0.15s',
                      background: mtmViewMode === mode ? (isDark ? '#1e293b' : '#ffffff') : 'transparent',
                      border: mtmViewMode === mode ? `1px solid ${isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'}` : '1px solid transparent',
                      color: mtmViewMode === mode ? (isDark ? '#e2e8f0' : '#111827') : subtle,
                      boxShadow: mtmViewMode === mode ? '0 1px 3px rgba(0,0,0,0.2)' : 'none',
                    }}>
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Spacer */}
            <div style={{ flex: 1 }} />

            {/* Right: series toggles + refresh */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              {/* Series visibility chips — P&L tab only */}
              {chartTab === 'pnl' && seriesToggle.map((t, i) => (
                <button key={i} onClick={() => toggleSeries(t)} style={{
                  display: 'flex', alignItems: 'center', gap: '4px',
                  padding: '3px 8px', borderRadius: '4px', fontSize: '11px', fontWeight: '500',
                  cursor: 'pointer', transition: 'all 0.15s',
                  background: t.visible ? `${t.color}18` : 'transparent',
                  border: `1px solid ${t.visible ? t.color + '60' : pillBorder}`,
                  color: t.visible ? t.color : subtle,
                  opacity: t.visible ? 1 : 0.5,
                }}>
                  <span style={{
                    width: '7px', height: '7px', borderRadius: '50%', flexShrink: 0,
                    background: t.visible ? t.color : 'transparent',
                    border: `1.5px solid ${t.color}`,
                  }} />
                  {t.label}
                </button>
              ))}

              {/* Refresh button */}
              <button onClick={() => {
                if (chartTabRef.current === 'strategy') { buildStrategyChart(); }
                else { chartLoadedRef.current = false; fetchRef.current(); }
              }} disabled={isLoading} title="Reload chart" style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                width: '28px', height: '28px', borderRadius: '6px', cursor: isLoading ? 'wait' : 'pointer',
                background: pillBg, border: `1px solid ${pillBorder}`,
                color: isLoading ? subtle : (isDark ? '#94a3b8' : '#475569'),
                transition: 'all 0.15s', flexShrink: 0,
              }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
                  style={{ animation: isLoading ? 'spin 0.8s linear infinite' : 'none' }}>
                  <polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
                </svg>
              </button>
            </div>

            {/* Series visibility toggles — P&L tab only (legacy block removed, now inline above) */}
            {chartTab === 'pnl' && seriesToggle.length > 0 && false && (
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

      {/* Floating crosshair tooltip */}
      {tooltip.visible && tooltip.mtmRows.length > 0 && (() => {
        const TIP_W = 220;
        const OFFSET = 16;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        let left = tooltip.x + OFFSET;
        let top = tooltip.y + OFFSET;
        if (left + TIP_W > vw - 8) left = tooltip.x - TIP_W - OFFSET;
        if (top + 180 > vh - 8) top = tooltip.y - 180 - OFFSET;

        return (
          <div style={{
            position: 'fixed',
            left,
            top,
            width: TIP_W,
            zIndex: 9999,
            pointerEvents: 'none',
            background: isDark ? 'rgba(15,17,23,0.97)' : 'rgba(255,255,255,0.97)',
            border: `1px solid ${isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'}`,
            borderRadius: 10,
            boxShadow: '0 8px 32px rgba(0,0,0,0.45)',
            backdropFilter: 'blur(8px)',
            fontSize: 12,
            color: isDark ? '#e5e7eb' : '#111827',
            overflow: 'hidden',
          }}>
            {/* Header — time */}
            <div style={{
              padding: '6px 12px 5px',
              borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'}`,
              fontWeight: 700,
              fontSize: 12,
              letterSpacing: '0.03em',
              color: isDark ? '#9ca3af' : '#6b7280',
            }}>
              {tooltip.time}
            </div>

            {/* MTM P&L rows */}
            <div style={{ padding: '7px 12px 5px' }}>
              <div style={{ fontWeight: 700, fontSize: 10, letterSpacing: '0.06em', color: isDark ? '#4b5563' : '#9ca3af', marginBottom: 5, textTransform: 'uppercase' }}>
                MTM P&amp;L
              </div>
              {tooltip.mtmRows.map((row, i) => (
                <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', background: row.color, flexShrink: 0, display: 'inline-block' }} />
                    <span style={{ fontWeight: 600, fontSize: 12, color: row.color, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 110 }}>{row.label}</span>
                  </div>
                  <span style={{ fontSize: 14, fontWeight: 700, color: row.pnl >= 0 ? '#22c55e' : '#ef4444' }}>
                    {row.pnl >= 0 ? '+' : ''}₹{row.pnl.toFixed(0)}
                  </span>
                </div>
              ))}
            </div>

            {/* Spot rows */}
            {tooltip.spotRows.length > 0 && (
              <div style={{
                padding: '6px 12px 8px',
                borderTop: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'}`,
              }}>
                <div style={{ fontWeight: 700, fontSize: 10, letterSpacing: '0.06em', color: isDark ? '#4b5563' : '#9ca3af', marginBottom: 5, textTransform: 'uppercase' }}>
                  Spot Price
                </div>
                {tooltip.spotRows.map((row, i) => (
                  <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span style={{ width: 8, height: 3, borderRadius: 2, background: row.color, flexShrink: 0, display: 'inline-block' }} />
                      <span style={{ color: row.color, fontWeight: 600, fontSize: 12 }}>{row.label}</span>
                    </div>
                    <span style={{ fontWeight: 700, fontSize: 13 }}>{row.price > 0 ? `₹${row.price.toFixed(2)}` : '—'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}
