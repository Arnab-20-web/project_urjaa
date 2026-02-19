import { useState, useCallback, useEffect, useMemo, memo, useRef } from 'react';
import DataEditor, { GridColumn, GridCell, GridCellKind, Item } from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { Allotment } from 'allotment';
import 'allotment/dist/style.css';
import { useMarketDataStore } from '../stores/useMarketDataStore';
import { useOptionChainWebSocket } from '../hooks/useOptionChainWebSocket';
import { wsManager } from '../lib/WebSocketManager';
import { useOptionChainExposure } from '../hooks/useOptionChainExposure';
import ChartModal, { ChartModalRef } from './ChartModal';
import * as am5 from '@amcharts/amcharts5';
import * as am5xy from '@amcharts/amcharts5/xy';
import * as am5percent from '@amcharts/amcharts5/percent';
import am5themes_Dark from '@amcharts/amcharts5/themes/Dark';

// Helper functions (same as OptionChain.tsx)
const getSpotIndexKey = (instrumentKey: string): string => {
  return instrumentKey;
};

const extractUnderlyingName = (instrumentKey: string): string => {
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

  const parts = instrumentKey.split('|');
  if (parts.length > 1) {
    let symbolPart = parts[1].trim();
    symbolPart = symbolPart.replace(/\s+\d+$/, '');
    symbolPart = symbolPart.replace(/\d+[A-Z]+$/, '');
    return symbolPart.toUpperCase().replace(/\s+/g, '');
  }

  return instrumentKey;
};

const getDisplayName = (instrumentKey: string): string => {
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

  const parts = instrumentKey.split('|');
  if (parts.length > 1) {
    return parts[1].trim();
  }

  return instrumentKey;
};

const getStrikeInterval = (instrumentKey: string): number => {
  if (instrumentKey.includes('Nifty Bank') || instrumentKey.includes('BANKNIFTY')) {
    return 100;
  } else if (instrumentKey.includes('FINNIFTY') || instrumentKey.includes('Nifty Fin')) {
    return 50;
  } else if (instrumentKey.includes('SENSEX')) {
    return 100;
  }
  return 50;
};

const calculateATMStrike = (spotPrice: number, interval: number = 50): number => {
  if (spotPrice <= 0 || interval <= 0) return 0;

  const remainder = spotPrice % interval;
  const adjustedStrike = spotPrice - remainder;

  if (remainder > interval / 2) {
    return adjustedStrike + interval;
  }
  return adjustedStrike;
};

interface OptionChainRow {
  strike: number;
  call_ltp: number;
  call_close: number;
  call_delta: number;
  call_gamma: number;
  call_theta: number;
  call_vega: number;
  call_iv: number;
  call_oi: number;
  call_oi_chg: number;
  call_volume: number;
  put_ltp: number;
  put_close: number;
  put_delta: number;
  put_gamma: number;
  put_theta: number;
  put_vega: number;
  put_iv: number;
  put_oi: number;
  put_oi_chg: number;
  put_volume: number;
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

const formatOI = (value: number): string => {
  const absValue = Math.abs(value);
  const sign = value < 0 ? '-' : '';

  if (absValue >= 10000000) {
    return sign + (absValue / 10000000).toFixed(2) + ' Cr';
  } else if (absValue >= 100000) {
    return sign + (absValue / 100000).toFixed(2) + ' L';
  } else {
    return value.toFixed(0);
  }
};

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

const getContractSize = (instrumentKey: string): number => {
  const upperKey = instrumentKey.toUpperCase();
  if (upperKey.includes('BANKNIFTY')) {
    return 30;
  } else if (upperKey.includes('NIFTY')) {
    return 65;
  } else if (upperKey.includes('SENSEX')) {
    return 20;
  }
  return 1;
};

const CompactDeltaOI = memo(({
  exposureData,
  spotPrice,
  theme,
  selectedExpiry,
  atmStrike,
  strikeRange,
  strikeInterval
}: {
  exposureData: ExposureData[];
  spotPrice: number;
  theme: 'light' | 'dark';
  selectedExpiry: string;
  atmStrike: number;
  strikeRange: number;
  strikeInterval: number;
}) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<am5.Root | null>(null);
  const seriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; yAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, yAxis: null });
  const axisLabelsRef = useRef<{ xAxisLabels: any; yAxisLabels: any }>({ xAxisLabels: null, yAxisLabels: null });

  // Filter exposure data based on ATM and strike range
  const filteredExposureData = useMemo(() => {
    if (exposureData.length === 0 || atmStrike === 0) {
      return exposureData.sort((a, b) => a.strike_price - b.strike_price);
    }

    const minStrike = atmStrike - (strikeRange * strikeInterval);
    const maxStrike = atmStrike + (strikeRange * strikeInterval);

    return exposureData
      .filter(row => row.strike_price >= minStrike && row.strike_price <= maxStrike)
      .sort((a, b) => a.strike_price - b.strike_price);
  }, [exposureData, atmStrike, strikeRange, strikeInterval]);

  // Create chart once on mount
  useEffect(() => {
    if (!chartRef.current || filteredExposureData.length === 0) return;
    if (rootRef.current) return; // Chart already created

    const root = am5.Root.new(chartRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    rootRef.current = root;

    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        panX: false,
        panY: true,
        wheelY: 'zoomY',
        layout: root.horizontalLayout
      })
    );

    // Y-axis (categorical, vertical)
    const yAxis = chart.yAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererY.new(root, {
          minGridDistance: 20,
          inversed: true
        })
      })
    );

    const yAxisLabels = yAxis.get('renderer').labels.template;
    yAxisLabels.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    // X-axis (value, horizontal)
    const xAxis = chart.xAxes.push(
      am5xy.ValueAxis.new(root, {
        renderer: am5xy.AxisRendererX.new(root, {})
      })
    );

    const xAxisLabels = xAxis.get('renderer').labels.template;
    xAxisLabels.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    // Store axis label refs for theme updates
    axisLabelsRef.current = { xAxisLabels, yAxisLabels };

    // Format X-axis labels
    xAxisLabels.adapters.add('text', (text, target) => {
      if (target.dataItem) {
        const value = target.dataItem.get('value' as any);
        if (typeof value === 'number') {
          return formatValue(value);
        }
      }
      return text;
    });

    // Call Delta OI (purple)
    const callSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Call',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'call_delta_oi',
        categoryYField: 'strike',
        fill: am5.color(0x8b5cf6),
        stroke: am5.color(0x8b5cf6)
      })
    );

    callSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    callSeries.columns.template.set('tooltipText', '{categoryY}: {valueX}');
    callSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `CE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Put Delta OI (orange)
    const putSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Put',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'put_delta_oi',
        categoryYField: 'strike',
        fill: am5.color(0xf97316),
        stroke: am5.color(0xf97316)
      })
    );

    putSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    putSeries.columns.template.set('tooltipText', '{categoryY}: {valueX}');
    putSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `PE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Prepare data
    const chartData = filteredExposureData.map(item => ({
      strike: item.strike_price.toString(),
      call_delta_oi: Math.abs(item.call_delta_oi || 0),
      put_delta_oi: Math.abs(item.put_delta_oi || 0)
    }));

    yAxis.data.setAll(chartData);
    callSeries.data.setAll(chartData);
    putSeries.data.setAll(chartData);

    // Store series refs for data updates
    seriesRef.current = { call: callSeries, put: putSeries, yAxis };
  }, [filteredExposureData]);

  // Update chart data in-place without recreating (no flicker)
  useEffect(() => {
    if (!seriesRef.current.call || !seriesRef.current.put || !seriesRef.current.yAxis || filteredExposureData.length === 0) return;

    const chartData = filteredExposureData.map(item => ({
      strike: item.strike_price.toString(),
      call_delta_oi: Math.abs(item.call_delta_oi || 0),
      put_delta_oi: Math.abs(item.put_delta_oi || 0)
    }));

    seriesRef.current.yAxis.data.setAll(chartData);
    seriesRef.current.call.data.setAll(chartData);
    seriesRef.current.put.data.setAll(chartData);
  }, [filteredExposureData]);

  // Update chart colors when theme changes (without recreating)
  useEffect(() => {
    const chartTextColor = am5.color(theme === 'light' ? 0x000000 : 0xffffff);
    if (axisLabelsRef.current.xAxisLabels) {
      axisLabelsRef.current.xAxisLabels.set('fill', chartTextColor);
    }
    if (axisLabelsRef.current.yAxisLabels) {
      axisLabelsRef.current.yAxisLabels.set('fill', chartTextColor);
    }
  }, [theme]);

  // Recreate chart when expiry changes
  useEffect(() => {
    if (!selectedExpiry) return;
    if (rootRef.current) {
      rootRef.current.dispose();
      rootRef.current = null;
      seriesRef.current = { call: null, put: null, yAxis: null };
      axisLabelsRef.current = { xAxisLabels: null, yAxisLabels: null };
    }
  }, [selectedExpiry]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (rootRef.current) {
        rootRef.current.dispose();
      }
    };
  }, []);

  return (
    <div style={{ width: '100%', height: '100%', minHeight: 0 }}>
      <div ref={chartRef} style={{ width: '100%', height: '100%' }}></div>
    </div>
  );
});

const CompactOI = memo(({
  data,
  theme,
  selectedExpiry,
  atmStrike,
  strikeRange,
  strikeInterval
}: {
  data: OptionChainRow[];
  theme: 'light' | 'dark';
  selectedExpiry: string;
  atmStrike: number;
  strikeRange: number;
  strikeInterval: number;
}) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<am5.Root | null>(null);
  const seriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; yAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, yAxis: null });

  // Filter data based on ATM and strike range
  const filteredData = useMemo(() => {
    if (data.length === 0 || atmStrike === 0) {
      return data.sort((a, b) => a.strike - b.strike);
    }

    const minStrike = atmStrike - (strikeRange * strikeInterval);
    const maxStrike = atmStrike + (strikeRange * strikeInterval);

    return data
      .filter(row => row.strike >= minStrike && row.strike <= maxStrike)
      .sort((a, b) => a.strike - b.strike);
  }, [data, atmStrike, strikeRange, strikeInterval]);

  // Create chart once on mount
  useEffect(() => {
    if (!chartRef.current || filteredData.length === 0) return;
    if (rootRef.current) return; // Chart already created

    const root = am5.Root.new(chartRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    rootRef.current = root;

    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        panX: false,
        panY: true,
        wheelY: 'zoomY',
        layout: root.horizontalLayout
      })
    );

    // Y-axis (categorical, vertical)
    const yAxis = chart.yAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererY.new(root, {
          minGridDistance: 20,
          inversed: true
        })
      })
    );

    yAxis.get('renderer').labels.template.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    // X-axis (value, horizontal)
    const xAxis = chart.xAxes.push(
      am5xy.ValueAxis.new(root, {
        renderer: am5xy.AxisRendererX.new(root, {})
      })
    );

    xAxis.get('renderer').labels.template.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    // Format X-axis labels
    xAxis.get('renderer').labels.template.adapters.add('text', (text, target) => {
      if (target.dataItem) {
        const value = target.dataItem.get('value' as any);
        if (typeof value === 'number') {
          return formatValue(value);
        }
      }
      return text;
    });

    // C OI (green)
    const callSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'C OI',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'call_oi',
        categoryYField: 'strike',
        fill: am5.color(0x10b981),
        stroke: am5.color(0x10b981)
      })
    );

    callSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    callSeries.columns.template.set('tooltipText', '{categoryY}: {valueX}');
    callSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `CE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // P OI (red)
    const putSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'P OI',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'put_oi',
        categoryYField: 'strike',
        fill: am5.color(0xef4444),
        stroke: am5.color(0xef4444)
      })
    );

    putSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    putSeries.columns.template.set('tooltipText', '{categoryY}: {valueX}');
    putSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `PE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Prepare data
    const chartData = filteredData.map(item => ({
      strike: item.strike.toString(),
      call_oi: item.call_oi || 0,
      put_oi: item.put_oi || 0
    }));

    yAxis.data.setAll(chartData);
    callSeries.data.setAll(chartData);
    putSeries.data.setAll(chartData);

    callSeries.appear(500);
    putSeries.appear(500);
    chart.appear(500, 100);

    // Store series refs for data updates
    seriesRef.current = { call: callSeries, put: putSeries, yAxis };
  }, [filteredData, theme]);

  // Update chart data without recreating
  useEffect(() => {
    if (!seriesRef.current.call || !seriesRef.current.put || !seriesRef.current.yAxis || filteredData.length === 0) return;

    const chartData = filteredData.map(item => ({
      strike: item.strike.toString(),
      call_oi: item.call_oi || 0,
      put_oi: item.put_oi || 0
    }));

    seriesRef.current.yAxis.data.setAll(chartData);
    seriesRef.current.call.data.setAll(chartData);
    seriesRef.current.put.data.setAll(chartData);
  }, [filteredData]);

  // Recreate chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    if (rootRef.current) {
      rootRef.current.dispose();
      rootRef.current = null;
      seriesRef.current = { call: null, put: null, yAxis: null };
    }
  }, [selectedExpiry, theme]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (rootRef.current) {
        rootRef.current.dispose();
      }
    };
  }, []);

  return (
    <div style={{ width: '100%', height: '100%', minHeight: 0 }}>
      <div ref={chartRef} style={{ width: '100%', height: '100%' }}></div>
    </div>
  );
});

