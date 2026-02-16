import { useRef, useState, useCallback, useEffect, forwardRef, useImperativeHandle, memo } from 'react';
import ChartModal, { ChartModalRef, DynamicSeriesData } from './ChartModal';
import { LineData } from 'lightweight-charts';

interface Position {
  id: string;
  instrument: string;
  instrumentKey: string;
  strike: number;
  lotSize: number;   // lot count (e.g. 2)
  totalQty: number;  // lots × contractSize (e.g. 2 × 65 = 130) — used for P&L
  expiry: string;
  optionType: 'CE' | 'PE';
  transactionType: 'BUY' | 'SELL';
  entryLTP: number;
  currentLTP: number;
  pnl: number;
  entryDateTime: number; // Timestamp in milliseconds when the position was entered
}

interface ExitEvent {
  timestamp: number; // milliseconds
  kind: 'target' | 'sl' | 'exit';
  slAmount?: number; // SL threshold in rupees (e.g. 15000 means SL at -15000)
}

interface MTMChartProps {
  positions: Position[];
  theme?: 'light' | 'dark';
  strategyName?: string;
  exitEvent?: ExitEvent;
  strategyId?: number; // When this changes, reload chart data without unmounting the component
}

export interface MTMChartRef {
  takeScreenshot: () => string | null;
}

// 1-min candles from 9:15 AM to 15:30 = 375 candles per trading day.
const CANDLES_PER_DAY = 500;
const SCROLL_CANDLE_LIMIT = 500;

