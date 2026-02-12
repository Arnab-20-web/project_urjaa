import { useEffect, useRef, useImperativeHandle, forwardRef, useState } from 'react';
import { createChart, LineData, LineSeries } from 'lightweight-charts';

export interface TradingViewChartRef {
  show: () => void;
  hide: () => void;
  updateData: (callData: LineData[], putData: LineData[], strikePrice?: number, expiry?: string, straddleOIData?: any[]) => void;
}

interface TradingViewChartProps {
  onClose?: () => void;
}

const TradingViewChart = forwardRef<TradingViewChartRef, TradingViewChartProps>(
  ({ onClose }, ref) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const chartRef = useRef<any>(null);
    const callSeriesRef = useRef<any>(null);
    const putSeriesRef = useRef<any>(null);
    const straddleLTPSeriesRef = useRef<any>(null);
    const oiSeriesRef = useRef<any>(null);
    const isVisibleRef = useRef(false);
    const chartWorkerRef = useRef<Worker | null>(null);
    const [strikePrice, setStrikePrice] = useState<number | null>(null);
    const [expiry, setExpiry] = useState<string>('');
    const [visibleSeries, setVisibleSeries] = useState({
      call: true,
      put: true,
      straddleLTP: true,
      straddleOI: true,
    });

    useEffect(() => {
      if (!containerRef.current) return;

      // Initialize chart worker
      chartWorkerRef.current = new Worker(new URL('../workers/chart.worker.ts', import.meta.url), {
        type: 'module'
      });

      // Create chart once and keep it alive forever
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
        // Force Tooltip & Crosshair to IST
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
        // Force X-Axis Labels to IST
        timeScale: {
          borderColor: 'rgba(255, 255, 255, 0.2)',
          timeVisible: true,
          secondsVisible: false,
          tickMarkFormatter: (timestamp: number) => {
            // Create a date object in IST
            const date = new Date(timestamp * 1000);

            // Format just the time (HH:mm) for the bottom axis
            return date.toLocaleTimeString('en-IN', {
              timeZone: 'Asia/Kolkata',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            });
          },
        },
        // Fix for high-DPI displays - enables auto-scaling for crisp rendering
        autoSize: true,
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

      // Add line series for Call option (right scale)
      const callLineSeries = chart.addSeries(LineSeries, {
        color: '#10b981',
        lineWidth: 2,
        title: 'Call',
        priceScaleId: 'right',
      });

      // Add line series for Put option (right scale)
      const putLineSeries = chart.addSeries(LineSeries, {
        color: '#ef4444',
        lineWidth: 2,
        title: 'Put',
        priceScaleId: 'right',
      });

      // Add line series for Straddle LTP (right scale)
      const straddleLTPLineSeries = chart.addSeries(LineSeries, {
        color: '#f59e0b',
        lineWidth: 3,
        title: 'Straddle LTP',
        priceScaleId: 'right',
      });

      // Add line series for Straddle OI (left scale)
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

      chartRef.current = chart;
      callSeriesRef.current = callLineSeries;
      putSeriesRef.current = putLineSeries;
      straddleLTPSeriesRef.current = straddleLTPLineSeries;
      oiSeriesRef.current = oiLineSeries;

      // Handle window resize - autoSize will handle dimension updates automatically
      const handleResize = () => {
        if (chartRef.current) {
          // Force a redraw to ensure crisp rendering
          chartRef.current.timeScale().fitContent();
        }
      };

      window.addEventListener('resize', handleResize);

      return () => {
        window.removeEventListener('resize', handleResize);
        chartWorkerRef.current?.terminate();
        chart.remove();
      };
    }, []);

    // Expose methods to parent via ref
    useImperativeHandle(ref, () => ({
      show: () => {
        isVisibleRef.current = true;
        if (containerRef.current) {
          containerRef.current.style.opacity = '1';
          containerRef.current.style.pointerEvents = 'auto';
        }
        // Prevent body scroll
        document.body.style.overflow = 'hidden';

        // Force chart to resize and redraw for crisp rendering after visibility change
        if (chartRef.current) {
          setTimeout(() => {
            chartRef.current?.timeScale().fitContent();
          }, 0);
        }
      },
      hide: () => {
        isVisibleRef.current = false;
        if (containerRef.current) {
          containerRef.current.style.opacity = '0';
          containerRef.current.style.pointerEvents = 'none';
        }
        // Restore body scroll
        document.body.style.overflow = '';
      },
      updateData: (callData: LineData[], putData: LineData[], strike?: number, exp?: string, straddleOIData?: any[]) => {
        if (callSeriesRef.current && callData.length > 0) {
          callSeriesRef.current.setData(callData);
          callSeriesRef.current.applyOptions({ visible: visibleSeries.call });
        }
        if (putSeriesRef.current && putData.length > 0) {
          putSeriesRef.current.setData(putData);
          putSeriesRef.current.applyOptions({ visible: visibleSeries.put });
        }

        // Process straddle data (OI and LTP) using worker if provided
        if (straddleOIData && straddleOIData.length > 0 && chartWorkerRef.current) {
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
    }));

    // Update series visibility when visibleSeries changes
    useEffect(() => {
      if (callSeriesRef.current) {
        callSeriesRef.current.applyOptions({ visible: visibleSeries.call });
      }
      if (putSeriesRef.current) {
        putSeriesRef.current.applyOptions({ visible: visibleSeries.put });
      }
      if (straddleLTPSeriesRef.current) {
        straddleLTPSeriesRef.current.applyOptions({ visible: visibleSeries.straddleLTP });
      }
      if (oiSeriesRef.current) {
        oiSeriesRef.current.applyOptions({ visible: visibleSeries.straddleOI });
      }
    }, [visibleSeries]);

    const handleClose = () => {
      isVisibleRef.current = false;
      if (containerRef.current) {
        containerRef.current.style.opacity = '0';
        containerRef.current.style.pointerEvents = 'none';
      }
      // Restore body scroll
      document.body.style.overflow = '';
      onClose?.();
    };

    return (
      <div
        ref={containerRef}
        style={{
          position: 'fixed',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%) translateZ(0)',
          width: '80vw',
          height: '70vh',
          background: '#0a0a0a',
          border: '1px solid rgba(255, 255, 255, 0.2)',
          borderRadius: '8px',
          zIndex: 9999,
          opacity: 0,
          pointerEvents: 'none',
          transition: 'opacity 0.2s ease-in-out',
          boxShadow: '0 20px 60px rgba(0, 0, 0, 0.8)',
          willChange: 'transform',
          backfaceVisibility: 'hidden' as const,
          WebkitFontSmoothing: 'subpixel-antialiased' as const,
        }}
      >
        {/* Chart Title and Controls */}
        {strikePrice !== null && (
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
            </div>
          </div>
        )}

        {/* Close button */}
        <button
          onClick={handleClose}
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
      </div>
    );
  }
);

TradingViewChart.displayName = 'TradingViewChart';

export default TradingViewChart;