const CompactDeltaOIChg = memo(({
  exposureData,
  spotPrice,
  theme,
  selectedExpiry,
  atmStrike,
  strikeRange,
  strikeInterval,
  oiData
}: {
  exposureData: ExposureData[];
  spotPrice: number;
  theme: 'light' | 'dark';
  selectedExpiry: string;
  atmStrike: number;
  strikeRange: number;
  strikeInterval: number;
  oiData: any;
}) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<am5.Root | null>(null);
  const seriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; yAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, yAxis: null });
  const axisLabelsRef = useRef<{ xAxisLabels: any; yAxisLabels: any }>({ xAxisLabels: null, yAxisLabels: null });

  // Filter and prepare data based on ATM and strike range
  const filteredData = useMemo(() => {
    if (!oiData?.data?.oi_data || atmStrike === 0) {
      return [];
    }

    const minStrike = atmStrike - (strikeRange * strikeInterval);
    const maxStrike = atmStrike + (strikeRange * strikeInterval);

    return oiData.data.oi_data
      .filter((row: any) => row.strike_price >= minStrike && row.strike_price <= maxStrike)
      .sort((a: any, b: any) => a.strike_price - b.strike_price);
  }, [oiData, atmStrike, strikeRange, strikeInterval]);

  // Create chart once on mount
  useEffect(() => {
    if (!chartRef.current || filteredData.length === 0) return;
    if (rootRef.current) return;

    const root = am5.Root.new(chartRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    rootRef.current = root;

    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        panX: false,
        panY: true,
        wheelY: 'zoomY',
        layout: root.horizontalLayout
      })
    );

    const yAxis = chart.yAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererY.new(root, {
          minGridDistance: 20,
          inversed: true
        })
      })
    );

    const yAxisLabels = yAxis.get('renderer').labels.template;
    yAxisLabels.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    const xAxis = chart.xAxes.push(
      am5xy.ValueAxis.new(root, {
        renderer: am5xy.AxisRendererX.new(root, {})
      })
    );

    const xAxisLabels = xAxis.get('renderer').labels.template;
    xAxisLabels.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    // Store axis label refs for theme updates
    axisLabelsRef.current = { xAxisLabels, yAxisLabels };

    xAxisLabels.adapters.add('text', (text, target) => {
      if (target.dataItem) {
        const value = target.dataItem.get('value' as any);
        if (typeof value === 'number') {
          return formatValue(value);
        }
      }
      return text;
    });

    const callSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'C OI Chg',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'call_oi_chg',
        categoryYField: 'strike',
        fill: am5.color(0x8b5cf6),
        stroke: am5.color(0x8b5cf6)
      })
    );

    callSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    callSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `CE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    const putSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'P OI Chg',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'put_oi_chg',
        categoryYField: 'strike',
        fill: am5.color(0xf97316),
        stroke: am5.color(0xf97316)
      })
    );

    putSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    putSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `PE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Add zero line
    const range = xAxis.makeDataItem({ value: 0 });
    xAxis.createAxisRange(range);
    range.get('grid')?.setAll({
      stroke: am5.color(0xfbbf24),
      strokeWidth: 2,
      strokeOpacity: 0.5,
      strokeDasharray: [3, 3]
    });

    const chartData = filteredData.map((item: any) => ({
      strike: item.strike_price.toString(),
      call_oi_chg: item.call_oi_chg || 0,
      put_oi_chg: item.put_oi_chg || 0
    }));

    yAxis.data.setAll(chartData);
    callSeries.data.setAll(chartData);
    putSeries.data.setAll(chartData);

    seriesRef.current = { call: callSeries, put: putSeries, yAxis };
  }, [filteredData]);

  // Update chart data in-place without recreating (no flicker)
  useEffect(() => {
    if (!seriesRef.current.call || !seriesRef.current.put || !seriesRef.current.yAxis || filteredData.length === 0) return;

    const chartData = filteredData.map((item: any) => ({
      strike: item.strike_price.toString(),
      call_oi_chg: item.call_oi_chg || 0,
      put_oi_chg: item.put_oi_chg || 0
    }));

    seriesRef.current.yAxis.data.setAll(chartData);
    seriesRef.current.call.data.setAll(chartData);
    seriesRef.current.put.data.setAll(chartData);
  }, [filteredData]);

  // Update chart colors when theme changes (without recreating)
  useEffect(() => {
    const chartTextColor = am5.color(theme === 'light' ? 0x000000 : 0xffffff);
    if (axisLabelsRef.current.xAxisLabels) {
      axisLabelsRef.current.xAxisLabels.set('fill', chartTextColor);
    }
    if (axisLabelsRef.current.yAxisLabels) {
      axisLabelsRef.current.yAxisLabels.set('fill', chartTextColor);
    }
  }, [theme]);

  // Recreate chart when expiry changes
  useEffect(() => {
    if (!selectedExpiry) return;
    if (rootRef.current) {
      rootRef.current.dispose();
      rootRef.current = null;
      seriesRef.current = { call: null, put: null, yAxis: null };
      axisLabelsRef.current = { xAxisLabels: null, yAxisLabels: null };
    }
  }, [selectedExpiry]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (rootRef.current) {
        rootRef.current.dispose();
      }
    };
  }, []);

  return (
    <div style={{ width: '100%', height: '100%', minHeight: 0 }}>
      <div ref={chartRef} style={{ width: '100%', height: '100%' }}></div>
    </div>
  );
});

const CompactOIChg = memo(({
  data,
  theme,
  selectedExpiry,
  atmStrike,
  strikeRange,
  strikeInterval
}: {
  data: OptionChainRow[];
  theme: 'light' | 'dark';
  selectedExpiry: string;
  atmStrike: number;
  strikeRange: number;
  strikeInterval: number;
}) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<am5.Root | null>(null);
  const seriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; yAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, yAxis: null });

  const filteredData = useMemo(() => {
    if (data.length === 0 || atmStrike === 0) {
      return data.sort((a, b) => a.strike - b.strike);
    }

    const minStrike = atmStrike - (strikeRange * strikeInterval);
    const maxStrike = atmStrike + (strikeRange * strikeInterval);

    return data
      .filter(row => row.strike >= minStrike && row.strike <= maxStrike)
      .sort((a, b) => a.strike - b.strike);
  }, [data, atmStrike, strikeRange, strikeInterval]);

  useEffect(() => {
    if (!chartRef.current || filteredData.length === 0) return;
    if (rootRef.current) return;

    const root = am5.Root.new(chartRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    rootRef.current = root;

    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        panX: false,
        panY: true,
        wheelY: 'zoomY',
        layout: root.horizontalLayout
      })
    );

    const yAxis = chart.yAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererY.new(root, {
          minGridDistance: 20,
          inversed: true
        })
      })
    );

    yAxis.get('renderer').labels.template.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    const xAxis = chart.xAxes.push(
      am5xy.ValueAxis.new(root, {
        renderer: am5xy.AxisRendererX.new(root, {})
      })
    );

    xAxis.get('renderer').labels.template.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    xAxis.get('renderer').labels.template.adapters.add('text', (text, target) => {
      if (target.dataItem) {
        const value = target.dataItem.get('value' as any);
        if (typeof value === 'number') {
          return formatValue(value);
        }
      }
      return text;
    });

    const callSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'C OI Chg',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'call_oi_chg',
        categoryYField: 'strike',
        fill: am5.color(0x10b981),
        stroke: am5.color(0x10b981)
      })
    );

    callSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    callSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `CE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    const putSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'P OI Chg',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'put_oi_chg',
        categoryYField: 'strike',
        fill: am5.color(0xef4444),
        stroke: am5.color(0xef4444)
      })
    );

    putSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    putSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `PE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Add zero line
    const range = xAxis.makeDataItem({ value: 0 });
    xAxis.createAxisRange(range);
    range.get('grid')?.setAll({
      stroke: am5.color(0xfbbf24),
      strokeWidth: 2,
      strokeOpacity: 0.5,
      strokeDasharray: [3, 3]
    });

    const chartData = filteredData.map(item => ({
      strike: item.strike.toString(),
      call_oi_chg: item.call_oi_chg || 0,
      put_oi_chg: item.put_oi_chg || 0
    }));

    yAxis.data.setAll(chartData);
    callSeries.data.setAll(chartData);
    putSeries.data.setAll(chartData);

    callSeries.appear(500);
    putSeries.appear(500);
    chart.appear(500, 100);

    seriesRef.current = { call: callSeries, put: putSeries, yAxis };
  }, [filteredData, theme]);

  useEffect(() => {
    if (!seriesRef.current.call || !seriesRef.current.put || !seriesRef.current.yAxis || filteredData.length === 0) return;

    const chartData = filteredData.map(item => ({
      strike: item.strike.toString(),
      call_oi_chg: item.call_oi_chg || 0,
      put_oi_chg: item.put_oi_chg || 0
    }));

    seriesRef.current.yAxis.data.setAll(chartData);
    seriesRef.current.call.data.setAll(chartData);
    seriesRef.current.put.data.setAll(chartData);
  }, [filteredData]);

  useEffect(() => {
    if (!selectedExpiry) return;

    if (rootRef.current) {
      rootRef.current.dispose();
      rootRef.current = null;
      seriesRef.current = { call: null, put: null, yAxis: null };
    }
  }, [selectedExpiry, theme]);

  useEffect(() => {
    return () => {
      if (rootRef.current) {
        rootRef.current.dispose();
      }
    };
  }, []);

  return (
    <div style={{ width: '100%', height: '100%', minHeight: 0 }}>
      <div ref={chartRef} style={{ width: '100%', height: '100%' }}></div>
    </div>
  );
});

const CompactVolume = memo(({
  data,
  theme,
  selectedExpiry,
  atmStrike,
  strikeRange,
  strikeInterval
}: {
  data: OptionChainRow[];
  theme: 'light' | 'dark';
  selectedExpiry: string;
  atmStrike: number;
  strikeRange: number;
  strikeInterval: number;
}) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<am5.Root | null>(null);
  const seriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; yAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, yAxis: null });

  const filteredData = useMemo(() => {
    if (data.length === 0 || atmStrike === 0) {
      return data.sort((a, b) => a.strike - b.strike);
    }

    const minStrike = atmStrike - (strikeRange * strikeInterval);
    const maxStrike = atmStrike + (strikeRange * strikeInterval);

    return data
      .filter(row => row.strike >= minStrike && row.strike <= maxStrike)
      .sort((a, b) => a.strike - b.strike);
  }, [data, atmStrike, strikeRange, strikeInterval]);

  useEffect(() => {
    if (!chartRef.current || filteredData.length === 0) return;
    if (rootRef.current) return;

    const root = am5.Root.new(chartRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    rootRef.current = root;

    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        panX: false,
        panY: true,
        wheelY: 'zoomY',
        layout: root.horizontalLayout
      })
    );

    const yAxis = chart.yAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererY.new(root, {
          minGridDistance: 20,
          inversed: true
        })
      })
    );

    yAxis.get('renderer').labels.template.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    const xAxis = chart.xAxes.push(
      am5xy.ValueAxis.new(root, {
        renderer: am5xy.AxisRendererX.new(root, {})
      })
    );

    xAxis.get('renderer').labels.template.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    xAxis.get('renderer').labels.template.adapters.add('text', (text, target) => {
      if (target.dataItem) {
        const value = target.dataItem.get('value' as any);
        if (typeof value === 'number') {
          return formatValue(value);
        }
      }
      return text;
    });

    const callSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'C Volume',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'call_volume',
        categoryYField: 'strike',
        fill: am5.color(0x10b981),
        stroke: am5.color(0x10b981)
      })
    );

    callSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    callSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `CE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    const putSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'P Volume',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'put_volume',
        categoryYField: 'strike',
        fill: am5.color(0xef4444),
        stroke: am5.color(0xef4444)
      })
    );

    putSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    putSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `PE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    const chartData = filteredData.map(item => ({
      strike: item.strike.toString(),
      call_volume: item.call_volume || 0,
      put_volume: item.put_volume || 0
    }));

    yAxis.data.setAll(chartData);
    callSeries.data.setAll(chartData);
    putSeries.data.setAll(chartData);

    callSeries.appear(500);
    putSeries.appear(500);
    chart.appear(500, 100);

    seriesRef.current = { call: callSeries, put: putSeries, yAxis };
  }, [filteredData, theme]);

  useEffect(() => {
    if (!seriesRef.current.call || !seriesRef.current.put || !seriesRef.current.yAxis || filteredData.length === 0) return;

    const chartData = filteredData.map(item => ({
      strike: item.strike.toString(),
      call_volume: item.call_volume || 0,
      put_volume: item.put_volume || 0
    }));

    seriesRef.current.yAxis.data.setAll(chartData);
    seriesRef.current.call.data.setAll(chartData);
    seriesRef.current.put.data.setAll(chartData);
  }, [filteredData]);

  useEffect(() => {
    if (!selectedExpiry) return;

    if (rootRef.current) {
      rootRef.current.dispose();
      rootRef.current = null;
      seriesRef.current = { call: null, put: null, yAxis: null };
    }
  }, [selectedExpiry, theme]);

  useEffect(() => {
    return () => {
      if (rootRef.current) {
        rootRef.current.dispose();
      }
    };
  }, []);

  return (
    <div style={{ width: '100%', height: '100%', minHeight: 0 }}>
      <div ref={chartRef} style={{ width: '100%', height: '100%' }}></div>
    </div>
  );
});