// Helper: fetch candles for one instrument key, paginating backwards until we
// reach candles at or before `untilMs` (milliseconds). Each page uses `pageLimit`.
async function fetchCandlesForKey(
  instrumentKey: string,
  from: number,
  untilMs: number,
  pageLimit: number = CANDLES_PER_DAY
): Promise<{ candles: any[]; prevTimestamp: number | null }> {
  let allCandles: any[] = [];
  let currentFrom = from;
  let lastPrevTimestamp: number | null = null;
  const MAX_PAGES = 20; // safety cap

  for (let page = 0; page < MAX_PAGES; page++) {
    const apiUrl = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(instrumentKey)}&interval=I1&from=${currentFrom}&limit=${pageLimit}`;
    const response = await fetch(apiUrl);
    const data = await response.json();

    const candles: any[] = data.data?.data?.candles || data.data?.candles || [];
    const prevTimestamp: number | null = data.data?.data?.meta?.prevTimestamp || data.data?.meta?.prevTimestamp || null;

    // Prepend this page's candles (API returns newest-first in each page,
    // but we accumulate oldest-first overall)
    allCandles = [...candles, ...allCandles];
    lastPrevTimestamp = prevTimestamp;

    // Stop if no more pages or we've gone back far enough
    if (!prevTimestamp) break;

    // Check if the oldest candle we have is already at/before untilMs
    const oldestTs = candles.length > 0 ? Math.min(...candles.map((c: any) => c[0])) : 0;
    if (oldestTs > 0 && oldestTs <= untilMs) break;

    currentFrom = prevTimestamp;
  }

  return { candles: allCandles, prevTimestamp: lastPrevTimestamp };
}

function candlesToLineData(candles: any[]): LineData[] {
  const lineData: LineData[] = candles.map((candle: any[]) => ({
    time: Math.floor(candle[0] / 1000) as any,
    value: candle[4]
  }));
  lineData.sort((a, b) => (a.time as number) - (b.time as number));
  return lineData;
}

// Get 9:15 AM IST (market open) for a given date as UTC seconds.
// IST = UTC+5:30, so 9:15 AM IST = 3:45 AM UTC (UTC+5:30 - 5:30 = UTC).
function getMarketOpenSecondsForDate(yyyy: number, mm: number, dd: number): number {
  const marketOpenUTC = new Date(Date.UTC(yyyy, mm, dd, 9, 15, 0, 0) - 330 * 60 * 1000);
  return Math.floor(marketOpenUTC.getTime() / 1000);
}

// Get today's market open timestamp (9:15 AM IST)
function getTodayMarketOpenSeconds(): number {
  const now = new Date();
  const istNow = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  return getMarketOpenSecondsForDate(istNow.getFullYear(), istNow.getMonth(), istNow.getDate());
}

// Given a set of candles, find the 9:15 AM IST market open timestamp for the MOST RECENT
// trading day that actually has candle data. Falls back to today if candles are empty.
// This handles weekends / holidays / after-hours when today has no data.
function getLatestTradingDayOpenSeconds(candles: any[]): number {
  if (!candles || candles.length === 0) return getTodayMarketOpenSeconds();

  // Find the latest candle timestamp and work out its IST date
  const latestTs = Math.max(...candles.map(c => Math.floor(c[0] / 1000)));
  const latestDate = new Date(latestTs * 1000);
  const istDate = new Date(latestDate.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  return getMarketOpenSecondsForDate(istDate.getFullYear(), istDate.getMonth(), istDate.getDate());
}

// Calculate combined MTM for multiple positions with different strikes.
// Both live and history modes use entryLTP as the reference price and entryDateTime as
// the filter start — so the MTM line always reflects actual P&L from the moment of entry.
function calculateCombinedMTM(candlesMap: Map<string, any[]>, positions: Position[], mode: 'live' | 'history' = 'history'): LineData[] {
  if (positions.length === 0) return [];

  const timestampPnlMap = new Map<number, number>();

  positions.forEach(position => {
    const candles = candlesMap.get(position.instrumentKey);
    if (!candles || candles.length === 0) return;

    const sortedCandles = candles.slice().sort((a, b) => a[0] - b[0]);
    const entryTimestampSeconds = Math.floor(position.entryDateTime / 1000);

    // Always filter candles from position entry time and use entryLTP as reference price.
    // This ensures the MTM line reflects actual P&L from entry, not from market open.
    const filterTimestamp = entryTimestampSeconds;
    const referencePrice = position.entryLTP;

    const qty = position.totalQty || position.lotSize;

    sortedCandles.forEach((candle: any[]) => {
      const timestamp = Math.floor(candle[0] / 1000);
      if (timestamp < filterTimestamp) return;

      const currentPrice = candle[4]; // Close price
      const pnl = position.transactionType === 'BUY'
        ? (currentPrice - referencePrice) * qty
        : (referencePrice - currentPrice) * qty;

      const existingPnl = timestampPnlMap.get(timestamp) || 0;
      timestampPnlMap.set(timestamp, existingPnl + pnl);
    });
  });

  const mtmData: LineData[] = Array.from(timestampPnlMap.entries()).map(([timestamp, pnl]) => ({
    time: timestamp as any,
    value: pnl
  }));

  mtmData.sort((a, b) => (a.time as number) - (b.time as number));

  // Prepend a zero-value anchor at 9:15 AM of the entry day so the MTM line
  // starts flat at zero from market open — this eliminates the diagonal connector
  // line that lightweight-charts draws from the chart left-edge to the first point,
  // and also ensures entry markers render correctly (not at the first data point).
  if (mtmData.length > 0) {
    const firstTs = mtmData[0].time as number;
    const firstDate = new Date(firstTs * 1000);
    const istDate = new Date(firstDate.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const marketOpenSec = getMarketOpenSecondsForDate(
      istDate.getFullYear(), istDate.getMonth(), istDate.getDate()
    );
    if (marketOpenSec < firstTs) {
      mtmData.unshift({ time: marketOpenSec as any, value: 0 });
    }
  }

  return mtmData;
}

// Colors for per-instrument MTM lines
const INSTRUMENT_COLORS = ['#06b6d4', '#f472b6', '#a78bfa', '#34d399', '#fb923c', '#60a5fa'];

// Map instrument display name -> spot index key (same keys RatioSpreadAnalyzer uses)
const INSTRUMENT_SPOT_KEY_MAP: Record<string, string> = {
  'NIFTY': 'NSE_INDEX|Nifty 50',
  'BANKNIFTY': 'NSE_INDEX|Nifty Bank',
  'FINNIFTY': 'NSE_INDEX|NIFTY FIN SERVICE',
  'MIDCPNIFTY': 'NSE_INDEX|NIFTY MID SELECT',
  'SENSEX': 'BSE_INDEX|SENSEX',
};

// Colors for spot index lines (one per instrument name)
const SPOT_COLORS = ['#facc15', '#fb923c', '#a3e635', '#f0abfc', '#67e8f9'];

const MTMChart = forwardRef<MTMChartRef, MTMChartProps & { embedded?: boolean }>(function MTMChart({ positions, theme = 'dark', embedded = false, strategyName, exitEvent, strategyId }, ref) {
  const chartRef = useRef<ChartModalRef>(null);

  useImperativeHandle(ref, () => ({
    takeScreenshot: () => chartRef.current?.takeScreenshot() ?? null,
  }));
  const strategyNameRef = useRef(strategyName);
  strategyNameRef.current = strategyName;
  const chartModeRef = useRef<'live' | 'history'>('live');
  const [isLoading, setIsLoading] = useState(false);
  const [chartMode, setChartMode] = useState<'live' | 'history'>('live'); // Default to Live mode
  chartModeRef.current = chartMode;
  const [dynamicSeriesLabels, setDynamicSeriesLabels] = useState<string[]>([]);
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(new Set());

  // prevTimestamp per instrument key for infinite scroll
  const [prevTimestamps, setPrevTimestamps] = useState<Map<string, number>>(new Map());
  const [isLoadingMoreCandles, setIsLoadingMoreCandles] = useState(false);

  // Track which position IDs already have entry markers on the chart
  const markedPositionIdsRef = useRef<Set<string>>(new Set());

  // True while fetchAllPositionsChart is running — prevents addEntryMarkers from racing
  const isFetchingRef = useRef(false);

  // Fetch and show MTM chart grouped by instrument
  const fetchAllPositionsChart = useCallback(async () => {
    setIsLoading(true);
    isFetchingRef.current = true;
    setChartOpened(true); // Mark that chart was opened by user
    markedPositionIdsRef.current = new Set(positions.map(p => p.id)); // reset tracked markers

    try {
      // Always fetch from end of today so we get the latest candles.
      // `untilMs` tells the fetcher how far back to paginate:
      //   Live mode    → only today's data needed, so untilMs = start of today
      //   History mode → paginate back to the earliest position entry time
      const todayEnd = new Date();
      todayEnd.setHours(23, 59, 59, 999);
      const from = todayEnd.getTime();

      const earliestEntryMs = positions.length > 0
        ? Math.min(...positions.map(p => p.entryDateTime))
        : from;
      // In Live mode we only need today; in History mode go back to entry time
      const untilMs = chartMode === 'history' ? earliestEntryMs : from;

      // Get unique instrument names (e.g. NIFTY, BANKNIFTY)
      const instrumentNames = [...new Set(positions.map(p => p.instrument))];

      // Get unique instrument keys across all positions
      const allInstrumentKeys = [...new Set(positions.map(p => p.instrumentKey))];

      // Get unique spot index keys for instruments that have a known mapping
      const spotKeyEntries: Array<{ instrumentName: string; spotKey: string }> = instrumentNames
        .filter(name => INSTRUMENT_SPOT_KEY_MAP[name])
        .map(name => ({ instrumentName: name, spotKey: INSTRUMENT_SPOT_KEY_MAP[name] }));
      const uniqueSpotKeys = [...new Set(spotKeyEntries.map(e => e.spotKey))];

      console.log('📊 MTMChart - Instruments:', instrumentNames);
      console.log('📊 MTMChart - Fetching candles for keys:', allInstrumentKeys.length);
      console.log('📊 MTMChart - Spot keys:', uniqueSpotKeys);

      // Fetch candles for ALL unique instrument keys + spot keys in parallel
      const allKeysToFetch = [...allInstrumentKeys, ...uniqueSpotKeys.filter(k => !allInstrumentKeys.includes(k))];
      const allResults = await Promise.all(
        allKeysToFetch.map(key => fetchCandlesForKey(key, from, untilMs).then(result => ({ key, result })))
      );

      // Build a map of instrumentKey -> candles
      const candlesMap = new Map<string, any[]>();
      allResults.forEach(({ key, result }) => {
        candlesMap.set(key, result.candles);
      });

      // Store prevTimestamps per instrument key for infinite scroll (option keys + spot keys)
      const newPrevTs = new Map<string, number>();
      allResults.forEach(({ key, result }) => {
        if (result.prevTimestamp) newPrevTs.set(key, result.prevTimestamp);
      });
      setPrevTimestamps(newPrevTs);

      // Build dynamic series — per instrument MTM + combined total + hidden LTP per key + spot index
      const dynamicSeries: DynamicSeriesData[] = [];

      // 0. Hidden LTP series per unique instrument key (for tooltip price lookup)
      allInstrumentKeys.forEach(key => {
        const candles = candlesMap.get(key);
        if (candles && candles.length > 0) {
          dynamicSeries.push({
            data: candlesToLineData(candles),
            label: `__ltp__${key}`,
            color: 'transparent',
            priceScaleId: 'left',
            lineWidth: 1,
          });
        }
      });

      // 1. Per-instrument total MTM (all CE+PE positions for that instrument combined)
      instrumentNames.forEach((instrumentName, index) => {
        const instrumentPositions = positions.filter(p => p.instrument === instrumentName);
        const mtmData = calculateCombinedMTM(candlesMap, instrumentPositions, chartMode);

        if (mtmData.length > 0) {
          const color = INSTRUMENT_COLORS[index % INSTRUMENT_COLORS.length];
          dynamicSeries.push({
            data: mtmData,
            label: strategyNameRef.current ? `${strategyNameRef.current} — ${instrumentName} MTM` : `${instrumentName} MTM (${instrumentPositions.length} pos)`,
            color,
            priceScaleId: 'right',
            lineWidth: 2,
          });
        }
      });

      // 2. Combined MTM — all instruments together (only if more than 1 instrument)
      if (instrumentNames.length > 1) {
        const totalMTMData = calculateCombinedMTM(candlesMap, positions, chartMode);
        if (totalMTMData.length > 0) {
          dynamicSeries.push({
            data: totalMTMData,
            label: strategyNameRef.current ? `${strategyNameRef.current} — Total MTM` : `Total MTM (${positions.length} positions)`,
            color: '#f59e0b',
            priceScaleId: 'right',
            lineWidth: 4,
          });
        }
      }

      // 3. Spot index chart — each spot gets its own overlay scale ID so they auto-scale independently
      spotKeyEntries.forEach(({ instrumentName, spotKey }, index) => {
        const candles = candlesMap.get(spotKey);
        if (candles && candles.length > 0) {
          const color = SPOT_COLORS[index % SPOT_COLORS.length];
          dynamicSeries.push({
            data: candlesToLineData(candles),
            label: `__spot__${spotKey}__${instrumentName}`,
            color,
            priceScaleId: `spot_${index}` as any,
            lineWidth: 2,
          });
        }
      });

      if (dynamicSeries.length > 0) {
        const strike = positions[0]?.strike || 0;
        const expiry = positions[0]?.expiry || '';

        // Prepare positions metadata for tooltip
        // In Live mode, compute referenceLTP = first candle close at/after the most recent
        // trading day's 9:15 AM so the real-time update path uses the same zero-origin
        // reference as the historical series (handles weekends/holidays/after-hours).
        // In history mode, if SL triggered, find where MTM first crossed -slAmount
        // so the exit line lands at the actual breach candle, not the event timestamp.
        let resolvedExitEvent = exitEvent;
        if (exitEvent && exitEvent.kind === 'sl' && exitEvent.slAmount && chartMode === 'history') {
          const slThreshold = -exitEvent.slAmount;
          // Use combined MTM data (all positions together) to detect the crossing
          const combinedMTM = calculateCombinedMTM(candlesMap, positions, 'history');
          const crossingPoint = combinedMTM.find(pt => pt.value <= slThreshold);
          if (crossingPoint) {
            const crossingMs = (crossingPoint.time as number) * 1000;
            console.log(`📊 MTMChart: SL crossing detected at ${new Date(crossingMs).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} (MTM=${crossingPoint.value.toFixed(0)}, threshold=${slThreshold})`);
            resolvedExitEvent = { ...exitEvent, timestamp: crossingMs };
          }
        }

        const positionsMetadata = positions.map((pos, i) => {
          // Always use actual entry price as reference so tooltip P&L matches the position table
          const referenceLTP = pos.entryLTP;
          return {
            id: pos.id,
            instrumentKey: pos.instrumentKey,
            strike: pos.strike,
            optionType: pos.optionType,
            transactionType: pos.transactionType,
            entryLTP: pos.entryLTP,
            referenceLTP,
            lotSize: pos.lotSize,
            totalQty: pos.totalQty || pos.lotSize,
            entryDateTime: pos.entryDateTime,
            instrument: pos.instrument,
            chartMode: chartMode,
            // Attach exit event only to first position in embedded mode; popup chart never shows exit markers
            ...(i === 0 && embedded && resolvedExitEvent ? { exitEvent: resolvedExitEvent } : {}),
          };
        });

        chartRef.current?.updateDynamicSeries(dynamicSeries, strike, expiry, positionsMetadata);
        if (!embedded) {
          chartRef.current?.show();
        }
      } else {
        console.error('📊 No candle data found');
      }
    } catch (error) {
      console.error('📊 Failed to fetch chart data:', error);
    } finally {
      setIsLoading(false);
      isFetchingRef.current = false;
    }
  }, [positions, chartMode, exitEvent]);

  // Infinite scroll — load more historical candles per instrument key
  const handleLoadMoreCandles = useCallback(async () => {
    if (isLoadingMoreCandles) {
      console.log('⏸️ MTMChart - Skipping load more: already loading');
      return;
    }
    if (prevTimestamps.size === 0) {
      console.log('⏸️ MTMChart - Skipping load more: no prevTimestamps');
      return;
    }

    setIsLoadingMoreCandles(true);
    console.log('🔄 MTMChart - Loading more candles for', prevTimestamps.size, 'keys');

    try {
      const allInstrumentKeys = [...new Set(positions.map(p => p.instrumentKey))];
      const instrumentNames = [...new Set(positions.map(p => p.instrument))];

      // Spot key entries for this set of instruments
      const spotKeyEntries: Array<{ instrumentName: string; spotKey: string }> = instrumentNames
        .filter(name => INSTRUMENT_SPOT_KEY_MAP[name])
        .map(name => ({ instrumentName: name, spotKey: INSTRUMENT_SPOT_KEY_MAP[name] }));

      // All keys that have a prevTimestamp (option + spot keys)
      const allKeysToFetch = [
        ...allInstrumentKeys,
        ...spotKeyEntries.map(e => e.spotKey).filter(k => !allInstrumentKeys.includes(k)),
      ].filter(key => prevTimestamps.has(key));

      const fetchPromises = allKeysToFetch.map(async key => {
        const ts = prevTimestamps.get(key)!;
        const url = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(key)}&interval=I1&from=${ts}&limit=${SCROLL_CANDLE_LIMIT}`;
        const res = await fetch(url);
        const d = await res.json();
        return {
          key,
          candles: d.data?.data?.candles || d.data?.candles || [],
          prevTimestamp: d.data?.data?.meta?.prevTimestamp || d.data?.meta?.prevTimestamp || null,
        };
      });

      const allResults = await Promise.all(fetchPromises);

      // Build candles map
      const candlesMap = new Map<string, any[]>();
      allResults.forEach(({ key, candles }) => {
        candlesMap.set(key, candles);
      });

      // Update prevTimestamps for next batch
      const newPrevTs = new Map<string, number>(prevTimestamps);
      allResults.forEach(({ key, prevTimestamp }) => {
        if (prevTimestamp) {
          newPrevTs.set(key, prevTimestamp);
        } else {
          newPrevTs.delete(key);
        }
      });
      setPrevTimestamps(newPrevTs);

      // For infinite scroll we only prepend the raw LTP / spot series.
      // MTM P&L cannot be accurately back-filled without the original reference price,
      // and extending the MTM line before the position entry / 9:15 AM anchor would
      // produce misleading values. Spot + hidden-LTP prepend ensures the tooltip and
      // spot overlay remain accurate when the user scrolls far left.
      const dynamicSeries: DynamicSeriesData[] = [];

      // 0. Hidden LTP series per instrument key (for tooltip)
      allInstrumentKeys.forEach(key => {
        const candles = candlesMap.get(key);
        if (candles && candles.length > 0) {
          dynamicSeries.push({
            data: candlesToLineData(candles),
            label: `__ltp__${key}`,
            color: 'transparent',
            priceScaleId: 'left',
            lineWidth: 1,
          });
        }
      });

      // 1. Spot index series (prepend historical data)
      spotKeyEntries.forEach(({ instrumentName, spotKey }, index) => {
        const candles = candlesMap.get(spotKey);
        if (candles && candles.length > 0) {
          const color = SPOT_COLORS[index % SPOT_COLORS.length];
          dynamicSeries.push({
            data: candlesToLineData(candles),
            label: `__spot__${spotKey}__${instrumentName}`,
            color,
            priceScaleId: `spot_${index}` as any,
            lineWidth: 2,
          });
        }
      });

      if (dynamicSeries.length > 0) {
        chartRef.current?.prependDynamicSeries(dynamicSeries);
      }

      console.log('✅ MTMChart - Loaded more candles');
    } catch (error) {
      console.error('❌ MTMChart - Failed to load more candles:', error);
    } finally {
      setIsLoadingMoreCandles(false);
    }
  }, [isLoadingMoreCandles, prevTimestamps, positions]);

  // Track if chart was manually opened at least once
  const [chartOpened, setChartOpened] = useState(false);

  const prevPositionCountRef = useRef(0);
  // Ref-based flag so strategyId reset is synchronous — avoids async state timing issues
  const chartOpenedRef = useRef(false);

  // When strategyId changes (tab switch), synchronously reset chart state so the
  // auto-load effect fires fresh for the new strategy without unmounting.
  const prevStrategyIdRef = useRef(strategyId);
  if (strategyId !== undefined && prevStrategyIdRef.current !== strategyId) {
    prevStrategyIdRef.current = strategyId;
    chartOpenedRef.current = false;
    markedPositionIdsRef.current = new Set();
    prevPositionCountRef.current = 0;
    if (chartOpened) setChartOpened(false); // keep state in sync for other effects
  }

  // In embedded mode, auto-load chart when positions change or strategy tab switches.
  // chartOpened (ref) guards against reloading on every live tick — only reload when
  // the chart hasn't been opened yet for the current strategy.
  useEffect(() => {
    if (!embedded) return;
    if (positions.length === 0) return;
    if (chartOpenedRef.current) {
      prevPositionCountRef.current = positions.length;
      return;
    }
    prevPositionCountRef.current = positions.length;
    chartOpenedRef.current = true;
    fetchAllPositionsChart();
  }, [positions.length, embedded, strategyId]); // strategyId triggers reload on tab switch

  // Auto-refresh chart when mode changes (only if chart was manually opened before)
  useEffect(() => {
    // Only refresh if chart was previously opened by user
    if (chartOpened && positions.length > 0) {
      fetchAllPositionsChart();
    }
  }, [chartMode]); // Only trigger when mode changes

  // When new positions are added while chart is open, push their entry markers without reloading.
  // NOTE: chartMode is intentionally excluded — mode changes trigger a full reload via fetchAllPositionsChart,
  // which resets markedPositionIdsRef. Including chartMode here would cause a race where stale markers
  // get pushed onto the freshly-cleared series, making them flicker and disappear.
  useEffect(() => {
    if (!chartOpened) return;
    // Don't race with fetchAllPositionsChart — it already bakes entry markers via updateDynamicSeries
    if (isFetchingRef.current) return;
    const newPositions = positions.filter(p => !markedPositionIdsRef.current.has(p.id));
    if (newPositions.length === 0) return;
    newPositions.forEach(p => markedPositionIdsRef.current.add(p.id));
    const metadata = newPositions.map(p => ({
      id: p.id,
      instrumentKey: p.instrumentKey,
      strike: p.strike,
      optionType: p.optionType,
      transactionType: p.transactionType,
      entryLTP: p.entryLTP,
      referenceLTP: p.entryLTP, // new markers use entryLTP as reference (no candle data available here)
      lotSize: p.lotSize,
      totalQty: p.totalQty || p.lotSize,
      entryDateTime: p.entryDateTime,
      instrument: p.instrument,
      chartMode: chartModeRef.current,
    }));
    chartRef.current?.addEntryMarkers(metadata);
  }, [positions, chartOpened]); // eslint-disable-line react-hooks/exhaustive-deps

  // Push exit marker when TP/SL fires.
  // If the chart is already open, markers go on immediately (with retries until series are loaded).
  // If the chart isn't open yet, auto-open it so the exit is visible.
  const exitEventTimestamp = exitEvent?.timestamp ?? null;
  const exitEventKind = exitEvent?.kind ?? null;

  // Clear exit marker when SL/TP is reset (exitEvent becomes null)
  useEffect(() => {
    if (exitEventTimestamp !== null) return; // only act when cleared
    if (!embedded) return;
    chartRef.current?.clearExitMarker();
  }, [exitEventTimestamp, embedded]);

  useEffect(() => {
    if (!exitEventTimestamp || !exitEventKind) return;

    // Popup (non-embedded) chart never shows exit markers — handled by embedded chart only
    if (!embedded) return;

    // For embedded mode: auto-load data if not yet loaded
    if (!chartOpened && positions.length > 0) {
      fetchAllPositionsChart();
    }

    // Retry placing the exit marker every 300ms until series are populated.
    // Handles the race between fetchAllPositionsChart and series creation.
    // Note: for SL in history mode, timestamp resolution via MTM crossing is handled
    // inside fetchAllPositionsChart (positionsMetadata path). The retry here is mainly
    // for the live-mode case where the exit fires while the chart is already open.
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    const tryPlace = () => {
      attempts++;
      chartRef.current?.addExitMarker({ timestamp: exitEventTimestamp, kind: exitEventKind as 'target' | 'sl' | 'exit' });
      if (attempts < 20) timer = setTimeout(tryPlace, 300);
    };
    timer = setTimeout(tryPlace, 0);
    return () => clearTimeout(timer);
  }, [exitEventTimestamp, exitEventKind]); // eslint-disable-line react-hooks/exhaustive-deps

  const subtleTextColor = theme === 'light' ? '#6b7280' : '#9ca3af';

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: embedded ? '100%' : 'auto',
      width: '100%',
    }}>
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.5rem',
        padding: '0.5rem',
        flexShrink: 0,
      }}>
        {positions.length === 0 ? (
          <div style={{
            fontSize: '12px',
            color: subtleTextColor,
            textAlign: 'center',
            padding: '0.5rem',
            width: '100%',
          }}>
            Add positions to view charts
          </div>
        ) : (
          <>
            {/* Mode Toggle Buttons */}
            <div style={{
              display: 'flex',
              gap: '4px',
              background: theme === 'light' ? '#f3f4f6' : '#1f2937',
              padding: '4px',
              borderRadius: '6px',
              border: `1px solid ${theme === 'light' ? '#e5e7eb' : '#374151'}`,
            }}>
              <button
                onClick={() => setChartMode('live')}
                style={{
                  padding: '6px 12px',
                  background: chartMode === 'live'
                    ? 'rgba(59, 130, 246, 0.2)'
                    : 'transparent',
                  border: chartMode === 'live'
                    ? '1px solid rgba(59, 130, 246, 0.4)'
                    : '1px solid transparent',
                  borderRadius: '4px',
                  color: chartMode === 'live' ? '#3b82f6' : subtleTextColor,
                  fontSize: '11px',
                  fontWeight: chartMode === 'live' ? '600' : '500',
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                }}
                onMouseEnter={(e) => {
                  if (chartMode !== 'live') {
                    e.currentTarget.style.background = theme === 'light' ? '#e5e7eb' : '#374151';
                  }
                }}
                onMouseLeave={(e) => {
                  if (chartMode !== 'live') {
                    e.currentTarget.style.background = 'transparent';
                  }
                }}
              >
                Live
              </button>
              <button
                onClick={() => setChartMode('history')}
                style={{
                  padding: '6px 12px',
                  background: chartMode === 'history'
                    ? 'rgba(59, 130, 246, 0.2)'
                    : 'transparent',
                  border: chartMode === 'history'
                    ? '1px solid rgba(59, 130, 246, 0.4)'
                    : '1px solid transparent',
                  borderRadius: '4px',
                  color: chartMode === 'history' ? '#3b82f6' : subtleTextColor,
                  fontSize: '11px',
                  fontWeight: chartMode === 'history' ? '600' : '500',
                  cursor: 'pointer',
                  transition: 'all 0.2s',
                }}
                onMouseEnter={(e) => {
                  if (chartMode !== 'history') {
                    e.currentTarget.style.background = theme === 'light' ? '#e5e7eb' : '#374151';
                  }
                }}
                onMouseLeave={(e) => {
                  if (chartMode !== 'history') {
                    e.currentTarget.style.background = 'transparent';
                  }
                }}
              >
                History
              </button>
            </div>

            {/* MTM Chart Button */}
            <button
              onClick={fetchAllPositionsChart}
              disabled={isLoading}
              style={{
                padding: '6px 14px',
                background: 'rgba(59, 130, 246, 0.15)',
                border: '1px solid rgba(59, 130, 246, 0.3)',
                borderRadius: '6px',
                color: '#3b82f6',
                fontSize: '12px',
                fontWeight: '600',
                cursor: isLoading ? 'wait' : 'pointer',
                transition: 'all 0.2s',
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
              }}
              onMouseEnter={(e) => {
                if (!isLoading) e.currentTarget.style.background = 'rgba(59, 130, 246, 0.25)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'rgba(59, 130, 246, 0.15)';
              }}
            >
              {isLoading ? 'Loading...' : `MTM Chart (${chartMode === 'live' ? 'Live' : 'History'})`}
            </button>

            {/* Dynamic series toggles — shown after chart is loaded */}
            {dynamicSeriesLabels.length > 0 && dynamicSeriesLabels.map(label => {
              const isHidden = hiddenSeries.has(label);
              // Pick a color per label
              const isTotalMTM = label.includes('Total MTM');
              const dotColor = isTotalMTM ? '#f59e0b' : INSTRUMENT_COLORS[dynamicSeriesLabels.indexOf(label) % INSTRUMENT_COLORS.length];
              return (
                <button
                  key={label}
                  onClick={() => {
                    const next = new Set(hiddenSeries);
                    if (isHidden) { next.delete(label); } else { next.add(label); }
                    setHiddenSeries(next);
                    chartRef.current?.toggleDynamicSeries(label, isHidden);
                  }}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '5px',
                    padding: '4px 10px',
                    background: isHidden ? 'rgba(255,255,255,0.04)' : `${dotColor}22`,
                    border: `1px solid ${isHidden ? 'rgba(255,255,255,0.1)' : dotColor + '66'}`,
                    borderRadius: '5px',
                    color: isHidden ? subtleTextColor : '#e2e8f0',
                    fontSize: '12px', fontWeight: '600',
                    cursor: 'pointer', whiteSpace: 'nowrap',
                    opacity: isHidden ? 0.5 : 1,
                    transition: 'all 0.15s',
                  }}
                >
                  <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: isHidden ? subtleTextColor : dotColor, flexShrink: 0, display: 'inline-block' }} />
                  {label}
                </button>
              );
            })}
          </>
        )}
      </div>

      <div style={{
        flex: 1,
        minHeight: 0,
        width: '100%',
      }}>
        <ChartModal ref={chartRef} onLoadMore={handleLoadMoreCandles} embedded={embedded} onDynamicSeriesUpdate={labels => { setDynamicSeriesLabels(labels); setHiddenSeries(new Set()); }} />
      </div>
    </div>
  );
});

MTMChart.displayName = 'MTMChart';

export default MTMChart;
