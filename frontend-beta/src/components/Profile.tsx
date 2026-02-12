import { useEffect, useState, useRef, useCallback } from 'react';
import Highcharts from 'highcharts/highstock';
import 'highcharts/modules/price-indicator';

interface ProfileProps {
  theme: 'light' | 'dark';
}

interface InstrumentConfig {
  instrument_key: string;
  expiry_dates: string[];
}

interface GexStrikeData {
  strike_price: number;
  call_gamma_exp: number;
  put_gamma_exp: number;
}

interface OiStrikeData {
  strike_price: number;
  call_oi: number;
  put_oi: number;
  call_oi_chg: number;
  put_oi_chg: number;
}

const extractUnderlyingName = (instrumentKey: string): string => {
  if (instrumentKey === 'NSE_INDEX|Nifty 50') return 'NIFTY';
  if (instrumentKey === 'NSE_INDEX|Nifty Bank') return 'BANKNIFTY';
  if (instrumentKey === 'NSE_INDEX|NIFTY FIN SERVICE') return 'FINNIFTY';
  if (instrumentKey === 'NSE_INDEX|NIFTY MID SELECT') return 'MIDCPNIFTY';
  if (instrumentKey === 'BSE_INDEX|SENSEX' || instrumentKey === 'BSE_INDEX|Sensex' || instrumentKey === 'BSE_INDEX|SENSEX 50') return 'SENSEX';
  const parts = instrumentKey.split('|');
  if (parts.length > 1) {
    let symbolPart = parts[1].trim();
    symbolPart = symbolPart.replace(/\s+\d+$/, '');
    symbolPart = symbolPart.replace(/\d+[A-Z]+$/, '');
    return symbolPart.toUpperCase().replace(/\s+/g, '');
  }
  return instrumentKey;
};

const getContractSize = (instrumentKey: string): number => {
  const upperKey = instrumentKey.toUpperCase();
  if (upperKey.includes('BANKNIFTY')) return 30;
  if (upperKey.includes('NIFTY')) return 65;
  if (upperKey.includes('SENSEX')) return 20;
  return 1;
};

const formatValue = (num: number): string => {
  const absNum = Math.abs(num);
  const sign = num < 0 ? '-' : '';
  if (absNum >= 10000000) return `${sign}${(absNum / 10000000).toFixed(1)}Cr`;
  if (absNum >= 100000) return `${sign}${(absNum / 100000).toFixed(1)}L`;
  if (absNum >= 1000) return `${sign}${(absNum / 1000).toFixed(1)}K`;
  return num.toFixed(0);
};

async function fetchCandlesForKey(instrumentKey: string, interval: string, from: number): Promise<{ candles: any[]; prevTimestamp: number | null }> {
  const apiUrl = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(instrumentKey)}&interval=${interval}&from=${from}&limit=500`;
  const response = await fetch(apiUrl);
  const data = await response.json();
  let allCandles = data.data?.data?.candles || data.data?.candles || [];
  const prevTimestamp = data.data?.data?.meta?.prevTimestamp || data.data?.meta?.prevTimestamp;
  let lastPrevTimestamp = prevTimestamp || null;
  if (prevTimestamp) {
    const apiUrlPrev = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(instrumentKey)}&interval=${interval}&from=${prevTimestamp}&limit=500`;
    const responsePrev = await fetch(apiUrlPrev);
    const dataPrev = await responsePrev.json();
    const prevCandles = dataPrev.data?.data?.candles || dataPrev.data?.candles || [];
    const newPrevTimestamp = dataPrev.data?.data?.meta?.prevTimestamp || dataPrev.data?.meta?.prevTimestamp;
    if (newPrevTimestamp) lastPrevTimestamp = newPrevTimestamp;
    if (prevCandles.length > 0) allCandles = [...prevCandles, ...allCandles];
  }
  return { candles: allCandles, prevTimestamp: lastPrevTimestamp };
}

function parseCandleData(candles: any[]): { ohlc: number[][]; volume: number[][] } {
  const ohlc: number[][] = [];
  const volume: number[][] = [];
  for (const candle of candles) {
    const timestamp = typeof candle[0] === 'string' ? new Date(candle[0]).getTime() : Number(candle[0]);
    ohlc.push([timestamp, Number(candle[1]), Number(candle[2]), Number(candle[3]), Number(candle[4])]);
    volume.push([timestamp, Number(candle[5]) || 0]);
  }
  ohlc.sort((a, b) => a[0] - b[0]);
  volume.sort((a, b) => a[0] - b[0]);
  return { ohlc, volume };
}

