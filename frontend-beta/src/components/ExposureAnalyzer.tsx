import { useEffect, useState, useRef } from 'react';
import * as am5 from '@amcharts/amcharts5';
import * as am5xy from '@amcharts/amcharts5/xy';
import am5themes_Dark from '@amcharts/amcharts5/themes/Dark';

interface ExposureAnalyzerProps {
  theme: 'light' | 'dark';
}

interface ExposureData {
  strike_price: number;
  call_gamma_exposure: number;
  put_gamma_exposure: number;
  net_gamma_exposure: number;
  call_delta_oi: number;
  put_delta_oi: number;
}

interface InstrumentConfig {
  instrument_key: string;
  expiry_dates: string[];
}

// Helper function to format numbers in Lakh/Cr
const formatValue = (num: number): string => {
  const absNum = Math.abs(num);
  const sign = num < 0 ? '-' : '';
  if (absNum >= 10000000) {
    return `${sign}${(absNum / 10000000).toFixed(2)} Cr`;
  } else if (absNum >= 100000) {
    return `${sign}${(absNum / 100000).toFixed(2)} L`;
  } else if (absNum >= 1000) {
    return `${sign}${(absNum / 1000).toFixed(2)} K`;
  }
  return num.toLocaleString('en-IN');
};

// Helper function to extract underlying name from instrument key
// This should match the backend logic in store.extractUnderlyingName
const extractUnderlyingName = (instrumentKey: string): string => {
  // Handle Upstox common patterns
  if (instrumentKey === 'NSE_INDEX|Nifty 50') {
    return 'NIFTY';
  }
  if (instrumentKey === 'NSE_INDEX|Nifty Bank') {
    return 'BANKNIFTY';
  }
  if (instrumentKey === 'NSE_INDEX|NIFTY FIN SERVICE') {
    return 'FINNIFTY';
  }
  if (instrumentKey === 'NSE_INDEX|NIFTY MID SELECT') {
    return 'MIDCPNIFTY';
  }
  if (instrumentKey === 'BSE_INDEX|SENSEX' || instrumentKey === 'BSE_INDEX|Sensex' || instrumentKey === 'BSE_INDEX|SENSEX 50') {
    return 'SENSEX';
  }

  // Generic extraction for other patterns
  const parts = instrumentKey.split('|');
  if (parts.length > 1) {
    let symbolPart = parts[1].trim();
    // Remove trailing numbers like " 50"
    symbolPart = symbolPart.replace(/\s+\d+$/, '');
    // Remove date suffixes like "25FEB"
    symbolPart = symbolPart.replace(/\d+[A-Z]+$/, '');
    return symbolPart.toUpperCase().replace(/\s+/g, '');
  }

  return instrumentKey;
};

// Helper function to get contract size based on instrument
const getContractSize = (instrumentKey: string): number => {
  const upperKey = instrumentKey.toUpperCase();
  if (upperKey.includes('BANKNIFTY')) {
    return 30;
  } else if (upperKey.includes('NIFTY')) {
    return 65;
  } else if (upperKey.includes('SENSEX')) {
    return 20;
  }
  return 1; // Default
};

