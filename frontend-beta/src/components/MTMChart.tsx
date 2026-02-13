import { useRef, useState, useCallback, useEffect } from 'react';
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
}

interface MTMChartProps {
  positions: Position[];
  theme?: 'light' | 'dark';
  strategyName?: string;
  exitEvent?: ExitEvent;
}

// Helper: fetch candles for one instrument key (2 batches - current + previous day)
async function fetchCandlesForKey(instrumentKey: string, from: number): Promise<{ candles: any[]; prevTimestamp: number | null }> {
  const apiUrl = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(instrumentKey)}&interval=I1&from=${from}&limit=500`;
  const response = await fetch(apiUrl);
  const data = await response.json();

  let allCandles = data.data?.data?.candles || data.data?.candles || [];
  const prevTimestamp = data.data?.data?.meta?.prevTimestamp || data.data?.meta?.prevTimestamp;
  let lastPrevTimestamp = prevTimestamp;

  if (prevTimestamp) {
    const apiUrlPrev = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(instrumentKey)}&interval=I1&from=${prevTimestamp}&limit=500`;
    const responsePrev = await fetch(apiUrlPrev);
    const dataPrev = await responsePrev.json();

    const prevCandles = dataPrev.data?.data?.candles || dataPrev.data?.candles || [];
    const newPrevTimestamp = dataPrev.data?.data?.meta?.prevTimestamp || dataPrev.data?.meta?.prevTimestamp;

    if (newPrevTimestamp) lastPrevTimestamp = newPrevTimestamp;
    if (prevCandles.length > 0) allCandles = [...prevCandles, ...allCandles];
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

// Get today's market open timestamp (9:15 AM IST)
function getTodayMarketOpenSeconds(): number {
  const now = new Date();
  const marketOpen = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 15, 0, 0);
  return Math.floor(marketOpen.getTime() / 1000);
}

