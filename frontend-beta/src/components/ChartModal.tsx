import { useEffect, useRef, useState, forwardRef, useImperativeHandle } from 'react';
import { createPortal } from 'react-dom';
import { createChart, LineData, LineSeries, BaselineSeries, createSeriesMarkers } from 'lightweight-charts';
import { useMarketDataStore } from '../stores/useMarketDataStore';

export interface DynamicSeriesData {
  data: LineData[];
  label: string;
  color: string;
  priceScaleId: 'left' | 'right';
  lineWidth?: number;
  entryDateTime?: number; // Entry timestamp for this position (milliseconds)
  strike?: number; // Strike price for this position
  optionType?: 'CE' | 'PE'; // Option type
  transactionType?: 'BUY' | 'SELL'; // Transaction type
  isMTMSeries?: boolean; // Flag to identify MTM series vs LTP series
}

export interface PositionMetadata {
  id: string;
  instrumentKey: string;
  strike: number;
  optionType: 'CE' | 'PE';
  transactionType: 'BUY' | 'SELL';
  entryLTP: number;
  lotSize: number;   // lot count (e.g. 2)
  totalQty: number;  // lots × contractSize (e.g. 2 × 65 = 130)
  entryDateTime: number;
  instrument: string;
  chartMode?: 'live' | 'history'; // Chart mode for tooltip filtering
  exitEvent?: { timestamp: number; kind: 'target' | 'sl' | 'exit' }; // Only on first position if strategy exited
}

export interface ChartModalRef {
  show: () => void;
  hide: () => void;
  updateData: (callData: LineData[], putData: LineData[], strikePrice?: number, expiry?: string, straddleOIData?: any[], callVolumeData?: LineData[], putVolumeData?: LineData[], seriesLabels?: { call?: string; put?: string; callVolume?: string }, callMTMData?: LineData[], putMTMData?: LineData[]) => void;
  prependData: (callData: LineData[], putData: LineData[], callMTMData?: LineData[], putMTMData?: LineData[]) => void; // For prepending historical data
  updateDynamicSeries: (seriesData: DynamicSeriesData[], strike?: number, expiry?: string, positions?: PositionMetadata[]) => void; // For MTM with multiple positions
  prependDynamicSeries: (seriesData: DynamicSeriesData[]) => void;
  toggleDynamicSeries: (label: string, visible: boolean) => void;
  addExitMarker: (exitEvent: { timestamp: number; kind: 'target' | 'sl' | 'exit' }) => void;
  clearExitMarker: () => void;
  addEntryMarkers: (newPositions: PositionMetadata[]) => void;
}

interface ChartModalProps {
  onClose?: () => void;
  onLoadMore?: () => Promise<void>; // Callback to load more historical data
  embedded?: boolean; // Render inline instead of as a modal
  onDynamicSeriesUpdate?: (labels: string[]) => void; // Reports visible MTM series labels to parent
}