export default function ExposureAnalyzer({ theme }: ExposureAnalyzerProps) {
  const [exposureData, setExposureData] = useState<ExposureData[]>([]);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
  const [instruments, setInstruments] = useState<InstrumentConfig[]>([]);
  const [selectedInstrument, setSelectedInstrument] = useState<string>('');
  const [expiries, setExpiries] = useState<string[]>([]);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [gammaExposureMode, setGammaExposureMode] = useState<'1point' | '1percent'>('1percent');
  const [contractSize, setContractSize] = useState<number>(1);

  // Chart refs
  const gammaChartRef = useRef<HTMLDivElement>(null);
  const deltaOiChartRef = useRef<HTMLDivElement>(null);

  // Chart root refs
  const gammaRootRef = useRef<am5.Root | null>(null);
  const deltaOiRootRef = useRef<am5.Root | null>(null);

  // Chart series refs for data updates
  const gammaSeriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; net: am5xy.ColumnSeries | null; xAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, net: null, xAxis: null });
  const deltaOiSeriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; xAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, xAxis: null });

  // Theme-aware colors
  const bgColor = theme === 'light' ? '#f9fafb' : '#0a0a0a';
  const cardBg = theme === 'light' ? '#ffffff' : 'rgba(255, 255, 255, 0.03)';
  const borderColor = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.08)';
  const textColor = theme === 'light' ? 0x000000 : 0xffffff;
  const subtleTextColor = theme === 'light' ? '#6b7280' : '#9ca3af';
  const inputBg = theme === 'light' ? '#ffffff' : '#1a1a1a';
  const inputBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.2)' : 'rgba(255, 255, 255, 0.1)';

  // Handle instrument selection change
  const handleInstrumentChange = (instrumentKey: string) => {
    console.log('Instrument changed to:', instrumentKey);
    setSelectedInstrument(instrumentKey);

    // Find the selected instrument's expiry dates
    const instrument = instruments.find(inst => inst.instrument_key === instrumentKey);
    if (instrument) {
      setExpiries(instrument.expiry_dates);

      // Auto-select first expiry
      if (instrument.expiry_dates.length > 0) {
        setSelectedExpiry(instrument.expiry_dates[0]);
      }

      // Set contract size based on instrument
      const size = getContractSize(instrumentKey);
      setContractSize(size);

      console.log('Updated expiries:', instrument.expiry_dates);
      console.log('Contract size:', size);
    }
  };

  // Fetch instruments configurations
  useEffect(() => {
    const fetchInstruments = async () => {
      try {
        const response = await fetch('http://localhost:8080/api/instruments/configs');
        const result = await response.json();

        console.log('Instrument configs received:', result);

        if (result.success && result.data && result.data.configs) {
          const configs: InstrumentConfig[] = result.data.configs;
          setInstruments(configs);

          // Auto-select first instrument
          if (configs.length > 0) {
            const firstInstrument = configs[0];
            setSelectedInstrument(firstInstrument.instrument_key);
            setExpiries(firstInstrument.expiry_dates);

            // Auto-select first expiry
            if (firstInstrument.expiry_dates.length > 0) {
              setSelectedExpiry(firstInstrument.expiry_dates[0]);
            }

            // Set contract size
            const size = getContractSize(firstInstrument.instrument_key);
            setContractSize(size);

            console.log('Auto-selected instrument:', firstInstrument.instrument_key);
            console.log('Available expiries:', firstInstrument.expiry_dates);
            console.log('Contract size:', size);
          }
        }
      } catch (err) {
        console.error('Error fetching instruments:', err);
      }
    };
    fetchInstruments();
  }, []);

  // Fetch exposure data
  useEffect(() => {
    if (!selectedExpiry || !selectedInstrument) return;

    const fetchData = async () => {
      try {
        // Extract the underlying name from the selected instrument for filtering
        const targetUnderlying = extractUnderlyingName(selectedInstrument);

        // Fetch exposure data
        const exposureUrl = `http://localhost:8080/api/exposure?expiry=${encodeURIComponent(selectedExpiry)}&underlying=${encodeURIComponent(targetUnderlying)}`;
        const exposureResponse = await fetch(exposureUrl);
        const exposureResult = await exposureResponse.json();

        // Fetch gamma exposure data
        const gammaExposureUrl = `http://localhost:8080/api/gamma-exposure-${gammaExposureMode}?expiry=${encodeURIComponent(selectedExpiry)}&underlying=${encodeURIComponent(targetUnderlying)}`;
        const gammaExposureResponse = await fetch(gammaExposureUrl);
        const gammaExposureResult = await gammaExposureResponse.json();

        if (exposureResult.success && gammaExposureResult.success) {
          // Combine the data and apply contract size
          const exposureMap = new Map<number, any>();

          exposureResult.data?.exposure_data?.forEach((item: any) => {
            exposureMap.set(item.strike_price, {
              strike_price: item.strike_price,
              call_delta_oi: (item.call_delta_oi || 0) * contractSize,
              put_delta_oi: (item.put_delta_oi || 0) * contractSize,
              call_gamma_exposure: 0,
              put_gamma_exposure: 0,
              net_gamma_exposure: 0
            });
          });

          gammaExposureResult.data?.gamma_exposure_data?.forEach((item: any) => {
            const existing = exposureMap.get(item.strike_price);
            const callGammaExp = (item.call_gamma_exp || 0) * contractSize;
            const putGammaExp = (item.put_gamma_exp || 0) * contractSize;
            const netGammaExp = callGammaExp + putGammaExp;

            if (existing) {
              existing.call_gamma_exposure = callGammaExp;
              existing.put_gamma_exposure = putGammaExp;
              existing.net_gamma_exposure = netGammaExp;
            } else {
              exposureMap.set(item.strike_price, {
                strike_price: item.strike_price,
                call_gamma_exposure: callGammaExp,
                put_gamma_exposure: putGammaExp,
                net_gamma_exposure: netGammaExp,
                call_delta_oi: 0,
                put_delta_oi: 0
              });
            }
          });

          const combinedData = Array.from(exposureMap.values()).sort((a, b) => a.strike_price - b.strike_price);
          setExposureData(combinedData);
          setLastUpdate(new Date());

          console.log('Exposure data loaded with contract size:', contractSize);
        }
      } catch (error) {
        console.error('Failed to fetch exposure data:', error);
      }
    };

    fetchData();
    const interval = setInterval(fetchData, 5000); // Update every 5 seconds
    return () => clearInterval(interval);
  }, [selectedExpiry, selectedInstrument, gammaExposureMode, contractSize]);

  // Create Gamma Exposure Chart - Create once on mount
  useEffect(() => {
    if (!gammaChartRef.current || exposureData.length === 0) return;
    if (gammaRootRef.current) return; // Chart already created

    const root = am5.Root.new(gammaChartRef.current);
    // Apply Dark theme only when theme is 'dark'
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    gammaRootRef.current = root;

    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        panX: true,
        panY: false,
        wheelX: 'panX',
        wheelY: 'zoomX',
        layout: root.verticalLayout
      })
    );

    // Add title
    chart.children.unshift(
      am5.Label.new(root, {
        text: 'Gamma Exposure by Strike',
        fontSize: 18,
        fontWeight: '600',
        fill: am5.color(textColor),
        x: am5.percent(50),
        centerX: am5.percent(50),
        paddingTop: 0,
        paddingBottom: 10
      })
    );

    // Create axes
    const xAxis = chart.xAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererX.new(root, {
          minGridDistance: 30
        })
      })
    );

    xAxis.get('renderer').labels.template.setAll({
      fill: am5.color(textColor),
      fontSize: 11,
      rotation: -45,
      centerY: am5.p50,
      centerX: am5.p100
    });

    const yAxis = chart.yAxes.push(
      am5xy.ValueAxis.new(root, {
        renderer: am5xy.AxisRendererY.new(root, {})
      })
    );

    yAxis.get('renderer').labels.template.setAll({
      fill: am5.color(textColor),
      fontSize: 11
    });

    // Format Y-axis labels in Cr/L/K
    yAxis.get('renderer').labels.template.adapters.add('text', (text, target) => {
      if (target.dataItem) {
        const value = target.dataItem.get('value' as any);
        if (typeof value === 'number') {
          return formatValue(value);
        }
      }
      return text;
    });

    // Add zero line
    const range = yAxis.makeDataItem({ value: 0 });
    yAxis.createAxisRange(range);
    range.get('grid')?.setAll({
      stroke: am5.color(textColor),
      strokeWidth: 2,
      strokeOpacity: 0.3
    });

    // Call Gamma Exposure series
    const callGammaSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Call Gamma Exposure',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'call_gamma_exposure',
        categoryXField: 'strike',
        fill: am5.color(0x10b981),
        stroke: am5.color(0x10b981)
      })
    );

    callGammaSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.7
    });

    // Add tooltip with formatted value
    callGammaSeries.columns.template.set('tooltipText', 'Strike: {categoryX}\nCall Gamma: {valueY}');
    callGammaSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueY' as any);
        const category = dataItem.get('categoryX' as any);
        if (typeof value === 'number') {
          return `Strike: ${category}\nCall Gamma: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Put Gamma Exposure series
    const putGammaSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Put Gamma Exposure',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'put_gamma_exposure',
        categoryXField: 'strike',
        fill: am5.color(0xef4444),
        stroke: am5.color(0xef4444)
      })
    );

    putGammaSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.7
    });

    // Add tooltip with formatted value
    putGammaSeries.columns.template.set('tooltipText', 'Strike: {categoryX}\nPut Gamma: {valueY}');
    putGammaSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueY' as any);
        const category = dataItem.get('categoryX' as any);
        if (typeof value === 'number') {
          return `Strike: ${category}\nPut Gamma: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Net Gamma Exposure series
    const netGammaSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Net Gamma Exposure',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'net_gamma_exposure',
        categoryXField: 'strike',
        fill: am5.color(0x0a84ff),
        stroke: am5.color(0x0a84ff)
      })
    );

    netGammaSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.7
    });

    // Add tooltip with formatted value
    netGammaSeries.columns.template.set('tooltipText', 'Strike: {categoryX}\nNet Gamma: {valueY}');
    netGammaSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueY' as any);
        const category = dataItem.get('categoryX' as any);
        if (typeof value === 'number') {
          return `Strike: ${category}\nNet Gamma: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Prepare chart data
    const chartData = exposureData.map(item => ({
      strike: item.strike_price.toString(),
      call_gamma_exposure: item.call_gamma_exposure,
      put_gamma_exposure: item.put_gamma_exposure,
      net_gamma_exposure: item.net_gamma_exposure
    }));

    xAxis.data.setAll(chartData);
    callGammaSeries.data.setAll(chartData);
    putGammaSeries.data.setAll(chartData);
    netGammaSeries.data.setAll(chartData);

    // Add legend
    const legend = chart.children.push(
      am5.Legend.new(root, {
        centerX: am5.percent(50),
        x: am5.percent(50)
      })
    );

    legend.labels.template.setAll({
      fill: am5.color(textColor),
      fontSize: 11
    });

    legend.data.setAll(chart.series.values);

    callGammaSeries.appear(1000);
    putGammaSeries.appear(1000);
    netGammaSeries.appear(1000);
    chart.appear(1000, 100);

    // Store series refs for data updates
    gammaSeriesRef.current = { call: callGammaSeries, put: putGammaSeries, net: netGammaSeries, xAxis };
  }, [exposureData, theme]);

  // Update Gamma Exposure Chart data without recreating
  useEffect(() => {
    if (!gammaSeriesRef.current.call || !gammaSeriesRef.current.put || !gammaSeriesRef.current.net || !gammaSeriesRef.current.xAxis || exposureData.length === 0) return;

    const chartData = exposureData.map(item => ({
      strike: item.strike_price.toString(),
      call_gamma_exposure: item.call_gamma_exposure,
      put_gamma_exposure: item.put_gamma_exposure,
      net_gamma_exposure: item.net_gamma_exposure
    }));

    gammaSeriesRef.current.xAxis.data.setAll(chartData);
    gammaSeriesRef.current.call.data.setAll(chartData);
    gammaSeriesRef.current.put.data.setAll(chartData);
    gammaSeriesRef.current.net.data.setAll(chartData);
  }, [exposureData]);

  // Recreate Gamma chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    if (gammaRootRef.current) {
      gammaRootRef.current.dispose();
      gammaRootRef.current = null;
      gammaSeriesRef.current = { call: null, put: null, net: null, xAxis: null };
    }
  }, [selectedExpiry, theme]);

  // Create Delta OI Chart - Create once on mount
  useEffect(() => {
    if (!deltaOiChartRef.current || exposureData.length === 0) return;
    if (deltaOiRootRef.current) return; // Chart already created

    const root = am5.Root.new(deltaOiChartRef.current);
    // Apply Dark theme only when theme is 'dark'
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    deltaOiRootRef.current = root;

    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        panX: true,
        panY: false,
        wheelX: 'panX',
        wheelY: 'zoomX',
        layout: root.verticalLayout
      })
    );

    // Add title
    chart.children.unshift(
      am5.Label.new(root, {
        text: 'Delta OI by Strike',
        fontSize: 18,
        fontWeight: '600',
        fill: am5.color(textColor),
        x: am5.percent(50),
        centerX: am5.percent(50),
        paddingTop: 0,
        paddingBottom: 10
      })
    );

    // Create axes
    const xAxis = chart.xAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererX.new(root, {
          minGridDistance: 30
        })
      })
    );

    xAxis.get('renderer').labels.template.setAll({
      fill: am5.color(textColor),
      fontSize: 11,
      rotation: -45,
      centerY: am5.p50,
      centerX: am5.p100
    });

    const yAxis = chart.yAxes.push(
      am5xy.ValueAxis.new(root, {
        renderer: am5xy.AxisRendererY.new(root, {})
      })
    );

    yAxis.get('renderer').labels.template.setAll({
      fill: am5.color(textColor),
      fontSize: 11
    });

    // Format Y-axis labels in Cr/L/K
    yAxis.get('renderer').labels.template.adapters.add('text', (text, target) => {
      if (target.dataItem) {
        const value = target.dataItem.get('value' as any);
        if (typeof value === 'number') {
          return formatValue(value);
        }
      }
      return text;
    });

    // Call Delta OI series
    const callSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Call Delta OI',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'call_delta_oi',
        categoryXField: 'strike',
        fill: am5.color(0x8b5cf6),
        stroke: am5.color(0x8b5cf6)
      })
    );

    callSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    // Add tooltip with formatted value
    callSeries.columns.template.set('tooltipText', 'Strike: {categoryX}\nCall Delta OI: {valueY}');
    callSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueY' as any);
        const category = dataItem.get('categoryX' as any);
        if (typeof value === 'number') {
          return `Strike: ${category}\nCall Delta OI: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Put Delta OI series
    const putSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Put Delta OI',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'put_delta_oi',
        categoryXField: 'strike',
        fill: am5.color(0xec4899),
        stroke: am5.color(0xec4899)
      })
    );

    putSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    // Add tooltip with formatted value
    putSeries.columns.template.set('tooltipText', 'Strike: {categoryX}\nPut Delta OI: {valueY}');
    putSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueY' as any);
        const category = dataItem.get('categoryX' as any);
        if (typeof value === 'number') {
          return `Strike: ${category}\nPut Delta OI: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Prepare chart data
    const chartData = exposureData.map(item => ({
      strike: item.strike_price.toString(),
      call_delta_oi: Math.abs(item.call_delta_oi),
      put_delta_oi: Math.abs(item.put_delta_oi)
    }));

    xAxis.data.setAll(chartData);
    callSeries.data.setAll(chartData);
    putSeries.data.setAll(chartData);

    // Add legend
    const legend = chart.children.push(
      am5.Legend.new(root, {
        centerX: am5.percent(50),
        x: am5.percent(50)
      })
    );

    legend.labels.template.setAll({
      fill: am5.color(textColor),
      fontSize: 11
    });

    legend.data.setAll(chart.series.values);

    callSeries.appear(1000);
    putSeries.appear(1000);
    chart.appear(1000, 100);

    // Store series refs for data updates
    deltaOiSeriesRef.current = { call: callSeries, put: putSeries, xAxis };
  }, [exposureData, theme]);

  // Update Delta OI Chart data without recreating
  useEffect(() => {
    if (!deltaOiSeriesRef.current.call || !deltaOiSeriesRef.current.put || !deltaOiSeriesRef.current.xAxis || exposureData.length === 0) return;

    const chartData = exposureData.map(item => ({
      strike: item.strike_price.toString(),
      call_delta_oi: Math.abs(item.call_delta_oi),
      put_delta_oi: Math.abs(item.put_delta_oi)
    }));

    deltaOiSeriesRef.current.xAxis.data.setAll(chartData);
    deltaOiSeriesRef.current.call.data.setAll(chartData);
    deltaOiSeriesRef.current.put.data.setAll(chartData);
  }, [exposureData]);

  // Recreate Delta OI chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    if (deltaOiRootRef.current) {
      deltaOiRootRef.current.dispose();
      deltaOiRootRef.current = null;
      deltaOiSeriesRef.current = { call: null, put: null, xAxis: null };
    }
  }, [selectedExpiry, theme]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (gammaRootRef.current) {
        gammaRootRef.current.dispose();
      }
      if (deltaOiRootRef.current) {
        deltaOiRootRef.current.dispose();
      }
    };
  }, []);

  return (
    <div style={{
      padding: '0',
      minHeight: 'calc(150vh - 80px)',
      marginTop: '80px',
      background: bgColor,
      display: 'flex',
      flexDirection: 'column',
      gap: '0',
      overflow: 'auto'
    }}>
      {/* Header - Compact Figma Style */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        padding: '0.5rem 1rem',
        background: cardBg,
        borderRadius: '0',
        border: 'none',
        borderBottom: `1px solid ${borderColor}`,
        flexShrink: 0
      }}>
        {/* Left Section: Title + Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <h2 style={{
            fontSize: '14px',
            fontWeight: '600',
            color: theme === 'light' ? '#000000' : '#ffffff',
            margin: 0,
            whiteSpace: 'nowrap'
          }}>
            Exposure Analyzer
          </h2>

          {/* Vertical Divider */}
          <div style={{ width: '1px', height: '20px', background: borderColor }} />

          {/* Controls Group */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            {/* Instrument Dropdown */}
            <select
              value={selectedInstrument}
              onChange={(e) => handleInstrumentChange(e.target.value)}
              style={{
                padding: '5px 26px 5px 10px',
                background: inputBg,
                border: `1px solid ${inputBorder}`,
                borderRadius: '5px',
                color: theme === 'light' ? '#000000' : '#ffffff',
                fontSize: '12px',
                fontWeight: '500',
                cursor: 'pointer',
                outline: 'none',
                minWidth: '120px',
                appearance: 'none',
                WebkitAppearance: 'none',
                MozAppearance: 'none' as never,
                backgroundImage: `url("data:image/svg+xml,%3Csvg width='12' height='12' viewBox='0 0 12 12' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M3 5L6 8L9 5' stroke='${encodeURIComponent(subtleTextColor)}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'right 8px center'
              }}
            >
              {instruments.map((inst) => (
                <option key={inst.instrument_key} value={inst.instrument_key}>
                  {inst.instrument_key}
                </option>
              ))}
            </select>

            {/* Expiry Dropdown */}
            <select
              value={selectedExpiry}
              onChange={(e) => setSelectedExpiry(e.target.value)}
              style={{
                padding: '5px 26px 5px 10px',
                background: inputBg,
                border: `1px solid ${inputBorder}`,
                borderRadius: '5px',
                color: theme === 'light' ? '#000000' : '#ffffff',
                fontSize: '12px',
                fontWeight: '500',
                cursor: 'pointer',
                outline: 'none',
                minWidth: '110px',
                appearance: 'none',
                WebkitAppearance: 'none',
                MozAppearance: 'none' as never,
                backgroundImage: `url("data:image/svg+xml,%3Csvg width='12' height='12' viewBox='0 0 12 12' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M3 5L6 8L9 5' stroke='${encodeURIComponent(subtleTextColor)}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'right 8px center'
              }}
            >
              {expiries.map((expiry) => (
                <option key={expiry} value={expiry}>
                  {expiry}
                </option>
              ))}
            </select>

            {/* Gamma Exposure Mode */}
            <select
              value={gammaExposureMode}
              onChange={(e) => setGammaExposureMode(e.target.value as '1point' | '1percent')}
              style={{
                padding: '5px 26px 5px 10px',
                background: inputBg,
                border: `1px solid ${inputBorder}`,
                borderRadius: '5px',
                color: theme === 'light' ? '#000000' : '#ffffff',
                fontSize: '12px',
                fontWeight: '500',
                cursor: 'pointer',
                outline: 'none',
                minWidth: '110px',
                appearance: 'none',
                WebkitAppearance: 'none',
                MozAppearance: 'none' as never,
                backgroundImage: `url("data:image/svg+xml,%3Csvg width='12' height='12' viewBox='0 0 12 12' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M3 5L6 8L9 5' stroke='${encodeURIComponent(subtleTextColor)}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'right 8px center'
              }}
            >
              <option value="1point">1 Point Move</option>
              <option value="1percent">1% Move</option>
            </select>
          </div>
        </div>

        {/* Right Section: Last Update */}
        {lastUpdate && (
          <div style={{
            fontSize: '11px',
            color: subtleTextColor,
            fontWeight: '500',
            padding: '5px 10px',
            background: 'rgba(255, 255, 255, 0.02)',
            borderRadius: '5px',
            border: `1px solid ${borderColor}`
          }}>
            {lastUpdate.toLocaleTimeString()}
          </div>
        )}
      </div>

      {/* Charts Container */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gridTemplateRows: '1fr 1fr',
        gap: '0',
        minHeight: '140vh',
        height: 'auto'
      }}>
        {/* Gamma Exposure Chart */}
        <div style={{
          background: cardBg,
          borderRadius: '0',
          border: 'none',
          borderRight: `1px solid ${borderColor}`,
          borderBottom: `1px solid ${borderColor}`,
          overflow: 'hidden',
          padding: '0',
          minHeight: 0,
          height: '100%'
        }}>
          <div ref={gammaChartRef} style={{ width: '100%', height: '100%' }}></div>
        </div>

        {/* Delta OI Chart */}
        <div style={{
          background: cardBg,
          borderRadius: '0',
          border: 'none',
          borderBottom: `1px solid ${borderColor}`,
          overflow: 'hidden',
          padding: '0',
          minHeight: 0,
          height: '100%'
        }}>
          <div ref={deltaOiChartRef} style={{ width: '100%', height: '100%' }}></div>
        </div>
      </div>
    </div>
  );
}
