import { useEffect, useRef, useState, useCallback } from 'react';
import { createChart, LineData, LineSeries } from 'lightweight-charts';
import { useMarketDataStore } from '../stores/useMarketDataStore';

interface Position {
  id: string;
  instrument: string;
  instrumentKey: string;
  strike: number;
  lotSize: number;
  expiry: string;
  optionType: 'CE' | 'PE';
  transactionType: 'BUY' | 'SELL';
  entryLTP: number;
  currentLTP: number;
  pnl: number;
  entryDateTime: number;
}

interface MTMChartInlineProps {
  positions: Position[];
  theme?: 'light' | 'dark';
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

// Calculate combined MTM for multiple positions
function calculateCombinedMTM(candlesMap: Map<string, any[]>, positions: Position[]): LineData[] {
  if (positions.length === 0) return [];

  const timestampPnlMap = new Map<number, number>();

  positions.forEach(position => {
    const candles = candlesMap.get(position.instrumentKey);
    if (!candles || candles.length === 0) return;

    const entryTimestampSeconds = Math.floor(position.entryDateTime / 1000);

    candles.forEach((candle: any[]) => {
      const timestamp = Math.floor(candle[0] / 1000);
      if (timestamp < entryTimestampSeconds) return;

      const currentPrice = candle[4];
      let pnl = 0;

      if (position.transactionType === 'BUY') {
        pnl = (currentPrice - position.entryLTP) * position.lotSize;
      } else {
        pnl = (position.entryLTP - currentPrice) * position.lotSize;
      }

      const existingPnl = timestampPnlMap.get(timestamp) || 0;
      timestampPnlMap.set(timestamp, existingPnl + pnl);
    });
  });

  const mtmData: LineData[] = Array.from(timestampPnlMap.entries()).map(([timestamp, pnl]) => ({
    time: timestamp as any,
    value: pnl
  }));

  mtmData.sort((a, b) => (a.time as number) - (b.time as number));
  return mtmData;
}

export default function MTMChartInline({ positions, theme = 'dark' }: MTMChartInlineProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<any>(null);
  const dynamicSeriesRefs = useRef<Map<string, any>>(new Map());
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [strikePrice, setStrikePrice] = useState<number | null>(null);
  const [expiry, setExpiry] = useState<string>('');
  const [positionsMetadata, setPositionsMetadata] = useState<any[]>([]);

  // Infinite scroll state
  const [callPrevTimestamp, setCallPrevTimestamp] = useState<number | null>(null);
  const [putPrevTimestamp, setPutPrevTimestamp] = useState<number | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  // Ref to store current positions for real-time updates (avoids dependency array issues)
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const positionsRef = useRef<Position[]>(positions);

  // State to trigger subscription setup after series are created
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [seriesReady, setSeriesReady] = useState(false);

  // Initialize chart
  useEffect(() => {
    if (!containerRef.current) return;

    const chart = createChart(containerRef.current, {
      width: containerRef.current.clientWidth,
      height: containerRef.current.clientHeight,
      layout: {
        background: { color: '#0a0a0a' },
        textColor: '#ffffff',
      },
      grid: {
        vertLines: { color: 'rgba(255, 255, 255, 0.1)' },
        horzLines: { color: 'rgba(255, 255, 255, 0.1)' },
      },
      crosshair: { mode: 1 },
      leftPriceScale: { visible: true, borderColor: 'rgba(255, 255, 255, 0.2)' },
      rightPriceScale: { visible: true, borderColor: 'rgba(255, 255, 255, 0.2)' },
      localization: {
        timeFormatter: (timestamp: number) => {
          return new Date(timestamp * 1000).toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: false,
          });
        },
        dateFormat: 'dd MMM yyyy',
      },
      timeScale: {
        borderColor: 'rgba(255, 255, 255, 0.2)',
        timeVisible: true,
        secondsVisible: false,
        tickMarkFormatter: (timestamp: number, tickMarkType: any) => {
          const date = new Date(timestamp * 1000);
          if (tickMarkType === 2) {
            return date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });
          }
          return date.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
        },
      },
      autoSize: false,
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
    });

    chartRef.current = chart;

    // Handle resize
    const resizeObserver = new ResizeObserver(() => {
      if (chartRef.current && containerRef.current) {
        chartRef.current.applyOptions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight,
        });
      }
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      resizeObserver.disconnect();
      if (chartRef.current) {
        chartRef.current.remove();
        chartRef.current = null;
      }
    };
  }, []);

  // Fetch chart data
  const fetchChartData = useCallback(async () => {
    if (!chartRef.current || positions.length === 0) return;
    setIsLoading(true);

    try {
      const today = new Date();
      today.setHours(23, 59, 59, 999);
      const from = today.getTime();

      const callPositions = positions.filter(p => p.optionType === 'CE');
      const putPositions = positions.filter(p => p.optionType === 'PE');

      const callKeys = [...new Set(callPositions.map(p => p.instrumentKey))];
      const putKeys = [...new Set(putPositions.map(p => p.instrumentKey))];

      const allFetchPromises = [
        ...callKeys.map(key => fetchCandlesForKey(key, from).then(result => ({ key, result }))),
        ...putKeys.map(key => fetchCandlesForKey(key, from).then(result => ({ key, result }))),
      ];

      const allResults = await Promise.all(allFetchPromises);

      const candlesMap = new Map<string, any[]>();
      allResults.forEach(({ key, result }) => {
        candlesMap.set(key, result.candles);
      });

      // Store prevTimestamps for infinite scroll
      const firstCallResult = allResults.find(r => callKeys.includes(r.key));
      const firstPutResult = allResults.find(r => putKeys.includes(r.key));
      setCallPrevTimestamp(firstCallResult?.result.prevTimestamp || null);
      setPutPrevTimestamp(firstPutResult?.result.prevTimestamp || null);

      // Calculate combined MTM
      const callMTMData = calculateCombinedMTM(candlesMap, callPositions);
      const putMTMData = calculateCombinedMTM(candlesMap, putPositions);

      // Clear existing dynamic series
      dynamicSeriesRefs.current.forEach((series) => {
        chartRef.current.removeSeries(series);
      });
      dynamicSeriesRefs.current.clear();

      const callColors = ['#10b981', '#22c55e', '#4ade80', '#86efac'];
      const putColors = ['#ef4444', '#f87171', '#fca5a5', '#fecaca'];

      // Add LTP series for each call position
      callPositions.forEach((position, index) => {
        const positionCandles = candlesMap.get(position.instrumentKey);
        if (positionCandles && positionCandles.length > 0) {
          const ltpData = candlesToLineData(positionCandles);
          const label = `${position.transactionType} ${position.instrument} ${position.strike} CE LTP`;
          const series = chartRef.current.addSeries(LineSeries, {
            color: callColors[index % callColors.length],
            lineWidth: 2,
            title: label,
            priceScaleId: 'left',
          });
          series.setData(ltpData);
          dynamicSeriesRefs.current.set(label, series);
        }
      });

      // Add LTP series for each put position
      putPositions.forEach((position, index) => {
        const positionCandles = candlesMap.get(position.instrumentKey);
        if (positionCandles && positionCandles.length > 0) {
          const ltpData = candlesToLineData(positionCandles);
          const label = `${position.transactionType} ${position.instrument} ${position.strike} PE LTP`;
          const series = chartRef.current.addSeries(LineSeries, {
            color: putColors[index % putColors.length],
            lineWidth: 2,
            title: label,
            priceScaleId: 'left',
          });
          series.setData(ltpData);
          dynamicSeriesRefs.current.set(label, series);
        }
      });

      // Combined CE MTM
      if (callMTMData.length > 0) {
        const label = callPositions.length === 1
          ? `${callPositions[0].transactionType} ${callPositions[0].instrument} ${callPositions[0].strike} CE MTM`
          : `Combined CE MTM (${callPositions.length} positions)`;
        const series = chartRef.current.addSeries(LineSeries, {
          color: '#06b6d4',
          lineWidth: 3,
          title: label,
          priceScaleId: 'right',
        });
        series.setData(callMTMData);
        dynamicSeriesRefs.current.set(label, series);
      }

      // Combined PE MTM
      if (putMTMData.length > 0) {
        const label = putPositions.length === 1
          ? `${putPositions[0].transactionType} ${putPositions[0].instrument} ${putPositions[0].strike} PE MTM`
          : `Combined PE MTM (${putPositions.length} positions)`;
        const series = chartRef.current.addSeries(LineSeries, {
          color: '#f472b6',
          lineWidth: 3,
          title: label,
          priceScaleId: 'right',
        });
        series.setData(putMTMData);
        dynamicSeriesRefs.current.set(label, series);
      }

      // Total P&L
      if (callMTMData.length > 0 || putMTMData.length > 0) {
        const totalMTMData = calculateCombinedMTM(candlesMap, [...callPositions, ...putPositions]);
        if (totalMTMData.length > 0) {
          const label = `Total P&L (${callPositions.length + putPositions.length} positions)`;
          const series = chartRef.current.addSeries(LineSeries, {
            color: '#f59e0b',
            lineWidth: 4,
            title: label,
            priceScaleId: 'right',
          });
          series.setData(totalMTMData);
          dynamicSeriesRefs.current.set(label, series);
        }
      }

      // Store metadata
      const strike = callPositions[0]?.strike || putPositions[0]?.strike || 0;
      const exp = callPositions[0]?.expiry || putPositions[0]?.expiry || '';
      setStrikePrice(strike);
      setExpiry(exp);
      setPositionsMetadata(positions.map(pos => ({
        id: pos.id, strike: pos.strike, optionType: pos.optionType,
        transactionType: pos.transactionType, entryLTP: pos.entryLTP,
        lotSize: pos.lotSize, entryDateTime: pos.entryDateTime, instrument: pos.instrument,
      })));

      chartRef.current.timeScale().fitContent();
      setHasLoaded(true);

      // Signal that series are ready for real-time updates
      setSeriesReady(true);

      console.log('📊 Chart loaded! Ready for real-time updates...');


    } catch (error) {
      console.error('Failed to fetch chart data:', error);
    } finally {
      setIsLoading(false);
    }
  }, [positions]);

  // Keep positionsRef in sync with positions prop
  useEffect(() => {
    positionsRef.current = positions;
  }, [positions]);

  // Auto-load chart on mount when positions exist
  useEffect(() => {
    if (positions.length > 0 && !hasLoaded && !isLoading) {
      fetchChartData();
    }
  }, [positions, hasLoaded, isLoading, fetchChartData]);

  // Infinite scroll - detect when user scrolls to the left edge
  useEffect(() => {
    if (!chartRef.current) return;

    const chart = chartRef.current;
    const timeScale = chart.timeScale();
    let loading = false;

    const handleVisibleLogicalRangeChange = async (newVisibleLogicalRange: any) => {
      if (loading || !newVisibleLogicalRange || isLoadingMore) return;
      if (!callPrevTimestamp && !putPrevTimestamp) return;

      let barsInfo = null;
      if (dynamicSeriesRefs.current.size > 0) {
        const firstSeries = dynamicSeriesRefs.current.values().next().value;
        barsInfo = firstSeries?.barsInLogicalRange(newVisibleLogicalRange);
      }

      if (newVisibleLogicalRange.from < 10 && barsInfo && barsInfo.barsBefore < 50) {
        loading = true;
        setIsLoadingMore(true);

        try {
          const callPositions = positions.filter(p => p.optionType === 'CE');
          const putPositions = positions.filter(p => p.optionType === 'PE');
          const callKeys = [...new Set(callPositions.map(p => p.instrumentKey))];
          const putKeys = [...new Set(putPositions.map(p => p.instrumentKey))];

          const allFetchPromises = [
            ...callKeys.map(key =>
              callPrevTimestamp
                ? (async () => {
                    const url = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(key)}&interval=I1&from=${callPrevTimestamp}&limit=500`;
                    const res = await fetch(url);
                    const d = await res.json();
                    return { key, candles: d.data?.data?.candles || d.data?.candles || [], prevTimestamp: d.data?.data?.meta?.prevTimestamp || d.data?.meta?.prevTimestamp || null };
                  })()
                : Promise.resolve({ key, candles: [], prevTimestamp: null })
            ),
            ...putKeys.map(key =>
              putPrevTimestamp
                ? (async () => {
                    const url = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(key)}&interval=I1&from=${putPrevTimestamp}&limit=500`;
                    const res = await fetch(url);
                    const d = await res.json();
                    return { key, candles: d.data?.data?.candles || d.data?.candles || [], prevTimestamp: d.data?.data?.meta?.prevTimestamp || d.data?.meta?.prevTimestamp || null };
                  })()
                : Promise.resolve({ key, candles: [], prevTimestamp: null })
            ),
          ];

          const allResults = await Promise.all(allFetchPromises);

          const candlesMap = new Map<string, any[]>();
          allResults.forEach(({ key, candles }) => { candlesMap.set(key, candles); });

          const firstCallResult = allResults.find(r => callKeys.includes(r.key));
          const firstPutResult = allResults.find(r => putKeys.includes(r.key));
          if (firstCallResult?.prevTimestamp) setCallPrevTimestamp(firstCallResult.prevTimestamp);
          if (firstPutResult?.prevTimestamp) setPutPrevTimestamp(firstPutResult.prevTimestamp);

          const callColors = ['#10b981', '#22c55e', '#4ade80', '#86efac'];
          const putColors = ['#ef4444', '#f87171', '#fca5a5', '#fecaca'];

          // Prepend LTP for call positions
          callPositions.forEach((position, index) => {
            const positionCandles = candlesMap.get(position.instrumentKey);
            if (positionCandles && positionCandles.length > 0) {
              const label = `${position.transactionType} ${position.instrument} ${position.strike} CE LTP`;
              const existingSeries = dynamicSeriesRefs.current.get(label);
              if (existingSeries) {
                const newData = candlesToLineData(positionCandles);
                const existingData = existingSeries.data();
                const combined = [...newData, ...existingData];
                const uniqueMap = new Map<number, number>();
                combined.forEach((p: any) => { if (!uniqueMap.has(p.time)) uniqueMap.set(p.time, p.value); });
                const deduped: LineData[] = Array.from(uniqueMap.entries()).map(([time, value]) => ({ time: time as any, value })).sort((a, b) => (a.time as number) - (b.time as number));
                existingSeries.setData(deduped);
              }
            }
          });

          // Prepend LTP for put positions
          putPositions.forEach((position, index) => {
            const positionCandles = candlesMap.get(position.instrumentKey);
            if (positionCandles && positionCandles.length > 0) {
              const label = `${position.transactionType} ${position.instrument} ${position.strike} PE LTP`;
              const existingSeries = dynamicSeriesRefs.current.get(label);
              if (existingSeries) {
                const newData = candlesToLineData(positionCandles);
                const existingData = existingSeries.data();
                const combined = [...newData, ...existingData];
                const uniqueMap = new Map<number, number>();
                combined.forEach((p: any) => { if (!uniqueMap.has(p.time)) uniqueMap.set(p.time, p.value); });
                const deduped: LineData[] = Array.from(uniqueMap.entries()).map(([time, value]) => ({ time: time as any, value })).sort((a, b) => (a.time as number) - (b.time as number));
                existingSeries.setData(deduped);
              }
            }
          });

          // Prepend combined MTM
          const callMTMData = calculateCombinedMTM(candlesMap, callPositions);
          const putMTMData = calculateCombinedMTM(candlesMap, putPositions);

          const prependMTM = (label: string, data: LineData[]) => {
            const existingSeries = dynamicSeriesRefs.current.get(label);
            if (existingSeries && data.length > 0) {
              const existingData = existingSeries.data();
              const combined = [...data, ...existingData];
              const uniqueMap = new Map<number, number>();
              combined.forEach((p: any) => { if (!uniqueMap.has(p.time)) uniqueMap.set(p.time, p.value); });
              const deduped: LineData[] = Array.from(uniqueMap.entries()).map(([time, value]) => ({ time: time as any, value })).sort((a, b) => (a.time as number) - (b.time as number));
              existingSeries.setData(deduped);
            }
          };

          // Find matching labels for MTM series
          dynamicSeriesRefs.current.forEach((_, label) => {
            if (label.includes('CE MTM') && callMTMData.length > 0) prependMTM(label, callMTMData);
            if (label.includes('PE MTM') && putMTMData.length > 0) prependMTM(label, putMTMData);
            if (label.includes('Total P&L')) {
              const totalMTM = calculateCombinedMTM(candlesMap, [...callPositions, ...putPositions]);
              if (totalMTM.length > 0) prependMTM(label, totalMTM);
            }
          });

        } catch (error) {
          console.error('Failed to load more candles:', error);
        } finally {
          loading = false;
          setIsLoadingMore(false);
        }
      }
    };

    timeScale.subscribeVisibleLogicalRangeChange(handleVisibleLogicalRangeChange);
    return () => { timeScale.unsubscribeVisibleLogicalRangeChange(handleVisibleLogicalRangeChange); };
  }, [callPrevTimestamp, putPrevTimestamp, positions, isLoadingMore]);

  // Custom tooltip
  useEffect(() => {
    if (!chartRef.current || !containerRef.current || positionsMetadata.length === 0) return;

    const chart = chartRef.current;

    if (!tooltipRef.current) {
      const tooltip = document.createElement('div');
      tooltip.style.position = 'absolute';
      tooltip.style.display = 'none';
      tooltip.style.padding = '12px';
      tooltip.style.background = 'rgba(0, 0, 0, 0.9)';
      tooltip.style.border = '1px solid rgba(255, 255, 255, 0.2)';
      tooltip.style.borderRadius = '8px';
      tooltip.style.color = '#ffffff';
      tooltip.style.fontSize = '12px';
      tooltip.style.pointerEvents = 'none';
      tooltip.style.zIndex = '1000';
      tooltip.style.maxWidth = '350px';
      tooltip.style.boxShadow = '0 4px 12px rgba(0, 0, 0, 0.5)';
      containerRef.current.appendChild(tooltip);
      tooltipRef.current = tooltip;
    }

    const handleCrosshairMove = (param: any) => {
      if (!tooltipRef.current || !param.time || !param.point) {
        if (tooltipRef.current) tooltipRef.current.style.display = 'none';
        return;
      }

      const timestamp = param.time as number;
      const timestampMs = timestamp * 1000;

      const activePositions = positionsMetadata.filter((pos: any) => timestampMs >= pos.entryDateTime);
      if (activePositions.length === 0) { tooltipRef.current.style.display = 'none'; return; }

      let tooltipHTML = `<div style="font-weight: 600; margin-bottom: 8px; border-bottom: 1px solid rgba(255,255,255,0.2); padding-bottom: 6px;">
        ${new Date(timestampMs).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
      </div>`;

      let totalPnL = 0;
      let foundAnyData = false;

      activePositions.forEach((pos: any) => {
        const ltpLabel = `${pos.transactionType} ${pos.instrument} ${pos.strike} ${pos.optionType} LTP`;
        const ltpSeries = dynamicSeriesRefs.current.get(ltpLabel);

        if (ltpSeries) {
          const ltpData = param.seriesData.get(ltpSeries);
          if (ltpData && ltpData.value !== undefined) {
            const currentPrice = ltpData.value;
            let pnl = pos.transactionType === 'BUY'
              ? (currentPrice - pos.entryLTP) * pos.lotSize
              : (pos.entryLTP - currentPrice) * pos.lotSize;

            totalPnL += pnl;
            foundAnyData = true;

            const pnlColor = pnl >= 0 ? '#10b981' : '#ef4444';
            const pnlSign = pnl >= 0 ? '+' : '';

            tooltipHTML += `<div style="margin: 8px 0; padding: 8px; background: rgba(255,255,255,0.05); border-radius: 6px;">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 4px;">
                <span style="color: #ffffff; font-size: 12px; font-weight: 600;">${pos.transactionType} ${pos.strike} ${pos.optionType}</span>
                <span style="color: ${pnlColor}; font-weight: 700; font-size: 13px;">${pnlSign}₹${pnl.toFixed(2)}</span>
              </div>
              <div style="display: flex; justify-content: space-between; font-size: 10px; color: #9ca3af;">
                <span>Entry: ₹${pos.entryLTP.toFixed(2)}</span>
                <span>Current: ₹${currentPrice.toFixed(2)}</span>
              </div>
            </div>`;
          }
        }
      });

      if (!foundAnyData) { tooltipRef.current.style.display = 'none'; return; }

      const totalColor = totalPnL >= 0 ? '#10b981' : '#ef4444';
      const totalSign = totalPnL >= 0 ? '+' : '';
      tooltipHTML += `<div style="margin-top: 10px; padding-top: 8px; border-top: 1px solid rgba(255,255,255,0.2); display: flex; justify-content: space-between; align-items: center;">
        <span style="font-weight: 700; font-size: 13px;">Total P&L:</span>
        <span style="color: ${totalColor}; font-weight: 700; font-size: 14px;">${totalSign}₹${totalPnL.toFixed(2)}</span>
      </div>`;

      tooltipRef.current.innerHTML = tooltipHTML;
      tooltipRef.current.style.display = 'block';

      const x = param.point.x;
      const y = param.point.y;
      const containerWidth = containerRef.current?.clientWidth || 0;
      const left = x + 15 + 350 > containerWidth ? x - 350 - 15 : x + 15;

      tooltipRef.current.style.left = `${left}px`;
      tooltipRef.current.style.top = `${y + 15}px`;
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);
    return () => { chart.unsubscribeCrosshairMove(handleCrosshairMove); };
  }, [positionsMetadata]);

  // ============================================================
  // LIVE WEBSOCKET UPDATES - TICK BY TICK
  // Zustand subscribe fires on every single WS message
  // Updates chart instantly as each tick arrives
  // Every 1 minute, appends a new data point (new candle)
  // ============================================================
  const lastMinuteRef = useRef<number>(0);
  const prevLTPsRef = useRef<Map<string, number>>(new Map());

  // Helper: get the timestamp of the last data point for in-place updates
  // Returns the last point's timestamp to enable smooth animation
  const getLastSeriesTimestamp = (series: any, fallbackTs: number): number => {
    try {
      const data = series.data();
      if (data.length === 0) return fallbackTs;
      const lastTime = data[data.length - 1].time as number;
      return lastTime;
    } catch {
      return fallbackTs;
    }
  };

  useEffect(() => {
    if (!seriesReady || positionsRef.current.length === 0 || dynamicSeriesRefs.current.size === 0) {
      console.log('⏸️ Real-time subscription skipped:', { seriesReady, positionsCount: positionsRef.current.length, seriesCount: dynamicSeriesRefs.current.size });
      return;
    }

    console.log('🚀 Setting up real-time WebSocket subscription for', positionsRef.current.length, 'positions');

    // Initialize with current market data immediately
    const { marketData } = useMarketDataStore.getState();
    const currentMinuteTimestamp = Math.floor(Date.now() / 1000 / 60) * 60;
    lastMinuteRef.current = currentMinuteTimestamp;

    // Append initial current minute candle if live data exists
    const currentPositions = positionsRef.current;
    const callPositions = currentPositions.filter(p => p.optionType === 'CE');
    const putPositions = currentPositions.filter(p => p.optionType === 'PE');

    console.log('🔍 Checking for initial live data in marketData (size:', marketData.size, ')');

    // Append LTP for each position
    currentPositions.forEach(position => {
      const liveData = marketData.get(position.instrumentKey);
      if (liveData && liveData.ltp > 0) {
        const label = `${position.transactionType} ${position.instrument} ${position.strike} ${position.optionType} LTP`;
        const series = dynamicSeriesRefs.current.get(label);
        if (series) {
          const lastTime = getLastSeriesTimestamp(series, 0);
          if (currentMinuteTimestamp > lastTime) {
            series.update({ time: currentMinuteTimestamp as any, value: liveData.ltp });
            prevLTPsRef.current.set(position.instrumentKey, liveData.ltp);
            console.log(`✅ Initial append for ${label}: ₹${liveData.ltp.toFixed(2)}`);
          }
        }
      }
    });

    // Append MTM for CE positions
    if (callPositions.length > 0) {
      let cePnl = 0;
      let hasData = false;
      callPositions.forEach(pos => {
        const liveData = marketData.get(pos.instrumentKey);
        if (liveData && liveData.ltp > 0) {
          const pnl = pos.transactionType === 'BUY'
            ? (liveData.ltp - pos.entryLTP) * pos.lotSize
            : (pos.entryLTP - liveData.ltp) * pos.lotSize;
          cePnl += pnl;
          hasData = true;
        }
      });
      if (hasData) {
        const mtmLabel = callPositions.length === 1
          ? `${callPositions[0].transactionType} ${callPositions[0].instrument} ${callPositions[0].strike} CE MTM`
          : `Combined CE MTM (${callPositions.length} positions)`;
        const mtmSeries = dynamicSeriesRefs.current.get(mtmLabel);
        if (mtmSeries) {
          const lastTime = getLastSeriesTimestamp(mtmSeries, 0);
          if (currentMinuteTimestamp > lastTime) {
            mtmSeries.update({ time: currentMinuteTimestamp as any, value: cePnl });
            console.log(`✅ Initial CE MTM append: ${cePnl >= 0 ? '+' : ''}₹${cePnl.toFixed(2)}`);
          }
        }
      }
    }

    // Append MTM for PE positions
    if (putPositions.length > 0) {
      let pePnl = 0;
      let hasData = false;
      putPositions.forEach(pos => {
        const liveData = marketData.get(pos.instrumentKey);
        if (liveData && liveData.ltp > 0) {
          const pnl = pos.transactionType === 'BUY'
            ? (liveData.ltp - pos.entryLTP) * pos.lotSize
            : (pos.entryLTP - liveData.ltp) * pos.lotSize;
          pePnl += pnl;
          hasData = true;
        }
      });
      if (hasData) {
        const mtmLabel = putPositions.length === 1
          ? `${putPositions[0].transactionType} ${putPositions[0].instrument} ${putPositions[0].strike} PE MTM`
          : `Combined PE MTM (${putPositions.length} positions)`;
        const mtmSeries = dynamicSeriesRefs.current.get(mtmLabel);
        if (mtmSeries) {
          const lastTime = getLastSeriesTimestamp(mtmSeries, 0);
          if (currentMinuteTimestamp > lastTime) {
            mtmSeries.update({ time: currentMinuteTimestamp as any, value: pePnl });
            console.log(`✅ Initial PE MTM append: ${pePnl >= 0 ? '+' : ''}₹${pePnl.toFixed(2)}`);
          }
        }
      }
    }

    // Append Total P&L
    let totalPnl = 0;
    let hasTotalData = false;
    currentPositions.forEach(pos => {
      const liveData = marketData.get(pos.instrumentKey);
      if (liveData && liveData.ltp > 0) {
        const pnl = pos.transactionType === 'BUY'
          ? (liveData.ltp - pos.entryLTP) * pos.lotSize
          : (pos.entryLTP - liveData.ltp) * pos.lotSize;
        totalPnl += pnl;
        hasTotalData = true;
      }
    });
    if (hasTotalData) {
      const totalLabel = `Total P&L (${currentPositions.length} positions)`;
      const totalSeries = dynamicSeriesRefs.current.get(totalLabel);
      if (totalSeries) {
        const lastTime = getLastSeriesTimestamp(totalSeries, 0);
        if (currentMinuteTimestamp > lastTime) {
          totalSeries.update({ time: currentMinuteTimestamp as any, value: totalPnl });
          console.log(`✅ Initial Total P&L append: ${totalPnl >= 0 ? '+' : ''}₹${totalPnl.toFixed(2)}`);
        }
      }
    }

    // Subscribe to Zustand store — fires on EVERY state change (every WS tick)
    const unsubscribe = useMarketDataStore.subscribe((state) => {
      const { marketData } = state;

      console.log('🔔 MTMChartInline: Subscription fired - marketData size:', marketData.size);

      // Debug: Show what keys we have in marketData
      if (marketData.size > 0) {
        const keys = Array.from(marketData.keys());
        console.log('📊 Available instrument keys in marketData:', keys);
      }

      // Get fresh positions data from the ref (always up-to-date)
      const currentPositions = positionsRef.current;
      const instrumentKeys = new Set(currentPositions.map(p => p.instrumentKey));
      const callPositions = currentPositions.filter(p => p.optionType === 'CE');
      const putPositions = currentPositions.filter(p => p.optionType === 'PE');

      console.log('📍 Chart tracking instruments:', Array.from(instrumentKeys));

      // Debug: Check if our instrument keys are in marketData
      instrumentKeys.forEach(key => {
        const data = marketData.get(key);
        if (data) {
          console.log(`✅ Found data for ${key}: LTP=${data.ltp}`);
        } else {
          console.log(`❌ NO data for ${key}`);
        }
      });

      // Collect live LTPs for our instrument keys only
      const liveLTPs = new Map<string, number>();
      let hasAnyChange = false;

      instrumentKeys.forEach(key => {
        const data = marketData.get(key);
        if (data && data.ltp > 0) {
          liveLTPs.set(key, data.ltp);
          const prevLTP = prevLTPsRef.current.get(key);
          if (prevLTP !== data.ltp) {
            console.log(`📍 LTP changed for ${key}: ${prevLTP} → ${data.ltp}`);
            hasAnyChange = true;
          }
        }
      });

      // Debug: Check why updates might be blocked
      if (liveLTPs.size === 0) {
        console.warn('⚠️ No LTP data found for tracked instruments:', Array.from(instrumentKeys));
        return;
      }

      if (!hasAnyChange) {
        // LTP hasn't changed, skip update
        console.log('⏭️ Skipping update - no LTP changes');
        return;
      }

      console.log('✅ Processing update - LTP changes detected');

      // Store current LTPs for next tick comparison
      liveLTPs.forEach((ltp, key) => prevLTPsRef.current.set(key, ltp));

      const now = Math.floor(Date.now() / 1000);
      const minuteTimestamp = Math.floor(now / 60) * 60;

      // Initialize lastMinuteRef on first tick if not set
      if (lastMinuteRef.current === 0) {
        lastMinuteRef.current = minuteTimestamp;
      }

      // Track minute boundary for new candle appends
      const isNewMinute = minuteTimestamp > lastMinuteRef.current;
      if (isNewMinute) {
        console.log(`📊 New minute detected: ${new Date(minuteTimestamp * 1000).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })} - Appending new candle`);
        lastMinuteRef.current = minuteTimestamp;
      }

      // --- Update LTP series tick by tick ---
      let updateCount = 0;
      currentPositions.forEach(position => {
        const ltp = liveLTPs.get(position.instrumentKey);
        if (ltp === undefined) return;

        const label = `${position.transactionType} ${position.instrument} ${position.strike} ${position.optionType} LTP`;
        const series = dynamicSeriesRefs.current.get(label);
        if (!series) return;

        // Get last candle timestamp from the series
        const lastSeriesTime = getLastSeriesTimestamp(series, 0);

        // Check if current minute is ahead of last candle (gap from API data lag)
        const hasGap = minuteTimestamp > lastSeriesTime;

        // If new minute OR gap exists: append new candle at current minute
        // Otherwise: update the last candle for smooth animation
        const shouldAppend = isNewMinute || hasGap;
        const ts = shouldAppend ? minuteTimestamp : lastSeriesTime;

        series.update({ time: ts as any, value: ltp });

        if (updateCount === 0) {
          console.log(`🔄 ${shouldAppend ? (hasGap ? 'APPEND [GAP]' : 'APPEND [NEW MIN]') : 'UPDATE'} LTP at ${new Date(ts * 1000).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit' })}: ₹${ltp.toFixed(2)}`);
        }
        updateCount++;
      });

      // --- Update MTM series tick by tick ---
      const updateMTMSeries = (posGroup: Position[], groupType: 'CE' | 'PE') => {
        let combinedPnl = 0;
        let hasValidData = false;

        posGroup.forEach(position => {
          const ltp = liveLTPs.get(position.instrumentKey);
          if (ltp === undefined || Date.now() < position.entryDateTime) return;

          const pnl = position.transactionType === 'BUY'
            ? (ltp - position.entryLTP) * position.lotSize
            : (position.entryLTP - ltp) * position.lotSize;
          combinedPnl += pnl;
          hasValidData = true;
        });

        if (!hasValidData) return;

        const mtmLabel = posGroup.length === 1
          ? `${posGroup[0].transactionType} ${posGroup[0].instrument} ${posGroup[0].strike} ${groupType} MTM`
          : `Combined ${groupType} MTM (${posGroup.length} positions)`;
        const mtmSeries = dynamicSeriesRefs.current.get(mtmLabel);
        if (mtmSeries) {
          // Check for gap (API data behind current time)
          const lastMTMTime = getLastSeriesTimestamp(mtmSeries, 0);
          const hasGap = minuteTimestamp > lastMTMTime;
          const shouldAppend = isNewMinute || hasGap;
          const ts = shouldAppend ? minuteTimestamp : lastMTMTime;

          mtmSeries.update({ time: ts as any, value: combinedPnl });
          console.log(`💰 ${shouldAppend ? (hasGap ? 'APPEND [GAP]' : 'APPEND [NEW MIN]') : 'UPDATE'} ${groupType} MTM at ${new Date(ts * 1000).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit' })}: ${combinedPnl >= 0 ? '+' : ''}₹${combinedPnl.toFixed(2)}`);
        }
      };

      if (callPositions.length > 0) updateMTMSeries(callPositions, 'CE');
      if (putPositions.length > 0) updateMTMSeries(putPositions, 'PE');

      // --- Update Total P&L tick by tick ---
      let totalPnl = 0;
      let hasTotalData = false;
      currentPositions.forEach(position => {
        const ltp = liveLTPs.get(position.instrumentKey);
        if (ltp === undefined || Date.now() < position.entryDateTime) return;

        const pnl = position.transactionType === 'BUY'
          ? (ltp - position.entryLTP) * position.lotSize
          : (position.entryLTP - ltp) * position.lotSize;
        totalPnl += pnl;
        hasTotalData = true;
      });

      if (hasTotalData) {
        const totalLabel = `Total P&L (${currentPositions.length} positions)`;
        const totalSeries = dynamicSeriesRefs.current.get(totalLabel);
        if (totalSeries) {
          // Check for gap (API data behind current time)
          const lastTotalTime = getLastSeriesTimestamp(totalSeries, 0);
          const hasGap = minuteTimestamp > lastTotalTime;
          const shouldAppend = isNewMinute || hasGap;
          const ts = shouldAppend ? minuteTimestamp : lastTotalTime;

          totalSeries.update({ time: ts as any, value: totalPnl });
          console.log(`📈 ${shouldAppend ? (hasGap ? 'APPEND [GAP]' : 'APPEND [NEW MIN]') : 'UPDATE'} Total P&L at ${new Date(ts * 1000).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit' })}: ${totalPnl >= 0 ? '+' : ''}₹${totalPnl.toFixed(2)}`);
        }
      }
    });

    return () => {
      console.log('🛑 Cleaning up WebSocket subscription');
      unsubscribe();
    };
  }, [seriesReady]); // Only re-run when seriesReady changes (after chart series are created)

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative', background: '#0a0a0a' }}>
      {/* Chart info overlay */}
      {strikePrice !== null && (
        <div style={{
          position: 'absolute', top: '12px', left: '12px', zIndex: 10,
          display: 'flex', flexDirection: 'column', gap: '4px',
        }}>
          <h3 style={{ margin: 0, fontSize: '16px', fontWeight: '600', color: '#ffffff' }}>
            Strike Price: {strikePrice.toFixed(2)}
          </h3>
          {expiry && <p style={{ margin: 0, fontSize: '12px', color: '#9ca3af' }}>Expiry: {expiry}</p>}
        </div>
      )}

      {/* Chart control buttons */}
      <div style={{
        position: 'absolute', top: '12px', right: '12px', zIndex: 10,
        display: 'flex', gap: '8px', alignItems: 'center',
      }}>
        {/* Go to Realtime button */}
        <button
          onClick={() => {
            if (chartRef.current) {
              chartRef.current.timeScale().scrollToRealTime();
            }
          }}
          style={{
            padding: '6px 14px',
            background: 'rgba(16, 185, 129, 0.15)',
            border: '1px solid rgba(16, 185, 129, 0.3)',
            borderRadius: '6px',
            color: '#10b981',
            fontSize: '12px', fontWeight: '600',
            cursor: 'pointer',
            transition: 'all 0.2s',
          }}
          onMouseEnter={(e) => { e.currentTarget.style.background = 'rgba(16, 185, 129, 0.25)'; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(16, 185, 129, 0.15)'; }}
        >
          Go to Realtime →
        </button>

        {/* Reload button */}
        <button
          onClick={fetchChartData}
          disabled={isLoading}
          style={{
            padding: '6px 14px',
            background: 'rgba(59, 130, 246, 0.15)',
            border: '1px solid rgba(59, 130, 246, 0.3)',
            borderRadius: '6px',
            color: '#3b82f6',
            fontSize: '12px', fontWeight: '600',
            cursor: isLoading ? 'wait' : 'pointer',
            transition: 'all 0.2s',
          }}
          onMouseEnter={(e) => { if (!isLoading) e.currentTarget.style.background = 'rgba(59, 130, 246, 0.25)'; }}
          onMouseLeave={(e) => { e.currentTarget.style.background = 'rgba(59, 130, 246, 0.15)'; }}
        >
          {isLoading ? 'Loading...' : 'Reload Chart'}
        </button>
      </div>

      {/* Loading overlay */}
      {isLoading && !hasLoaded && (
        <div style={{
          position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(0, 0, 0, 0.5)', zIndex: 20, color: '#9ca3af', fontSize: '14px',
        }}>
          Loading chart data...
        </div>
      )}

      {/* Chart container */}
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
    </div>
  );
}