const ChartModal = forwardRef<ChartModalRef, ChartModalProps>(({ onClose, onLoadMore, embedded = false, onDynamicSeriesUpdate }, ref) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<any>(null);
  const callSeriesRef = useRef<any>(null);
  const putSeriesRef = useRef<any>(null);
  const callMTMSeriesRef = useRef<any>(null);
  const putMTMSeriesRef = useRef<any>(null);
  const dynamicSeriesRefs = useRef<Map<string, any>>(new Map()); // For multiple position series
  const dynamicMarkersRefs = useRef<Map<string, any>>(new Map()); // Series markers plugins per MTM series
  const dynamicEntryMarkersRefs = useRef<Map<string, any[]>>(new Map()); // Entry markers per series (for rebuilding on exit)
  const dynamicExitMarkersRefs = useRef<Map<string, any>>(new Map()); // Single exit marker per series (for rebuilding on new entry)
  const dynamicLastTsRefs = useRef<Map<string, number>>(new Map()); // Last known timestamp per series (for exit marker clamping)
  const hiddenLTPSeriesRefs = useRef<Map<string, any>>(new Map()); // Hidden per-instrumentKey LTP series for tooltip
  const spotSeriesRefs = useRef<Map<string, any>>(new Map()); // Visible spot index series — key: spotKey, value: series
  const straddleLTPSeriesRef = useRef<any>(null);
  const oiSeriesRef = useRef<any>(null);
  const callVolumeSeriesRef = useRef<any>(null);
  const putVolumeSeriesRef = useRef<any>(null);
  const chartWorkerRef = useRef<Worker | null>(null);
  const [isVisible, setIsVisible] = useState(false);
  const [strikePrice, setStrikePrice] = useState<number | null>(null);
  const [expiry, setExpiry] = useState<string>('');
  const [daySeparators, setDaySeparators] = useState<number[]>([]);
  const [isSpreadChart, setIsSpreadChart] = useState(false); // Track if showing spread chart
  const [isMTMChart, setIsMTMChart] = useState(false); // True when showing MTM dynamic series (hides straddle controls)
  const [visibleSeries, setVisibleSeries] = useState({
    call: true,
    put: true,
    callMTM: true,
    putMTM: true,
    straddleLTP: true,
    straddleOI: true,
    callVolume: true,
    putVolume: true,
  });
  const [positionsMetadata, setPositionsMetadata] = useState<PositionMetadata[]>([]);
  const tooltipRef = useRef<HTMLDivElement | null>(null);

  // Expose methods to parent via ref
  useImperativeHandle(ref, () => ({
    show: () => {
      setIsVisible(true);
      if (!embedded) {
        document.body.style.overflow = 'hidden';
      }
    },
    hide: () => {
      setIsVisible(false);
      if (!embedded) {
        document.body.style.overflow = '';
      }
    },
    updateData: (callData: LineData[], putData: LineData[], strike?: number, exp?: string, straddleOIData?: any[], callVolumeData?: LineData[], putVolumeData?: LineData[], seriesLabels?: { call?: string; put?: string; callVolume?: string }, callMTMData?: LineData[], putMTMData?: LineData[]) => {
      // Determine if this is a spread chart or straddle chart
      const isSpread = seriesLabels !== undefined;
      setIsSpreadChart(isSpread);
      setIsMTMChart(false);

      // Update series labels and colors if provided (for spread charts)
      if (seriesLabels) {
        console.log('📊 Spread chart mode - applying custom labels:', seriesLabels);
        if (callSeriesRef.current && seriesLabels.call) {
          callSeriesRef.current.applyOptions({ title: seriesLabels.call });
        }
        if (putSeriesRef.current && seriesLabels.put) {
          putSeriesRef.current.applyOptions({ title: seriesLabels.put });
        }
        if (callVolumeSeriesRef.current && seriesLabels.callVolume) {
          // If the label contains "Spread", use orange color, otherwise use default green
          const isSpreadData = seriesLabels.callVolume.includes('Spread');
          callVolumeSeriesRef.current.applyOptions({
            title: seriesLabels.callVolume,
            color: isSpreadData ? '#f97316' : '#22c55e', // Orange for spread, green for volume
            lineWidth: isSpreadData ? 3 : 2 // Thicker line for spread
          });
        }
      } else {
        // Reset to default labels for straddle chart
        console.log('📊 Straddle chart mode - resetting to default labels');
        if (callSeriesRef.current) {
          callSeriesRef.current.applyOptions({ title: 'Call LTP' });
        }
        if (putSeriesRef.current) {
          putSeriesRef.current.applyOptions({ title: 'Put LTP' });
        }
        if (callVolumeSeriesRef.current) {
          callVolumeSeriesRef.current.applyOptions({
            title: 'Call Volume',
            color: '#22c55e', // Green for volume
            lineWidth: 2
          });
        }
      }

      if (callSeriesRef.current && callData.length > 0) {
        callSeriesRef.current.setData(callData);
        callSeriesRef.current.applyOptions({ visible: visibleSeries.call });
      }
      if (putSeriesRef.current && putData.length > 0) {
        putSeriesRef.current.setData(putData);
        putSeriesRef.current.applyOptions({ visible: visibleSeries.put });
      }

      // Update MTM series
      if (callMTMSeriesRef.current && callMTMData && callMTMData.length > 0) {
        callMTMSeriesRef.current.setData(callMTMData);
        callMTMSeriesRef.current.applyOptions({ visible: visibleSeries.callMTM });
      }
      if (putMTMSeriesRef.current && putMTMData && putMTMData.length > 0) {
        putMTMSeriesRef.current.setData(putMTMData);
        putMTMSeriesRef.current.applyOptions({ visible: visibleSeries.putMTM });
      }

      // Update call volume data (or spread data for spread charts)
      if (callVolumeSeriesRef.current && callVolumeData && callVolumeData.length > 0) {
        callVolumeSeriesRef.current.setData(callVolumeData);
        callVolumeSeriesRef.current.applyOptions({ visible: visibleSeries.callVolume });
      }

      // Update put volume data - only for straddle charts, hide for spread charts
      if (seriesLabels) {
        // Spread chart mode - hide and clear put volume
        if (putVolumeSeriesRef.current) {
          putVolumeSeriesRef.current.setData([]); // Clear the data
          putVolumeSeriesRef.current.applyOptions({ visible: false });
        }
      } else {
        // Straddle chart mode - show put volume if data exists
        if (putVolumeSeriesRef.current && putVolumeData && putVolumeData.length > 0) {
          putVolumeSeriesRef.current.setData(putVolumeData);
          putVolumeSeriesRef.current.applyOptions({ visible: visibleSeries.putVolume });
        }
      }

      // Process straddle data (OI and LTP) using worker if provided
      if (straddleOIData && straddleOIData.length > 0 && chartWorkerRef.current) {
        // Show straddle series when straddle data is provided
        chartWorkerRef.current.onmessage = (e: MessageEvent) => {
          const processedData = e.data;

          // Convert to line data format for Straddle OI
          const oiLineData: LineData[] = processedData.map((item: any) => ({
            time: item.timestamp as any,
            value: item.straddleOI,
          }));

          // Convert to line data format for Straddle LTP
          const straddleLTPLineData: LineData[] = processedData.map((item: any) => ({
            time: item.timestamp as any,
            value: item.straddleLTP,
          }));

          if (oiSeriesRef.current && oiLineData.length > 0) {
            oiSeriesRef.current.setData(oiLineData);
            oiSeriesRef.current.applyOptions({ visible: visibleSeries.straddleOI });
          }

          if (straddleLTPSeriesRef.current && straddleLTPLineData.length > 0) {
            straddleLTPSeriesRef.current.setData(straddleLTPLineData);
            straddleLTPSeriesRef.current.applyOptions({ visible: visibleSeries.straddleLTP });
          }
        };

        chartWorkerRef.current.postMessage(straddleOIData);
      } else {
        // Hide AND clear straddle series when no straddle data is provided (e.g., for spread charts)
        console.log('📊 No straddle data provided - hiding and clearing straddle series for spread chart');
        if (oiSeriesRef.current) {
          oiSeriesRef.current.setData([]); // Clear the data
          oiSeriesRef.current.applyOptions({ visible: false });
        }
        if (straddleLTPSeriesRef.current) {
          straddleLTPSeriesRef.current.setData([]); // Clear the data
          straddleLTPSeriesRef.current.applyOptions({ visible: false });
        }
      }

      // Detect day boundaries for separator lines
      if (callData.length > 0) {
        const dayBoundaries: number[] = [];
        let lastDate = '';

        callData.forEach((data) => {
          const timestamp = typeof data.time === 'number' ? data.time : data.time as any;
          const date = new Date(timestamp * 1000);
          const dateStr = date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });

          if (lastDate && dateStr !== lastDate) {
            dayBoundaries.push(timestamp);
          }
          lastDate = dateStr;
        });

        setDaySeparators(dayBoundaries);
      }

      if (chartRef.current) {
        chartRef.current.timeScale().fitContent();
      }
      // Update strike price and expiry for display
      if (strike !== undefined) {
        setStrikePrice(strike);
      }
      if (exp) {
        setExpiry(exp);
      }
    },
    prependData: (callData: LineData[], putData: LineData[], callMTMData?: LineData[], putMTMData?: LineData[]) => {
      // Helper to deduplicate and sort data
      const deduplicateAndSort = (newData: LineData[], existingData: LineData[]): LineData[] => {
        const combinedData = [...newData, ...existingData];
        const uniqueDataMap = new Map<number, number>();
        combinedData.forEach(point => {
          const time = point.time as number;
          if (!uniqueDataMap.has(time)) {
            uniqueDataMap.set(time, point.value);
          }
        });
        return Array.from(uniqueDataMap.entries())
          .map(([time, value]) => ({ time: time as any, value }))
          .sort((a, b) => (a.time as number) - (b.time as number));
      };

      // Prepend historical data to existing series (for infinite scroll)
      if (callSeriesRef.current && callData.length > 0) {
        const existingData = callSeriesRef.current.data();
        const deduplicatedData = deduplicateAndSort(callData, existingData);
        callSeriesRef.current.setData(deduplicatedData);
      }
      if (putSeriesRef.current && putData.length > 0) {
        const existingData = putSeriesRef.current.data();
        const deduplicatedData = deduplicateAndSort(putData, existingData);
        putSeriesRef.current.setData(deduplicatedData);
      }
      if (callMTMSeriesRef.current && callMTMData && callMTMData.length > 0) {
        const existingData = callMTMSeriesRef.current.data();
        const deduplicatedData = deduplicateAndSort(callMTMData, existingData);
        callMTMSeriesRef.current.setData(deduplicatedData);
      }
      if (putMTMSeriesRef.current && putMTMData && putMTMData.length > 0) {
        const existingData = putMTMSeriesRef.current.data();
        const deduplicatedData = deduplicateAndSort(putMTMData, existingData);
        putMTMSeriesRef.current.setData(deduplicatedData);
      }
      console.log('✅ Prepended', callData.length, 'historical candles with deduplication');
    },
    updateDynamicSeries: (seriesData: DynamicSeriesData[], strike?: number, exp?: string, positions?: PositionMetadata[]) => {
      if (!chartRef.current) return;

      // Store positions metadata for tooltip
      if (positions) {
        setPositionsMetadata(positions);
      }

      // Clear existing dynamic series
      dynamicSeriesRefs.current.forEach((series) => {
        chartRef.current.removeSeries(series);
      });
      dynamicSeriesRefs.current.clear();
      dynamicMarkersRefs.current.clear();
      dynamicEntryMarkersRefs.current.clear();
      dynamicExitMarkersRefs.current.clear();
      dynamicLastTsRefs.current.clear();

      // Clear existing hidden LTP series
      hiddenLTPSeriesRefs.current.forEach((series) => {
        chartRef.current.removeSeries(series);
      });
      hiddenLTPSeriesRefs.current.clear();

      // Clear existing spot series
      spotSeriesRefs.current.forEach((series) => {
        chartRef.current.removeSeries(series);
      });
      spotSeriesRefs.current.clear();

      // Create new dynamic series — split hidden LTP / spot / visible MTM series
      seriesData.forEach((seriesInfo) => {
        // Hidden LTP series: label starts with "__ltp__<instrumentKey>"
        if (seriesInfo.label.startsWith('__ltp__')) {
          const instrumentKey = seriesInfo.label.slice(7); // strip "__ltp__"
          const hiddenSeries = chartRef.current.addSeries(LineSeries, {
            color: 'transparent',
            lineWidth: 1,
            title: '',
            priceScaleId: 'left',
            visible: false,
            lastValueVisible: false,
            priceLineVisible: false,
          });
          hiddenSeries.setData(seriesInfo.data);
          hiddenLTPSeriesRefs.current.set(instrumentKey, hiddenSeries);
          return;
        }

        // Spot index series: label is "__spot__<spotKey>__<instrumentName>"
        if (seriesInfo.label.startsWith('__spot__')) {
          // extract spotKey = part between first and last "__"
          const withoutPrefix = seriesInfo.label.slice(8); // strip "__spot__"
          const lastDunder = withoutPrefix.lastIndexOf('__');
          const spotKey = lastDunder >= 0 ? withoutPrefix.slice(0, lastDunder) : withoutPrefix;
          const instrumentName = lastDunder >= 0 ? withoutPrefix.slice(lastDunder + 2) : withoutPrefix;
          // Each spot gets its own overlay scale so they auto-scale independently
          const spotScaleId = seriesInfo.priceScaleId || 'left';
          const spotSeries = chartRef.current.addSeries(LineSeries, {
            color: seriesInfo.color,
            lineWidth: seriesInfo.lineWidth || 2,
            title: `${instrumentName} Spot`,
            priceScaleId: spotScaleId,
            priceFormat: { type: 'price', precision: 2, minMove: 0.05 },
            lastValueVisible: true,
            priceLineVisible: false,
          });
          spotSeries.setData(seriesInfo.data);
          spotSeriesRefs.current.set(spotKey, spotSeries);
          return;
        }

        const newSeries = chartRef.current.addSeries(BaselineSeries, {
          baseValue: { type: 'price', price: 0 },
          topLineColor: '#22c55e',
          topFillColor1: 'rgba(34, 197, 94, 0.25)',
          topFillColor2: 'rgba(34, 197, 94, 0.02)',
          bottomLineColor: '#ef4444',
          bottomFillColor1: 'rgba(239, 68, 68, 0.02)',
          bottomFillColor2: 'rgba(239, 68, 68, 0.25)',
          lineWidth: seriesInfo.lineWidth || 2,
          title: seriesInfo.label,
          priceScaleId: seriesInfo.priceScaleId,
          baseLineVisible: true,
          baseLineColor: '#ffffff',
          baseLineWidth: 1,
          baseLineStyle: 1, // 1 = dotted
          lastValueVisible: true,
          priceLineVisible: false,
        });

        newSeries.setData(seriesInfo.data);
        dynamicSeriesRefs.current.set(seriesInfo.label, newSeries);

        // Add entry markers for positions belonging to this MTM series
        if (positions && positions.length > 0) {
          // Match instrument name from label:
          //   "NIFTY MTM (2 pos)"  OR  "Strategy 1 — NIFTY MTM"
          //   "Total MTM (3 positions)"  OR  "Strategy 1 — Total MTM"
          const instrumentMatch =
            seriesInfo.label.match(/^(.+?)\s+MTM\s+\(\d+ pos\)$/) ||
            seriesInfo.label.match(/^.+\s+—\s+(.+?)\s+MTM$/);
          const isTotalMTM =
            seriesInfo.label.match(/^Total MTM\s+\(\d+ positions\)$/) ||
            seriesInfo.label.match(/^.+\s+—\s+Total MTM$/);
          const relevantPositions = (instrumentMatch && !isTotalMTM)
            ? positions.filter(p => p.instrument === instrumentMatch[1])
            : isTotalMTM
              ? positions
              : [];

          if (relevantPositions.length > 0) {
            // Get the data range of this series so we can clamp marker timestamps
            let seriesFirstTs = 0;
            let seriesLastTs = Infinity;
            try {
              const sd = newSeries.data();
              if (sd.length > 0) {
                seriesFirstTs = sd[0].time as number;
                seriesLastTs = sd[sd.length - 1].time as number;
              }
            } catch { /* ignore */ }

            const entryMarkers: any[] = relevantPositions.map(pos => {
              const entryTs = Math.floor(pos.entryDateTime / 1000);
              // Snap to nearest minute candle timestamp
              const originalTs = Math.floor(entryTs / 60) * 60;
              // Clamp to series data range — lightweight-charts silently drops out-of-range markers.
              // Find the nearest candle in the series at or after originalTs for precise placement.
              let snappedTs = originalTs;
              if (seriesFirstTs > 0 && snappedTs < seriesFirstTs) {
                // Entry is before current data range — find nearest candle >= originalTs
                try {
                  const sd = newSeries.data() as Array<{ time: number; value: number }>;
                  const nearest = sd.find(d => (d.time as number) >= originalTs);
                  snappedTs = nearest ? (nearest.time as number) : seriesFirstTs;
                } catch { snappedTs = seriesFirstTs; }
              }
              if (seriesLastTs < Infinity && snappedTs > seriesLastTs) snappedTs = seriesLastTs;
              const isBuy = pos.transactionType === 'BUY';
              return {
                time: snappedTs as any,
                _originalTime: originalTs, // preserve for re-clamping on prepend
                position: (isBuy ? 'belowBar' : 'aboveBar') as 'belowBar' | 'aboveBar',
                color: isBuy ? '#22c55e' : '#ef4444',
                shape: (isBuy ? 'arrowUp' : 'arrowDown') as 'arrowUp' | 'arrowDown',
                text: `${pos.transactionType} ${pos.strike}${pos.optionType}`,
                size: 1.5,
              };
            });

            // Save entry-only markers so addExitMarker can rebuild without losing them
            dynamicEntryMarkersRefs.current.set(seriesInfo.label, entryMarkers);

            const allMarkers = [...entryMarkers];

            // Add exit / target / SL marker if any position carries an exitEvent at load time
            const exitEventPos = positions.find(p => p.exitEvent);
            if (exitEventPos?.exitEvent) {
              const { timestamp, kind } = exitEventPos.exitEvent;
              const exitTs = Math.floor(timestamp / 1000);
              let snappedExitTs = Math.floor(exitTs / 60) * 60;

              // Clamp to last available data point — lightweight-charts silently drops
              // markers whose timestamp is beyond the series data range
              try {
                const sd = newSeries.data();
                if (sd.length > 0) {
                  const lastTs = sd[sd.length - 1].time as number;
                  if (snappedExitTs > lastTs) snappedExitTs = lastTs;
                }
              } catch { /* ignore */ }

              const exitColor = kind === 'target' ? '#f97316' : kind === 'sl' ? '#eab308' : '#f59e0b';
              const exitText = kind === 'target' ? 'Target Hit' : kind === 'sl' ? 'SL Triggered' : 'Exited';
              const exitMarkerObj = {
                time: snappedExitTs as any,
                position: 'aboveBar' as 'aboveBar',
                color: exitColor,
                shape: 'circle' as 'circle',
                text: exitText,
                size: 2,
              };
              allMarkers.push(exitMarkerObj);
              // Store so addEntryMarkers can preserve it when new positions arrive later
              dynamicExitMarkersRefs.current.set(seriesInfo.label, exitMarkerObj);
            }

            // Sort markers by time (required by lightweight-charts)
            allMarkers.sort((a, b) => (a.time as number) - (b.time as number));
            const markersPlugin = createSeriesMarkers(newSeries, allMarkers);
            dynamicMarkersRefs.current.set(seriesInfo.label, markersPlugin);
          }
        }
      });

      if (chartRef.current) {
        const spotScaleIds = [...new Set(
          seriesData
            .filter(s => s.label.startsWith('__spot__'))
            .map(s => s.priceScaleId as string)
        )];
        const hasMTM = seriesData.some(s => !s.label.startsWith('__spot__') && !s.label.startsWith('__ltp__'));
        const hasSpot = spotScaleIds.length > 0;

        if (hasSpot && hasMTM) {
          // MTM on right (bottom half), spot overlay scales in top half
          chartRef.current.priceScale('right').applyOptions({ scaleMargins: { top: 0.5, bottom: 0.05 }, visible: true, autoScale: true });
          const spotCount = spotScaleIds.length;
          const bandSize = 0.45 / spotCount;
          spotScaleIds.forEach((scaleId, i) => {
            const top = 0.02 + i * bandSize;
            const bottom = 0.5 + (spotCount - 1 - i) * bandSize;
            chartRef.current!.priceScale(scaleId).applyOptions({ scaleMargins: { top, bottom }, autoScale: true });
          });
          chartRef.current.priceScale('left').applyOptions({ visible: false });
        } else if (hasSpot) {
          const spotCount = spotScaleIds.length;
          const bandSize = 0.9 / spotCount;
          spotScaleIds.forEach((scaleId, i) => {
            const top = 0.05 + i * bandSize;
            const bottom = 0.05 + (spotCount - 1 - i) * bandSize;
            chartRef.current!.priceScale(scaleId).applyOptions({ scaleMargins: { top, bottom }, autoScale: true });
          });
          chartRef.current.priceScale('right').applyOptions({ visible: false });
          chartRef.current.priceScale('left').applyOptions({ visible: false });
        } else {
          // MTM only — full height on right
          chartRef.current.priceScale('right').applyOptions({ scaleMargins: { top: 0.05, bottom: 0.05 }, visible: true, autoScale: true });
          chartRef.current.priceScale('left').applyOptions({ visible: false });
        }

        chartRef.current.timeScale().fitContent();
      }

      // Update strike price and expiry
      if (strike !== undefined) {
        setStrikePrice(strike);
      }
      if (exp) {
        setExpiry(exp);
      }

      setIsMTMChart(true);

      // Report visible MTM series labels (exclude hidden __ltp__ and __spot__ series)
      if (onDynamicSeriesUpdate) {
        const visibleLabels = seriesData
          .map(s => s.label)
          .filter(l => !l.startsWith('__ltp__') && !l.startsWith('__spot__'));
        onDynamicSeriesUpdate(visibleLabels);
      }
    },
    toggleDynamicSeries: (label: string, visible: boolean) => {
      const series = dynamicSeriesRefs.current.get(label);
      if (series) {
        series.applyOptions({ visible });
      }
    },
    prependDynamicSeries: (seriesData: DynamicSeriesData[]) => {
      seriesData.forEach((seriesInfo) => {
        // Handle hidden LTP series prepend
        if (seriesInfo.label.startsWith('__ltp__')) {
          const instrumentKey = seriesInfo.label.slice(7);
          const existingHidden = hiddenLTPSeriesRefs.current.get(instrumentKey);
          if (existingHidden && seriesInfo.data.length > 0) {
            const existingData = existingHidden.data();
            const combinedData = [...seriesInfo.data, ...existingData];
            const uniqueDataMap = new Map<number, number>();
            combinedData.forEach(point => {
              const time = point.time as number;
              if (!uniqueDataMap.has(time)) uniqueDataMap.set(time, point.value);
            });
            const deduplicatedData: LineData[] = Array.from(uniqueDataMap.entries())
              .map(([time, value]) => ({ time: time as any, value }))
              .sort((a, b) => (a.time as number) - (b.time as number));
            existingHidden.setData(deduplicatedData);
          }
          return;
        }

        // Handle spot series prepend
        if (seriesInfo.label.startsWith('__spot__')) {
          const withoutPrefix = seriesInfo.label.slice(8);
          const lastDunder = withoutPrefix.lastIndexOf('__');
          const spotKey = lastDunder >= 0 ? withoutPrefix.slice(0, lastDunder) : withoutPrefix;
          const existingSpot = spotSeriesRefs.current.get(spotKey);
          if (existingSpot && seriesInfo.data.length > 0) {
            const existingData = existingSpot.data();
            const combinedData = [...seriesInfo.data, ...existingData];
            const uniqueDataMap = new Map<number, number>();
            combinedData.forEach(point => {
              const time = point.time as number;
              if (!uniqueDataMap.has(time)) uniqueDataMap.set(time, point.value);
            });
            const deduplicatedData: LineData[] = Array.from(uniqueDataMap.entries())
              .map(([time, value]) => ({ time: time as any, value }))
              .sort((a, b) => (a.time as number) - (b.time as number));
            existingSpot.setData(deduplicatedData);
          }
          return;
        }

        const existingSeries = dynamicSeriesRefs.current.get(seriesInfo.label);
        if (existingSeries && seriesInfo.data.length > 0) {
          const existingData = existingSeries.data();
          const combinedData = [...seriesInfo.data, ...existingData];

          // Deduplicate by timestamp and sort
          const uniqueDataMap = new Map<number, number>();
          combinedData.forEach(point => {
            const time = point.time as number;
            if (!uniqueDataMap.has(time)) {
              uniqueDataMap.set(time, point.value);
            }
          });

          const deduplicatedData: LineData[] = Array.from(uniqueDataMap.entries())
            .map(([time, value]) => ({ time: time as any, value }))
            .sort((a, b) => (a.time as number) - (b.time as number));

          existingSeries.setData(deduplicatedData);

          // After setData, markers are lost — rebuild them from saved entry + exit markers.
          // Re-clamp entry markers now that the series has more historical data.
          const newFirstTs = deduplicatedData.length > 0 ? (deduplicatedData[0].time as number) : 0;
          const newLastTs = deduplicatedData.length > 0 ? (deduplicatedData[deduplicatedData.length - 1].time as number) : Infinity;
          const savedEntry = dynamicEntryMarkersRefs.current.get(seriesInfo.label) ?? [];
          // Re-clamp entry markers using original timestamp (not previously clamped value)
          const reclampedEntry = savedEntry.map((m: any) => {
            const originalTs: number = m._originalTime ?? (m.time as number);
            let t = originalTs;
            if (newFirstTs > 0 && t < newFirstTs) {
              // Find nearest candle >= originalTs in new data
              const nearest = deduplicatedData.find((d: any) => (d.time as number) >= originalTs);
              t = nearest ? (nearest.time as number) : newFirstTs;
            }
            if (newLastTs < Infinity && t > newLastTs) t = newLastTs;
            return { ...m, time: t as any, _originalTime: originalTs };
          });
          dynamicEntryMarkersRefs.current.set(seriesInfo.label, reclampedEntry);
          const exitMarker = dynamicExitMarkersRefs.current.get(seriesInfo.label) ?? null;
          const allMarkers = exitMarker ? [...reclampedEntry, exitMarker] : [...reclampedEntry];
          allMarkers.sort((a: any, b: any) => (a.time as number) - (b.time as number));
          const existingPlugin = dynamicMarkersRefs.current.get(seriesInfo.label);
          if (existingPlugin && typeof existingPlugin.setMarkers === 'function') {
            existingPlugin.setMarkers(allMarkers);
          } else if (allMarkers.length > 0) {
            const markersPlugin = createSeriesMarkers(existingSeries, allMarkers);
            dynamicMarkersRefs.current.set(seriesInfo.label, markersPlugin);
          }
        }
      });
      console.log('✅ Prepended dynamic series data with deduplication');
    },
    addExitMarker: (exitEvent: { timestamp: number; kind: 'target' | 'sl' | 'exit' }) => {
      if (dynamicSeriesRefs.current.size === 0) return; // series not loaded yet — caller retries

      const exitTs = Math.floor(exitEvent.timestamp / 1000);
      const snappedTs = Math.floor(exitTs / 60) * 60;
      const exitColor = exitEvent.kind === 'target' ? '#f97316' : exitEvent.kind === 'sl' ? '#eab308' : '#f59e0b';
      const exitText = exitEvent.kind === 'target' ? 'Target Hit' : exitEvent.kind === 'sl' ? 'SL Triggered' : 'Exited';

      // Update markers for every visible MTM series using saved entry markers + new exit marker
      dynamicSeriesRefs.current.forEach((series, label) => {
        // Snap exit timestamp to the last bar in the series so the marker is always within
        // the data range — lightweight-charts silently drops out-of-range markers.
        // Prefer the tracked live timestamp (updated every tick); fall back to series.data().
        let markerTs = snappedTs;
        const trackedLastTs = dynamicLastTsRefs.current.get(label);
        if (trackedLastTs && snappedTs > trackedLastTs) {
          markerTs = trackedLastTs;
        } else {
          try {
            const seriesData = series.data();
            if (seriesData.length > 0) {
              const lastTs = seriesData[seriesData.length - 1].time as number;
              if (snappedTs > lastTs) markerTs = lastTs;
            }
          } catch { /* ignore */ }
        }

        const exitMarker = {
          time: markerTs as any,
          position: 'aboveBar' as const,
          color: exitColor,
          shape: 'circle' as const,
          text: exitText,
          size: 2,
        };

        // Store exit marker so addEntryMarkers can preserve it later
        dynamicExitMarkersRefs.current.set(label, exitMarker);

        const entryMarkers = dynamicEntryMarkersRefs.current.get(label) ?? [];
        const allMarkers = [...entryMarkers, exitMarker]
          .sort((a, b) => (a.time as number) - (b.time as number));

        const existingPlugin = dynamicMarkersRefs.current.get(label);
        if (existingPlugin && typeof existingPlugin.setMarkers === 'function') {
          existingPlugin.setMarkers(allMarkers);
        } else {
          const markersPlugin = createSeriesMarkers(series, allMarkers);
          dynamicMarkersRefs.current.set(label, markersPlugin);
        }
      });
    },

    clearExitMarker: () => {
      // Remove the stored exit marker from every series and re-render with entry markers only
      dynamicExitMarkersRefs.current.clear();
      dynamicSeriesRefs.current.forEach((_series, label) => {
        const entryMarkers = dynamicEntryMarkersRefs.current.get(label) ?? [];
        if (entryMarkers.length === 0) return;
        const existingPlugin = dynamicMarkersRefs.current.get(label);
        if (existingPlugin && typeof existingPlugin.setMarkers === 'function') {
          existingPlugin.setMarkers([...entryMarkers].sort((a, b) => (a.time as number) - (b.time as number)));
        }
      });
    },

    addEntryMarkers: (newPositions: PositionMetadata[]) => {
      if (dynamicSeriesRefs.current.size === 0 || newPositions.length === 0) return;

      // Also append to positionsMetadata so tooltip covers new positions
      setPositionsMetadata(prev => {
        const existingIds = new Set(prev.map(p => p.id));
        const toAdd = newPositions.filter(p => !existingIds.has(p.id));
        return toAdd.length > 0 ? [...prev, ...toAdd] : prev;
      });

      // Build new entry markers from the new positions
      const newMarkers: { label: string; marker: any }[] = [];
      newPositions.forEach(pos => {
        const entryTs = Math.floor(pos.entryDateTime / 1000);
        const originalTs = Math.floor(entryTs / 60) * 60;
        const isBuy = pos.transactionType === 'BUY';
        // Add to every MTM series whose label matches this position's instrument
        // (per-instrument series) or to the Total MTM series
        dynamicSeriesRefs.current.forEach((series, label) => {
          // Clamp marker to series data range, snapping to nearest candle >= entry time
          let clampedTs = originalTs;
          try {
            const sd = series.data() as Array<{ time: number; value: number }>;
            if (sd.length > 0) {
              const firstTs = sd[0].time as number;
              const lastTs = sd[sd.length - 1].time as number;
              if (clampedTs < firstTs) {
                const nearest = sd.find(d => (d.time as number) >= originalTs);
                clampedTs = nearest ? (nearest.time as number) : firstTs;
              }
              if (clampedTs > lastTs) clampedTs = lastTs;
            }
          } catch { /* ignore */ }
          const marker = {
            time: clampedTs as any,
            _originalTime: originalTs, // preserve for re-clamping on prepend
            position: (isBuy ? 'belowBar' : 'aboveBar') as 'belowBar' | 'aboveBar',
            color: isBuy ? '#22c55e' : '#ef4444',
            shape: (isBuy ? 'arrowUp' : 'arrowDown') as 'arrowUp' | 'arrowDown',
            text: `${pos.transactionType} ${pos.strike}${pos.optionType}`,
            size: 1.5,
          };
          const instrumentMatch =
            label.match(/^(.+?)\s+MTM\s+\(\d+ pos\)$/) ||
            label.match(/^.+\s+—\s+(.+?)\s+MTM$/);
          const isTotalMTM =
            label.match(/^Total MTM\s+\(\d+ positions\)$/) ||
            label.match(/^.+\s+—\s+Total MTM$/);
          const belongsHere = isTotalMTM
            ? true
            : instrumentMatch
              ? pos.instrument === instrumentMatch[1]
              : false;
          if (belongsHere) newMarkers.push({ label, marker });
        });
      });

      if (newMarkers.length === 0) return;

      // Append markers to each affected series
      const affectedLabels = new Set(newMarkers.map(m => m.label));
      affectedLabels.forEach(label => {
        const series = dynamicSeriesRefs.current.get(label);
        if (!series) return;

        const markersToAdd = newMarkers.filter(m => m.label === label).map(m => m.marker);
        const existing = dynamicEntryMarkersRefs.current.get(label) ?? [];
        const updated = [...existing, ...markersToAdd];
        dynamicEntryMarkersRefs.current.set(label, updated);

        // Rebuild: entry markers + any stored exit marker
        const existingPlugin = dynamicMarkersRefs.current.get(label);
        const exitMarker = dynamicExitMarkersRefs.current.get(label) ?? null;
        const allMarkers = exitMarker ? [...updated, exitMarker] : [...updated];
        allMarkers.sort((a, b) => (a.time as number) - (b.time as number));

        if (existingPlugin && typeof existingPlugin.setMarkers === 'function') {
          existingPlugin.setMarkers(allMarkers);
        } else {
          const markersPlugin = createSeriesMarkers(series, allMarkers);
          dynamicMarkersRefs.current.set(label, markersPlugin);
        }
      });

      console.log(`📍 ChartModal: Added entry markers for ${newPositions.length} new position(s)`);
    },
  }));

  // Initialize chart ONCE when modal mounts (not on visibility change)
  useEffect(() => {
    // Wait for container to be ready
    const timeoutId = setTimeout(() => {
      if (!containerRef.current) {
        console.log('Container not ready');
        return;
      }

      console.log('Initializing chart...');

      // Initialize chart worker
      chartWorkerRef.current = new Worker(new URL('../workers/chart.worker.ts', import.meta.url), {
        type: 'module'
      });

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
        crosshair: {
          mode: 1,
        },
        leftPriceScale: {
          visible: true,
          borderColor: 'rgba(255, 255, 255, 0.2)',
        },
        rightPriceScale: {
          visible: true,
          borderColor: 'rgba(255, 255, 255, 0.2)',
        },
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

            // Check if this tick represents a new day (using tickMarkType)
            // TickMarkType.TimeWithSeconds = 0, Time = 1, DayOfMonth = 2, Month = 3, Year = 4
            if (tickMarkType === 2) {
              // Show date only for day changes
              return date.toLocaleDateString('en-IN', {
                timeZone: 'Asia/Kolkata',
                day: '2-digit',
                month: 'short',
              });
            }

            // Show only time for all other ticks (intraday)
            return date.toLocaleTimeString('en-IN', {
              timeZone: 'Asia/Kolkata',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            });
          },
        },
        autoSize: false,
        handleScroll: {
          mouseWheel: true,
          pressedMouseMove: true,
          horzTouchDrag: true,
          vertTouchDrag: true,
        },
        handleScale: {
          axisPressedMouseMove: true,
          mouseWheel: true,
          pinch: true,
        },
      });

      const callLineSeries = chart.addSeries(LineSeries, {
        color: '#10b981',
        lineWidth: 2,
        title: 'Call',
        priceScaleId: 'right',
        priceFormat: {
          type: 'price',
          precision: 2,
          minMove: 0.05,
        },
        lineStyle: 0,
      });

      const putLineSeries = chart.addSeries(LineSeries, {
        color: '#ef4444',
        lineWidth: 2,
        title: 'Put',
        priceScaleId: 'right',
        priceFormat: {
          type: 'price',
          precision: 2,
          minMove: 0.05,
        },
        lineStyle: 0,
      });

      const straddleLTPLineSeries = chart.addSeries(LineSeries, {
        color: '#f59e0b',
        lineWidth: 3,
        title: 'Straddle LTP',
        priceScaleId: 'right',
        priceFormat: {
          type: 'price',
          precision: 2,
          minMove: 0.05,
        },
        lineStyle: 0,
      });

      const oiLineSeries = chart.addSeries(LineSeries, {
        color: '#3b82f6',
        lineWidth: 2,
        title: 'Straddle OI',
        priceScaleId: 'left',
        priceFormat: {
          type: 'custom',
          formatter: (price: number) => {
            const absValue = Math.abs(price);
            if (absValue >= 10000000) {
              return (price / 10000000).toFixed(2) + ' Cr';
            } else if (absValue >= 100000) {
              return (price / 100000).toFixed(2) + ' L';
            }
            return price.toFixed(0);
          },
        },
      });

      const callVolumeLineSeries = chart.addSeries(LineSeries, {
        color: '#22c55e',
        lineWidth: 2,
        title: 'Call Volume',
        priceScaleId: 'left',
        priceFormat: {
          type: 'custom',
          formatter: (price: number) => {
            const absValue = Math.abs(price);
            if (absValue >= 10000000) {
              return (price / 10000000).toFixed(2) + ' Cr';
            } else if (absValue >= 100000) {
              return (price / 100000).toFixed(2) + ' L';
            }
            return price.toFixed(0);
          },
        },
      });

      const putVolumeLineSeries = chart.addSeries(LineSeries, {
        color: '#f87171',
        lineWidth: 2,
        title: 'Put Volume',
        priceScaleId: 'left',
        priceFormat: {
          type: 'custom',
          formatter: (price: number) => {
            const absValue = Math.abs(price);
            if (absValue >= 10000000) {
              return (price / 10000000).toFixed(2) + ' Cr';
            } else if (absValue >= 100000) {
              return (price / 100000).toFixed(2) + ' L';
            }
            return price.toFixed(0);
          },
        },
      });

      const callMTMLineSeries = chart.addSeries(LineSeries, {
        color: '#06b6d4',
        lineWidth: 3,
        title: 'Call MTM P&L',
        priceScaleId: 'right',
        priceFormat: {
          type: 'price',
          precision: 2,
          minMove: 0.05,
        },
        lineStyle: 0,
      });

      const putMTMLineSeries = chart.addSeries(LineSeries, {
        color: '#f472b6',
        lineWidth: 3,
        title: 'Put MTM P&L',
        priceScaleId: 'right',
        priceFormat: {
          type: 'price',
          precision: 2,
          minMove: 0.05,
        },
        lineStyle: 0,
      });

      chartRef.current = chart;
      callSeriesRef.current = callLineSeries;
      putSeriesRef.current = putLineSeries;
      callMTMSeriesRef.current = callMTMLineSeries;
      putMTMSeriesRef.current = putMTMLineSeries;
      straddleLTPSeriesRef.current = straddleLTPLineSeries;
      oiSeriesRef.current = oiLineSeries;
      callVolumeSeriesRef.current = callVolumeLineSeries;
      putVolumeSeriesRef.current = putVolumeLineSeries;

      console.log('Chart initialized successfully');
    }, 100);

    return () => {
      clearTimeout(timeoutId);
      chartWorkerRef.current?.terminate();
      if (chartRef.current) {
        chartRef.current.remove();
      }
    };
  }, []);

  // Custom tooltip for showing position-aware P&L
  useEffect(() => {
    if (!chartRef.current || positionsMetadata.length === 0) return;

    const chart = chartRef.current;

    // Create tooltip element if it doesn't exist
    if (!tooltipRef.current) {
      const tooltip = document.createElement('div');
      tooltip.style.position = 'absolute';
      tooltip.style.display = 'none';
      tooltip.style.padding = '14px 16px';
      tooltip.style.background = 'rgba(10, 12, 20, 0.97)';
      tooltip.style.border = '1px solid rgba(99, 102, 241, 0.5)';
      tooltip.style.borderRadius = '10px';
      tooltip.style.color = '#f1f5f9';
      tooltip.style.fontSize = '13px';
      tooltip.style.lineHeight = '1.5';
      tooltip.style.fontFamily = 'system-ui, -apple-system, sans-serif';
      tooltip.style.pointerEvents = 'none';
      tooltip.style.zIndex = '10001';
      tooltip.style.maxWidth = '340px';
      tooltip.style.minWidth = '240px';
      tooltip.style.boxShadow = '0 8px 32px rgba(0, 0, 0, 0.8), 0 0 0 1px rgba(99,102,241,0.2)';
      containerRef.current?.appendChild(tooltip);
      tooltipRef.current = tooltip;
    }

    const handleCrosshairMove = (param: any) => {
      if (!tooltipRef.current || !param.time || !param.point) {
        if (tooltipRef.current) tooltipRef.current.style.display = 'none';
        return;
      }

      const timestamp = param.time as number; // in seconds
      const timestampMs = timestamp * 1000;

      // Find which positions are active at this timestamp
      const activePositions = positionsMetadata.filter((pos) => {
        const chartMode = pos.chartMode || 'history';
        if (chartMode === 'live') {
          return timestampMs >= Math.floor((() => {
            const now = new Date();
            return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 15, 0, 0).getTime();
          })());
        }
        return timestampMs >= pos.entryDateTime;
      });

      if (activePositions.length === 0) {
        tooltipRef.current.style.display = 'none';
        return;
      }

      // Build LTP map: instrumentKey -> price at this crosshair timestamp
      // Read from hidden LTP series via param.seriesData
      const ltpAtCrosshair = new Map<string, number>();
      hiddenLTPSeriesRefs.current.forEach((series, instrumentKey) => {
        const seriesPoint = param.seriesData.get(series);
        if (seriesPoint && seriesPoint.value !== undefined) {
          ltpAtCrosshair.set(instrumentKey, seriesPoint.value);
        }
      });

      const timeStr = new Date(timestampMs).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });

      let tooltipHTML = `<div style="font-weight:700;font-size:13px;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid rgba(99,102,241,0.4);color:#a5b4fc;letter-spacing:0.3px;">${timeStr}</div>`;

      let totalPnL = 0;
      let foundAnyData = false;

      // Group positions by instrument for clean display
      const instrumentNames = [...new Set(activePositions.map(p => p.instrument))];

      instrumentNames.forEach(instrumentName => {
        const instrPositions = activePositions.filter(p => p.instrument === instrumentName);
        let instrPnL = 0;
        let instrHasData = false;

        const positionRows = instrPositions.map(pos => {
          const currentPrice = ltpAtCrosshair.get(pos.instrumentKey);
          if (currentPrice === undefined) return '';

          const qty = pos.totalQty || pos.lotSize;
          const pnl = pos.transactionType === 'BUY'
            ? (currentPrice - pos.entryLTP) * qty
            : (pos.entryLTP - currentPrice) * qty;

          instrPnL += pnl;
          instrHasData = true;
          foundAnyData = true;

          const pnlColor = pnl >= 0 ? '#34d399' : '#f87171';
          const pnlSign = pnl >= 0 ? '+' : '';
          const txColor = pos.transactionType === 'BUY' ? '#34d399' : '#f87171';

          const entryDate = new Date(pos.entryDateTime);
          const entryStr = entryDate.toLocaleString('en-IN', {
            timeZone: 'Asia/Kolkata',
            day: '2-digit',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });

          return `<div style="display:flex;justify-content:space-between;align-items:flex-start;padding:6px 0;border-bottom:1px solid rgba(255,255,255,0.08);">
            <div style="flex:1;min-width:0;">
              <div style="font-size:13px;font-weight:700;color:#f1f5f9;margin-bottom:3px;">
                <span style="color:${txColor};font-weight:800;">${pos.transactionType}</span>
                &nbsp;<span style="color:#e2e8f0;">${pos.strike}</span>&nbsp;<span style="color:#93c5fd;">${pos.optionType}</span>
              </div>
              <div style="font-size:11px;color:#94a3b8;line-height:1.6;">
                <span>Entry: <b style="color:#cbd5e1;">₹${pos.entryLTP.toFixed(2)}</b></span>
                &nbsp;·&nbsp;
                <span>LTP: <b style="color:#e2e8f0;">₹${currentPrice.toFixed(2)}</b></span>
              </div>
              <div style="font-size:11px;color:#64748b;">${entryStr}&nbsp;·&nbsp;${pos.lotSize} lot${pos.lotSize !== 1 ? 's' : ''}</div>
            </div>
            <div style="text-align:right;margin-left:14px;flex-shrink:0;">
              <div style="font-size:14px;font-weight:800;color:${pnlColor};">${pnlSign}₹${Math.abs(pnl).toFixed(0)}</div>
            </div>
          </div>`;
        }).join('');

        if (!instrHasData) return;

        totalPnL += instrPnL;
        const instrColor = instrPnL >= 0 ? '#34d399' : '#f87171';
        const instrSign = instrPnL >= 0 ? '+' : '';

        tooltipHTML += `<div style="margin-bottom:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;">
            <span style="font-size:13px;font-weight:800;color:#c4b5fd;letter-spacing:0.5px;">${instrumentName}</span>
            <span style="font-size:13px;font-weight:800;color:${instrColor};">${instrSign}₹${Math.abs(instrPnL).toFixed(0)}</span>
          </div>
          ${positionRows}
        </div>`;
      });

      if (!foundAnyData) {
        tooltipRef.current.style.display = 'none';
        return;
      }

      // Total P&L footer
      if (activePositions.length > 1) {
        const totalColor = totalPnL >= 0 ? '#34d399' : '#f87171';
        const totalSign = totalPnL >= 0 ? '+' : '';
        tooltipHTML += `<div style="margin-top:8px;padding-top:8px;border-top:2px solid rgba(99,102,241,0.4);display:flex;justify-content:space-between;align-items:center;">
          <span style="font-size:13px;font-weight:700;color:#fbbf24;">Total P&amp;L</span>
          <span style="font-size:15px;font-weight:800;color:${totalColor};">${totalSign}₹${Math.abs(totalPnL).toFixed(0)}</span>
        </div>`;
      }

      tooltipRef.current.innerHTML = tooltipHTML;
      tooltipRef.current.style.display = 'block';

      // Position tooltip: right of crosshair, flip left if near edge, flip above if near bottom
      const x = param.point.x;
      const y = param.point.y;
      const containerWidth = containerRef.current?.clientWidth || 0;
      const containerHeight = containerRef.current?.clientHeight || 0;
      const tooltipWidth = 320;
      const tooltipHeight = tooltipRef.current.offsetHeight || 200;

      const left = x + 15 + tooltipWidth > containerWidth ? x - tooltipWidth - 15 : x + 15;
      const top = y + 15 + tooltipHeight > containerHeight ? y - tooltipHeight - 10 : y + 15;

      tooltipRef.current.style.left = `${Math.max(0, left)}px`;
      tooltipRef.current.style.top = `${Math.max(0, top)}px`;
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
    };
  }, [positionsMetadata]);

  // Handle infinite scroll - detect when user scrolls to the left edge
  useEffect(() => {
    if (!chartRef.current || !onLoadMore) return;

    const chart = chartRef.current;
    const timeScale = chart.timeScale();
    let isLoading = false;

    const handleVisibleLogicalRangeChange = (newVisibleLogicalRange: any) => {
      if (isLoading || !newVisibleLogicalRange) return;

      // Check whichever series has data (call, put, or dynamic) for bar info
      let barsInfo = callSeriesRef.current?.barsInLogicalRange(newVisibleLogicalRange)
        || putSeriesRef.current?.barsInLogicalRange(newVisibleLogicalRange);

      // If no bars from call/put series, check dynamic series
      if (!barsInfo && dynamicSeriesRefs.current.size > 0) {
        const firstSeries = dynamicSeriesRefs.current.values().next().value;
        barsInfo = firstSeries?.barsInLogicalRange(newVisibleLogicalRange);
      }

      // Check if we're near the left edge (historical data)
      // If the visible range starts near 0, load more historical data
      if (newVisibleLogicalRange.from < 10 && barsInfo && barsInfo.barsBefore < 50) {
        isLoading = true;
        console.log('🔄 Loading more historical data (scrolled to left edge)...');

        onLoadMore().then(() => {
          isLoading = false;
        }).catch((error: any) => {
          console.error('❌ Error loading more data:', error);
          isLoading = false;
        });
      }
    };

    timeScale.subscribeVisibleLogicalRangeChange(handleVisibleLogicalRangeChange);

    return () => {
      timeScale.unsubscribeVisibleLogicalRangeChange(handleVisibleLogicalRangeChange);
    };
  }, [onLoadMore]);

  // Handle window resize and container resize with ResizeObserver
  useEffect(() => {
    const handleResize = () => {
      if (chartRef.current && containerRef.current) {
        chartRef.current.applyOptions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight,
        });
        chartRef.current.timeScale().fitContent();
      }
    };

    // Add window resize listener
    window.addEventListener('resize', handleResize);

    // Add ResizeObserver to handle container size changes (for embedded mode)
    let resizeObserver: ResizeObserver | null = null;
    if (containerRef.current && embedded) {
      resizeObserver = new ResizeObserver(() => {
        handleResize();
      });
      resizeObserver.observe(containerRef.current);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      if (resizeObserver) {
        resizeObserver.disconnect();
      }
    };
  }, [embedded]);

  // Update series visibility
  useEffect(() => {
    if (callSeriesRef.current) {
      callSeriesRef.current.applyOptions({ visible: visibleSeries.call });
    }
    if (putSeriesRef.current) {
      putSeriesRef.current.applyOptions({ visible: visibleSeries.put });
    }
    if (callMTMSeriesRef.current) {
      callMTMSeriesRef.current.applyOptions({ visible: visibleSeries.callMTM });
    }
    if (putMTMSeriesRef.current) {
      putMTMSeriesRef.current.applyOptions({ visible: visibleSeries.putMTM });
    }
    if (straddleLTPSeriesRef.current) {
      straddleLTPSeriesRef.current.applyOptions({ visible: visibleSeries.straddleLTP });
    }
    if (oiSeriesRef.current) {
      oiSeriesRef.current.applyOptions({ visible: visibleSeries.straddleOI });
    }
    if (callVolumeSeriesRef.current) {
      callVolumeSeriesRef.current.applyOptions({ visible: visibleSeries.callVolume });
    }
    if (putVolumeSeriesRef.current) {
      putVolumeSeriesRef.current.applyOptions({ visible: visibleSeries.putVolume });
    }
  }, [visibleSeries]);

  // Resize chart when visibility changes
  useEffect(() => {
    if (isVisible && chartRef.current && containerRef.current) {
      // Add a small delay to ensure the container is fully rendered
      const timeoutId = setTimeout(() => {
        if (chartRef.current && containerRef.current) {
          chartRef.current.applyOptions({
            width: containerRef.current.clientWidth,
            height: containerRef.current.clientHeight,
          });
          chartRef.current.timeScale().fitContent();
        }
      }, 50);

      return () => clearTimeout(timeoutId);
    }
  }, [isVisible]);

  // Render day separator lines
  useEffect(() => {
    if (!chartRef.current || !containerRef.current || daySeparators.length === 0) {
      return;
    }

    const container = containerRef.current;
    const chart = chartRef.current;
    const separatorElements: HTMLDivElement[] = [];

    // Create and position separator lines
    daySeparators.forEach((timestamp) => {
      const x = chart.timeScale().timeToCoordinate(timestamp);
      if (x !== null) {
        const line = document.createElement('div');
        line.style.position = 'absolute';
        line.style.left = `${x}px`;
        line.style.top = '0';
        line.style.width = '1px';
        line.style.height = '100%';
        line.style.backgroundColor = 'rgba(128, 128, 128, 0.3)';
        line.style.pointerEvents = 'none';
        line.style.zIndex = '1';
        container.appendChild(line);
        separatorElements.push(line);
      }
    });

    // Cleanup
    return () => {
      separatorElements.forEach((el) => el.remove());
    };
  }, [daySeparators, isVisible]);

  // Real-time WebSocket updates for dynamic series (MTM charts)
  useEffect(() => {
    if ((!isVisible && !embedded) || positionsMetadata.length === 0 || (dynamicSeriesRefs.current.size === 0 && spotSeriesRefs.current.size === 0)) {
      console.log('⏸️ Real-time subscription skipped:', { isVisible, embedded, positionsCount: positionsMetadata.length, seriesCount: dynamicSeriesRefs.current.size });
      return;
    }

    const instrumentKeys = new Set(positionsMetadata.map(p => p.instrumentKey));
    console.log('🚀 ChartModal: Setting up real-time WebSocket subscription for', instrumentKeys.size, 'instruments:', Array.from(instrumentKeys));

    const lastMinuteRef = { current: 0 };
    const prevLTPsRef = new Map<string, number>();

    // Helper to get last timestamp
    const getLastSeriesTimestamp = (series: any, fallback: number): number => {
      try {
        const data = series.data();
        if (data.length === 0) return fallback;
        return data[data.length - 1].time as number;
      } catch {
        return fallback;
      }
    };

    // Subscribe to Zustand store
    const unsubscribe = useMarketDataStore.subscribe((state) => {
      const { marketData } = state;

      console.log('🔔 ChartModal: Zustand subscription triggered - marketData size:', marketData.size);

      // Collect live LTPs for our instruments
      const liveLTPs = new Map<string, number>();
      let hasAnyChange = false;

      positionsMetadata.forEach(pos => {
        const data = marketData.get(pos.instrumentKey);
        if (data && data.ltp > 0) {
          liveLTPs.set(pos.instrumentKey, data.ltp);
          if (prevLTPsRef.get(pos.instrumentKey) !== data.ltp) {
            hasAnyChange = true;
          }
        }
      });

      if (liveLTPs.size === 0) {
        console.warn('⚠️ ChartModal: No LTP data found for instruments:', Array.from(instrumentKeys));
        return;
      }

      if (!hasAnyChange) return;

      // Store current LTPs
      liveLTPs.forEach((ltp, key) => prevLTPsRef.set(key, ltp));

      const now = Math.floor(Date.now() / 1000);
      const minuteTimestamp = Math.floor(now / 60) * 60;

      // Initialize lastMinuteRef on first tick
      if (lastMinuteRef.current === 0) {
        lastMinuteRef.current = minuteTimestamp;
      }

      const isNewMinute = minuteTimestamp > lastMinuteRef.current;
      if (isNewMinute) {
        console.log(`📊 ChartModal: New minute detected: ${new Date(minuteTimestamp * 1000).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })}`);
        lastMinuteRef.current = minuteTimestamp;
      }

      // Update each dynamic series
      dynamicSeriesRefs.current.forEach((series, label) => {
        // Determine if we should append or update
        const lastTime = getLastSeriesTimestamp(series, 0);
        const hasGap = minuteTimestamp > lastTime;
        const shouldAppend = isNewMinute || hasGap;
        const ts = shouldAppend ? minuteTimestamp : lastTime;

        let value: number | undefined;

        // --- Combined total MTM ---
        // MUST be checked BEFORE instrument MTM: "Strategy 1 — Total MTM" would otherwise
        // be captured by the instrument regex below, extracting "Total" as an instrument name.
        if (label.match(/^Total MTM\s+\(\d+ positions\)$/) || label.match(/^.+\s+—\s+Total MTM$/)) {
          let totalPnl = 0;
          let allHaveData = true;
          for (const pos of positionsMetadata) {
            const ltp = liveLTPs.get(pos.instrumentKey);
            if (ltp === undefined) { allHaveData = false; break; }
            const qty = pos.totalQty || pos.lotSize;
            totalPnl += pos.transactionType === 'BUY'
              ? (ltp - pos.entryLTP) * qty
              : (pos.entryLTP - ltp) * qty;
          }
          if (!allHaveData) return;
          value = totalPnl;
        }

        // --- Instrument-grouped MTM ---
        // Matches: "NIFTY MTM (2 pos)"  OR  "Strategy 1 — NIFTY MTM"
        else if (label.match(/^(.+?)\s+MTM\s+\(\d+ pos\)$/) || label.match(/^.+\s+—\s+(.+?)\s+MTM$/)) {
          const instrumentMTMMatch =
            label.match(/^(.+?)\s+MTM\s+\(\d+ pos\)$/) ||
            label.match(/^.+\s+—\s+(.+?)\s+MTM$/)!;
          const instrumentName = instrumentMTMMatch[1];
          const instrumentPositions = positionsMetadata.filter(p => p.instrument === instrumentName);
          if (instrumentPositions.length === 0) return;

          let totalPnl = 0;
          let allHaveData = true;
          for (const pos of instrumentPositions) {
            const ltp = liveLTPs.get(pos.instrumentKey);
            if (ltp === undefined) { allHaveData = false; break; }
            const qty = pos.totalQty || pos.lotSize;
            totalPnl += pos.transactionType === 'BUY'
              ? (ltp - pos.entryLTP) * qty
              : (pos.entryLTP - ltp) * qty;
          }
          if (!allHaveData) return;
          value = totalPnl;
        }

        // --- Legacy single-position LTP / MTM series (older chart modes) ---
        else {
          const position = positionsMetadata.find(p =>
            label.includes(p.strike.toString()) &&
            label.includes(p.optionType) &&
            label.includes(p.transactionType)
          );
          if (!position) return;

          const ltp = liveLTPs.get(position.instrumentKey);
          if (ltp === undefined) return;

          if (label.includes('LTP')) {
            value = ltp;
          } else if (label.includes('MTM') || label.includes('P&L')) {
            const qty = position.totalQty || position.lotSize;
            value = position.transactionType === 'BUY'
              ? (ltp - position.entryLTP) * qty
              : (position.entryLTP - ltp) * qty;
          } else {
            return;
          }
        }

        if (value === undefined) return;
        series.update({ time: ts as any, value });
        dynamicLastTsRefs.current.set(label, ts); // track latest bar timestamp for exit marker clamping
        console.log(`🔄 ChartModal: ${shouldAppend ? 'APPEND' : 'UPDATE'} ${label}: ${value.toFixed(2)}`);
      });

      // Also update hidden LTP series for tooltip price lookup
      hiddenLTPSeriesRefs.current.forEach((series, instrumentKey) => {
        const ltp = liveLTPs.get(instrumentKey);
        if (ltp === undefined) return;
        const lastTime = getLastSeriesTimestamp(series, 0);
        const hasGap = minuteTimestamp > lastTime;
        const shouldAppend = isNewMinute || hasGap;
        const ts = shouldAppend ? minuteTimestamp : lastTime;
        series.update({ time: ts as any, value: ltp });
      });

      // Update spot index series from market data (spot keys not in liveLTPs since those are option keys)
      spotSeriesRefs.current.forEach((series, spotKey) => {
        const spotData = state.marketData.get(spotKey);
        if (!spotData || spotData.ltp <= 0) return;
        const lastTime = getLastSeriesTimestamp(series, 0);
        const hasGap = minuteTimestamp > lastTime;
        const shouldAppend = isNewMinute || hasGap;
        const ts = shouldAppend ? minuteTimestamp : lastTime;
        series.update({ time: ts as any, value: spotData.ltp });
      });
    });

    return () => {
      console.log('🛑 ChartModal: Cleaning up WebSocket subscription');
      unsubscribe();
    };
  }, [isVisible, positionsMetadata]);

  const chartContent = (
    <div
      style={{
        position: embedded ? 'relative' : 'fixed',
        top: embedded ? 'auto' : (isVisible ? '50%' : '-9999px'),
        left: embedded ? 'auto' : '50%',
        transform: embedded ? 'none' : 'translate(-50%, -50%)',
        width: embedded ? '100%' : '80vw',
        height: embedded ? '100%' : '70vh',
        background: '#0a0a0a',
        border: embedded ? 'none' : '1px solid rgba(255, 255, 255, 0.2)',
        borderRadius: embedded ? '0' : '8px',
        boxShadow: embedded ? 'none' : '0 20px 60px rgba(0, 0, 0, 0.8)',
        zIndex: embedded ? 'auto' : 9999,
        opacity: 1, // Always visible in embedded mode, or when isVisible is true in modal mode
        pointerEvents: 'auto',
        transition: embedded ? 'none' : 'opacity 0.2s ease-in-out',
        display: embedded ? 'flex' : (isVisible ? 'flex' : 'none'),
        flexDirection: 'column',
      }}
    >
      {/* Chart Container */}
      <div
        ref={containerRef}
        style={{
          width: '100%',
          height: '100%',
          position: 'relative',
        }}
      >
        {/* Chart Title and Controls */}
        {strikePrice !== null && !isMTMChart && (
          <div
            style={{
              position: 'absolute',
              top: '12px',
              left: '12px',
              zIndex: 10000,
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
            }}
          >
            <div>
              <h3
                style={{
                  margin: 0,
                  fontSize: '18px',
                  fontWeight: '600',
                  color: '#ffffff',
                }}
              >
                Strike Price: {strikePrice.toFixed(2)}
              </h3>
              {expiry && (
                <p
                  style={{
                    margin: 0,
                    fontSize: '13px',
                    color: '#9ca3af',
                  }}
                >
                  Expiry: {expiry}
                </p>
              )}
            </div>

            {/* Series Visibility Controls */}
            <div
              style={{
                display: 'flex',
                gap: '8px',
                flexWrap: 'wrap',
                alignItems: 'center',
              }}
            >
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '12px',
                  color: '#ffffff',
                  cursor: 'pointer',
                  padding: '4px 8px',
                  background: visibleSeries.call ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                  borderRadius: '4px',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  transition: 'background 0.2s',
                }}
              >
                <input
                  type="checkbox"
                  checked={visibleSeries.call}
                  onChange={(e) => setVisibleSeries({ ...visibleSeries, call: e.target.checked })}
                  style={{ cursor: 'pointer' }}
                />
                <span style={{ color: '#10b981' }}>●</span> Call
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '12px',
                  color: '#ffffff',
                  cursor: 'pointer',
                  padding: '4px 8px',
                  background: visibleSeries.put ? 'rgba(239, 68, 68, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                  borderRadius: '4px',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  transition: 'background 0.2s',
                }}
              >
                <input
                  type="checkbox"
                  checked={visibleSeries.put}
                  onChange={(e) => setVisibleSeries({ ...visibleSeries, put: e.target.checked })}
                  style={{ cursor: 'pointer' }}
                />
                <span style={{ color: '#ef4444' }}>●</span> Put
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '12px',
                  color: '#ffffff',
                  cursor: 'pointer',
                  padding: '4px 8px',
                  background: visibleSeries.callMTM ? 'rgba(6, 182, 212, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                  borderRadius: '4px',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  transition: 'background 0.2s',
                }}
              >
                <input
                  type="checkbox"
                  checked={visibleSeries.callMTM}
                  onChange={(e) => setVisibleSeries({ ...visibleSeries, callMTM: e.target.checked })}
                  style={{ cursor: 'pointer' }}
                />
                <span style={{ color: '#06b6d4' }}>●</span> Call MTM
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '12px',
                  color: '#ffffff',
                  cursor: 'pointer',
                  padding: '4px 8px',
                  background: visibleSeries.putMTM ? 'rgba(244, 114, 182, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                  borderRadius: '4px',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  transition: 'background 0.2s',
                }}
              >
                <input
                  type="checkbox"
                  checked={visibleSeries.putMTM}
                  onChange={(e) => setVisibleSeries({ ...visibleSeries, putMTM: e.target.checked })}
                  style={{ cursor: 'pointer' }}
                />
                <span style={{ color: '#f472b6' }}>●</span> Put MTM
              </label>

              {/* Only show Straddle LTP and Straddle OI toggles for straddle charts, not spread charts */}
              {!isSpreadChart && (
                <>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px',
                      fontSize: '12px',
                      color: '#ffffff',
                      cursor: 'pointer',
                      padding: '4px 8px',
                      background: visibleSeries.straddleLTP ? 'rgba(245, 158, 11, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                      borderRadius: '4px',
                      border: '1px solid rgba(255, 255, 255, 0.2)',
                      transition: 'background 0.2s',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={visibleSeries.straddleLTP}
                      onChange={(e) => setVisibleSeries({ ...visibleSeries, straddleLTP: e.target.checked })}
                      style={{ cursor: 'pointer' }}
                    />
                    <span style={{ color: '#f59e0b' }}>●</span> Straddle LTP
                  </label>

                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '4px',
                      fontSize: '12px',
                      color: '#ffffff',
                      cursor: 'pointer',
                      padding: '4px 8px',
                      background: visibleSeries.straddleOI ? 'rgba(59, 130, 246, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                      borderRadius: '4px',
                      border: '1px solid rgba(255, 255, 255, 0.2)',
                      transition: 'background 0.2s',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={visibleSeries.straddleOI}
                      onChange={(e) => setVisibleSeries({ ...visibleSeries, straddleOI: e.target.checked })}
                      style={{ cursor: 'pointer' }}
                    />
                    <span style={{ color: '#3b82f6' }}>●</span> Straddle OI
                  </label>
                </>
              )}

              {/* Call Volume / Spread toggle - label changes based on chart type */}
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  fontSize: '12px',
                  color: '#ffffff',
                  cursor: 'pointer',
                  padding: '4px 8px',
                  background: visibleSeries.callVolume ? (isSpreadChart ? 'rgba(249, 115, 22, 0.2)' : 'rgba(34, 197, 94, 0.2)') : 'rgba(255, 255, 255, 0.1)',
                  borderRadius: '4px',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  transition: 'background 0.2s',
                }}
              >
                <input
                  type="checkbox"
                  checked={visibleSeries.callVolume}
                  onChange={(e) => setVisibleSeries({ ...visibleSeries, callVolume: e.target.checked })}
                  style={{ cursor: 'pointer' }}
                />
                <span style={{ color: isSpreadChart ? '#f97316' : '#22c55e' }}>●</span> {isSpreadChart ? 'Spread' : 'Call Volume'}
              </label>

              {/* Put Volume toggle - only show for straddle charts, not spread charts */}
              {!isSpreadChart && (
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    fontSize: '12px',
                    color: '#ffffff',
                    cursor: 'pointer',
                    padding: '4px 8px',
                    background: visibleSeries.putVolume ? 'rgba(248, 113, 113, 0.2)' : 'rgba(255, 255, 255, 0.1)',
                    borderRadius: '4px',
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    transition: 'background 0.2s',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={visibleSeries.putVolume}
                    onChange={(e) => setVisibleSeries({ ...visibleSeries, putVolume: e.target.checked })}
                    style={{ cursor: 'pointer' }}
                  />
                  <span style={{ color: '#f87171' }}>●</span> Put Volume
                </label>
              )}
            </div>
          </div>
        )}

        {/* Close button - only show in modal mode, not embedded */}
        {!embedded && (
          <button
            onClick={() => {
              setIsVisible(false);
              document.body.style.overflow = '';
              onClose?.();
            }}
            style={{
              position: 'absolute',
              top: '12px',
              right: '12px',
              background: 'rgba(255, 255, 255, 0.1)',
              border: '1px solid rgba(255, 255, 255, 0.2)',
              borderRadius: '6px',
              color: '#ffffff',
              padding: '8px 12px',
              cursor: 'pointer',
              fontSize: '14px',
              fontWeight: '500',
              zIndex: 10000,
              transition: 'background 0.2s',
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = 'rgba(255, 255, 255, 0.2)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'rgba(255, 255, 255, 0.1)';
            }}
          >
            Close
          </button>
        )}
      </div>
    </div>
  );

  // Return either portal (modal) or inline element
  return embedded ? chartContent : createPortal(chartContent, document.body);
});

ChartModal.displayName = 'ChartModal';

export default ChartModal;
