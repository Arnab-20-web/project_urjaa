import { useEffect, useRef, useState, forwardRef, useImperativeHandle } from 'react';
import { createPortal } from 'react-dom';
import { createChart, LineSeries, IChartApi } from 'lightweight-charts';
import { api } from '../api/index';

export interface DeltaPCRChartModalRef {
  show: (expiry?: string) => void;
  hide: () => void;
}

interface DeltaPCRChartModalProps {
  onClose?: () => void;
  selectedExpiry?: string;
  expiries?: string[];
}

const DeltaPCRChartModal = forwardRef<DeltaPCRChartModalRef, DeltaPCRChartModalProps>(({ onClose, selectedExpiry, expiries = [] }, ref) => {
  // Upper pane refs (Delta OI PCR and Volume PCR)
  const upperContainerRef = useRef<HTMLDivElement>(null);
  const upperChartRef = useRef<IChartApi | null>(null);
  const deltaOIPCRSeriesRef = useRef<any>(null);
  const volumePCRSeriesRef = useRef<any>(null);

  // Lower pane refs (OI PCR and OI Change PCR)
  const lowerContainerRef = useRef<HTMLDivElement>(null);
  const lowerChartRef = useRef<IChartApi | null>(null);
  const pcrSeriesRef = useRef<any>(null);
  const oiChgPCRSeriesRef = useRef<any>(null);

  const [isVisible, setIsVisible] = useState(false);
  const [expiry, setExpiry] = useState<string>('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visibleSeries, setVisibleSeries] = useState({
    deltaOIPCR: true,
    volumePCR: true,
    pcr: true,
    oiChgPCR: true,
  });

  // Tooltip state for upper pane
  const [upperTooltip, setUpperTooltip] = useState<{
    visible: boolean;
    x: number;
    y: number;
    time: string;
    deltaOIPCR: string;
    volumePCR: string;
  }>({ visible: false, x: 0, y: 0, time: '', deltaOIPCR: '', volumePCR: '' });

  // Tooltip state for lower pane
  const [lowerTooltip, setLowerTooltip] = useState<{
    visible: boolean;
    x: number;
    y: number;
    time: string;
    pcr: string;
    oiChgPCR: string;
  }>({ visible: false, x: 0, y: 0, time: '', pcr: '', oiChgPCR: '' });

  // Expose methods to parent via ref
  useImperativeHandle(ref, () => ({
    show: (exp?: string) => {
      setExpiry(exp || '');
      setIsVisible(true);
      document.body.style.overflow = 'hidden';
    },
    hide: () => {
      setIsVisible(false);
      document.body.style.overflow = '';
    },
  }));

  // Sync expiry with parent's selectedExpiry when it changes (while modal is visible)
  useEffect(() => {
    if (isVisible && selectedExpiry && selectedExpiry !== expiry) {
      setExpiry(selectedExpiry);
    }
  }, [selectedExpiry, isVisible]);

  // Chart options factory
  const getChartOptions = (container: HTMLDivElement) => ({
    width: container.clientWidth,
    height: container.clientHeight,
    layout: {
      background: { color: '#0a0a0a' },
      textColor: '#ffffff',
    },
    grid: {
      vertLines: { color: 'rgba(255, 255, 255, 0.1)' },
      horzLines: { color: 'rgba(255, 255, 255, 0.1)' },
    },
    crosshair: {
      mode: 1 as const,
    },
    rightPriceScale: {
      visible: true,
      borderColor: 'rgba(255, 255, 255, 0.2)',
    },
    leftPriceScale: {
      visible: false,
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
      tickMarkFormatter: (timestamp: number, tickMarkType: number) => {
        const date = new Date(timestamp * 1000);
        if (tickMarkType === 2) {
          return date.toLocaleDateString('en-IN', {
            timeZone: 'Asia/Kolkata',
            day: '2-digit',
            month: 'short',
          });
        }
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

  // Initialize charts ONCE when modal mounts
  useEffect(() => {
    const timeoutId = setTimeout(() => {
      if (!upperContainerRef.current || !lowerContainerRef.current) {
        console.log('Containers not ready');
        return;
      }

      console.log('Initializing Delta PCR dual-pane charts...');

      // Create upper chart (Delta OI PCR and Volume PCR)
      const upperChart = createChart(upperContainerRef.current, getChartOptions(upperContainerRef.current));

      const deltaOIPCRSeries = upperChart.addSeries(LineSeries, {
        color: '#3b82f6', // Blue
        lineWidth: 2,
        title: 'Delta OI PCR',
        priceScaleId: 'right',
      });

      const volumePCRSeries = upperChart.addSeries(LineSeries, {
        color: '#ec4899', // Pink
        lineWidth: 2,
        title: 'Volume PCR',
        priceScaleId: 'right',
      });

      upperChartRef.current = upperChart;
      deltaOIPCRSeriesRef.current = deltaOIPCRSeries;
      volumePCRSeriesRef.current = volumePCRSeries;

      // Create lower chart (OI PCR and OI Change PCR)
      const lowerChart = createChart(lowerContainerRef.current, getChartOptions(lowerContainerRef.current));

      const pcrSeries = lowerChart.addSeries(LineSeries, {
        color: '#f59e0b', // Amber
        lineWidth: 2,
        title: 'OI PCR',
        priceScaleId: 'right',
      });

      const oiChgPCRSeries = lowerChart.addSeries(LineSeries, {
        color: '#10b981', // Green
        lineWidth: 2,
        title: 'OI Chg PCR',
        priceScaleId: 'right',
      });

      lowerChartRef.current = lowerChart;
      pcrSeriesRef.current = pcrSeries;
      oiChgPCRSeriesRef.current = oiChgPCRSeries;

      // Sync time scales between charts
      upperChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (range && lowerChartRef.current) {
          lowerChartRef.current.timeScale().setVisibleLogicalRange(range);
        }
      });

      lowerChart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
        if (range && upperChartRef.current) {
          upperChartRef.current.timeScale().setVisibleLogicalRange(range);
        }
      });

      // Subscribe to crosshair move for upper chart tooltip
      upperChart.subscribeCrosshairMove((param) => {
        if (!param.time || !param.point || !param.seriesData || param.seriesData.size === 0) {
          setUpperTooltip({ visible: false, x: 0, y: 0, time: '', deltaOIPCR: '', volumePCR: '' });
          return;
        }

        const timestamp = param.time as number;
        const timeStr = new Date(timestamp * 1000).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        });

        const deltaOIPCRData = param.seriesData.get(deltaOIPCRSeries) as any;
        const volumePCRData = param.seriesData.get(volumePCRSeries) as any;

        setUpperTooltip({
          visible: true,
          x: param.point.x,
          y: param.point.y,
          time: timeStr,
          deltaOIPCR: deltaOIPCRData?.value !== undefined ? deltaOIPCRData.value.toFixed(4) : '-',
          volumePCR: volumePCRData?.value !== undefined ? volumePCRData.value.toFixed(4) : '-',
        });
      });

      // Subscribe to crosshair move for lower chart tooltip
      lowerChart.subscribeCrosshairMove((param) => {
        if (!param.time || !param.point || !param.seriesData || param.seriesData.size === 0) {
          setLowerTooltip({ visible: false, x: 0, y: 0, time: '', pcr: '', oiChgPCR: '' });
          return;
        }

        const timestamp = param.time as number;
        const timeStr = new Date(timestamp * 1000).toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          day: '2-digit',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        });

        const pcrData = param.seriesData.get(pcrSeries) as any;
        const oiChgPCRData = param.seriesData.get(oiChgPCRSeries) as any;

        setLowerTooltip({
          visible: true,
          x: param.point.x,
          y: param.point.y,
          time: timeStr,
          pcr: pcrData?.value !== undefined ? pcrData.value.toFixed(4) : '-',
          oiChgPCR: oiChgPCRData?.value !== undefined ? oiChgPCRData.value.toFixed(4) : '-',
        });
      });

      console.log('Delta PCR dual-pane charts initialized successfully');
    }, 100);

    return () => {
      clearTimeout(timeoutId);
      if (upperChartRef.current) {
        upperChartRef.current.remove();
      }
      if (lowerChartRef.current) {
        lowerChartRef.current.remove();
      }
    };
  }, []);

  // Fetch data when modal becomes visible and auto-refresh every 1 minute
  useEffect(() => {
    if (!isVisible || !upperChartRef.current || !lowerChartRef.current) return;

    const fetchData = async (isInitialLoad = false) => {
      if (isInitialLoad) {
        setLoading(true);
      }
      setError(null);

      try {
        console.log('Fetching historical exposure with expiry:', expiry);
        const response = await api.getHistoricalExposure(expiry, 5000);
        console.log('Historical exposure response:', response);

        if (!response.success) {
          setError(response.error || 'Failed to fetch data');
          return;
        }

        const data = response.data;

        if (data.length === 0) {
          setError('No historical data available');
          return;
        }

        // Data indices:
        // [0] timestamp, [1] call_delta_oi, [2] put_delta_oi, [3] pcr, [4] oi_chg_pcr,
        // [5-7] gamma, [8-11] oi data, [12] delta_oi_pcr, [13-14] volume, [15] volume_pcr

        // Delta OI PCR data (index 12)
        const deltaOIPCRData = data.map((row: any[]) => ({
          time: row[0] as number,
          value: row[12] as number,
        }));

        // Volume PCR data (index 15)
        const volumePCRData = data.map((row: any[]) => ({
          time: row[0] as number,
          value: row[15] as number,
        }));

        // OI PCR data (index 3)
        const pcrData = data.map((row: any[]) => ({
          time: row[0] as number,
          value: row[3] as number,
        }));

        // OI Change PCR data (index 4)
        const oiChgPCRData = data.map((row: any[]) => ({
          time: row[0] as number,
          value: row[4] as number,
        }));

        // Update upper chart (Delta OI PCR and Volume PCR)
        if (deltaOIPCRSeriesRef.current) {
          deltaOIPCRSeriesRef.current.setData(deltaOIPCRData);
          deltaOIPCRSeriesRef.current.applyOptions({ visible: visibleSeries.deltaOIPCR });
        }
        if (volumePCRSeriesRef.current) {
          volumePCRSeriesRef.current.setData(volumePCRData);
          volumePCRSeriesRef.current.applyOptions({ visible: visibleSeries.volumePCR });
        }

        // Update lower chart (OI PCR and OI Change PCR)
        if (pcrSeriesRef.current) {
          pcrSeriesRef.current.setData(pcrData);
          pcrSeriesRef.current.applyOptions({ visible: visibleSeries.pcr });
        }
        if (oiChgPCRSeriesRef.current) {
          oiChgPCRSeriesRef.current.setData(oiChgPCRData);
          oiChgPCRSeriesRef.current.applyOptions({ visible: visibleSeries.oiChgPCR });
        }

        // Only fit content on initial load
        if (isInitialLoad) {
          upperChartRef.current?.timeScale().fitContent();
          lowerChartRef.current?.timeScale().fitContent();
        }
      } catch (err: any) {
        setError(err.message || 'Failed to fetch data');
      } finally {
        if (isInitialLoad) {
          setLoading(false);
        }
      }
    };

    // Initial fetch
    fetchData(true);

    // Auto-refresh every 1 minute
    const intervalId = setInterval(() => {
      fetchData(false);
    }, 60000);

    return () => {
      clearInterval(intervalId);
    };
  }, [isVisible, expiry]);

  // Handle window resize
  useEffect(() => {
    const handleResize = () => {
      if (upperChartRef.current && upperContainerRef.current) {
        upperChartRef.current.applyOptions({
          width: upperContainerRef.current.clientWidth,
          height: upperContainerRef.current.clientHeight,
        });
      }
      if (lowerChartRef.current && lowerContainerRef.current) {
        lowerChartRef.current.applyOptions({
          width: lowerContainerRef.current.clientWidth,
          height: lowerContainerRef.current.clientHeight,
        });
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Update series visibility
  useEffect(() => {
    if (deltaOIPCRSeriesRef.current) {
      deltaOIPCRSeriesRef.current.applyOptions({ visible: visibleSeries.deltaOIPCR });
    }
    if (volumePCRSeriesRef.current) {
      volumePCRSeriesRef.current.applyOptions({ visible: visibleSeries.volumePCR });
    }
    if (pcrSeriesRef.current) {
      pcrSeriesRef.current.applyOptions({ visible: visibleSeries.pcr });
    }
    if (oiChgPCRSeriesRef.current) {
      oiChgPCRSeriesRef.current.applyOptions({ visible: visibleSeries.oiChgPCR });
    }
  }, [visibleSeries]);

  // Resize charts when visibility changes
  useEffect(() => {
    if (isVisible) {
      setTimeout(() => {
        if (upperChartRef.current && upperContainerRef.current) {
          upperChartRef.current.applyOptions({
            width: upperContainerRef.current.clientWidth,
            height: upperContainerRef.current.clientHeight,
          });
          upperChartRef.current.timeScale().fitContent();
        }
        if (lowerChartRef.current && lowerContainerRef.current) {
          lowerChartRef.current.applyOptions({
            width: lowerContainerRef.current.clientWidth,
            height: lowerContainerRef.current.clientHeight,
          });
          lowerChartRef.current.timeScale().fitContent();
        }
      }, 50);
    }
  }, [isVisible]);

  return createPortal(
    <div
      style={{
        position: 'fixed',
        top: isVisible ? '50%' : '-9999px',
        left: '50%',
        transform: 'translate(-50%, -50%)',
        width: '85vw',
        height: '80vh',
        background: '#0a0a0a',
        border: '1px solid rgba(255, 255, 255, 0.2)',
        borderRadius: '8px',
        boxShadow: '0 20px 60px rgba(0, 0, 0, 0.8)',
        zIndex: 9999,
        opacity: isVisible ? 1 : 0,
        pointerEvents: isVisible ? 'auto' : 'none',
        transition: 'opacity 0.2s ease-in-out',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Header with Title and Controls */}
      <div
        style={{
          padding: '12px 16px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.1)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
          <h3 style={{ margin: 0, fontSize: '18px', fontWeight: '600', color: '#ffffff' }}>
            Historical PCR Analysis
          </h3>
          {expiries.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <label style={{ fontSize: '13px', color: '#9ca3af' }}>Expiry:</label>
              <div style={{ position: 'relative', display: 'inline-block' }}>
                <select
                  value={expiry}
                  onChange={(e) => setExpiry(e.target.value)}
                  style={{
                    background: '#1c1c1e',
                    border: '1px solid rgba(255, 255, 255, 0.2)',
                    borderRadius: '6px',
                    padding: '6px 30px 6px 12px',
                    fontSize: '13px',
                    color: '#ffffff',
                    cursor: 'pointer',
                    outline: 'none',
                    appearance: 'none',
                    WebkitAppearance: 'none',
                    MozAppearance: 'none' as never
                  }}
                >
                  {expiries.map((exp) => (
                    <option key={exp} value={exp}>
                      {exp}
                    </option>
                  ))}
                </select>
                <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke="#ffffff" strokeWidth="2" strokeLinecap="round"/>
                </svg>
              </div>
            </div>
          )}
        </div>

        {/* Series Visibility Controls */}
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '4px',
              fontSize: '12px',
              color: '#ffffff',
              cursor: 'pointer',
              padding: '4px 8px',
              background: visibleSeries.deltaOIPCR ? 'rgba(59, 130, 246, 0.2)' : 'rgba(255, 255, 255, 0.1)',
              borderRadius: '4px',
              border: '1px solid rgba(255, 255, 255, 0.2)',
            }}
          >
            <input
              type="checkbox"
              checked={visibleSeries.deltaOIPCR}
              onChange={(e) => setVisibleSeries({ ...visibleSeries, deltaOIPCR: e.target.checked })}
              style={{ cursor: 'pointer' }}
            />
            <span style={{ color: '#3b82f6' }}>●</span> Delta OI PCR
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
              background: visibleSeries.volumePCR ? 'rgba(236, 72, 153, 0.2)' : 'rgba(255, 255, 255, 0.1)',
              borderRadius: '4px',
              border: '1px solid rgba(255, 255, 255, 0.2)',
            }}
          >
            <input
              type="checkbox"
              checked={visibleSeries.volumePCR}
              onChange={(e) => setVisibleSeries({ ...visibleSeries, volumePCR: e.target.checked })}
              style={{ cursor: 'pointer' }}
            />
            <span style={{ color: '#ec4899' }}>●</span> Volume PCR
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
              background: visibleSeries.pcr ? 'rgba(245, 158, 11, 0.2)' : 'rgba(255, 255, 255, 0.1)',
              borderRadius: '4px',
              border: '1px solid rgba(255, 255, 255, 0.2)',
            }}
          >
            <input
              type="checkbox"
              checked={visibleSeries.pcr}
              onChange={(e) => setVisibleSeries({ ...visibleSeries, pcr: e.target.checked })}
              style={{ cursor: 'pointer' }}
            />
            <span style={{ color: '#f59e0b' }}>●</span> OI PCR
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
              background: visibleSeries.oiChgPCR ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255, 255, 255, 0.1)',
              borderRadius: '4px',
              border: '1px solid rgba(255, 255, 255, 0.2)',
            }}
          >
            <input
              type="checkbox"
              checked={visibleSeries.oiChgPCR}
              onChange={(e) => setVisibleSeries({ ...visibleSeries, oiChgPCR: e.target.checked })}
              style={{ cursor: 'pointer' }}
            />
            <span style={{ color: '#10b981' }}>●</span> OI Chg PCR
          </label>

          {/* Close button */}
          <button
            onClick={() => {
              setIsVisible(false);
              document.body.style.overflow = '';
              onClose?.();
            }}
            style={{
              background: 'rgba(255, 255, 255, 0.1)',
              border: '1px solid rgba(255, 255, 255, 0.2)',
              borderRadius: '6px',
              color: '#ffffff',
              padding: '6px 12px',
              cursor: 'pointer',
              fontSize: '14px',
              fontWeight: '500',
              marginLeft: '8px',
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
        </div>
      </div>

      {/* Charts Container */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        {/* Upper Pane - Delta OI PCR & Volume PCR */}
        <div style={{ flex: 1, position: 'relative', borderBottom: '1px solid rgba(255, 255, 255, 0.2)' }}>
          {/* Upper pane label */}
          <div
            style={{
              position: 'absolute',
              top: '8px',
              left: '12px',
              zIndex: 10,
              fontSize: '12px',
              color: '#9ca3af',
              background: 'rgba(10, 10, 10, 0.8)',
              padding: '2px 6px',
              borderRadius: '4px',
              pointerEvents: 'none',
            }}
          >
            Delta OI PCR & Volume PCR
          </div>
          {/* Upper pane floating tooltip */}
          {upperTooltip.visible && (
            <div
              style={{
                position: 'absolute',
                left: upperTooltip.x + 15,
                top: upperTooltip.y - 10,
                zIndex: 100,
                fontSize: '12px',
                background: 'rgba(20, 20, 20, 0.95)',
                padding: '8px 12px',
                borderRadius: '6px',
                border: '1px solid rgba(255, 255, 255, 0.2)',
                boxShadow: '0 4px 12px rgba(0, 0, 0, 0.5)',
                pointerEvents: 'none',
                whiteSpace: 'nowrap',
              }}
            >
              <div style={{ color: '#ffffff', marginBottom: '6px', fontWeight: 600, borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '4px' }}>
                {upperTooltip.time}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ color: '#3b82f6', fontSize: '14px' }}>●</span>
                  <span style={{ color: '#9ca3af' }}>Delta OI PCR:</span>
                  <span style={{ color: '#3b82f6', fontWeight: 600 }}>{upperTooltip.deltaOIPCR}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ color: '#ec4899', fontSize: '14px' }}>●</span>
                  <span style={{ color: '#9ca3af' }}>Volume PCR:</span>
                  <span style={{ color: '#ec4899', fontWeight: 600 }}>{upperTooltip.volumePCR}</span>
                </div>
              </div>
            </div>
          )}
          <div ref={upperContainerRef} style={{ width: '100%', height: '100%' }} />
        </div>

        {/* Lower Pane - OI PCR and OI Change PCR */}
        <div style={{ flex: 1, position: 'relative' }}>
          {/* Lower pane label */}
          <div
            style={{
              position: 'absolute',
              top: '8px',
              left: '12px',
              zIndex: 10,
              fontSize: '12px',
              color: '#9ca3af',
              background: 'rgba(10, 10, 10, 0.8)',
              padding: '2px 6px',
              borderRadius: '4px',
              pointerEvents: 'none',
            }}
          >
            OI PCR & OI Change PCR
          </div>
          {/* Lower pane floating tooltip */}
          {lowerTooltip.visible && (
            <div
              style={{
                position: 'absolute',
                left: lowerTooltip.x + 15,
                top: lowerTooltip.y - 10,
                zIndex: 100,
                fontSize: '12px',
                background: 'rgba(20, 20, 20, 0.95)',
                padding: '8px 12px',
                borderRadius: '6px',
                border: '1px solid rgba(255, 255, 255, 0.2)',
                boxShadow: '0 4px 12px rgba(0, 0, 0, 0.5)',
                pointerEvents: 'none',
                whiteSpace: 'nowrap',
              }}
            >
              <div style={{ color: '#ffffff', marginBottom: '6px', fontWeight: 600, borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '4px' }}>
                {lowerTooltip.time}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ color: '#f59e0b', fontSize: '14px' }}>●</span>
                  <span style={{ color: '#9ca3af' }}>OI PCR:</span>
                  <span style={{ color: '#f59e0b', fontWeight: 600 }}>{lowerTooltip.pcr}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ color: '#10b981', fontSize: '14px' }}>●</span>
                  <span style={{ color: '#9ca3af' }}>OI Chg PCR:</span>
                  <span style={{ color: '#10b981', fontWeight: 600 }}>{lowerTooltip.oiChgPCR}</span>
                </div>
              </div>
            </div>
          )}
          <div ref={lowerContainerRef} style={{ width: '100%', height: '100%' }} />
        </div>
      </div>

      {/* Loading indicator */}
      {loading && (
        <div
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 10001,
            background: 'rgba(0, 0, 0, 0.8)',
            padding: '20px 40px',
            borderRadius: '8px',
            color: '#ffffff',
          }}
        >
          Loading historical data...
        </div>
      )}

      {/* Error message */}
      {error && (
        <div
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 10001,
            background: 'rgba(255, 69, 58, 0.2)',
            border: '1px solid rgba(255, 69, 58, 0.5)',
            padding: '20px 40px',
            borderRadius: '8px',
            color: '#ff453a',
          }}
        >
          {error}
        </div>
      )}
    </div>,
    document.body
  );
});

DeltaPCRChartModal.displayName = 'DeltaPCRChartModal';

export default DeltaPCRChartModal;