export default function Profile({ theme }: ProfileProps) {
  const [instruments, setInstruments] = useState<InstrumentConfig[]>([]);
  const [selectedInstrument, setSelectedInstrument] = useState<string>('');
  const [expiries, setExpiries] = useState<string[]>([]);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [interval, setIntervalState] = useState<string>('I1');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
  const [prevTimestamp, setPrevTimestamp] = useState<number | null>(null);
  const [gammaMode, setGammaMode] = useState<'1point' | '1percent'>('1percent');

  const [ohlcData, setOhlcData] = useState<number[][]>([]);
  const [volumeData, setVolumeData] = useState<number[][]>([]);
  const [gexData, setGexData] = useState<GexStrikeData[]>([]);
  const [oiProfileData, setOiProfileData] = useState<OiStrikeData[]>([]);
  const [underlyingPrice, setUnderlyingPrice] = useState<number>(0);
  const [hoverInfo, setHoverInfo] = useState<{
    strike: number;
    ceGex?: number;
    peGex?: number;
    callOi?: number;
    putOi?: number;
    callOiChg?: number;
    putOiChg?: number;
  } | null>(null);
  const [isPinned, setIsPinned] = useState(false);
  const tooltipRef = useRef<HTMLDivElement>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const chartInstanceRef = useRef<Highcharts.Chart | null>(null);
  const gexGroupRef = useRef<Highcharts.SVGElement | null>(null);
  const oiGroupRef = useRef<Highcharts.SVGElement | null>(null);
  const liveTickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const intervalStateRef = useRef<string>(interval);
  const selectedInstrumentRef = useRef<string>(selectedInstrument);

  const bgColor = theme === 'light' ? '#f9fafb' : '#0a0a0a';
  const cardBg = theme === 'light' ? '#ffffff' : '#0d0d0d';
  const borderColor = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.08)';
  const textColor = theme === 'light' ? '#000000' : '#ffffff';
  const subtleTextColor = theme === 'light' ? '#6b7280' : '#9ca3af';
  const inputBg = theme === 'light' ? '#ffffff' : '#1a1a1a';
  const inputBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.2)' : 'rgba(255, 255, 255, 0.1)';
  const chartBg = theme === 'light' ? '#ffffff' : '#0a0a0a';
  const gridColor = theme === 'light' ? 'rgba(0,0,0,0.04)' : 'rgba(255,255,255,0.04)';

  // Keep refs in sync for use inside setInterval closures
  useEffect(() => { intervalStateRef.current = interval; }, [interval]);
  useEffect(() => { selectedInstrumentRef.current = selectedInstrument; }, [selectedInstrument]);

  const handleInstrumentChange = (instrumentKey: string) => {
    setSelectedInstrument(instrumentKey);
    const instrument = instruments.find(inst => inst.instrument_key === instrumentKey);
    if (instrument) {
      setExpiries(instrument.expiry_dates);
      if (instrument.expiry_dates.length > 0) setSelectedExpiry(instrument.expiry_dates[0]);
    }
  };

  // Fetch instruments
  useEffect(() => {
    const fetchInstruments = async () => {
      try {
        const response = await fetch('http://localhost:8080/api/instruments/configs');
        const result = await response.json();
        if (result.success && result.data?.configs) {
          const configs: InstrumentConfig[] = result.data.configs;
          setInstruments(configs);
          if (configs.length > 0) {
            setSelectedInstrument(configs[0].instrument_key);
            setExpiries(configs[0].expiry_dates);
            if (configs[0].expiry_dates.length > 0) setSelectedExpiry(configs[0].expiry_dates[0]);
          }
        }
      } catch (err) {
        console.error('Profile - Error fetching instruments:', err);
        setError('Failed to load instruments');
      }
    };
    fetchInstruments();
  }, []);

  // Fetch candle data
  useEffect(() => {
    if (!selectedInstrument) return;
    const fetchCandles = async () => {
      setLoading(true);
      setError(null);
      try {
        const today = new Date();
        today.setHours(23, 59, 59, 999);
        const result = await fetchCandlesForKey(selectedInstrument, interval, today.getTime());
        if (result.candles.length > 0) {
          const { ohlc, volume } = parseCandleData(result.candles);
          setOhlcData(ohlc);
          setVolumeData(volume);
          setPrevTimestamp(result.prevTimestamp);
          setLastUpdate(new Date());
        } else {
          setError('No candle data returned');
          setOhlcData([]);
          setVolumeData([]);
        }
      } catch (err: any) {
        setError(err.message || 'Failed to fetch candle data');
      } finally {
        setLoading(false);
      }
    };
    fetchCandles();
  }, [selectedInstrument, interval]);

  // Live-tick: poll the latest candle every 5s and update the chart in-place
  useEffect(() => {
    if (liveTickRef.current) clearInterval(liveTickRef.current);

    liveTickRef.current = setInterval(async () => {
      const chart = chartInstanceRef.current;
      if (!chart || !selectedInstrumentRef.current) return;

      try {
        const now = new Date();
        now.setHours(23, 59, 59, 999);
        const apiUrl = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(selectedInstrumentRef.current)}&interval=${intervalStateRef.current}&from=${now.getTime()}&limit=2`;
        const response = await fetch(apiUrl);
        const data = await response.json();
        const candles: any[] = data.data?.data?.candles || data.data?.candles || [];
        if (candles.length === 0) return;

        const ohlcSeries = chart.get('ohlc') as Highcharts.Series | undefined;
        const volSeries = chart.get('volume') as Highcharts.Series | undefined;
        if (!ohlcSeries || !volSeries) return;

        const existingData = (ohlcSeries.options as any).data as number[][];
        if (!existingData || existingData.length === 0) return;

        for (const candle of candles) {
          const ts = typeof candle[0] === 'string' ? new Date(candle[0]).getTime() : Number(candle[0]);
          const o = Number(candle[1]), h = Number(candle[2]), l = Number(candle[3]), c = Number(candle[4]), v = Number(candle[5]) || 0;
          const lastPoint = existingData[existingData.length - 1];

          if (lastPoint[0] === ts) {
            // Same candle — update last point in-place
            existingData[existingData.length - 1] = [ts, o, h, l, c];
            ohlcSeries.setData(existingData, true, false, false);

            const volData = (volSeries.options as any).data as number[][];
            if (volData && volData.length > 0) {
              volData[volData.length - 1] = [ts, v];
              volSeries.setData(volData, true, false, false);
            }
          } else if (ts > lastPoint[0]) {
            // New candle — add point, shift=false to keep all history
            ohlcSeries.addPoint([ts, o, h, l, c], true, false, false);
            volSeries.addPoint([ts, v], true, false, false);
          }
        }
      } catch (_) {
        // silently ignore live-tick errors
      }
    }, 5000);

    return () => {
      if (liveTickRef.current) clearInterval(liveTickRef.current);
    };
  }, [selectedInstrument, interval]);

  // Fetch GEX + OI data
  const fetchGexOiData = useCallback(async () => {
    if (!selectedInstrument || !selectedExpiry) return;
    try {
      const underlying = extractUnderlyingName(selectedInstrument);
      const contractSize = getContractSize(selectedInstrument);
      const url = `http://localhost:8080/api/spread-data?expiry=${encodeURIComponent(selectedExpiry)}&underlying=${encodeURIComponent(underlying)}&gamma_mode=${gammaMode}`;
      const response = await fetch(url);
      const result = await response.json();
      if (!result.success || !Array.isArray(result.data) || result.data.length < 7) return;

      const pricesData = result.data[1];
      const oiResult = result.data[2];
      const gammaResult = result.data[5];

      if (pricesData?.underlying_prices) {
        const price = pricesData.underlying_prices[underlying];
        if (price) setUnderlyingPrice(price);
      }

      if (gammaResult?.gamma_exposure_data) {
        const gex: GexStrikeData[] = gammaResult.gamma_exposure_data.map((item: any) => ({
          strike_price: item.strike_price,
          call_gamma_exp: (item.call_gamma_exp || 0) * contractSize,
          put_gamma_exp: (item.put_gamma_exp || 0) * contractSize
        }));
        gex.sort((a, b) => a.strike_price - b.strike_price);
        setGexData(gex);
      }

      if (oiResult?.oi_data) {
        const oi: OiStrikeData[] = oiResult.oi_data.map((item: any) => ({
          strike_price: item.strike_price,
          call_oi: item.call_oi || 0,
          put_oi: item.put_oi || 0,
          call_oi_chg: item.call_oi_chg || 0,
          put_oi_chg: item.put_oi_chg || 0
        }));
        oi.sort((a, b) => a.strike_price - b.strike_price);
        setOiProfileData(oi);
      }
    } catch (err) {
      console.error('Profile - Error fetching GEX/OI data:', err);
    }
  }, [selectedInstrument, selectedExpiry, gammaMode]);

  useEffect(() => {
    fetchGexOiData();
    const timer = window.setInterval(fetchGexOiData, 5000);
    return () => window.clearInterval(timer);
  }, [fetchGexOiData]);

  const loadMoreCandles = async () => {
    if (!prevTimestamp || !selectedInstrument || loading) return;
    setLoading(true);
    try {
      const apiUrl = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(selectedInstrument)}&interval=${interval}&from=${prevTimestamp}&limit=500`;
      const response = await fetch(apiUrl);
      const data = await response.json();
      const olderCandles = data.data?.data?.candles || data.data?.candles || [];
      const newPrevTimestamp = data.data?.data?.meta?.prevTimestamp || data.data?.meta?.prevTimestamp || null;
      if (olderCandles.length > 0) {
        const { ohlc, volume } = parseCandleData(olderCandles);
        setOhlcData(prev => [...ohlc, ...prev]);
        setVolumeData(prev => [...volume, ...prev]);
        setPrevTimestamp(newPrevTimestamp);
      }
    } catch (err: any) {
      console.error('Profile - Error loading more candles:', err);
    } finally {
      setLoading(false);
    }
  };

  // Compute key GEX levels
  const computeKeyLevels = () => {
    if (gexData.length === 0) return { ceMaxGex: 0, peMaxGex: 0, flipZone: 0 };
    // CE Max GEX: strike where net GEX (call + put) is most positive
    // PE Max GEX: strike where net GEX (call + put) is most negative
    let ceMaxNet = -Infinity, ceMaxGexStrike = 0;
    let peMaxNet = Infinity, peMaxGexStrike = 0;
    for (const d of gexData) {
      const net = d.call_gamma_exp + d.put_gamma_exp;
      if (net > ceMaxNet) { ceMaxNet = net; ceMaxGexStrike = d.strike_price; }
      if (net < peMaxNet) { peMaxNet = net; peMaxGexStrike = d.strike_price; }
    }
    // Only show if the net values are meaningfully positive/negative
    if (ceMaxNet <= 0) ceMaxGexStrike = 0;
    if (peMaxNet >= 0) peMaxGexStrike = 0;
    let flipZone = 0;
    for (let i = 0; i < gexData.length - 1; i++) {
      const netCurr = gexData[i].call_gamma_exp + gexData[i].put_gamma_exp;
      const netNext = gexData[i + 1].call_gamma_exp + gexData[i + 1].put_gamma_exp;
      if ((netCurr <= 0 && netNext > 0) || (netCurr >= 0 && netNext < 0)) {
        const range = netNext - netCurr;
        const fraction = range !== 0 ? -netCurr / range : 0.5;
        flipZone = gexData[i].strike_price + fraction * (gexData[i + 1].strike_price - gexData[i].strike_price);
        break;
      }
    }
    return { ceMaxGex: ceMaxGexStrike, peMaxGex: peMaxGexStrike, flipZone: Math.round(flipZone) };
  };

  const keyLevels = computeKeyLevels();

  // Get visible strikes within price range
  const getVisibleStrikes = () => {
    if (!underlyingPrice || gexData.length === 0) return { gex: gexData, oi: oiProfileData };
    const range = underlyingPrice * 0.03;
    const min = underlyingPrice - range;
    const max = underlyingPrice + range;
    return {
      gex: gexData.filter(d => d.strike_price >= min && d.strike_price <= max),
      oi: oiProfileData.filter(d => d.strike_price >= min && d.strike_price <= max)
    };
  };

  const visibleData = getVisibleStrikes();

  // ============================================================
  // Draw GEX + OI bars using Highcharts renderer on the main chart
  // ============================================================
  const drawProfileBars = useCallback(() => {
    const chart = chartInstanceRef.current;
    if (!chart || !chart.yAxis || !chart.yAxis[0]) return;

    const renderer = chart.renderer;
    const yAxis = chart.yAxis[0]; // price Y axis
    const plotBox = (chart as any).plotBox || { x: 0, y: 0, width: 0, height: 0 };

    // Destroy previous groups
    if (gexGroupRef.current) { gexGroupRef.current.destroy(); gexGroupRef.current = null; }
    if (oiGroupRef.current) { oiGroupRef.current.destroy(); oiGroupRef.current = null; }

    if (visibleData.gex.length === 0 && visibleData.oi.length === 0) return;

    // Chart dimensions
    const chartWidth = chart.chartWidth;
    const plotRight = plotBox.x + plotBox.width;

    // GEX panel: from plotRight to plotRight + gexWidth
    // OI panel: from plotRight + gexWidth to chart right edge
    const rightSpace = chartWidth - plotRight - 50; // 50 for Y-axis labels
    if (rightSpace < 100) return; // not enough space

    const gexPanelWidth = rightSpace * 0.45;
    const oiPanelWidth = rightSpace * 0.45;
    const gapBetween = rightSpace * 0.05;
    const leftMargin = 30; // Space between price chart and profile

    const gexPanelX = plotRight + leftMargin;
    const oiPanelX = gexPanelX + gexPanelWidth + gapBetween;

    const gexGroup = renderer.g('gex-profile').attr({ zIndex: 6 }).add();
    const oiGroup = renderer.g('oi-profile').attr({ zIndex: 6 }).add();
    gexGroupRef.current = gexGroup;
    oiGroupRef.current = oiGroup;

    // Create clip path for the profile area to hide overflow
    const clipId = `profile-clip-${Date.now()}`;
    renderer.clipRect(plotBox.x, plotBox.y, chartWidth - plotBox.x, plotBox.height)
      .attr({ id: clipId })
      .add();
    gexGroup.attr({ 'clip-path': `url(#${clipId})` });
    oiGroup.attr({ 'clip-path': `url(#${clipId})` });

    // Get Y-axis extremes
    const yExtremes = yAxis.getExtremes();
    const yMin = yExtremes.min ?? 0;
    const yMax = yExtremes.max ?? 0;

    // Calculate bar height based on strike spacing
    const strikes = visibleData.gex.map(d => d.strike_price);
    const strikeGap = strikes.length > 1 ? strikes[1] - strikes[0] : 50;
    const barHeightPixels = Math.max(2, Math.min(12, Math.abs(
      (yAxis.toPixels(0, true) || 0) - (yAxis.toPixels(strikeGap, true) || 0)
    ) * 0.6));

    // --- Draw GEX bars ---
    if (visibleData.gex.length > 0) {
      // Find max GEX value for scaling
      let maxGexAbs = 0;
      for (const d of visibleData.gex) {
        maxGexAbs = Math.max(maxGexAbs, Math.abs(d.call_gamma_exp), Math.abs(d.put_gamma_exp));
      }
      if (maxGexAbs === 0) maxGexAbs = 1;

      const halfWidth = gexPanelWidth / 2;
      const gexCenterX = gexPanelX + halfWidth;

      // Panel title (rotated vertically)
      renderer.text('GEX', gexPanelX - 10, plotBox.y + plotBox.height / 2)
        .attr({ align: 'center', zIndex: 7, rotation: -90 })
        .css({ color: '#ffffff', fontSize: '11px', fontWeight: '800' })
        .add(gexGroup);

      // Center line
      renderer.path(['M', gexCenterX, plotBox.y + 8, 'L', gexCenterX, plotBox.y + plotBox.height])
        .attr({ stroke: theme === 'light' ? 'rgba(0,0,0,0.15)' : 'rgba(255,255,255,0.15)', 'stroke-width': 1, zIndex: 5 })
        .add(gexGroup);

      for (const d of visibleData.gex) {
        if (d.strike_price < yMin || d.strike_price > yMax) continue;
        const yPixel = yAxis.toPixels(d.strike_price, false);
        if (yPixel === undefined || isNaN(yPixel)) continue;

        // Call GEX bar (green, extends right from center)
        if (d.call_gamma_exp !== 0) {
          const barWidth = (d.call_gamma_exp / maxGexAbs) * halfWidth * 0.9;
          const absBarWidth = Math.abs(barWidth);
          if (absBarWidth > 0.5) {
            const callBar = renderer.rect(gexCenterX, yPixel - barHeightPixels / 2, absBarWidth, barHeightPixels)
              .attr({ fill: '#22c55e', opacity: 0.85, zIndex: 6 })
              .add(gexGroup);

            // Add tooltip
            callBar.attr({
              'class': 'gex-bar',
              title: `Strike: ${d.strike_price}\nCall GEX: ${formatValue(d.call_gamma_exp)}`
            });
            callBar.css({ cursor: 'pointer' });

            // Add click to pin/unpin tooltip
            callBar.on('click', function(event: any) {
              setIsPinned(prev => !prev);
              setHoverInfo({
                strike: d.strike_price,
                ceGex: d.call_gamma_exp,
                peGex: d.put_gamma_exp
              });

              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            // Add hover event for tooltip
            callBar.on('mouseover', function(event: any) {
              if (isPinned) return;
              setHoverInfo({
                strike: d.strike_price,
                ceGex: d.call_gamma_exp,
                peGex: d.put_gamma_exp
              });

              // Set initial position directly
              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            callBar.on('mousemove', function(event: any) {
              if (isPinned) return;
              // Update position directly on DOM - NO React state, NO delay
              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            callBar.on('mouseout', function() {
              if (isPinned) return;
              setHoverInfo(null);
            });

            // Add value label - larger values above bar, smaller below
            const isCallLarger = Math.abs(d.call_gamma_exp) > Math.abs(d.put_gamma_exp);
            const labelY = isCallLarger ? yPixel - 5 : yPixel + 12;
            const labelX = gexCenterX + absBarWidth + 5;
            renderer.text(formatValue(d.call_gamma_exp), labelX, labelY)
              .attr({ align: 'left', zIndex: 7 })
              .css({ color: '#ffffff', fontSize: '10px', fontWeight: '600' })
              .add(gexGroup);
          }
        }

        // Put GEX bar (red, extends left from center)
        if (d.put_gamma_exp !== 0) {
          const barWidth = (Math.abs(d.put_gamma_exp) / maxGexAbs) * halfWidth * 0.9;
          if (barWidth > 0.5) {
            const putBar = renderer.rect(gexCenterX - barWidth, yPixel - barHeightPixels / 2, barWidth, barHeightPixels)
              .attr({ fill: '#ef4444', opacity: 0.85, zIndex: 6 })
              .add(gexGroup);

            // Add tooltip
            putBar.attr({
              'class': 'gex-bar',
              title: `Strike: ${d.strike_price}\nPut GEX: ${formatValue(d.put_gamma_exp)}`
            });
            putBar.css({ cursor: 'pointer' });

            // Add click to pin/unpin tooltip
            putBar.on('click', function(event: any) {
              setIsPinned(prev => !prev);
              setHoverInfo({
                strike: d.strike_price,
                ceGex: d.call_gamma_exp,
                peGex: d.put_gamma_exp
              });

              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            // Add hover event for tooltip
            putBar.on('mouseover', function(event: any) {
              if (isPinned) return;
              setHoverInfo({
                strike: d.strike_price,
                ceGex: d.call_gamma_exp,
                peGex: d.put_gamma_exp
              });

              // Set initial position directly
              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            putBar.on('mousemove', function(event: any) {
              if (isPinned) return;
              // Update position directly on DOM - NO React state, NO delay
              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            putBar.on('mouseout', function() {
              if (isPinned) return;
              setHoverInfo(null);
            });

            // Add value label - larger values above bar, smaller below
            const isPutLarger = Math.abs(d.put_gamma_exp) > Math.abs(d.call_gamma_exp);
            const labelY = isPutLarger ? yPixel - 5 : yPixel + 12;
            const labelX = gexCenterX - barWidth - 5;
            renderer.text(formatValue(d.put_gamma_exp), labelX, labelY)
              .attr({ align: 'right', zIndex: 7 })
              .css({ color: '#ffffff', fontSize: '10px', fontWeight: '600' })
              .add(gexGroup);
          }
        }
      }

      // GEX axis labels (bottom) - rotated for readability
      renderer.text(formatValue(-maxGexAbs), gexPanelX + 2, plotBox.y + plotBox.height + 10)
        .attr({ rotation: -45 })
        .css({ color: 'rgba(255,255,255,0.85)', fontSize: '9px', fontWeight: '700' })
        .add(gexGroup);
      renderer.text('0', gexCenterX, plotBox.y + plotBox.height + 10)
        .attr({ align: 'center' })
        .css({ color: 'rgba(255,255,255,0.85)', fontSize: '9px', fontWeight: '700' })
        .add(gexGroup);
      renderer.text(formatValue(maxGexAbs), gexPanelX + gexPanelWidth - 2, plotBox.y + plotBox.height + 10)
        .attr({ align: 'right', rotation: -45 })
        .css({ color: 'rgba(255,255,255,0.85)', fontSize: '9px', fontWeight: '700' })
        .add(gexGroup);
    }

    // --- Draw OI bars ---
    if (visibleData.oi.length > 0) {
      let maxOiAbs = 0;
      for (const d of visibleData.oi) {
        maxOiAbs = Math.max(maxOiAbs, d.call_oi, d.put_oi);
      }
      if (maxOiAbs === 0) maxOiAbs = 1;

      const halfWidth = oiPanelWidth / 2;
      const oiCenterX = oiPanelX + halfWidth;

      // Panel title (rotated vertically)
      renderer.text('OI', oiPanelX - 10, plotBox.y + plotBox.height / 2)
        .attr({ align: 'center', zIndex: 7, rotation: -90 })
        .css({ color: '#ffffff', fontSize: '11px', fontWeight: '800' })
        .add(oiGroup);

      // Center line
      renderer.path(['M', oiCenterX, plotBox.y + 8, 'L', oiCenterX, plotBox.y + plotBox.height])
        .attr({ stroke: theme === 'light' ? 'rgba(0,0,0,0.15)' : 'rgba(255,255,255,0.15)', 'stroke-width': 1, zIndex: 5 })
        .add(oiGroup);

      for (const d of visibleData.oi) {
        if (d.strike_price < yMin || d.strike_price > yMax) continue;
        const yPixel = yAxis.toPixels(d.strike_price, false);
        if (yPixel === undefined || isNaN(yPixel)) continue;

        // Call OI bar (green, extends right from center)
        if (d.call_oi > 0) {
          const barWidth = (d.call_oi / maxOiAbs) * halfWidth * 0.9;
          if (barWidth > 0.5) {
            const callOiBar = renderer.rect(oiCenterX, yPixel - barHeightPixels / 2, barWidth, barHeightPixels)
              .attr({ fill: '#22c55e', opacity: 0.85, zIndex: 6 })
              .add(oiGroup);

            // Add tooltip
            callOiBar.attr({
              'class': 'oi-bar',
              title: `Strike: ${d.strike_price}\nCall OI: ${formatValue(d.call_oi)}\nCall OI Chg: ${formatValue(d.call_oi_chg)}`
            });
            callOiBar.css({ cursor: 'pointer' });

            // Add click to pin/unpin tooltip
            callOiBar.on('click', function(event: any) {
              setIsPinned(prev => !prev);
              setHoverInfo({
                strike: d.strike_price,
                callOi: d.call_oi,
                putOi: d.put_oi,
                callOiChg: d.call_oi_chg,
                putOiChg: d.put_oi_chg
              });

              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            // Add hover event for tooltip
            callOiBar.on('mouseover', function(event: any) {
              if (isPinned) return;
              setHoverInfo({
                strike: d.strike_price,
                callOi: d.call_oi,
                putOi: d.put_oi,
                callOiChg: d.call_oi_chg,
                putOiChg: d.put_oi_chg
              });

              // Set initial position directly
              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            callOiBar.on('mousemove', function(event: any) {
              if (isPinned) return;
              // Update position directly on DOM - NO React state, NO delay
              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            callOiBar.on('mouseout', function() {
              if (isPinned) return;
              setHoverInfo(null);
            });

            // Add value label - larger values above bar, smaller below
            const isCallOiLarger = d.call_oi > d.put_oi;
            const labelY = isCallOiLarger ? yPixel - 5 : yPixel + 12;
            const labelX = oiCenterX + barWidth + 5;
            renderer.text(formatValue(d.call_oi), labelX, labelY)
              .attr({ align: 'left', zIndex: 7 })
              .css({ color: '#ffffff', fontSize: '10px', fontWeight: '600' })
              .add(oiGroup);
          }
        }

        // Put OI bar (red, extends left from center)
        if (d.put_oi > 0) {
          const barWidth = (d.put_oi / maxOiAbs) * halfWidth * 0.9;
          if (barWidth > 0.5) {
            const putOiBar = renderer.rect(oiCenterX - barWidth, yPixel - barHeightPixels / 2, barWidth, barHeightPixels)
              .attr({ fill: '#ef4444', opacity: 0.85, zIndex: 6 })
              .add(oiGroup);

            // Add tooltip
            putOiBar.attr({
              'class': 'oi-bar',
              title: `Strike: ${d.strike_price}\nPut OI: ${formatValue(d.put_oi)}\nPut OI Chg: ${formatValue(d.put_oi_chg)}`
            });
            putOiBar.css({ cursor: 'pointer' });

            // Add click to pin/unpin tooltip
            putOiBar.on('click', function(event: any) {
              setIsPinned(prev => !prev);
              setHoverInfo({
                strike: d.strike_price,
                callOi: d.call_oi,
                putOi: d.put_oi,
                callOiChg: d.call_oi_chg,
                putOiChg: d.put_oi_chg
              });

              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            // Add hover event for tooltip
            putOiBar.on('mouseover', function(event: any) {
              if (isPinned) return;
              setHoverInfo({
                strike: d.strike_price,
                callOi: d.call_oi,
                putOi: d.put_oi,
                callOiChg: d.call_oi_chg,
                putOiChg: d.put_oi_chg
              });

              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            putOiBar.on('mousemove', function(event: any) {
              if (isPinned) return;
              if (tooltipRef.current && containerRef.current) {
                const rect = containerRef.current.getBoundingClientRect();
                const x = event.clientX - rect.left;
                const y = event.clientY - rect.top;
                tooltipRef.current.style.left = `${x + 15}px`;
                tooltipRef.current.style.top = `${y - 120}px`;
              }
            });

            putOiBar.on('mouseout', function() {
              if (isPinned) return;
              setHoverInfo(null);
            });

            // Add value label - larger values above bar, smaller below
            const isPutOiLarger = d.put_oi > d.call_oi;
            const labelY = isPutOiLarger ? yPixel - 5 : yPixel + 12;
            const labelX = oiCenterX - barWidth - 5;
            renderer.text(formatValue(d.put_oi), labelX, labelY)
              .attr({ align: 'right', zIndex: 7 })
              .css({ color: '#ffffff', fontSize: '10px', fontWeight: '600' })
              .add(oiGroup);
          }
        }
      }

      // OI axis labels (bottom) - rotated for readability
      renderer.text(formatValue(-maxOiAbs), oiPanelX + 2, plotBox.y + plotBox.height + 10)
        .attr({ rotation: -45 })
        .css({ color: 'rgba(255,255,255,0.85)', fontSize: '9px', fontWeight: '700' })
        .add(oiGroup);
      renderer.text('0', oiCenterX, plotBox.y + plotBox.height + 10)
        .attr({ align: 'center' })
        .css({ color: 'rgba(255,255,255,0.85)', fontSize: '9px', fontWeight: '700' })
        .add(oiGroup);
      renderer.text(formatValue(maxOiAbs), oiPanelX + oiPanelWidth - 2, plotBox.y + plotBox.height + 10)
        .attr({ align: 'right', rotation: -45 })
        .css({ color: 'rgba(255,255,255,0.85)', fontSize: '9px', fontWeight: '700' })
        .add(oiGroup);

      // Strike labels on far right - more prominent
      const visibleStrikes = visibleData.oi.filter(d => d.strike_price >= yMin && d.strike_price <= yMax);
      const labelStep = Math.max(1, Math.floor(visibleStrikes.length / 12));
      for (let i = 0; i < visibleStrikes.length; i += labelStep) {
        const d = visibleStrikes[i];
        const yPixel = yAxis.toPixels(d.strike_price, false);
        if (yPixel === undefined || isNaN(yPixel)) continue;
        renderer.text(String(d.strike_price), oiPanelX + oiPanelWidth + 8, yPixel + 4)
          .css({ color: '#ffffff', fontSize: '12px', fontWeight: '800' })
          .add(oiGroup);
      }
    }

    // --- Draw key level lines across the profile panels ---
    const drawKeyLine = (price: number, color: string, _label: string) => {
      if (price <= 0 || price < yMin || price > yMax) return;
      const yPixel = yAxis.toPixels(price, false);
      if (yPixel === undefined || isNaN(yPixel)) return;

      // Line spanning GEX and OI panels
      renderer.path(['M', gexPanelX, yPixel, 'L', oiPanelX + oiPanelWidth, yPixel])
        .attr({ stroke: color, 'stroke-width': 1, 'stroke-dasharray': '4,3', zIndex: 7, opacity: 0.7 })
        .add(gexGroup);
    };

    if (keyLevels.ceMaxGex > 0) drawKeyLine(keyLevels.ceMaxGex, '#ef4444', `CE: ${keyLevels.ceMaxGex}`);
    if (keyLevels.peMaxGex > 0) drawKeyLine(keyLevels.peMaxGex, '#22c55e', `PE: ${keyLevels.peMaxGex}`);
    if (keyLevels.flipZone > 0) drawKeyLine(keyLevels.flipZone, '#d946ef', `Flip: ${keyLevels.flipZone}`);
    if (underlyingPrice > 0) drawKeyLine(underlyingPrice, '#fbbf24', `CMP`);

  }, [visibleData, underlyingPrice, keyLevels, theme, subtleTextColor]);

  // Build plot lines for the price chart Y-axis
  const buildPricePlotLines = (): Highcharts.YAxisPlotLinesOptions[] => {
    const lines: Highcharts.YAxisPlotLinesOptions[] = [];
    if (underlyingPrice > 0) {
      lines.push({ value: underlyingPrice, color: '#fbbf24', dashStyle: 'Dash', width: 2, zIndex: 5,
        label: { text: `${underlyingPrice.toFixed(2)}`, align: 'right', style: { color: '#fbbf24', fontSize: '12px', fontWeight: '700', shapeRendering: 'crispEdges' }, y: -2 },
        className: 'crisp-plotline'
      });
    }
    if (keyLevels.ceMaxGex > 0) {
      lines.push({ value: keyLevels.ceMaxGex, color: '#ef4444', dashStyle: 'ShortDash', width: 1.5, zIndex: 4,
        label: { text: `CE Max GEX: ${keyLevels.ceMaxGex}`, align: 'left', style: { color: '#ef4444', fontSize: '11px', fontWeight: '700', shapeRendering: 'crispEdges' }, y: -2 },
        className: 'crisp-plotline'
      });
    }
    if (keyLevels.peMaxGex > 0) {
      lines.push({ value: keyLevels.peMaxGex, color: '#22c55e', dashStyle: 'ShortDash', width: 1.5, zIndex: 4,
        label: { text: `PE Max GEX: ${keyLevels.peMaxGex}`, align: 'left', style: { color: '#22c55e', fontSize: '11px', fontWeight: '700', shapeRendering: 'crispEdges' }, y: -2 },
        className: 'crisp-plotline'
      });
    }
    if (keyLevels.flipZone > 0) {
      lines.push({ value: keyLevels.flipZone, color: '#d946ef', dashStyle: 'ShortDash', width: 1.5, zIndex: 4,
        label: { text: `Flip Zone: ${keyLevels.flipZone}`, align: 'left', style: { color: '#d946ef', fontSize: '11px', fontWeight: '700', shapeRendering: 'crispEdges' }, y: -2 },
        className: 'crisp-plotline'
      });
    }
    return lines;
  };

  // Create/update the main Highcharts Stock chart
  useEffect(() => {
    if (!containerRef.current || ohlcData.length === 0) return;

    // Destroy previous
    if (chartInstanceRef.current) {
      chartInstanceRef.current.destroy();
      chartInstanceRef.current = null;
      gexGroupRef.current = null;
      oiGroupRef.current = null;
    }

    // Set global Highcharts options for crisp rendering and timezone
    Highcharts.setOptions({
      chart: {
        style: {
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
        }
      },
      lang: {
        thousandsSep: ','
      },
      time: {
        timezone: 'Asia/Kolkata' // Set timezone to IST (UTC+5:30)
      }
    });

    const chart = Highcharts.stockChart(containerRef.current, {
      chart: {
        backgroundColor: chartBg,
        height: containerRef.current.clientHeight || undefined,
        style: { fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' },
        marginRight: 650, // Reserve more space for GEX + OI panels on the right
        spacing: [10, 5, 20, 10],
        styledMode: false,
        animation: false, // Disable animation for crisper rendering
        zooming: { type: undefined }, // Disable drag-to-zoom so mouse drag pans instead
        panning: { enabled: true, type: 'x' },
        panKey: undefined,
        events: {
          redraw: function () {
            // Redraw profile bars when chart redraws (zoom, pan, resize)
            setTimeout(() => drawProfileBars(), 50);
          }
        }
      },
      title: { text: undefined },
      rangeSelector: {
        enabled: true,
        inputEnabled: false,
        buttonTheme: {
          fill: theme === 'light' ? '#e5e7eb' : '#1f2937',
          stroke: theme === 'light' ? '#d1d5db' : '#374151',
          style: { color: textColor },
          states: {
            hover: { fill: theme === 'light' ? '#d1d5db' : '#374151' },
            select: { fill: '#0a84ff', style: { color: '#ffffff' } }
          }
        },
        labelStyle: { color: subtleTextColor },
        buttons: [
          { type: 'hour', count: 1, text: '1H' },
          { type: 'hour', count: 4, text: '4H' },
          { type: 'day', count: 1, text: '1D' },
          { type: 'all', text: 'All' }
        ],
        selected: 2
      },
      navigator: {
        enabled: true,
        maskFill: theme === 'light' ? 'rgba(0,0,0,0.05)' : 'rgba(255,255,255,0.05)',
        outlineColor: borderColor,
        handles: {
          backgroundColor: theme === 'light' ? '#e5e7eb' : '#374151',
          borderColor: theme === 'light' ? '#9ca3af' : '#6b7280'
        },
        series: { color: '#0a84ff', lineWidth: 1 },
        xAxis: { labels: { style: { color: subtleTextColor } } }
      },
      scrollbar: { enabled: false },
      xAxis: {
        type: 'datetime',
        // Auto-scroll to show latest candle; overscroll adds right padding so the
        // last candle is never flush against the right edge after addPoint
        overscroll: (() => {
          const msPerCandle = interval === 'I1' ? 60000 : interval === 'I5' ? 300000 : interval === 'I15' ? 900000 : 1800000;
          return msPerCandle * 5; // ~5 candles of breathing room
        })(),
        // Default view: show last 4 hours worth of candles
        range: (() => {
          const msPerCandle = interval === 'I1' ? 60000 : interval === 'I5' ? 300000 : interval === 'I15' ? 900000 : 1800000;
          return msPerCandle * 240; // last 240 candles
        })(),
        labels: {
          style: {
            color: theme === 'light' ? '#6b7280' : '#9ca3af',
            fontSize: '10px',
            fontWeight: '400',
            textOutline: 'none'
          },
          useHTML: false
        },
        lineColor: borderColor,
        lineWidth: 1,
        tickColor: borderColor,
        tickWidth: 1,
        gridLineWidth: 0,
        crosshair: {
          color: theme === 'light' ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.1)',
          width: 1,
          snap: false
        }
      },
      yAxis: [
        {
          labels: {
            align: 'right',
            x: -3,
            style: {
              color: theme === 'light' ? '#1f2937' : '#e0e0e0',
              fontSize: '11px',
              fontWeight: '400',
              textOutline: 'none'
            },
            useHTML: false
          },
          title: { text: undefined },
          height: '85%',
          lineWidth: 1,
          lineColor: borderColor,
          gridLineColor: gridColor,
          gridLineWidth: 1,
          tickWidth: 1,
          tickColor: borderColor,
          plotLines: buildPricePlotLines(),
          resize: { enabled: true, lineColor: borderColor },
          crosshair: {
            width: 1,
            snap: false,
            color: theme === 'light' ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.1)'
          }
        },
        {
          labels: {
            align: 'right',
            x: -3,
            style: {
              color: theme === 'light' ? '#1f2937' : '#e0e0e0',
              fontSize: '10px',
              fontWeight: '400',
              textOutline: 'none'
            },
            useHTML: false
          },
          title: { text: 'Vol', style: { color: subtleTextColor, fontSize: '10px', fontWeight: '600' } },
          top: '87%',
          height: '13%',
          offset: 0,
          lineWidth: 1,
          lineColor: borderColor,
          gridLineColor: gridColor,
          gridLineWidth: 1,
          tickWidth: 1,
          tickColor: borderColor
        }
      ],
      tooltip: {
        split: true,
        backgroundColor: theme === 'light' ? '#ffffff' : '#1a1a1a',
        borderColor: borderColor,
        style: { color: textColor, fontSize: '11px' }
      },
      plotOptions: {
        candlestick: {
          color: '#ef4444',
          upColor: '#22c55e',
          lineColor: '#ef4444',
          upLineColor: '#22c55e',
          lineWidth: 1,
          states: {
            hover: {
              lineWidth: 1
            }
          },
          animation: false
        },
        column: {
          borderWidth: 0,
          animation: false
        },
        series: {
          animation: false,
          states: {
            hover: {
              enabled: true,
              lineWidthPlus: 0 // Prevent line width change on hover
            }
          }
        }
      },
      series: [
        {
          type: 'candlestick',
          name: selectedInstrument || 'Price',
          id: 'ohlc',
          data: ohlcData,
          yAxis: 0,
          tooltip: { valueDecimals: 2 },
          animation: false,
          lineWidth: 1,
          lastPrice: {
            enabled: true,
            label: {
              enabled: true,
              backgroundColor: '#ef4444',
              borderRadius: 3,
              padding: 4,
              style: { color: '#ffffff', fontSize: '11px', fontWeight: '700' }
            }
          }
        },
        {
          type: 'column',
          name: 'Volume',
          id: 'volume',
          data: volumeData,
          yAxis: 1,
          color: theme === 'light' ? 'rgba(10,132,255,0.4)' : 'rgba(10,132,255,0.5)',
          tooltip: { valueDecimals: 0 },
          animation: false,
          borderWidth: 0
        }
      ],
      credits: { enabled: false }
    });

    chartInstanceRef.current = chart;

    // Initial draw of profile bars
    setTimeout(() => drawProfileBars(), 200);

    return () => {
      if (chartInstanceRef.current) {
        chartInstanceRef.current.destroy();
        chartInstanceRef.current = null;
        gexGroupRef.current = null;
        oiGroupRef.current = null;
      }
    };
  }, [ohlcData, volumeData, theme, selectedInstrument]);

  // Redraw profile bars when GEX/OI data changes (without recreating the whole chart)
  useEffect(() => {
    if (chartInstanceRef.current) {
      // Update plot lines on the Y-axis
      const yAxis = chartInstanceRef.current.yAxis[0];
      if (yAxis) {
        // Remove existing plot lines
        while ((yAxis as any).plotLinesAndBands && (yAxis as any).plotLinesAndBands.length > 0) {
          yAxis.removePlotLine('cmp');
          yAxis.removePlotLine('cemax');
          yAxis.removePlotLine('pemax');
          yAxis.removePlotLine('flip');
          break;
        }
        // Add fresh ones
        if (underlyingPrice > 0) {
          yAxis.addPlotLine({ id: 'cmp', value: underlyingPrice, color: '#fbbf24', dashStyle: 'Dash', width: 2, zIndex: 5,
            label: { text: `${underlyingPrice.toFixed(2)}`, align: 'right', style: { color: '#fbbf24', fontSize: '12px', fontWeight: '700', shapeRendering: 'crispEdges' } },
            className: 'crisp-plotline'
          });
        }
        if (keyLevels.ceMaxGex > 0) {
          yAxis.addPlotLine({ id: 'cemax', value: keyLevels.ceMaxGex, color: '#ef4444', dashStyle: 'ShortDash', width: 1.5, zIndex: 4,
            label: { text: `CE Max GEX: ${keyLevels.ceMaxGex}`, align: 'left', style: { color: '#ef4444', fontSize: '11px', fontWeight: '700', shapeRendering: 'crispEdges' } },
            className: 'crisp-plotline'
          });
        }
        if (keyLevels.peMaxGex > 0) {
          yAxis.addPlotLine({ id: 'pemax', value: keyLevels.peMaxGex, color: '#22c55e', dashStyle: 'ShortDash', width: 1.5, zIndex: 4,
            label: { text: `PE Max GEX: ${keyLevels.peMaxGex}`, align: 'left', style: { color: '#22c55e', fontSize: '11px', fontWeight: '700', shapeRendering: 'crispEdges' } },
            className: 'crisp-plotline'
          });
        }
        if (keyLevels.flipZone > 0) {
          yAxis.addPlotLine({ id: 'flip', value: keyLevels.flipZone, color: '#d946ef', dashStyle: 'ShortDash', width: 1.5, zIndex: 4,
            label: { text: `Flip Zone: ${keyLevels.flipZone}`, align: 'left', style: { color: '#d946ef', fontSize: '11px', fontWeight: '700', shapeRendering: 'crispEdges' } },
            className: 'crisp-plotline'
          });
        }
      }
      drawProfileBars();
    }
  }, [visibleData, underlyingPrice, keyLevels, drawProfileBars]);

  return (
    <>
      {/* CSS for crisp text rendering */}
      <style>{`
        .highcharts-axis-labels text,
        .highcharts-yaxis-labels text,
        .highcharts-xaxis-labels text {
          -webkit-font-smoothing: antialiased !important;
          -moz-osx-font-smoothing: grayscale !important;
          text-rendering: optimizeLegibility !important;
          shape-rendering: crispEdges !important;
        }

        .highcharts-yaxis-labels text {
          font-weight: 400 !important;
          font-size: 11px !important;
        }

        .highcharts-xaxis-labels text {
          font-weight: 400 !important;
          font-size: 10px !important;
        }

        .crisp-plotline {
          shape-rendering: crispEdges !important;
        }

        .crisp-plotline text {
          -webkit-font-smoothing: antialiased !important;
          -moz-osx-font-smoothing: grayscale !important;
          text-rendering: optimizeLegibility !important;
        }
      `}</style>

      <div style={{
        padding: '0',
        height: 'calc(100vh - 50px)',
        marginTop: '50px',
        background: bgColor,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden'
      }}>
      {/* Header Controls */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '0.5rem 1rem',
        background: cardBg,
        borderBottom: `1px solid ${borderColor}`,
        flexShrink: 0
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <h2 style={{ fontSize: '14px', fontWeight: '600', color: textColor, margin: 0 }}>GEX Profile</h2>
          {underlyingPrice > 0 && (
            <span style={{
              fontSize: '11px', fontWeight: '700', color: '#fbbf24',
              background: 'rgba(251, 191, 36, 0.15)', padding: '2px 8px',
              borderRadius: '4px', border: '1px solid rgba(251, 191, 36, 0.3)'
            }}>
              {underlyingPrice.toFixed(2)}
            </span>
          )}
          {keyLevels.ceMaxGex > 0 && <span style={{ fontSize: '10px', color: '#ef4444', fontWeight: '500' }}>CE Max: {keyLevels.ceMaxGex}</span>}
          {keyLevels.flipZone > 0 && <span style={{ fontSize: '10px', color: '#d946ef', fontWeight: '500' }}>Flip: {keyLevels.flipZone}</span>}
          {keyLevels.peMaxGex > 0 && <span style={{ fontSize: '10px', color: '#22c55e', fontWeight: '500' }}>PE Max: {keyLevels.peMaxGex}</span>}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          {/* Instrument */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <label style={{ fontSize: '10px', color: subtleTextColor, fontWeight: '500' }}>Instrument</label>
            <div style={{ position: 'relative', display: 'inline-block' }}>
              <select value={selectedInstrument} onChange={(e) => handleInstrumentChange(e.target.value)}
                style={{ padding: '6px 28px 6px 10px', background: inputBg, border: `1px solid ${inputBorder}`, borderRadius: '4px', color: textColor, fontSize: '12px', fontWeight: '500', cursor: 'pointer', outline: 'none', minWidth: '150px', appearance: 'none' as const, WebkitAppearance: 'none' as const, MozAppearance: 'none' as never }}>
                {instruments.map((inst) => <option key={inst.instrument_key} value={inst.instrument_key}>{inst.instrument_key}</option>)}
              </select>
              <svg style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M6 9l6 6 6-6" stroke={textColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </div>
          </div>
          {/* Expiry */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <label style={{ fontSize: '10px', color: subtleTextColor, fontWeight: '500' }}>Expiry</label>
            <div style={{ position: 'relative', display: 'inline-block' }}>
              <select value={selectedExpiry} onChange={(e) => setSelectedExpiry(e.target.value)}
                style={{ padding: '6px 28px 6px 10px', background: inputBg, border: `1px solid ${inputBorder}`, borderRadius: '4px', color: textColor, fontSize: '12px', fontWeight: '500', cursor: 'pointer', outline: 'none', minWidth: '130px', appearance: 'none' as const, WebkitAppearance: 'none' as const, MozAppearance: 'none' as never }}>
                {expiries.map((expiry) => <option key={expiry} value={expiry}>{expiry}</option>)}
              </select>
              <svg style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M6 9l6 6 6-6" stroke={textColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </div>
          </div>
          {/* Interval */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <label style={{ fontSize: '10px', color: subtleTextColor, fontWeight: '500' }}>Interval</label>
            <div style={{ position: 'relative', display: 'inline-block' }}>
              <select value={interval} onChange={(e) => setIntervalState(e.target.value)}
                style={{ padding: '6px 28px 6px 10px', background: inputBg, border: `1px solid ${inputBorder}`, borderRadius: '4px', color: textColor, fontSize: '12px', fontWeight: '500', cursor: 'pointer', outline: 'none', minWidth: '80px', appearance: 'none' as const, WebkitAppearance: 'none' as const, MozAppearance: 'none' as never }}>
                <option value="I1">1m</option>
                <option value="I5">5m</option>
                <option value="I15">15m</option>
                <option value="I30">30m</option>
              </select>
              <svg style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M6 9l6 6 6-6" stroke={textColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
            </div>
          </div>
          {/* Gamma Mode */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <label style={{ fontSize: '10px', color: subtleTextColor, fontWeight: '500' }}>Gamma</label>
            <div style={{ display: 'flex', gap: '2px' }}>
              {(['1percent', '1point'] as const).map(mode => (
                <button key={mode} onClick={() => setGammaMode(mode)} style={{
                  padding: '5px 8px',
                  background: gammaMode === mode ? 'rgba(10, 132, 255, 0.2)' : theme === 'light' ? 'rgba(0,0,0,0.03)' : 'rgba(255,255,255,0.05)',
                  border: gammaMode === mode ? '1px solid rgba(10, 132, 255, 0.4)' : `1px solid ${inputBorder}`,
                  borderRadius: '4px', color: gammaMode === mode ? '#0a84ff' : subtleTextColor, fontSize: '10px', fontWeight: '500', cursor: 'pointer'
                }}>
                  {mode === '1percent' ? '1%' : '1pt'}
                </button>
              ))}
            </div>
          </div>
          {/* Load More */}
          {prevTimestamp && !loading && (
            <button onClick={loadMoreCandles} style={{
              padding: '6px 12px', background: 'rgba(10, 132, 255, 0.15)', border: '1px solid rgba(10, 132, 255, 0.3)',
              borderRadius: '4px', color: '#0a84ff', fontSize: '11px', fontWeight: '500', cursor: 'pointer', marginTop: '14px'
            }}>Load More</button>
          )}
          <div style={{ marginTop: '14px' }}>
            {loading && <span style={{ fontSize: '11px', color: '#0a84ff' }}>Loading...</span>}
            {error && <span style={{ fontSize: '11px', color: '#ef4444' }}>{error}</span>}
            {lastUpdate && !loading && !error && <span style={{ fontSize: '11px', color: subtleTextColor }}>{ohlcData.length} candles</span>}
          </div>
        </div>
      </div>

      {/* Single unified chart container */}
      <div style={{ flex: 1, minHeight: 0, background: chartBg, position: 'relative' }}>
        {ohlcData.length > 0 ? (
          <>
            <div ref={containerRef} style={{ height: '100%', width: '100%' }} />
            {/* Hover info tooltip overlay */}
            {hoverInfo && (
              <div ref={tooltipRef} style={{
                position: 'absolute',
                left: '0px',
                top: '0px',
                background: theme === 'light' ? 'rgba(255, 255, 255, 0.98)' : 'rgba(26, 26, 26, 0.98)',
                border: `2px solid ${borderColor}`,
                borderRadius: '8px',
                padding: '12px 16px',
                zIndex: 9999,
                boxShadow: '0 8px 24px rgba(0, 0, 0, 0.3)',
                minWidth: '200px',
                pointerEvents: 'none'
              }}>
                <div style={{
                  fontSize: '14px',
                  fontWeight: '700',
                  color: theme === 'light' ? '#000000' : '#ffffff',
                  marginBottom: '8px'
                }}>
                  {hoverInfo.strike.toLocaleString()}
                </div>

                {/* GEX Data */}
                {hoverInfo.ceGex !== undefined && hoverInfo.peGex !== undefined && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                      <div style={{
                        width: '8px',
                        height: '8px',
                        borderRadius: '50%',
                        background: '#22c55e'
                      }} />
                      <span style={{
                        fontSize: '11px',
                        fontWeight: '600',
                        color: theme === 'light' ? '#374151' : '#d1d5db'
                      }}>
                        CE GEX: {formatValue(hoverInfo.ceGex)}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                      <div style={{
                        width: '8px',
                        height: '8px',
                        borderRadius: '50%',
                        background: '#ef4444'
                      }} />
                      <span style={{
                        fontSize: '11px',
                        fontWeight: '600',
                        color: theme === 'light' ? '#374151' : '#d1d5db'
                      }}>
                        PE GEX: {formatValue(hoverInfo.peGex)}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <div style={{
                        width: '8px',
                        height: '8px',
                        borderRadius: '50%',
                        background: '#d946ef'
                      }} />
                      <span style={{
                        fontSize: '11px',
                        fontWeight: '600',
                        color: theme === 'light' ? '#374151' : '#d1d5db'
                      }}>
                        Net GEX: {formatValue(hoverInfo.ceGex + hoverInfo.peGex)}
                      </span>
                    </div>
                  </>
                )}

                {/* OI Data */}
                {hoverInfo.callOi !== undefined && hoverInfo.putOi !== undefined && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                      <div style={{
                        width: '8px',
                        height: '8px',
                        borderRadius: '50%',
                        background: '#22c55e'
                      }} />
                      <span style={{
                        fontSize: '11px',
                        fontWeight: '600',
                        color: theme === 'light' ? '#374151' : '#d1d5db'
                      }}>
                        Call OI: {formatValue(hoverInfo.callOi)}
                        {hoverInfo.callOiChg !== undefined && (
                          <span style={{
                            color: hoverInfo.callOiChg >= 0 ? '#22c55e' : '#ef4444',
                            marginLeft: '6px'
                          }}>
                            ({hoverInfo.callOiChg >= 0 ? '+' : ''}{formatValue(hoverInfo.callOiChg)})
                          </span>
                        )}
                      </span>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <div style={{
                        width: '8px',
                        height: '8px',
                        borderRadius: '50%',
                        background: '#ef4444'
                      }} />
                      <span style={{
                        fontSize: '11px',
                        fontWeight: '600',
                        color: theme === 'light' ? '#374151' : '#d1d5db'
                      }}>
                        Put OI: {formatValue(hoverInfo.putOi)}
                        {hoverInfo.putOiChg !== undefined && (
                          <span style={{
                            color: hoverInfo.putOiChg >= 0 ? '#22c55e' : '#ef4444',
                            marginLeft: '6px'
                          }}>
                            ({hoverInfo.putOiChg >= 0 ? '+' : ''}{formatValue(hoverInfo.putOiChg)})
                          </span>
                        )}
                      </span>
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', minHeight: '400px', color: subtleTextColor, fontSize: '13px' }}>
            {loading ? 'Loading candle data...' : 'Select an instrument to view chart'}
          </div>
        )}
      </div>
      </div>
    </>
  );
}