const CompactGammaExposure = memo(({
  exposureData,
  spotPrice,
  theme,
  selectedExpiry,
  atmStrike,
  strikeRange,
  strikeInterval
}: {
  exposureData: ExposureData[];
  spotPrice: number;
  theme: 'light' | 'dark';
  selectedExpiry: string;
  atmStrike: number;
  strikeRange: number;
  strikeInterval: number;
}) => {
  const chartRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<am5.Root | null>(null);
  const seriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; yAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, yAxis: null });
  const axisLabelsRef = useRef<{ xAxisLabels: any; yAxisLabels: any }>({ xAxisLabels: null, yAxisLabels: null });

  // Filter exposure data based on ATM and strike range
  const filteredExposureData = useMemo(() => {
    if (exposureData.length === 0 || atmStrike === 0) {
      return exposureData.sort((a, b) => a.strike_price - b.strike_price);
    }

    const minStrike = atmStrike - (strikeRange * strikeInterval);
    const maxStrike = atmStrike + (strikeRange * strikeInterval);

    return exposureData
      .filter(row => row.strike_price >= minStrike && row.strike_price <= maxStrike)
      .sort((a, b) => a.strike_price - b.strike_price);
  }, [exposureData, atmStrike, strikeRange, strikeInterval]);

  // Create chart once on mount
  useEffect(() => {
    if (!chartRef.current || filteredExposureData.length === 0) return;
    if (rootRef.current) return; // Chart already created

    const root = am5.Root.new(chartRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    rootRef.current = root;

    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        panX: false,
        panY: true,
        wheelY: 'zoomY',
        layout: root.horizontalLayout
      })
    );

    // Y-axis (categorical, vertical)
    const yAxis = chart.yAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererY.new(root, {
          minGridDistance: 20,
          inversed: true
        })
      })
    );

    const yAxisLabels = yAxis.get('renderer').labels.template;
    yAxisLabels.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    // X-axis (value, horizontal)
    const xAxis = chart.xAxes.push(
      am5xy.ValueAxis.new(root, {
        renderer: am5xy.AxisRendererX.new(root, {})
      })
    );

    const xAxisLabels = xAxis.get('renderer').labels.template;
    xAxisLabels.setAll({
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      fontSize: 12,
      fontWeight: '600'
    });

    // Store axis label refs for theme updates
    axisLabelsRef.current = { xAxisLabels, yAxisLabels };

    // Format X-axis labels
    xAxisLabels.adapters.add('text', (text, target) => {
      if (target.dataItem) {
        const value = target.dataItem.get('value' as any);
        if (typeof value === 'number') {
          return formatValue(value);
        }
      }
      return text;
    });

    // Zero line
    const range = xAxis.makeDataItem({ value: 0 });
    xAxis.createAxisRange(range);
    range.get('grid')?.setAll({
      stroke: am5.color(0xfbbf24),
      strokeWidth: 2,
      strokeOpacity: 0.5,
      strokeDasharray: [3, 3]
    });

    // Call Gamma Exposure (green, positive direction)
    const callSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Call',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'call_gamma_exposure',
        categoryYField: 'strike',
        fill: am5.color(0x10b981),
        stroke: am5.color(0x10b981)
      })
    );

    callSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    callSeries.columns.template.set('tooltipText', '{categoryY}: {valueX}');
    callSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `CE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Put Gamma Exposure (red, negative direction)
    const putSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Put',
        xAxis: xAxis,
        yAxis: yAxis,
        valueXField: 'put_gamma_exposure',
        categoryYField: 'strike',
        fill: am5.color(0xef4444),
        stroke: am5.color(0xef4444)
      })
    );

    putSeries.columns.template.setAll({
      height: am5.percent(80),
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    putSeries.columns.template.set('tooltipText', '{categoryY}: {valueX}');
    putSeries.columns.template.adapters.add('tooltipText', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const value = dataItem.get('valueX' as any);
        const category = dataItem.get('categoryY' as any);
        if (typeof value === 'number') {
          return `PE ${category}: ${formatValue(value)}`;
        }
      }
      return text;
    });

    // Prepare data
    const chartData = filteredExposureData.map(item => ({
      strike: item.strike_price.toString(),
      call_gamma_exposure: item.call_gamma_exposure,
      put_gamma_exposure: item.put_gamma_exposure
    }));

    yAxis.data.setAll(chartData);
    callSeries.data.setAll(chartData);
    putSeries.data.setAll(chartData);

    // Store series refs for data updates
    seriesRef.current = { call: callSeries, put: putSeries, yAxis };
  }, [filteredExposureData]);

  // Update chart data in-place without recreating (no flicker)
  useEffect(() => {
    if (!seriesRef.current.call || !seriesRef.current.put || !seriesRef.current.yAxis || filteredExposureData.length === 0) return;

    const chartData = filteredExposureData.map(item => ({
      strike: item.strike_price.toString(),
      call_gamma_exposure: item.call_gamma_exposure,
      put_gamma_exposure: item.put_gamma_exposure
    }));

    seriesRef.current.yAxis.data.setAll(chartData);
    seriesRef.current.call.data.setAll(chartData);
    seriesRef.current.put.data.setAll(chartData);
  }, [filteredExposureData]);

  // Update chart colors when theme changes (without recreating)
  useEffect(() => {
    const chartTextColor = am5.color(theme === 'light' ? 0x000000 : 0xffffff);
    if (axisLabelsRef.current.xAxisLabels) {
      axisLabelsRef.current.xAxisLabels.set('fill', chartTextColor);
    }
    if (axisLabelsRef.current.yAxisLabels) {
      axisLabelsRef.current.yAxisLabels.set('fill', chartTextColor);
    }
  }, [theme]);

  // Recreate chart when expiry changes
  useEffect(() => {
    if (!selectedExpiry) return;
    if (rootRef.current) {
      rootRef.current.dispose();
      rootRef.current = null;
      seriesRef.current = { call: null, put: null, yAxis: null };
      axisLabelsRef.current = { xAxisLabels: null, yAxisLabels: null };
    }
  }, [selectedExpiry]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (rootRef.current) {
        rootRef.current.dispose();
      }
    };
  }, []);

  return (
    <div style={{ width: '100%', height: '100%', minHeight: 0 }}>
      <div ref={chartRef} style={{ width: '100%', height: '100%' }}></div>
    </div>
  );
});

const CompactOptionChainHeader = memo((({
  instruments,
  selectedInstrument,
  onInstrumentChange,
  expiries,
  selectedExpiry,
  onExpiryChange,
  isWsConnected,
  spotPrice,
  atmStrike,
  atmCallIV,
  atmPutIV,
  strikeRange,
  onStrikeRangeChange,
  theme
}: {
  instruments: InstrumentConfig[];
  selectedInstrument: string;
  onInstrumentChange: (instrumentKey: string) => void;
  expiries: string[];
  selectedExpiry: string;
  onExpiryChange: (expiry: string) => void;
  isWsConnected: boolean;
  spotPrice: number;
  atmStrike: number;
  atmCallIV: number;
  atmPutIV: number;
  strikeRange: number;
  onStrikeRangeChange: (range: number) => void;
  theme: 'light' | 'dark';
}) => (
  <div style={{
    padding: '0.4rem 0.75rem',
    background: theme === 'light'
      ? 'linear-gradient(135deg, rgba(99, 102, 241, 0.08) 0%, rgba(168, 85, 247, 0.05) 100%)'
      : 'linear-gradient(135deg, rgba(99, 102, 241, 0.1) 0%, rgba(168, 85, 247, 0.08) 100%)',
    borderRadius: '6px',
    border: theme === 'light' ? '1px solid rgba(139, 92, 246, 0.15)' : '1px solid rgba(139, 92, 246, 0.2)',
    boxShadow: theme === 'light' ? '0 2px 8px rgba(0, 0, 0, 0.06)' : '0 2px 8px rgba(0, 0, 0, 0.15)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.75rem',
    backdropFilter: 'blur(10px)'
  }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
      <h3 style={{
        fontSize: '13px',
        fontWeight: '700',
        color: theme === 'light' ? '#000000' : '#ffffff',
        margin: 0,
        letterSpacing: '0.5px',
        textTransform: 'uppercase'
      }}>
        Option Chain
      </h3>

      <div style={{
        width: '8px',
        height: '8px',
        borderRadius: '50%',
        background: isWsConnected ? '#34c759' : '#ff3b30',
        boxShadow: isWsConnected
          ? '0 0 8px rgba(52, 199, 89, 0.8), 0 0 16px rgba(52, 199, 89, 0.4)'
          : '0 0 8px rgba(255, 59, 48, 0.8), 0 0 16px rgba(255, 59, 48, 0.4)',
        animation: isWsConnected ? 'pulse 2s ease-in-out infinite' : 'none'
      }} />
    </div>

    <div style={{
      display: 'flex',
      gap: '0.5rem',
      alignItems: 'center',
      flexWrap: 'wrap',
      flex: 1,
      justifyContent: 'flex-end'
    }}>
      {spotPrice > 0 && (
        <div style={{
          padding: '0.4rem 0.7rem',
          background: 'rgba(59, 130, 246, 0.15)',
          borderRadius: '6px',
          border: '1px solid rgba(59, 130, 246, 0.3)',
          display: 'flex',
          alignItems: 'center',
          gap: '0.4rem'
        }}>
          <span style={{ color: '#60a5fa', fontSize: '11px', fontWeight: '600' }}>
            {getDisplayName(selectedInstrument)}
          </span>
          <span style={{ color: theme === 'light' ? '#000000' : '#ffffff', fontWeight: '700', fontSize: '13px' }}>
            {spotPrice.toFixed(2)}
          </span>
        </div>
      )}

      {atmStrike > 0 && (
        <div style={{
          padding: '0.4rem 0.7rem',
          background: 'rgba(168, 85, 247, 0.15)',
          borderRadius: '6px',
          border: '1px solid rgba(168, 85, 247, 0.3)',
          display: 'flex',
          alignItems: 'center',
          gap: '0.4rem'
        }}>
          <span style={{ color: '#c084fc', fontSize: '11px', fontWeight: '600' }}>ATM</span>
          <span style={{ color: theme === 'light' ? '#000000' : '#ffffff', fontWeight: '700', fontSize: '13px' }}>{atmStrike}</span>
        </div>
      )}

      {atmCallIV > 0 && atmPutIV > 0 && (
        <div style={{
          padding: '0.4rem 0.7rem',
          background: 'rgba(34, 197, 94, 0.12)',
          borderRadius: '6px',
          border: '1px solid rgba(34, 197, 94, 0.25)',
          display: 'flex',
          alignItems: 'center',
          gap: '0.6rem'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
            <span style={{ color: '#4ade80', fontSize: '11px', fontWeight: '600' }}>CE IV</span>
            <span style={{ color: '#22c55e', fontWeight: '700', fontSize: '12px' }}>{atmCallIV.toFixed(2)}</span>
          </div>
          <div style={{
            width: '1px',
            height: '14px',
            background: theme === 'light' ? 'rgba(0, 0, 0, 0.15)' : 'rgba(255, 255, 255, 0.15)'
          }} />
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
            <span style={{ color: '#fca5a5', fontSize: '11px', fontWeight: '600' }}>PE IV</span>
            <span style={{ color: '#ef4444', fontWeight: '700', fontSize: '12px' }}>{atmPutIV.toFixed(2)}</span>
          </div>
        </div>
      )}

      <div style={{
        padding: '0.3rem 0.5rem',
        background: theme === 'light' ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.05)',
        borderRadius: '6px',
        border: theme === 'light' ? '1px solid rgba(0, 0, 0, 0.08)' : '1px solid rgba(255, 255, 255, 0.1)',
        display: 'flex',
        gap: '0.3rem',
        alignItems: 'center'
      }}>
        <button
          onClick={() => onStrikeRangeChange(Math.max(1, strikeRange - 1))}
          style={{
            padding: '0.25rem 0.5rem',
            background: theme === 'light' ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.08)',
            border: theme === 'light' ? '1px solid rgba(0, 0, 0, 0.1)' : '1px solid rgba(255, 255, 255, 0.15)',
            borderRadius: '4px',
            color: theme === 'light' ? '#000000' : '#ffffff',
            fontSize: '13px',
            fontWeight: '600',
            cursor: 'pointer',
            transition: 'all 0.2s',
            minWidth: '28px'
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.15)';
            e.currentTarget.style.transform = 'scale(1.05)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = theme === 'light' ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.08)';
            e.currentTarget.style.transform = 'scale(1)';
          }}
        >
          −
        </button>
        <span style={{
          color: theme === 'light' ? '#000000' : '#ffffff',
          fontSize: '12px',
          fontWeight: '600',
          minWidth: '70px',
          textAlign: 'center',
          letterSpacing: '0.3px'
        }}>
          ±{strikeRange} strikes
        </span>
        <button
          onClick={() => onStrikeRangeChange(strikeRange + 1)}
          style={{
            padding: '0.25rem 0.5rem',
            background: theme === 'light' ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.08)',
            border: theme === 'light' ? '1px solid rgba(0, 0, 0, 0.1)' : '1px solid rgba(255, 255, 255, 0.15)',
            borderRadius: '4px',
            color: theme === 'light' ? '#000000' : '#ffffff',
            fontSize: '13px',
            fontWeight: '600',
            cursor: 'pointer',
            transition: 'all 0.2s',
            minWidth: '28px'
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.15)';
            e.currentTarget.style.transform = 'scale(1.05)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = theme === 'light' ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.08)';
            e.currentTarget.style.transform = 'scale(1)';
          }}
        >
          +
        </button>
      </div>

      <div style={{ position: 'relative', display: 'inline-block' }}>
        <select
          value={selectedInstrument}
          onChange={(e) => onInstrumentChange(e.target.value)}
          style={{
            padding: '0.45rem 1.8rem 0.45rem 0.6rem',
            background: theme === 'light' ? 'rgba(255, 255, 255, 0.9)' : 'rgba(30, 30, 30, 0.8)',
            border: theme === 'light' ? '1px solid rgba(0, 0, 0, 0.1)' : '1px solid rgba(255, 255, 255, 0.15)',
            borderRadius: '6px',
            color: theme === 'light' ? '#000000' : '#ffffff',
            fontSize: '12px',
            fontWeight: '600',
            cursor: 'pointer',
            outline: 'none',
            transition: 'all 0.2s',
            appearance: 'none',
            WebkitAppearance: 'none',
            MozAppearance: 'none' as never
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.borderColor = 'rgba(139, 92, 246, 0.5)';
            e.currentTarget.style.background = theme === 'light' ? 'rgba(255, 255, 255, 1)' : 'rgba(30, 30, 30, 0.95)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.borderColor = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.15)';
            e.currentTarget.style.background = theme === 'light' ? 'rgba(255, 255, 255, 0.9)' : 'rgba(30, 30, 30, 0.8)';
          }}
        >
          {instruments.map((inst) => (
            <option key={inst.instrument_key} value={inst.instrument_key}>
              {getDisplayName(inst.instrument_key)}
            </option>
          ))}
        </select>
        <svg style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={theme === 'light' ? '#000000' : '#ffffff'} strokeWidth="2" strokeLinecap="round"/>
        </svg>
      </div>

      <div style={{ position: 'relative', display: 'inline-block' }}>
        <select
          value={selectedExpiry}
          onChange={(e) => onExpiryChange(e.target.value)}
          style={{
            padding: '0.45rem 1.8rem 0.45rem 0.6rem',
            background: theme === 'light' ? 'rgba(255, 255, 255, 0.9)' : 'rgba(30, 30, 30, 0.8)',
            border: theme === 'light' ? '1px solid rgba(0, 0, 0, 0.1)' : '1px solid rgba(255, 255, 255, 0.15)',
            borderRadius: '6px',
            color: theme === 'light' ? '#000000' : '#ffffff',
            fontSize: '12px',
            fontWeight: '600',
            cursor: 'pointer',
            outline: 'none',
            transition: 'all 0.2s',
            appearance: 'none',
            WebkitAppearance: 'none',
            MozAppearance: 'none' as never
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.borderColor = 'rgba(139, 92, 246, 0.5)';
            e.currentTarget.style.background = theme === 'light' ? 'rgba(255, 255, 255, 1)' : 'rgba(30, 30, 30, 0.95)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.borderColor = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.15)';
            e.currentTarget.style.background = theme === 'light' ? 'rgba(255, 255, 255, 0.9)' : 'rgba(30, 30, 30, 0.8)';
          }}
        >
          {expiries.map((expiry) => (
            <option key={expiry} value={expiry}>
              {expiry}
            </option>
          ))}
        </select>
        <svg style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={theme === 'light' ? '#000000' : '#ffffff'} strokeWidth="2" strokeLinecap="round"/>
        </svg>
      </div>
    </div>
  </div>
)));

export default function Home({ theme }: { theme: 'light' | 'dark' }) {
  const [data, setData] = useState<OptionChainRow[]>([]);
  const [allData, setAllData] = useState<OptionChainRow[]>([]);
  const [strikeRange, setStrikeRange] = useState<number>(5);
  const [selectedInstrument, setSelectedInstrument] = useState<string>('');
  const [instruments, setInstruments] = useState<InstrumentConfig[]>([]);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [expiries, setExpiries] = useState<string[]>([]);
  const [instrumentKeys, setInstrumentKeys] = useState<string[]>([]);
  const [instrumentMap, setInstrumentMap] = useState<Map<string, any>>(new Map());
  const [upstoxToken, setUpstoxToken] = useState<string>('');
  const [instrumentKeysMap, setInstrumentKeysMap] = useState<Map<number, { callKey: string; putKey: string }>>(new Map());
  const [exposureData, setExposureData] = useState<ExposureData[]>([]);
  const [contractSize, setContractSize] = useState<number>(1);
  const [oiData, setOiData] = useState<any>(null);

  // Chart modal ref
  const chartModalRef = useRef<ChartModalRef>(null);

  // Pie chart refs
  const oiPieChartRef = useRef<HTMLDivElement>(null);
  const oiChgPieChartRef = useRef<HTMLDivElement>(null);
  const volumePieChartRef = useRef<HTMLDivElement>(null);
  const deltaPcrPieChartRef = useRef<HTMLDivElement>(null);

  // Chart root refs
  const oiPieRootRef = useRef<am5.Root | null>(null);
  const oiChgPieRootRef = useRef<am5.Root | null>(null);
  const volumePieRootRef = useRef<am5.Root | null>(null);
  const deltaPcrPieRootRef = useRef<am5.Root | null>(null);

  // Chart series refs
  const oiPieSeriesRef = useRef<am5percent.PieSeries | null>(null);
  const oiChgPieSeriesRef = useRef<am5percent.PieSeries | null>(null);
  const volumePieSeriesRef = useRef<am5percent.PieSeries | null>(null);
  const deltaPcrPieSeriesRef = useRef<am5percent.PieSeries | null>(null);

  // Center label refs
  const oiPieLabelRef = useRef<am5.Label | null>(null);
  const oiChgPieLabelRef = useRef<am5.Label | null>(null);
  const volumePieLabelRef = useRef<am5.Label | null>(null);
  const deltaPcrPieLabelRef = useRef<am5.Label | null>(null);

  const { getInstrumentKeysForExpiry, setInstrumentKeysForExpiry } = useMarketDataStore();

  const wsInstrumentKeys = useMemo(() => {
    if (instrumentKeys.length === 0 || !selectedInstrument) return [];
    const keysSet = new Set(instrumentKeys);
    const spotIndexKey = getSpotIndexKey(selectedInstrument);
    keysSet.add(spotIndexKey);
    return Array.from(keysSet);
  }, [instrumentKeys, selectedInstrument]);

  const { isConnected } = useOptionChainWebSocket({
    token: upstoxToken,
    instrumentKeys: wsInstrumentKeys,
    enabled: upstoxToken !== '' && wsInstrumentKeys.length > 0,
  });

  // Web Worker for Delta OI and Gamma Exposure calculations
  // Build strike instruments map from instrumentKeysMap
  const strikeInstruments = useMemo(() => {
    return Array.from(instrumentKeysMap.entries()).map(([strike, keys]) => ({
      strike,
      callKey: keys.callKey,
      putKey: keys.putKey,
    }));
  }, [instrumentKeysMap]);

  const { exposureData: wsExposureData, spotPrice: hookSpotPrice } = useOptionChainExposure({
    strikeInstruments,
    enabled: upstoxToken !== '' && strikeInstruments.length > 0,
    instrumentKey: selectedInstrument,
  });

  // Debug WebSocket connection
  useEffect(() => {
    console.log('[HOME WS] Connection status:', {
      isConnected,
      hasToken: upstoxToken !== '',
      instrumentKeysCount: wsInstrumentKeys.length,
      enabled: upstoxToken !== '' && wsInstrumentKeys.length > 0
    });
  }, [isConnected, upstoxToken, wsInstrumentKeys.length]);

  // Track spot price from WebSocket (NIFTY Index)
  const [spotLTP, setSpotLTP] = useState<number>(0);

  // Use WebSocket spot price with debouncing to prevent flickering
  const spotPrice = useMemo(() => {
    // Prefer WebSocket spot if available and valid
    if (spotLTP > 0) return spotLTP;
    // Fall back to hook spot price
    if (hookSpotPrice > 0) return hookSpotPrice;
    return 0;
  }, [spotLTP, hookSpotPrice]);

  const atmStrike = useMemo(() => {
    const strikeInterval = getStrikeInterval(selectedInstrument);
    return calculateATMStrike(spotPrice, strikeInterval);
  }, [spotPrice, selectedInstrument]);

  // Calculate ATM Call and Put IV
  const atmIV = useMemo(() => {
    if (atmStrike === 0 || data.length === 0) {
      return { callIV: 0, putIV: 0 };
    }

    const atmRow = data.find(row => row.strike === atmStrike);
    if (atmRow) {
      return {
        callIV: atmRow.call_iv || 0,
        putIV: atmRow.put_iv || 0
      };
    }

    return { callIV: 0, putIV: 0 };
  }, [atmStrike, data]);

  // Calculate highest activity strikes for each chart type (CE and PE separately)
  const highestActivityStrikes = useMemo(() => {
    const strikeInterval = getStrikeInterval(selectedInstrument);
    const minStrike = atmStrike - (strikeRange * strikeInterval);
    const maxStrike = atmStrike + (strikeRange * strikeInterval);

    // Filter data within strike range
    const filteredData = data.filter(row => row.strike >= minStrike && row.strike <= maxStrike);
    const filteredExposure = exposureData.filter(row => row.strike_price >= minStrike && row.strike_price <= maxStrike);

    // Highest CE OI and PE OI
    let highestCeOI = { strike: 0, value: 0 };
    let highestPeOI = { strike: 0, value: 0 };
    filteredData.forEach(row => {
      if ((row.call_oi || 0) > highestCeOI.value) {
        highestCeOI = { strike: row.strike, value: row.call_oi || 0 };
      }
      if ((row.put_oi || 0) > highestPeOI.value) {
        highestPeOI = { strike: row.strike, value: row.put_oi || 0 };
      }
    });

    // Highest CE Volume and PE Volume
    let highestCeVolume = { strike: 0, value: 0 };
    let highestPeVolume = { strike: 0, value: 0 };
    filteredData.forEach(row => {
      if ((row.call_volume || 0) > highestCeVolume.value) {
        highestCeVolume = { strike: row.strike, value: row.call_volume || 0 };
      }
      if ((row.put_volume || 0) > highestPeVolume.value) {
        highestPeVolume = { strike: row.strike, value: row.put_volume || 0 };
      }
    });

    // Highest CE OI Change (positive) and PE OI Change (positive)
    let highestCeOIChgPos = { strike: 0, value: 0 };
    let highestPeOIChgPos = { strike: 0, value: 0 };
    // Highest CE OI Change (negative) and PE OI Change (negative)
    let highestCeOIChgNeg = { strike: 0, value: 0 };
    let highestPeOIChgNeg = { strike: 0, value: 0 };
    filteredData.forEach(row => {
      // Positive changes (OI added)
      if ((row.call_oi_chg || 0) > highestCeOIChgPos.value) {
        highestCeOIChgPos = { strike: row.strike, value: row.call_oi_chg || 0 };
      }
      if ((row.put_oi_chg || 0) > highestPeOIChgPos.value) {
        highestPeOIChgPos = { strike: row.strike, value: row.put_oi_chg || 0 };
      }
      // Negative changes (OI unwinding) - track most negative
      if ((row.call_oi_chg || 0) < -highestCeOIChgNeg.value) {
        highestCeOIChgNeg = { strike: row.strike, value: Math.abs(row.call_oi_chg || 0) };
      }
      if ((row.put_oi_chg || 0) < -highestPeOIChgNeg.value) {
        highestPeOIChgNeg = { strike: row.strike, value: Math.abs(row.put_oi_chg || 0) };
      }
    });

    // Highest CE Delta OI and PE Delta OI
    let highestCeDeltaOI = { strike: 0, value: 0 };
    let highestPeDeltaOI = { strike: 0, value: 0 };
    filteredExposure.forEach(row => {
      if (Math.abs(row.call_delta_oi || 0) > highestCeDeltaOI.value) {
        highestCeDeltaOI = { strike: row.strike_price, value: Math.abs(row.call_delta_oi || 0) };
      }
      if (Math.abs(row.put_delta_oi || 0) > highestPeDeltaOI.value) {
        highestPeDeltaOI = { strike: row.strike_price, value: Math.abs(row.put_delta_oi || 0) };
      }
    });

    // Highest CE Gamma and PE Gamma
    let highestCeGamma = { strike: 0, value: 0 };
    let highestPeGamma = { strike: 0, value: 0 };
    filteredExposure.forEach(row => {
      if (Math.abs(row.call_gamma_exposure || 0) > highestCeGamma.value) {
        highestCeGamma = { strike: row.strike_price, value: Math.abs(row.call_gamma_exposure || 0) };
      }
      if (Math.abs(row.put_gamma_exposure || 0) > highestPeGamma.value) {
        highestPeGamma = { strike: row.strike_price, value: Math.abs(row.put_gamma_exposure || 0) };
      }
    });

    return {
      ceOI: highestCeOI.strike,
      peOI: highestPeOI.strike,
      ceVolume: highestCeVolume.strike,
      peVolume: highestPeVolume.strike,
      ceOIChgPos: highestCeOIChgPos.strike,
      peOIChgPos: highestPeOIChgPos.strike,
      ceOIChgNeg: highestCeOIChgNeg.strike,
      peOIChgNeg: highestPeOIChgNeg.strike,
      ceDeltaOI: highestCeDeltaOI.strike,
      peDeltaOI: highestPeDeltaOI.strike,
      ceGamma: highestCeGamma.strike,
      peGamma: highestPeGamma.strike
    };
  }, [data, exposureData, atmStrike, strikeRange, selectedInstrument]);

  const handleInstrumentChange = useCallback((instrumentKey: string) => {
    setSelectedInstrument(instrumentKey);
    const instrument = instruments.find(inst => inst.instrument_key === instrumentKey);
    if (instrument) {
      setExpiries(instrument.expiry_dates);
      if (instrument.expiry_dates.length > 0) {
        setSelectedExpiry(instrument.expiry_dates[0]);
      }
    }
    // Set contract size
    const size = getContractSize(instrumentKey);
    setContractSize(size);
  }, [instruments]);

  const handleStrikeRangeChange = useCallback((range: number) => {
    setStrikeRange(range);
  }, []);

  const handleExpiryChange = useCallback((expiry: string) => {
    setSelectedExpiry(expiry);
  }, []);

  useEffect(() => {
    fetchUpstoxToken();
    fetchInstruments();
  }, []);

  useEffect(() => {
    if (selectedExpiry && selectedInstrument) {
      fetchInstrumentKeysForExpiry(selectedExpiry);
    }
  }, [selectedExpiry, selectedInstrument]);

  useEffect(() => {
    if (selectedExpiry && selectedInstrument) {
      fetchOptionChainData(selectedExpiry);
      if (!isConnected) {
        const intervalId = setInterval(() => {
          fetchOptionChainData(selectedExpiry);
        }, 5000);
        return () => clearInterval(intervalId);
      }
    }
  }, [selectedExpiry, selectedInstrument, isConnected]);

  useEffect(() => {
    if (!selectedInstrument) return;
    const spotIndexKey = getSpotIndexKey(selectedInstrument);
    const cached = wsManager.get(spotIndexKey);
    if (cached && cached.ltp > 0) setSpotLTP(cached.ltp);
    return wsManager.subscribe(spotIndexKey, (d) => {
      if (d.ltp > 0) setSpotLTP(d.ltp);
    });
  }, [selectedInstrument]);

  const strikeToKeysMap = useMemo(() => {
    const map = new Map<number, { callKey: string; putKey: string }>();
    instrumentMap.forEach((value, key) => {
      const { strike, optionType } = value;
      if (!map.has(strike)) {
        map.set(strike, { callKey: '', putKey: '' });
      }
      const entry = map.get(strike)!;
      if (optionType === 'CE') {
        entry.callKey = key;
      } else if (optionType === 'PE') {
        entry.putKey = key;
      }
    });
    return map;
  }, [instrumentMap]);

  // Merge WS ticks into option chain rows via wsManager wildcard — only this component re-renders
  useEffect(() => {
    if (strikeToKeysMap.size === 0) return;

    const watchedKeys = new Set<string>();
    strikeToKeysMap.forEach(({ callKey, putKey }) => {
      if (callKey) watchedKeys.add(callKey);
      if (putKey) watchedKeys.add(putKey);
    });

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const dirty = new Set<string>();

    const flush = () => {
      debounceTimer = null;
      const changed = new Set(dirty);
      dirty.clear();
      setAllData((currentData) => {
        let hasChanges = false;
        const updatedData = currentData.map((row) => {
          const keys = strikeToKeysMap.get(row.strike);
          if (!keys) return row;
          const callDirty = keys.callKey && changed.has(keys.callKey);
          const putDirty = keys.putKey && changed.has(keys.putKey);
          if (!callDirty && !putDirty) return row;
          let rowChanged = false;
          const updatedRow = { ...row };
          if (callDirty) {
            const callData = wsManager.get(keys.callKey);
            if (callData && (updatedRow.call_ltp !== callData.ltp || updatedRow.call_oi !== callData.oi)) {
              rowChanged = true;
              updatedRow.call_ltp = callData.ltp; updatedRow.call_delta = callData.delta;
              updatedRow.call_gamma = callData.gamma; updatedRow.call_theta = callData.theta;
              updatedRow.call_vega = callData.vega; updatedRow.call_iv = callData.iv;
              updatedRow.call_oi = callData.oi;
              updatedRow.call_volume = callData.vtt ? parseInt(callData.vtt, 10) : updatedRow.call_volume;
            }
          }
          if (putDirty) {
            const putData = wsManager.get(keys.putKey);
            if (putData && (updatedRow.put_ltp !== putData.ltp || updatedRow.put_oi !== putData.oi)) {
              rowChanged = true;
              updatedRow.put_ltp = putData.ltp; updatedRow.put_delta = putData.delta;
              updatedRow.put_gamma = putData.gamma; updatedRow.put_theta = putData.theta;
              updatedRow.put_vega = putData.vega; updatedRow.put_iv = putData.iv;
              updatedRow.put_oi = putData.oi;
              updatedRow.put_volume = putData.vtt ? parseInt(putData.vtt, 10) : updatedRow.put_volume;
            }
          }
          if (rowChanged) hasChanges = true;
          return rowChanged ? updatedRow : row;
        });
        return hasChanges ? updatedData : currentData;
      });
    };

    const unsub = wsManager.subscribeAll((key) => {
      if (!watchedKeys.has(key)) return;
      dirty.add(key);
      if (!debounceTimer) debounceTimer = setTimeout(flush, 50);
    });

    flush(); // seed from current snapshot

    return () => {
      unsub();
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strikeToKeysMap]);

  // Filter data based on ATM strike and strike range
  useEffect(() => {
    if (allData.length === 0 || atmStrike === 0) {
      setData(allData);
      return;
    }

    const strikeInterval = getStrikeInterval(selectedInstrument);
    const minStrike = atmStrike - (strikeRange * strikeInterval);
    const maxStrike = atmStrike + (strikeRange * strikeInterval);

    const filteredData = allData.filter(row => row.strike >= minStrike && row.strike <= maxStrike);
    setData(filteredData);
  }, [allData, atmStrike, strikeRange, selectedInstrument]);

  // Fetch gamma exposure and delta OI data
  useEffect(() => {
    if (!selectedExpiry || !selectedInstrument) return;

    const fetchExposureData = async () => {
      try {
        const targetUnderlying = extractUnderlyingName(selectedInstrument);

        // Fetch gamma exposure data
        const gammaExposureUrl = `http://localhost:8080/api/gamma-exposure-1percent?expiry=${encodeURIComponent(selectedExpiry)}&underlying=${encodeURIComponent(targetUnderlying)}`;
        const gammaExposureResponse = await fetch(gammaExposureUrl);
        const gammaExposureResult = await gammaExposureResponse.json();

        // Fetch delta OI data
        const exposureUrl = `http://localhost:8080/api/exposure?expiry=${encodeURIComponent(selectedExpiry)}&underlying=${encodeURIComponent(targetUnderlying)}`;
        const exposureResponse = await fetch(exposureUrl);
        const exposureResult = await exposureResponse.json();

        if (gammaExposureResult.success && exposureResult.success) {
          const exposureMap = new Map<number, any>();

          // Add gamma exposure data
          gammaExposureResult.data?.gamma_exposure_data?.forEach((item: any) => {
            exposureMap.set(item.strike_price, {
              strike_price: item.strike_price,
              call_gamma_exposure: (item.call_gamma_exp || 0) * contractSize,
              put_gamma_exposure: (item.put_gamma_exp || 0) * contractSize,
              net_gamma_exposure: ((item.call_gamma_exp || 0) + (item.put_gamma_exp || 0)) * contractSize,
              call_delta_oi: 0,
              put_delta_oi: 0
            });
          });

          // Add delta OI data
          exposureResult.data?.exposure_data?.forEach((item: any) => {
            const existing = exposureMap.get(item.strike_price);
            if (existing) {
              existing.call_delta_oi = (item.call_delta_oi || 0) * contractSize;
              existing.put_delta_oi = (item.put_delta_oi || 0) * contractSize;
            } else {
              exposureMap.set(item.strike_price, {
                strike_price: item.strike_price,
                call_gamma_exposure: 0,
                put_gamma_exposure: 0,
                net_gamma_exposure: 0,
                call_delta_oi: (item.call_delta_oi || 0) * contractSize,
                put_delta_oi: (item.put_delta_oi || 0) * contractSize
              });
            }
          });

          const combinedData = Array.from(exposureMap.values()).sort((a, b) => a.strike_price - b.strike_price);
          setExposureData(combinedData);
        }
      } catch (error) {
        console.error('[HOME] Error fetching exposure data:', error);
      }
    };

    fetchExposureData();
    const interval = setInterval(fetchExposureData, 5000);
    return () => clearInterval(interval);
  }, [selectedExpiry, selectedInstrument, contractSize]);

  // Fetch OI data for pie charts
  useEffect(() => {
    if (!selectedExpiry || !selectedInstrument) return;

    const fetchOIData = async () => {
      try {
        const targetUnderlying = extractUnderlyingName(selectedInstrument);
        const response = await fetch(`http://localhost:8080/api/oi?expiry=${encodeURIComponent(selectedExpiry)}&underlying=${encodeURIComponent(targetUnderlying)}`);
        const result = await response.json();

        if (result.success && result.data) {
          setOiData(result);
        }
      } catch (error) {
        console.error('[HOME] Error fetching OI data:', error);
      }
    };

    fetchOIData();
    const interval = setInterval(fetchOIData, 10000);
    return () => clearInterval(interval);
  }, [selectedExpiry, selectedInstrument]);

  // Create OI Pie Chart
  useEffect(() => {
    if (!oiPieChartRef.current || !oiData) return;
    if (oiPieRootRef.current) return;

    const root = am5.Root.new(oiPieChartRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    oiPieRootRef.current = root;

    const chart = root.container.children.push(
      am5percent.PieChart.new(root, {
        layout: root.verticalLayout,
        innerRadius: am5.percent(65)
      })
    );

    const series = chart.series.push(
      am5percent.PieSeries.new(root, {
        valueField: 'value',
        categoryField: 'category',
        alignLabels: false
      })
    );

    series.slices.template.setAll({
      cornerRadius: 8,
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    series.slices.template.adapters.add('fill', (fill, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const category = (dataItem.dataContext as any).category;
        if (category === 'C OI') {
          return am5.color(0x10b981);
        } else {
          return am5.color(0xef4444);
        }
      }
      return fill;
    });

    series.labels.template.setAll({
      fontSize: 11,
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      text: "{category}\n{value}",
      radius: 10
    });

    series.labels.template.adapters.add("text", (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const dataContext = dataItem.dataContext as any;
        const value = dataContext.value;
        const category = dataContext.category;
        return `${category}\n${formatOI(value)}`;
      }
      return text;
    });

    const data = [
      { category: 'C OI', value: oiData.data.total_call_oi },
      { category: 'P OI', value: oiData.data.total_put_oi }
    ];

    series.data.setAll(data);
    oiPieSeriesRef.current = series;

    const pcr = oiData.data.total_put_oi / oiData.data.total_call_oi;
    const pcrColor = pcr > 1 ? 0xff453a : 0x30d158;

    const centerLabel = root.container.children.push(
      am5.Label.new(root, {
        text: `PCR\n${pcr.toFixed(2)}`,
        fontSize: 18,
        fontWeight: '700',
        fill: am5.color(pcrColor),
        textAlign: 'center',
        centerX: am5.percent(50),
        centerY: am5.percent(50),
        x: am5.percent(50),
        y: am5.percent(50)
      })
    );

    oiPieLabelRef.current = centerLabel;
    series.appear(1000, 100);
  }, [oiData, theme]);

  // Update OI Pie Chart
  useEffect(() => {
    if (!oiPieSeriesRef.current || !oiPieLabelRef.current || !oiData) return;

    const data = [
      { category: 'C OI', value: oiData.data.total_call_oi },
      { category: 'P OI', value: oiData.data.total_put_oi }
    ];

    oiPieSeriesRef.current.data.setAll(data);

    const pcr = oiData.data.total_put_oi / oiData.data.total_call_oi;
    const pcrColor = pcr > 1 ? 0xff453a : 0x30d158;
    oiPieLabelRef.current.set('text', `PCR\n${pcr.toFixed(2)}`);
    oiPieLabelRef.current.set('fill', am5.color(pcrColor));
  }, [oiData]);

  // Cleanup OI Pie Chart
  useEffect(() => {
    return () => {
      if (oiPieRootRef.current) {
        oiPieRootRef.current.dispose();
      }
    };
  }, []);

  // Create OI Change Pie Chart
  useEffect(() => {
    if (!oiChgPieChartRef.current || !oiData) return;
    if (oiChgPieRootRef.current) return;

    const root = am5.Root.new(oiChgPieChartRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    oiChgPieRootRef.current = root;

    const chart = root.container.children.push(
      am5percent.PieChart.new(root, {
        layout: root.verticalLayout,
        innerRadius: am5.percent(65)
      })
    );

    const series = chart.series.push(
      am5percent.PieSeries.new(root, {
        valueField: 'value',
        categoryField: 'category',
        alignLabels: false
      })
    );

    series.slices.template.setAll({
      cornerRadius: 8,
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    series.slices.template.adapters.add('fill', (fill, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const category = (dataItem.dataContext as any).category;
        if (category === 'C OI Chg') {
          return am5.color(0x10b981);
        } else {
          return am5.color(0xef4444);
        }
      }
      return fill;
    });

    series.labels.template.setAll({
      fontSize: 11,
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      radius: 10
    });

    const callOiChg = oiData.data.total_call_oi_chg;
    const putOiChg = oiData.data.total_put_oi_chg;
    const callSign = callOiChg >= 0 ? '+' : '';
    const putSign = putOiChg >= 0 ? '+' : '';

    const data = [
      { category: 'C OI Chg', value: Math.abs(callOiChg), signed: `${callSign}${formatOI(callOiChg)}` },
      { category: 'P OI Chg', value: Math.abs(putOiChg), signed: `${putSign}${formatOI(putOiChg)}` }
    ];

    series.data.setAll(data);
    oiChgPieSeriesRef.current = series;

    const pcrChg = Math.abs(putOiChg) / Math.abs(callOiChg);
    const pcrChgColor = pcrChg > 1 ? 0xff453a : 0x30d158;

    const centerLabel = root.container.children.push(
      am5.Label.new(root, {
        text: `Chg PCR\n${pcrChg.toFixed(2)}`,
        fontSize: 16,
        fontWeight: '700',
        fill: am5.color(pcrChgColor),
        textAlign: 'center',
        centerX: am5.percent(50),
        centerY: am5.percent(50),
        x: am5.percent(50),
        y: am5.percent(50)
      })
    );

    oiChgPieLabelRef.current = centerLabel;
    series.appear(1000, 100);
  }, [oiData, theme]);

  // Cleanup OI Change Pie Chart
  useEffect(() => {
    return () => {
      if (oiChgPieRootRef.current) {
        oiChgPieRootRef.current.dispose();
      }
    };
  }, []);

  // Create Volume Pie Chart
  useEffect(() => {
    if (!volumePieChartRef.current || !oiData) return;
    if (volumePieRootRef.current) return;

    const root = am5.Root.new(volumePieChartRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    volumePieRootRef.current = root;

    const chart = root.container.children.push(
      am5percent.PieChart.new(root, {
        layout: root.verticalLayout,
        innerRadius: am5.percent(65)
      })
    );

    const series = chart.series.push(
      am5percent.PieSeries.new(root, {
        valueField: 'value',
        categoryField: 'category',
        alignLabels: false
      })
    );

    series.slices.template.setAll({
      cornerRadius: 8,
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    series.slices.template.adapters.add('fill', (fill, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const category = (dataItem.dataContext as any).category;
        if (category === 'C Vol') {
          return am5.color(0x10b981);
        } else {
          return am5.color(0xef4444);
        }
      }
      return fill;
    });

    series.labels.template.setAll({
      fontSize: 11,
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      radius: 10
    });

    const data = [
      { category: 'C Vol', value: oiData.data.total_call_volume },
      { category: 'P Vol', value: oiData.data.total_put_volume }
    ];

    series.data.setAll(data);
    volumePieSeriesRef.current = series;

    const vcr = oiData.data.total_put_volume / oiData.data.total_call_volume;
    const vcrColor = vcr > 1 ? 0xff453a : 0x30d158;

    const centerLabel = root.container.children.push(
      am5.Label.new(root, {
        text: `VCR\n${vcr.toFixed(2)}`,
        fontSize: 18,
        fontWeight: '700',
        fill: am5.color(vcrColor),
        textAlign: 'center',
        centerX: am5.percent(50),
        centerY: am5.percent(50),
        x: am5.percent(50),
        y: am5.percent(50)
      })
    );

    volumePieLabelRef.current = centerLabel;
    series.appear(1000, 100);
  }, [oiData, theme]);

  // Cleanup Volume Pie Chart
  useEffect(() => {
    return () => {
      if (volumePieRootRef.current) {
        volumePieRootRef.current.dispose();
      }
    };
  }, []);

  // Create Delta PCR Pie Chart
  useEffect(() => {
    if (!deltaPcrPieChartRef.current || exposureData.length === 0) return;
    if (deltaPcrPieRootRef.current) return;

    const root = am5.Root.new(deltaPcrPieChartRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }
    deltaPcrPieRootRef.current = root;

    const chart = root.container.children.push(
      am5percent.PieChart.new(root, {
        layout: root.verticalLayout,
        innerRadius: am5.percent(65)
      })
    );

    const series = chart.series.push(
      am5percent.PieSeries.new(root, {
        valueField: 'value',
        categoryField: 'category',
        alignLabels: false
      })
    );

    series.slices.template.setAll({
      cornerRadius: 8,
      strokeWidth: 0,
      fillOpacity: 0.8
    });

    series.slices.template.adapters.add('fill', (fill, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const category = (dataItem.dataContext as any).category;
        if (category === 'C Δ OI') {
          return am5.color(0x10b981);
        } else {
          return am5.color(0xef4444);
        }
      }
      return fill;
    });

    series.labels.template.setAll({
      fontSize: 11,
      fill: am5.color(theme === 'light' ? 0x000000 : 0xffffff),
      radius: 10
    });

    const totalCallDeltaOI = exposureData.reduce((sum, item) => sum + Math.abs(item.call_delta_oi || 0), 0);
    const totalPutDeltaOI = exposureData.reduce((sum, item) => sum + Math.abs(item.put_delta_oi || 0), 0);

    const data = [
      { category: 'C Δ OI', value: totalCallDeltaOI },
      { category: 'P Δ OI', value: totalPutDeltaOI }
    ];

    series.data.setAll(data);
    deltaPcrPieSeriesRef.current = series;

    const deltaPCR = totalPutDeltaOI / totalCallDeltaOI;
    const deltaPCRColor = deltaPCR > 1 ? 0xff453a : 0x30d158;

    const centerLabel = root.container.children.push(
      am5.Label.new(root, {
        text: `ΔPCR\n${deltaPCR.toFixed(2)}`,
        fontSize: 16,
        fontWeight: '700',
        fill: am5.color(deltaPCRColor),
        textAlign: 'center',
        centerX: am5.percent(50),
        centerY: am5.percent(50),
        x: am5.percent(50),
        y: am5.percent(50)
      })
    );

    deltaPcrPieLabelRef.current = centerLabel;
    series.appear(1000, 100);
  }, [exposureData, theme]);

  // Update Delta PCR Pie Chart
  useEffect(() => {
    if (!deltaPcrPieSeriesRef.current || !deltaPcrPieLabelRef.current || exposureData.length === 0) return;

    const totalCallDeltaOI = exposureData.reduce((sum, item) => sum + Math.abs(item.call_delta_oi || 0), 0);
    const totalPutDeltaOI = exposureData.reduce((sum, item) => sum + Math.abs(item.put_delta_oi || 0), 0);

    const data = [
      { category: 'C Δ OI', value: totalCallDeltaOI },
      { category: 'P Δ OI', value: totalPutDeltaOI }
    ];

    deltaPcrPieSeriesRef.current.data.setAll(data);

    const deltaPCR = totalPutDeltaOI / totalCallDeltaOI;
    const deltaPCRColor = deltaPCR > 1 ? 0xff453a : 0x30d158;
    deltaPcrPieLabelRef.current.set('text', `ΔPCR\n${deltaPCR.toFixed(2)}`);
    deltaPcrPieLabelRef.current.set('fill', am5.color(deltaPCRColor));
  }, [exposureData]);

  // Cleanup Delta PCR Pie Chart
  useEffect(() => {
    return () => {
      if (deltaPcrPieRootRef.current) {
        deltaPcrPieRootRef.current.dispose();
      }
    };
  }, []);

  const fetchUpstoxToken = useCallback(async () => {
    try {
      const response = await fetch('http://localhost:8080/api/config');
      const result = await response.json();
      if (result.success && result.data && result.data.upstox_token) {
        setUpstoxToken(result.data.upstox_token);
      }
    } catch (error) {
      // Error
    }
  }, []);

  const fetchInstrumentKeysForExpiry = useCallback(async (expiry: string) => {
    try {
      const cacheKey = `${selectedInstrument}|${expiry}`;
      const cachedKeys = getInstrumentKeysForExpiry(cacheKey);
      if (cachedKeys && cachedKeys.length > 0) {
        setInstrumentKeys(cachedKeys);
        return cachedKeys;
      }

      const response = await fetch(`http://localhost:8080/api/config?instrument_key=${encodeURIComponent(selectedInstrument)}&expiry=${expiry}`);
      const result = await response.json();

      if (result.success && result.data && result.data.instrument_keys) {
        const keys = result.data.instrument_keys;
        setInstrumentKeysForExpiry(cacheKey, keys);
        setInstrumentKeys(keys);
        return keys;
      } else {
        return [];
      }
    } catch (error) {
      return [];
    }
  }, [selectedInstrument, getInstrumentKeysForExpiry, setInstrumentKeysForExpiry]);

  const fetchInstruments = useCallback(async () => {
    try {
      console.log('[HOME] Fetching instruments...');
      const response = await fetch('http://localhost:8080/api/instruments/configs');
      const result = await response.json();

      console.log('[HOME] Instrument configs received:', result);

      if (result.success && result.data && result.data.configs) {
        const configs: InstrumentConfig[] = result.data.configs;
        setInstruments(configs);

        if (configs.length > 0) {
          const firstInstrument = configs[0];
          setSelectedInstrument(firstInstrument.instrument_key);
          setExpiries(firstInstrument.expiry_dates);

          if (firstInstrument.expiry_dates.length > 0) {
            setSelectedExpiry(firstInstrument.expiry_dates[0]);
          }

          console.log('[HOME] Auto-selected instrument:', firstInstrument.instrument_key);
          console.log('[HOME] Available expiries:', firstInstrument.expiry_dates);
        }
      }
    } catch (err) {
      console.error('[HOME] Error fetching instruments:', err);
    }
  }, []);

  const fetchOptionChainData = useCallback(async (expiry: string) => {
    try {
      const targetUnderlying = extractUnderlyingName(selectedInstrument);
      console.log('[HOME] Fetching option chain data for:', { expiry, targetUnderlying, selectedInstrument });

      // Single aggregated fetch: [0]=ltp, [1]=prices, [2]=oi, [3]=greeks, [4]=exposure, [5]=gamma, [6]=instruments
      const spreadResponse = await fetch(`http://localhost:8080/api/spread-data?expiry=${encodeURIComponent(expiry)}&underlying=${encodeURIComponent(targetUnderlying)}`);
      const spreadResult = await spreadResponse.json();

      if (!spreadResult.success || !Array.isArray(spreadResult.data) || spreadResult.data.length < 7) {
        return;
      }

      // Extract from positional array
      const ltpData = { success: true, data: spreadResult.data[0] };
      const pricesData = { success: true, data: spreadResult.data[1] };
      const oiData = { success: true, data: spreadResult.data[2] };
      const greeksData = { success: true, data: spreadResult.data[3] };
      const instrumentsData = { success: true, data: spreadResult.data[6] };

      const ltpMap = new Map<number, number>();
      ltpData.data.forEach((row: any[]) => {
        const [id, ltp] = row;
        ltpMap.set(id, ltp || 0);
      });

      const closeMap = new Map<number, number>();
      pricesData.data.prices.forEach((row: any[]) => {
        const [id, close] = row;
        closeMap.set(id, close || 0);
      });

      const greeksMap = new Map<number, { delta: number; gamma: number; theta: number; vega: number; iv: number }>();
      greeksData.data.forEach((row: any[]) => {
        const [id, delta, gamma, theta, vega, iv] = row;
        greeksMap.set(id, { delta, gamma, theta, vega, iv });
      });

      const instrumentMap = new Map<string, number>();
      const allInstruments: any[] = [];

      if (instrumentsData.data.instruments_by_underlying) {
        const underlyingInstruments = instrumentsData.data.instruments_by_underlying[targetUnderlying];
        if (underlyingInstruments && Array.isArray(underlyingInstruments)) {
          allInstruments.push(...underlyingInstruments);
        }
      }

      const newInstrumentMap = new Map();
      const keysMap = new Map<number, { callKey: string; putKey: string }>();
      allInstruments.forEach((inst: any) => {
        if (inst.expiry === expiry) {
          const key = `${inst.strike_price}_${inst.option_type}`;
          instrumentMap.set(key, inst.id);

          // Also store by instrument key for WebSocket data mapping
          if (inst.instrument_key) {
            newInstrumentMap.set(inst.instrument_key, {
              id: inst.id,
              strike: inst.strike_price,
              optionType: inst.option_type,
            });
          }

          // Build instrument keys map for fast chart loading
          const strikePrice = inst.strike_price;
          if (!keysMap.has(strikePrice)) {
            keysMap.set(strikePrice, { callKey: '', putKey: '' });
          }
          const keysEntry = keysMap.get(strikePrice)!;
          if (inst.option_type === 'CE') {
            keysEntry.callKey = inst.instrument_key;
          } else if (inst.option_type === 'PE') {
            keysEntry.putKey = inst.instrument_key;
          }
        }
      });
      setInstrumentMap(newInstrumentMap);
      setInstrumentKeysMap(keysMap);

      const strikeMap = new Map<number, OptionChainRow>();

      if (oiData.data.oi_data) {
        oiData.data.oi_data.forEach((strikeData: any) => {
          const strike = strikeData.strike_price;

          const callId = instrumentMap.get(`${strike}_CE`);
          const putId = instrumentMap.get(`${strike}_PE`);

          const callLtp = callId ? (ltpMap.get(callId) || 0) : 0;
          const callClose = callId ? (closeMap.get(callId) || 0) : 0;
          const callGreeks = callId ? greeksMap.get(callId) : undefined;

          const putLtp = putId ? (ltpMap.get(putId) || 0) : 0;
          const putClose = putId ? (closeMap.get(putId) || 0) : 0;
          const putGreeks = putId ? greeksMap.get(putId) : undefined;

          strikeMap.set(strike, {
            strike,
            call_ltp: callLtp,
            call_close: callClose,
            call_delta: callGreeks?.delta || 0,
            call_gamma: callGreeks?.gamma || 0,
            call_theta: callGreeks?.theta || 0,
            call_vega: callGreeks?.vega || 0,
            call_iv: callGreeks?.iv || 0,
            call_oi: strikeData.call_oi,
            call_oi_chg: strikeData.call_oi_chg,
            call_volume: strikeData.call_volume || 0,
            put_ltp: putLtp,
            put_close: putClose,
            put_delta: putGreeks?.delta || 0,
            put_gamma: putGreeks?.gamma || 0,
            put_theta: putGreeks?.theta || 0,
            put_vega: putGreeks?.vega || 0,
            put_iv: putGreeks?.iv || 0,
            put_oi: strikeData.put_oi,
            put_oi_chg: strikeData.put_oi_chg,
            put_volume: strikeData.put_volume || 0,
          });
        });
      }

      const sortedData = Array.from(strikeMap.values()).sort((a, b) => a.strike - b.strike);
      console.log('[HOME] Option chain data fetched successfully. Rows:', sortedData.length);
      setAllData(sortedData);

    } catch (error) {
      console.error('[HOME] Error fetching option chain data:', error);
    }
  }, [selectedInstrument]);

  const [columns, setColumns] = useState<GridColumn[]>([
    { title: 'OI', id: 'call_oi', width: 68, group: 'CALL' },
    { title: 'OI Chg', id: 'call_oi_chg', width: 68, group: 'CALL' },
    { title: 'Vol', id: 'call_volume', width: 58, group: 'CALL' },
    { title: 'IV', id: 'call_iv', width: 56, group: 'CALL' },
    { title: 'Vega', id: 'call_vega', width: 58, group: 'CALL' },
    { title: 'Theta', id: 'call_theta', width: 58, group: 'CALL' },
    { title: 'Gamma', id: 'call_gamma', width: 60, group: 'CALL' },
    { title: 'Delta', id: 'call_delta', width: 58, group: 'CALL' },
    { title: 'LTP', id: 'call_ltp', width: 70, group: 'CALL' },
    { title: 'Strike', id: 'strike', width: 75 },
    { title: 'LTP', id: 'put_ltp', width: 70, group: 'PUT' },
    { title: 'Delta', id: 'put_delta', width: 58, group: 'PUT' },
    { title: 'Gamma', id: 'put_gamma', width: 60, group: 'PUT' },
    { title: 'Theta', id: 'put_theta', width: 58, group: 'PUT' },
    { title: 'Vega', id: 'put_vega', width: 58, group: 'PUT' },
    { title: 'IV', id: 'put_iv', width: 56, group: 'PUT' },
    { title: 'Vol', id: 'put_volume', width: 58, group: 'PUT' },
    { title: 'OI Chg', id: 'put_oi_chg', width: 68, group: 'PUT' },
    { title: 'OI', id: 'put_oi', width: 68, group: 'PUT' },
  ]);

  const onColumnResize = useCallback((column: GridColumn, newSize: number, colIndex: number) => {
    setColumns(prev => prev.map((c, i) => i === colIndex ? { ...c, width: newSize } : c));
  }, []);

  const getCellContent = useCallback(
    ([col, row]: Item): GridCell => {
      const rowData = data[row];
      if (!rowData) {
        return { kind: GridCellKind.Text, data: '', allowOverlay: false, displayData: '' };
      }

      const columnId = columns[col].id as string;
      let value: any = rowData[columnId as keyof OptionChainRow];
      let displayValue = '';

      if (columnId.includes('ltp')) {
        displayValue = value.toFixed(2);
      } else if (columnId.includes('oi_chg') || columnId.includes('oi')) {
        displayValue = formatOI(value);
      } else if (columnId.includes('delta') || columnId.includes('gamma')) {
        displayValue = value.toFixed(3);
      } else if (columnId.includes('theta') || columnId.includes('vega') || columnId.includes('iv')) {
        displayValue = value.toFixed(2);
      } else if (columnId.includes('volume')) {
        displayValue = formatOI(value);
      } else if (columnId === 'strike') {
        displayValue = value.toString();
      }

      return {
        kind: GridCellKind.Text,
        data: displayValue,
        allowOverlay: false,
        displayData: displayValue,
      };
    },
    [data, columns]
  );

  // Handler for cell clicks - show straddle chart when strike column is clicked
  const handleCellClick = useCallback(async (cell: Item) => {
    const [col, row] = cell;
    const column = columns[col];
    const rowData = data[row];

    if (!column || !rowData) return;

    const columnId = column.id as string;
    const strikePrice = rowData.strike;

    // Only handle strike column clicks
    if (columnId !== 'strike') return;

    try {
      // Get instrument keys from cached map
      const cachedKeys = strikeToKeysMap.get(strikePrice);
      if (!cachedKeys) {
        return;
      }

      const callInstrumentKey = cachedKeys.callKey;
      const putInstrumentKey = cachedKeys.putKey;

      if (!callInstrumentKey || !putInstrumentKey) {
        return;
      }

      // Fetch both call and put historical data
      const [callResponse, putResponse] = await Promise.all([
        fetch(`http://localhost:8080/api/historical-data?instrument_key=${encodeURIComponent(callInstrumentKey)}&interval=1`),
        fetch(`http://localhost:8080/api/historical-data?instrument_key=${encodeURIComponent(putInstrumentKey)}&interval=1`)
      ]);

      const callData = await callResponse.json();
      const putData = await putResponse.json();

      if (callData.success && callData.data && Array.isArray(callData.data) &&
          putData.success && putData.data && Array.isArray(putData.data)) {

        // Extract price data (close price for chart)
        const callLineData = callData.data
          .map((item: any) => ({
            time: new Date(item[0]).getTime() / 1000 as any,
            value: item[4], // close price
          }))
          .sort((a: any, b: any) => a.time - b.time);

        const putLineData = putData.data
          .map((item: any) => ({
            time: new Date(item[0]).getTime() / 1000 as any,
            value: item[4], // close price
          }))
          .sort((a: any, b: any) => a.time - b.time);

        // Prepare straddle data
        const straddleDataMap = new Map<number, { callOI: number; putOI: number; callLTP: number; putLTP: number }>();

        callData.data.forEach((item: any) => {
          const timestamp = new Date(item[0]).getTime() / 1000;
          const oi = item[6]; // OI
          const ltp = item[4]; // Close price
          if (!straddleDataMap.has(timestamp)) {
            straddleDataMap.set(timestamp, { callOI: 0, putOI: 0, callLTP: 0, putLTP: 0 });
          }
          const data = straddleDataMap.get(timestamp)!;
          data.callOI = oi;
          data.callLTP = ltp;
        });

        putData.data.forEach((item: any) => {
          const timestamp = new Date(item[0]).getTime() / 1000;
          const oi = item[6]; // OI
          const ltp = item[4]; // Close price
          if (!straddleDataMap.has(timestamp)) {
            straddleDataMap.set(timestamp, { callOI: 0, putOI: 0, callLTP: 0, putLTP: 0 });
          }
          const data = straddleDataMap.get(timestamp)!;
          data.putOI = oi;
          data.putLTP = ltp;
        });

        const straddleInput = Array.from(straddleDataMap.entries()).map(([time, data]) => ({
          timestamp: time,
          strikePrice: strikePrice,
          callOI: data.callOI,
          putOI: data.putOI,
          callLTP: data.callLTP,
          putLTP: data.putLTP
        }));

        chartModalRef.current?.updateData(callLineData, putLineData, strikePrice, selectedExpiry, straddleInput);
        chartModalRef.current?.show();
      }
    } catch (error) {
      console.error('Failed to fetch straddle chart data:', error);
    }
  }, [columns, data, selectedExpiry, strikeToKeysMap]);

  const drawCell = useCallback((args: any) => {
    const { ctx, theme, rect, col, row, cell } = args;

    const rowData = data[row];
    if (!rowData) return false;

    const column = columns[col];
    if (!column) return false;

    const columnId = column.id as string;
    const isATMRow = atmStrike > 0 && rowData.strike === atmStrike;
    const value = rowData[columnId as keyof OptionChainRow] as number;

    // Determine if this is ITM for calls or puts
    const isStrikeColumn = columnId === 'strike';
    const isCallColumn = columnId.startsWith('call_');
    const isPutColumn = columnId.startsWith('put_');
    const isCallITM = isCallColumn && atmStrike > 0 && rowData.strike < atmStrike;
    const isPutITM = isPutColumn && atmStrike > 0 && rowData.strike > atmStrike;

    // Fill cell background
    if (isATMRow) {
      ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
    } else if (isStrikeColumn && atmStrike > 0 && rowData.strike < atmStrike) {
      // Strike column: blue for strikes below ATM (call side ITM)
      ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
    } else if (isStrikeColumn && atmStrike > 0 && rowData.strike > atmStrike) {
      // Strike column: blue for strikes above ATM (put side ITM)
      ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
    } else if (isCallITM) {
      ctx.fillStyle = 'rgba(52, 199, 89, 0.08)'; // Green tint for ITM calls
    } else if (isPutITM) {
      ctx.fillStyle = 'rgba(255, 59, 48, 0.08)'; // Red tint for ITM puts
    } else {
      ctx.fillStyle = theme.bgCell;
    }
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);

    // Draw ATM border
    if (isATMRow) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.6)';
      ctx.lineWidth = 1;
      ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
    }

    // Determine text color based on column type and value
    let textColor = theme.textDark;

    if (columnId.includes('ltp')) {
      const closeKey = columnId.replace('ltp', 'close') as keyof OptionChainRow;
      const closePrice = rowData[closeKey] as number;
      if (value > closePrice) {
        textColor = '#34c759'; // Green for gains
      } else if (value < closePrice) {
        textColor = '#ff3b30'; // Red for losses
      }
    } else if (columnId.includes('oi_chg')) {
      if (value > 0) {
        textColor = '#34c759'; // Green for positive change
      } else if (value < 0) {
        textColor = '#ff3b30'; // Red for negative change
      }
    } else if (columnId === 'strike') {
      textColor = theme.textDark;
    }

    // Draw text
    const displayData = cell.displayData;
    ctx.fillStyle = textColor;
    ctx.font = '13px sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const textX = rect.x + rect.width - 8;
    const textY = rect.y + rect.height / 2;
    ctx.fillText(displayData, textX, textY);

    return true;
  }, [data, columns, atmStrike]);

  const borderColor = theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)';
  const panelBg = theme === 'light' ? 'rgba(0, 0, 0, 0.02)' : 'rgba(255, 255, 255, 0.03)';

  return (
    <div style={{
      padding: 0,
      margin: 0,
      height: 'calc(100vh - 80px)',
      marginTop: '80px',
      background: theme === 'light' ? '#f8f9fa' : '#0a0a0a',
      overflow: 'hidden'
    }}>
      {/* Main vertical split: Top (Option Chain + Pies) | Bottom (6 charts) */}
      <Allotment vertical defaultSizes={[300, 700]}>
        {/* ===== TOP PANE: Option Chain | Pie Charts ===== */}
        <Allotment.Pane minSize={250} preferredSize={300}>
          <Allotment defaultSizes={[1200, 500]}>
            {/* Left: Option Chain */}
            <Allotment.Pane minSize={400}>
              <div style={{
                width: '100%',
                height: '100%',
                background: panelBg,
                borderRight: `1px solid ${borderColor}`,
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden'
              }}>
                <CompactOptionChainHeader
                  instruments={instruments}
                  selectedInstrument={selectedInstrument}
                  onInstrumentChange={handleInstrumentChange}
                  expiries={expiries}
                  selectedExpiry={selectedExpiry}
                  onExpiryChange={handleExpiryChange}
                  isWsConnected={isConnected}
                  spotPrice={spotPrice}
                  atmStrike={atmStrike}
                  atmCallIV={atmIV.callIV}
                  atmPutIV={atmIV.putIV}
                  strikeRange={strikeRange}
                  onStrikeRangeChange={handleStrikeRangeChange}
                  theme={theme}
                />
                <div style={{ flex: 1, overflow: 'hidden', minHeight: 0 }}>
                  <DataEditor
                    getCellContent={getCellContent}
                    columns={columns}
                    rows={data.length}
                    drawCell={drawCell}
                    onCellClicked={(cell) => {
                      handleCellClick(cell);
                    }}
                    theme={{
                      accentColor: '#0a84ff',
                      accentLight: 'rgba(10, 132, 255, 0.2)',
                      textDark: theme === 'light' ? '#000000' : '#ffffff',
                      textMedium: theme === 'light' ? '#4b5563' : '#ffffff',
                      textLight: theme === 'light' ? '#6b7280' : '#ffffff',
                      textHeader: theme === 'light' ? '#000000' : '#ffffff',
                      bgCell: theme === 'light' ? '#ffffff' : '#1a1a1a',
                      bgCellMedium: theme === 'light' ? '#f9fafb' : '#0a0a0a',
                      bgHeader: theme === 'light' ? '#f3f4f6' : '#2a2a2a',
                      bgHeaderHasFocus: theme === 'light' ? '#e5e7eb' : '#3a3a3a',
                      bgHeaderHovered: theme === 'light' ? '#e5e7eb' : '#3a3a3a',
                      borderColor: theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)',
                      horizontalBorderColor: theme === 'light' ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.05)',
                    }}
                    smoothScrollX={true}
                    smoothScrollY={true}
                    rowMarkers="none"
                    headerHeight={30}
                    onColumnResize={onColumnResize}
                    getCellsForSelection={true}
                    overscrollX={0}
                  />
                </div>
              </div>
            </Allotment.Pane>

            {/* Right: Pie Charts (2x2) */}
            <Allotment.Pane minSize={200}>
              <div style={{
                width: '100%',
                height: '100%',
                background: panelBg,
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gridTemplateRows: '1fr 1fr',
                overflow: 'hidden'
              }}>
                <div style={{ borderRight: `1px solid ${borderColor}`, borderBottom: `1px solid ${borderColor}`, minHeight: 0 }}>
                  <div style={{ width: '100%', height: '100%' }} ref={oiPieChartRef}></div>
                </div>
                <div style={{ borderBottom: `1px solid ${borderColor}`, minHeight: 0 }}>
                  <div style={{ width: '100%', height: '100%' }} ref={oiChgPieChartRef}></div>
                </div>
                <div style={{ borderRight: `1px solid ${borderColor}`, minHeight: 0 }}>
                  <div style={{ width: '100%', height: '100%' }} ref={volumePieChartRef}></div>
                </div>
                <div style={{ minHeight: 0 }}>
                  <div style={{ width: '100%', height: '100%' }} ref={deltaPcrPieChartRef}></div>
                </div>
              </div>
            </Allotment.Pane>
          </Allotment>
        </Allotment.Pane>

        {/* ===== BOTTOM PANE: 6 Charts (3 columns, each with 2 rows) ===== */}
        <Allotment.Pane minSize={400}>
          <Allotment defaultSizes={[1, 1, 1]}>
            {/* Column 1: Delta OI (top) + Delta OI Chg (bottom) */}
            <Allotment.Pane minSize={150}>
              <Allotment vertical defaultSizes={[1, 1]}>
                <Allotment.Pane minSize={180}>
                  <div style={{ width: '100%', height: '100%', background: panelBg, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRight: `1px solid ${borderColor}`, borderBottom: `1px solid ${borderColor}` }}>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: '#a78bfa', padding: '2px 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, gap: '8px' }}>
                      <span>Delta OI</span>
                      <div style={{ display: 'flex', gap: '3px', fontSize: '11px', fontWeight: '600' }}>
                        {highestActivityStrikes.ceDeltaOI > 0 && (
                          <div style={{ padding: '2px 6px', background: '#8b5cf6', color: '#fff', borderRadius: '4px' }}>
                            CE:{highestActivityStrikes.ceDeltaOI}
                          </div>
                        )}
                        {highestActivityStrikes.peDeltaOI > 0 && (
                          <div style={{ padding: '2px 6px', background: '#f97316', color: '#fff', borderRadius: '4px' }}>
                            PE:{highestActivityStrikes.peDeltaOI}
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{ flex: 1, minHeight: 0 }}>
                      <CompactDeltaOI exposureData={exposureData} spotPrice={spotPrice} theme={theme} selectedExpiry={selectedExpiry} atmStrike={atmStrike} strikeRange={strikeRange} strikeInterval={getStrikeInterval(selectedInstrument)} />
                    </div>
                  </div>
                </Allotment.Pane>
                <Allotment.Pane minSize={180}>
                  <div style={{ width: '100%', height: '100%', background: panelBg, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRight: `1px solid ${borderColor}` }}>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: '#f472b6', padding: '2px 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, gap: '8px' }}>
                      <span>Delta OI Chg</span>
                      <div style={{ display: 'flex', gap: '3px', fontSize: '11px', fontWeight: '600', flexWrap: 'wrap' }}>
                        {highestActivityStrikes.ceOIChgPos > 0 && (
                          <div style={{ padding: '2px 6px', background: '#22c55e', color: '#fff', borderRadius: '4px' }}>
                            CE+:{highestActivityStrikes.ceOIChgPos}
                          </div>
                        )}
                        {highestActivityStrikes.ceOIChgNeg > 0 && (
                          <div style={{ padding: '2px 6px', background: '#ef4444', color: '#fff', borderRadius: '4px' }}>
                            CE-:{highestActivityStrikes.ceOIChgNeg}
                          </div>
                        )}
                        {highestActivityStrikes.peOIChgPos > 0 && (
                          <div style={{ padding: '2px 6px', background: '#f97316', color: '#fff', borderRadius: '4px' }}>
                            PE+:{highestActivityStrikes.peOIChgPos}
                          </div>
                        )}
                        {highestActivityStrikes.peOIChgNeg > 0 && (
                          <div style={{ padding: '2px 6px', background: '#ea580c', color: '#fff', borderRadius: '4px' }}>
                            PE-:{highestActivityStrikes.peOIChgNeg}
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{ flex: 1, minHeight: 0 }}>
                      <CompactDeltaOIChg exposureData={exposureData} spotPrice={spotPrice} theme={theme} selectedExpiry={selectedExpiry} atmStrike={atmStrike} strikeRange={strikeRange} strikeInterval={getStrikeInterval(selectedInstrument)} oiData={oiData} />
                    </div>
                  </div>
                </Allotment.Pane>
              </Allotment>
            </Allotment.Pane>

            {/* Column 2: OI (top) + OI Chg (bottom) */}
            <Allotment.Pane minSize={150}>
              <Allotment vertical defaultSizes={[1, 1]}>
                <Allotment.Pane minSize={180}>
                  <div style={{ width: '100%', height: '100%', background: panelBg, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRight: `1px solid ${borderColor}`, borderBottom: `1px solid ${borderColor}` }}>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: '#34d399', padding: '2px 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, gap: '8px' }}>
                      <span>Open Interest</span>
                      <div style={{ display: 'flex', gap: '3px', fontSize: '11px', fontWeight: '600' }}>
                        {highestActivityStrikes.ceOI > 0 && (
                          <div style={{ padding: '2px 6px', background: '#10b981', color: '#fff', borderRadius: '4px' }}>
                            CE:{highestActivityStrikes.ceOI}
                          </div>
                        )}
                        {highestActivityStrikes.peOI > 0 && (
                          <div style={{ padding: '2px 6px', background: '#ef4444', color: '#fff', borderRadius: '4px' }}>
                            PE:{highestActivityStrikes.peOI}
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{ flex: 1, minHeight: 0 }}>
                      <CompactOI data={data} theme={theme} selectedExpiry={selectedExpiry} atmStrike={atmStrike} strikeRange={strikeRange} strikeInterval={getStrikeInterval(selectedInstrument)} />
                    </div>
                  </div>
                </Allotment.Pane>
                <Allotment.Pane minSize={180}>
                  <div style={{ width: '100%', height: '100%', background: panelBg, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderRight: `1px solid ${borderColor}` }}>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: '#22d3d1', padding: '2px 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, gap: '8px' }}>
                      <span>OI Change</span>
                      <div style={{ display: 'flex', gap: '3px', fontSize: '11px', fontWeight: '600', flexWrap: 'wrap' }}>
                        {highestActivityStrikes.ceOIChgPos > 0 && (
                          <div style={{ padding: '2px 6px', background: '#22c55e', color: '#fff', borderRadius: '4px' }}>
                            CE+:{highestActivityStrikes.ceOIChgPos}
                          </div>
                        )}
                        {highestActivityStrikes.ceOIChgNeg > 0 && (
                          <div style={{ padding: '2px 6px', background: '#ef4444', color: '#fff', borderRadius: '4px' }}>
                            CE-:{highestActivityStrikes.ceOIChgNeg}
                          </div>
                        )}
                        {highestActivityStrikes.peOIChgPos > 0 && (
                          <div style={{ padding: '2px 6px', background: '#22c55e', color: '#fff', borderRadius: '4px' }}>
                            PE+:{highestActivityStrikes.peOIChgPos}
                          </div>
                        )}
                        {highestActivityStrikes.peOIChgNeg > 0 && (
                          <div style={{ padding: '2px 6px', background: '#ef4444', color: '#fff', borderRadius: '4px' }}>
                            PE-:{highestActivityStrikes.peOIChgNeg}
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{ flex: 1, minHeight: 0 }}>
                      <CompactOIChg data={data} theme={theme} selectedExpiry={selectedExpiry} atmStrike={atmStrike} strikeRange={strikeRange} strikeInterval={getStrikeInterval(selectedInstrument)} />
                    </div>
                  </div>
                </Allotment.Pane>
              </Allotment>
            </Allotment.Pane>

            {/* Column 3: Gamma Exposure (top) + Volume (bottom) */}
            <Allotment.Pane minSize={150}>
              <Allotment vertical defaultSizes={[1, 1]}>
                <Allotment.Pane minSize={180}>
                  <div style={{ width: '100%', height: '100%', background: panelBg, display: 'flex', flexDirection: 'column', overflow: 'hidden', borderBottom: `1px solid ${borderColor}` }}>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: '#fbbf24', padding: '2px 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, gap: '8px' }}>
                      <span>Gamma Exposure</span>
                      <div style={{ display: 'flex', gap: '3px', fontSize: '11px', fontWeight: '600' }}>
                        {highestActivityStrikes.ceGamma > 0 && (
                          <div style={{ padding: '2px 6px', background: '#22c55e', color: '#fff', borderRadius: '4px' }}>
                            CE:{highestActivityStrikes.ceGamma}
                          </div>
                        )}
                        {highestActivityStrikes.peGamma > 0 && (
                          <div style={{ padding: '2px 6px', background: '#ef4444', color: '#fff', borderRadius: '4px' }}>
                            PE:{highestActivityStrikes.peGamma}
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{ flex: 1, minHeight: 0 }}>
                      <CompactGammaExposure exposureData={exposureData} spotPrice={spotPrice} theme={theme} selectedExpiry={selectedExpiry} atmStrike={atmStrike} strikeRange={strikeRange} strikeInterval={getStrikeInterval(selectedInstrument)} />
                    </div>
                  </div>
                </Allotment.Pane>
                <Allotment.Pane minSize={180}>
                  <div style={{ width: '100%', height: '100%', background: panelBg, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: '#fb923c', padding: '2px 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0, gap: '8px' }}>
                      <span>Volume</span>
                      <div style={{ display: 'flex', gap: '3px', fontSize: '11px', fontWeight: '600' }}>
                        {highestActivityStrikes.ceVolume > 0 && (
                          <div style={{ padding: '2px 6px', background: '#3b82f6', color: '#fff', borderRadius: '4px' }}>
                            CE:{highestActivityStrikes.ceVolume}
                          </div>
                        )}
                        {highestActivityStrikes.peVolume > 0 && (
                          <div style={{ padding: '2px 6px', background: '#f97316', color: '#fff', borderRadius: '4px' }}>
                            PE:{highestActivityStrikes.peVolume}
                          </div>
                        )}
                      </div>
                    </div>
                    <div style={{ flex: 1, minHeight: 0 }}>
                      <CompactVolume data={data} theme={theme} selectedExpiry={selectedExpiry} atmStrike={atmStrike} strikeRange={strikeRange} strikeInterval={getStrikeInterval(selectedInstrument)} />
                    </div>
                  </div>
                </Allotment.Pane>
              </Allotment>
            </Allotment.Pane>
          </Allotment>
        </Allotment.Pane>
      </Allotment>

      {/* Chart Modal */}
      <ChartModal ref={chartModalRef} onClose={() => chartModalRef.current?.hide()} />
    </div>
  );
}