// Calculate combined MTM for multiple positions with different strikes
// Each position gets its own candle data fetched separately, then we aggregate the P&L
// mode: 'history' - calculate from entryDateTime, 'live' - calculate from today's market open (9:15 AM)
function calculateCombinedMTM(candlesMap: Map<string, any[]>, positions: Position[], mode: 'live' | 'history' = 'history'): LineData[] {
  if (positions.length === 0) return [];

  // Build a map of timestamp -> total P&L across all positions
  const timestampPnlMap = new Map<number, number>();
  const todayMarketOpenSeconds = getTodayMarketOpenSeconds();

  positions.forEach(position => {
    const candles = candlesMap.get(position.instrumentKey);
    if (!candles || candles.length === 0) return;

    // Convert entryDateTime from milliseconds to seconds for comparison
    const entryTimestampSeconds = Math.floor(position.entryDateTime / 1000);

    // In Live mode, show from today's market open; in History mode, use entry time
    const filterTimestamp = mode === 'live' ? todayMarketOpenSeconds : entryTimestampSeconds;

    candles.forEach((candle: any[]) => {
      const timestamp = Math.floor(candle[0] / 1000);

      // FILTER: Only calculate MTM based on mode
      if (timestamp < filterTimestamp) return;

      const currentPrice = candle[4]; // Close price
      // Use totalQty (lots × contractSize) for P&L; fall back to lotSize for old data
      const qty = position.totalQty || position.lotSize;
      let pnl = 0;

      if (position.transactionType === 'BUY') {
        pnl = (currentPrice - position.entryLTP) * qty;
      } else {
        pnl = (position.entryLTP - currentPrice) * qty;
      }

      // Add to existing P&L for this timestamp
      const existingPnl = timestampPnlMap.get(timestamp) || 0;
      timestampPnlMap.set(timestamp, existingPnl + pnl);
    });
  });

  // Convert map to LineData array
  const mtmData: LineData[] = Array.from(timestampPnlMap.entries()).map(([timestamp, pnl]) => ({
    time: timestamp as any,
    value: pnl
  }));

  mtmData.sort((a, b) => (a.time as number) - (b.time as number));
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

export default function MTMChart({ positions, theme = 'dark', embedded = false, strategyName, exitEvent }: MTMChartProps & { embedded?: boolean }) {
  const chartRef = useRef<ChartModalRef>(null);
  const strategyNameRef = useRef(strategyName);
  strategyNameRef.current = strategyName;
  const [isLoading, setIsLoading] = useState(false);
  const [chartMode, setChartMode] = useState<'live' | 'history'>('live'); // Default to Live mode
  const [dynamicSeriesLabels, setDynamicSeriesLabels] = useState<string[]>([]);
  const [hiddenSeries, setHiddenSeries] = useState<Set<string>>(new Set());

  // prevTimestamp per instrument key for infinite scroll
  const [prevTimestamps, setPrevTimestamps] = useState<Map<string, number>>(new Map());
  const [isLoadingMoreCandles, setIsLoadingMoreCandles] = useState(false);

  // Track which position IDs already have entry markers on the chart
  const markedPositionIdsRef = useRef<Set<string>>(new Set());

  // Fetch and show MTM chart grouped by instrument
  const fetchAllPositionsChart = useCallback(async () => {
    setIsLoading(true);
    setChartOpened(true); // Mark that chart was opened by user
    markedPositionIdsRef.current = new Set(positions.map(p => p.id)); // reset tracked markers

    try {
      const today = new Date();
      today.setHours(23, 59, 59, 999);
      const from = today.getTime();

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
        allKeysToFetch.map(key => fetchCandlesForKey(key, from).then(result => ({ key, result })))
      );

      // Build a map of instrumentKey -> candles
      const candlesMap = new Map<string, any[]>();
      allResults.forEach(({ key, result }) => {
        candlesMap.set(key, result.candles);
      });

      // Store prevTimestamps per instrument key for infinite scroll (option keys only)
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
        const positionsMetadata = positions.map((pos, i) => ({
          id: pos.id,
          instrumentKey: pos.instrumentKey,
          strike: pos.strike,
          optionType: pos.optionType,
          transactionType: pos.transactionType,
          entryLTP: pos.entryLTP,
          lotSize: pos.lotSize,
          totalQty: pos.totalQty || pos.lotSize,
          entryDateTime: pos.entryDateTime,
          instrument: pos.instrument,
          chartMode: chartMode,
          // Attach exit event only to first position in embedded mode; popup chart never shows exit markers
          ...(i === 0 && embedded && exitEvent ? { exitEvent } : {}),
        }));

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
        const url = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(key)}&interval=I1&from=${ts}&limit=500`;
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

      // Build dynamic series — hidden LTP + per instrument MTM + combined total + spot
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

      // 1. Per-instrument total MTM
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

      // 2. Combined MTM (only if more than 1 instrument)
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

      // 3. Spot index series (prepend historical data)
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
  }, [isLoadingMoreCandles, prevTimestamps, positions, chartMode]);

  // Track if chart was manually opened at least once
  const [chartOpened, setChartOpened] = useState(false);

  // In embedded mode, auto-load chart when positions are first added (or count changes)
  const prevPositionCountRef = useRef(0);
  useEffect(() => {
    if (!embedded) return;
    if (positions.length === 0) return;
    if (positions.length === prevPositionCountRef.current && chartOpened) return;
    prevPositionCountRef.current = positions.length;
    fetchAllPositionsChart();
  }, [positions.length, embedded]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-refresh chart when mode changes (only if chart was manually opened before)
  useEffect(() => {
    // Only refresh if chart was previously opened by user
    if (chartOpened && positions.length > 0) {
      fetchAllPositionsChart();
    }
  }, [chartMode]); // Only trigger when mode changes

  // When new positions are added while chart is open, push their entry markers without reloading.
  useEffect(() => {
    if (!chartOpened) return;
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
      lotSize: p.lotSize,
      totalQty: p.totalQty || p.lotSize,
      entryDateTime: p.entryDateTime,
      instrument: p.instrument,
      chartMode,
    }));
    chartRef.current?.addEntryMarkers(metadata);
  }, [positions, chartOpened, chartMode]); // eslint-disable-line react-hooks/exhaustive-deps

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
}
