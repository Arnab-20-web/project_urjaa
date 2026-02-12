import { useEffect, useRef, useState, useCallback, useMemo, startTransition } from 'react';
import { Panel, Group as PanelGroup, Separator as PanelResizeHandle } from 'react-resizable-panels';
import * as am5 from '@amcharts/amcharts5';
import * as am5xy from '@amcharts/amcharts5/xy';


// LineData shape used throughout (time: unix seconds, value: number)
interface LineData { time: number | string; value?: number; }

// ─── Data indices from /api/historical-exposure ──────────────────────────────
// [0]  timestamp (unix seconds)
// [1]  call_delta_oi
// [2]  put_delta_oi
// [3]  pcr
// [4]  oi_chg_pcr
// [5]  call_gamma_exp
// [6]  put_gamma_exp
// [7]  net_gamma_exp
// [8]  total_call_oi
// [9]  total_put_oi
// [10] total_call_oi_chg
// [11] total_put_oi_chg
// [12] delta_oi_pcr
// [13] total_call_volume
// [14] total_put_volume
// [15] volume_pcr
// [16] ltp  (index 16, added for volume coloring)
// ─────────────────────────────────────────────────────────────────────────────

interface InstrumentConfig {
  instrument_key: string;
  expiry_dates: string[];
}

interface OIPaneProps {
  theme?: 'light' | 'dark';
}

const DB_STORAGE_URL = 'http://localhost:8081';
const BACKEND_URL = 'http://localhost:8080';

function formatLakhCr(v: number): string {
  if (Math.abs(v) >= 10_000_000) return `${(v / 10_000_000).toFixed(2)} Cr`;
  if (Math.abs(v) >= 100_000) return `${(v / 100_000).toFixed(2)} L`;
  return v.toLocaleString('en-IN');
}

// ── Shared time range type ─────────────────────────────────────────────────────
interface TimeRange { from: number; to: number; }

// ── Volume bar data point ──────────────────────────────────────────────────────
interface VolBar {
  date: number;    // ms
  value: number;
  isGreen: boolean;
}


// ══════════════════════════════════════════════════════════════════════════════
//  OIWithSpreadChart — single amCharts 5 root, two stacked Y-axes
//  OI panel (70%) on top, Spread panel (30%) on bottom, shared X axis
// ══════════════════════════════════════════════════════════════════════════════
interface OIWithSpreadChartProps {
  oiTitle: string;
  spreadTitle: string;
  callData: LineData[];
  putData: LineData[];
  callColor: string;
  putColor: string;
  callLabel: string;
  putLabel: string;
  spreadData: LineData[];
  callVolData?: LineData[];   // dotted vol lines — shown only when strike is selected
  putVolData?: LineData[];
  isDark: boolean;
  onRangeChange?: (range: TimeRange) => void;
  syncRange?: TimeRange | null;
}

function OIWithSpreadChart({
  oiTitle, spreadTitle,
  callData, putData,
  callColor, putColor,
  callLabel, putLabel,
  spreadData,
  callVolData = [],
  putVolData  = [],
  isDark,
  onRangeChange,
  syncRange,
}: OIWithSpreadChartProps) {
  const divRef        = useRef<HTMLDivElement>(null);
  const rootRef       = useRef<am5.Root | null>(null);
  const callSeriesRef = useRef<am5xy.LineSeries | null>(null);
  const putSeriesRef  = useRef<am5xy.LineSeries | null>(null);
  const spreadSerRef  = useRef<am5xy.SmoothedXLineSeries | null>(null);
  const callVolRef    = useRef<am5xy.LineSeries | null>(null);
  const putVolRef     = useRef<am5xy.LineSeries | null>(null);
  const xAxisRef      = useRef<am5xy.GaplessDateAxis<am5xy.AxisRenderer> | null>(null);
  const isSyncingRef       = useRef(false);
  const onRangeChangeRef   = useRef(onRangeChange);
  useEffect(() => { onRangeChangeRef.current = onRangeChange; }, [onRangeChange]);

  const bg         = isDark ? '#0a0a0a' : '#ffffff';
  const textColor  = isDark ? '#e5e7eb' : '#111827';
  // axis header: black bg + white text in dark; light grey bg + dark text in light
  const hdrBg      = isDark ? '#000000' : '#f0f0f0';
  const hdrText    = isDark ? '#ffffff' : '#111827';
  const gridStroke = am5.color(isDark ? 0xffffff : 0x000000);

  const C_POS      = 0xf43f5e;  // positive spread → red
  const C_NEG      = 0x22c55e;  // negative spread → green
  const C_CALL_VOL = 0x22c55e;  // call vol dotted line
  const C_PUT_VOL  = 0xf97316;  // put vol dotted line

  // ── Init chart once ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!divRef.current) return;

    const root = am5.Root.new(divRef.current);
    rootRef.current = root;
    root._logo?.dispose();
    root.interfaceColors.set('text', am5.color(textColor));

    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        wheelY: 'zoomX',
        wheelX: 'none',
        pinchZoomX: true,
        panX: true,
        panY: false,
        layout: root.verticalLayout,
        paddingTop: 4,
        paddingBottom: 22,
        paddingLeft: 58,
        paddingRight: 8,
      })
    );

    chart.plotContainer.set('background', am5.Rectangle.new(root, { fill: am5.color(bg), fillOpacity: 1 }));
    root.container.set('background', am5.Rectangle.new(root, { fill: am5.color(bg), fillOpacity: 1 }));

    // ── OI Y axis — left, top panel (70%) ─────────────────────────────────────
    const yOIRenderer = am5xy.AxisRendererY.new(root, { pan: 'zoom', minGridDistance: 30 });
    yOIRenderer.labels.template.setAll({ fill: am5.color(textColor), fontSize: 10, maxPosition: 0.98, centerY: am5.percent(100) });
    yOIRenderer.grid.template.setAll({ stroke: gridStroke, strokeOpacity: 0.07 });
    const yOI = chart.yAxes.push(
      am5xy.ValueAxis.new(root, { renderer: yOIRenderer, height: am5.percent(70) })
    );
    const yOITooltip = am5.Tooltip.new(root, { themeTags: ['axis'] });
    yOITooltip.get('background')?.setAll({ fillOpacity: 0.8 });
    yOI.set('tooltip', yOITooltip);
    // Header — black bg, white text
    yOI.axisHeader.set('background', am5.Rectangle.new(root, { fill: am5.color(hdrBg), fillOpacity: 1 }));
    yOI.axisHeader.children.push(am5.Label.new(root, {
      text: oiTitle,
      fontWeight: '600',
      fontSize: 11,
      fill: am5.color(hdrText),
      paddingBottom: 4,
      paddingTop: 4,
    }));

    // ── Vol Y axis — right side, top panel, synced to OI ──────────────────────
    const yVolRenderer = am5xy.AxisRendererY.new(root, { opposite: true, minGridDistance: 30 });
    yVolRenderer.labels.template.setAll({ fill: am5.color(textColor), fontSize: 9, maxPosition: 0.98, centerY: am5.percent(100) });
    yVolRenderer.grid.template.setAll({ strokeOpacity: 0 });
    const yVol = chart.yAxes.push(
      am5xy.ValueAxis.new(root, { renderer: yVolRenderer, height: am5.percent(70), syncWithAxis: yOI })
    );

    // ── Spread Y axis — left, bottom panel (30%) ───────────────────────────────
    const ySpreadRenderer = am5xy.AxisRendererY.new(root, { pan: 'zoom', minGridDistance: 25 });
    ySpreadRenderer.labels.template.setAll({ fill: am5.color(textColor), fontSize: 10, maxPosition: 0.98, centerY: am5.percent(100) });
    ySpreadRenderer.grid.template.setAll({ stroke: gridStroke, strokeOpacity: 0.07 });
    const ySpread = chart.yAxes.push(
      am5xy.ValueAxis.new(root, { renderer: ySpreadRenderer, height: am5.percent(30), layer: 5 })
    );
    const ySpreadTooltip = am5.Tooltip.new(root, { themeTags: ['axis'] });
    ySpreadTooltip.get('background')?.setAll({ fillOpacity: 0.8 });
    ySpread.set('tooltip', ySpreadTooltip);
    ySpread.axisHeader.set('paddingTop', 8);
    ySpread.axisHeader.set('background', am5.Rectangle.new(root, { fill: am5.color(hdrBg), fillOpacity: 1 }));
    ySpread.axisHeader.children.push(am5.Label.new(root, {
      text: spreadTitle,
      fontWeight: '600',
      fontSize: 11,
      fill: am5.color(hdrText),
      paddingBottom: 4,
      paddingTop: 4,
    }));

    // Stack Y axes vertically
    chart.leftAxesContainer.set('layout', root.verticalLayout);

    // ── Shared X axis — GaplessDateAxis ────────────────────────────────────────
    const xRenderer = am5xy.AxisRendererX.new(root, { minorGridEnabled: true, pan: 'zoom' });
    xRenderer.labels.template.setAll({ fill: am5.color(textColor), fontSize: 10, minPosition: 0.01, maxPosition: 0.99 });
    xRenderer.grid.template.setAll({ stroke: gridStroke, strokeOpacity: 0.07 });
    const xAxis = chart.xAxes.push(
      am5xy.GaplessDateAxis.new(root, {
        baseInterval: { timeUnit: 'minute', count: 1 },
        renderer: xRenderer,
        groupData: false,
      })
    );
    xAxis.set('tooltip', am5.Tooltip.new(root, { themeTags: ['axis'] }));
    xAxisRef.current = xAxis;

    // ── Call OI LineSeries ─────────────────────────────────────────────────────
    const callTooltip = am5.Tooltip.new(root, {
      labelText: `{name} [{valueX.formatDate("HH:mm")}]: {valueY}`,
      pointerOrientation: 'horizontal',
    });
    callTooltip.get('background')?.setAll({ fillOpacity: 0.9 });
    const callSeries = chart.series.push(
      am5xy.LineSeries.new(root, {
        xAxis, yAxis: yOI,
        valueYField: 'value', valueXField: 'date',
        stroke: am5.color(callColor),
        name: callLabel,
        tooltip: callTooltip,
      })
    );
    callSeries.strokes.template.setAll({ strokeWidth: 2 });
    callSeries.fills.template.setAll({ visible: false });
    callSeriesRef.current = callSeries;

    // ── Put OI LineSeries ──────────────────────────────────────────────────────
    const putTooltip = am5.Tooltip.new(root, {
      labelText: `{name} [{valueX.formatDate("HH:mm")}]: {valueY}`,
      pointerOrientation: 'horizontal',
    });
    putTooltip.get('background')?.setAll({ fillOpacity: 0.9 });
    const putSeries = chart.series.push(
      am5xy.LineSeries.new(root, {
        xAxis, yAxis: yOI,
        valueYField: 'value', valueXField: 'date',
        stroke: am5.color(putColor),
        name: putLabel,
        tooltip: putTooltip,
      })
    );
    putSeries.strokes.template.setAll({ strokeWidth: 2 });
    putSeries.fills.template.setAll({ visible: false });
    putSeriesRef.current = putSeries;

    // ── Call Vol dotted LineSeries (right Y, same OI panel) ───────────────────
    const callVolTooltip = am5.Tooltip.new(root, {
      labelText: `Call Vol [{valueX.formatDate("HH:mm")}]: {valueY}`,
      pointerOrientation: 'horizontal',
    });
    callVolTooltip.get('background')?.setAll({ fillOpacity: 0.9 });
    const callVolSeries = chart.series.push(
      am5xy.LineSeries.new(root, {
        xAxis, yAxis: yVol,
        valueYField: 'value', valueXField: 'date',
        stroke: am5.color(C_CALL_VOL),
        name: 'Call Vol',
        tooltip: callVolTooltip,
      })
    );
    callVolSeries.strokes.template.setAll({ strokeWidth: 1.5, strokeDasharray: [4, 3] });
    callVolSeries.fills.template.setAll({ visible: false });
    callVolRef.current = callVolSeries;

    // ── Put Vol dotted LineSeries (right Y, same OI panel) ────────────────────
    const putVolTooltip = am5.Tooltip.new(root, {
      labelText: `Put Vol [{valueX.formatDate("HH:mm")}]: {valueY}`,
      pointerOrientation: 'horizontal',
    });
    putVolTooltip.get('background')?.setAll({ fillOpacity: 0.9 });
    const putVolSeries = chart.series.push(
      am5xy.LineSeries.new(root, {
        xAxis, yAxis: yVol,
        valueYField: 'value', valueXField: 'date',
        stroke: am5.color(C_PUT_VOL),
        name: 'Put Vol',
        tooltip: putVolTooltip,
      })
    );
    putVolSeries.strokes.template.setAll({ strokeWidth: 1.5, strokeDasharray: [4, 3] });
    putVolSeries.fills.template.setAll({ visible: false });
    putVolRef.current = putVolSeries;

    // ── OI legend inside axis header (includes vol series) ────────────────────
    const oiLegend = yOI.axisHeader.children.push(am5.Legend.new(root, { useDefaultMarker: true }));
    oiLegend.labels.template.setAll({ fill: am5.color(hdrText), fontSize: 10 });
    oiLegend.markers.template.setAll({ width: 10, height: 10 });
    oiLegend.data.setAll([callSeries, putSeries, callVolSeries, putVolSeries]);

    // ── Spread SmoothedXLineSeries ─────────────────────────────────────────────
    const spreadSeries = chart.series.push(
      am5xy.SmoothedXLineSeries.new(root, {
        xAxis, yAxis: ySpread,
        valueYField: 'value', valueXField: 'date',
        name: 'Spread',
        tooltip: am5.Tooltip.new(root, {
          labelText: '[{valueX.formatDate("HH:mm")}] Spread: {valueY}',
          pointerOrientation: 'horizontal',
        }),
      })
    );
    spreadSeries.strokes.template.setAll({ strokeWidth: 2, stroke: am5.color(C_NEG) });
    spreadSeries.fills.template.setAll({ fillOpacity: 0.3, visible: true, fill: am5.color(C_NEG) });

    // Below-zero range → red
    const rangeDataItem = ySpread.makeDataItem({ value: -Number.MAX_VALUE / 2, endValue: 0 });
    const range = spreadSeries.createAxisRange(rangeDataItem);
    range.strokes?.template.setAll({ stroke: am5.color(C_POS), strokeWidth: 2 });
    range.fills?.template.setAll({ fill: am5.color(C_POS), fillOpacity: 0.3, visible: true });

    spreadSerRef.current = spreadSeries;

    // ── Cursor ─────────────────────────────────────────────────────────────────
    chart.set('cursor', am5xy.XYCursor.new(root, { behavior: 'none', xAxis }));

    // ── Broadcast range to parent ──────────────────────────────────────────────
    xAxis.on('start', () => {
      if (isSyncingRef.current) return;
      const fullMin = xAxis.getPrivate('min' as any) as number | undefined;
      const fullMax = xAxis.getPrivate('max' as any) as number | undefined;
      if (fullMin == null || fullMax == null || fullMax === fullMin) return;
      const s = xAxis.get('start') ?? 0;
      const e = xAxis.get('end') ?? 1;
      const span = fullMax - fullMin;
      onRangeChangeRef.current?.({ from: (fullMin + s * span) / 1000, to: (fullMin + e * span) / 1000 });
    });

    // ── Broadcast after initial data load ─────────────────────────────────────
    xAxis.events.on('datavalidated', () => {
      if (isSyncingRef.current) return;
      const fullMin = xAxis.getPrivate('min' as any) as number | undefined;
      const fullMax = xAxis.getPrivate('max' as any) as number | undefined;
      if (fullMin == null || fullMax == null || fullMax === fullMin) return;
      const s = xAxis.get('start') ?? 0;
      const e = xAxis.get('end') ?? 1;
      const span = fullMax - fullMin;
      onRangeChangeRef.current?.({ from: (fullMin + s * span) / 1000, to: (fullMin + e * span) / 1000 });
    });

    return () => {
      root.dispose();
      rootRef.current = null;
      callSeriesRef.current = null;
      putSeriesRef.current = null;
      spreadSerRef.current = null;
      callVolRef.current = null;
      putVolRef.current = null;
      xAxisRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDark]);

  // ── Push OI data ──────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!callSeriesRef.current || !putSeriesRef.current) return;
    const toAm = (arr: LineData[]) => arr.map(d => ({ date: (d.time as number) * 1000, value: d.value as number }));
    if (callData.length > 0) callSeriesRef.current.data.setAll(toAm(callData));
    if (putData.length > 0)  putSeriesRef.current.data.setAll(toAm(putData));
  }, [callData, putData]);

  // ── Push Spread data ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!spreadSerRef.current || spreadData.length === 0) return;
    spreadSerRef.current.data.setAll(spreadData.map(d => ({ date: (d.time as number) * 1000, value: d.value as number })));
  }, [spreadData]);

  // ── Push Vol dotted lines (only populated when strike is selected) ────────────
  useEffect(() => {
    if (!callVolRef.current || !putVolRef.current) return;
    const toAm = (arr: LineData[]) => arr.map(d => ({ date: (d.time as number) * 1000, value: d.value as number }));
    callVolRef.current.data.setAll(callVolData.length > 0 ? toAm(callVolData) : []);
    putVolRef.current.data.setAll(putVolData.length  > 0 ? toAm(putVolData)  : []);
  }, [callVolData, putVolData]);

  // ── Apply incoming syncRange ──────────────────────────────────────────────────
  useEffect(() => {
    const xAxis = xAxisRef.current;
    if (!xAxis || !syncRange) return;
    const fullMin = xAxis.getPrivate('min' as any) as number | undefined;
    const fullMax = xAxis.getPrivate('max' as any) as number | undefined;
    if (fullMin == null || fullMax == null || fullMax === fullMin) return;
    const span = fullMax - fullMin;
    isSyncingRef.current = true;
    xAxis.zoom((syncRange.from * 1000 - fullMin) / span, (syncRange.to * 1000 - fullMin) / span);
    setTimeout(() => { isSyncingRef.current = false; }, 300);
  }, [syncRange]);

  return (
    <div style={{ width: '100%', height: '100%', background: bg, borderRadius: '8px', overflow: 'visible', position: 'relative' }}>
      <div ref={divRef} style={{ width: '100%', height: '100%', overflow: 'visible' }} />
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
//  VolumePanel — amCharts 5, ColumnSeries, green if LTP rose, red if fell
// ══════════════════════════════════════════════════════════════════════════════
interface VolumePanelProps {
  title: string;
  data: VolBar[];           // pre-coloured bars
  isDark: boolean;
  onRangeChange?: (range: TimeRange) => void;
  syncRange?: TimeRange | null;
}

function VolumePanel({ title, data, isDark, onRangeChange, syncRange }: VolumePanelProps) {
  const divRef    = useRef<HTMLDivElement>(null);
  const rootRef   = useRef<am5.Root | null>(null);
  const seriesRef = useRef<am5xy.ColumnSeries | null>(null);
  const xAxisRef  = useRef<am5xy.GaplessDateAxis<am5xy.AxisRenderer> | null>(null);
  const isSyncingRef     = useRef(false);
  const onRangeChangeRef = useRef(onRangeChange);
  useEffect(() => { onRangeChangeRef.current = onRangeChange; }, [onRangeChange]);

  const bg        = isDark ? '#0a0a0a' : '#ffffff';
  const textColor = isDark ? '#e5e7eb' : '#111827';

  useEffect(() => {
    if (!divRef.current) return;

    const root = am5.Root.new(divRef.current);
    rootRef.current = root;
    root._logo?.dispose();
    root.interfaceColors.set('text', am5.color(textColor));

    const chart = root.container.children.push(
      am5xy.XYChart.new(root, {
        wheelY: 'zoomX',
        wheelX: 'none',
        pinchZoomX: true,
        panX: true,
        panY: false,
        layout: root.verticalLayout,
        paddingTop: 4,
        paddingBottom: 4,
        paddingLeft: 4,
        paddingRight: 8,
      })
    );

    chart.plotContainer.set('background', am5.Rectangle.new(root, { fill: am5.color(bg), fillOpacity: 1 }));
    root.container.set('background', am5.Rectangle.new(root, { fill: am5.color(bg), fillOpacity: 1 }));
    chart.plotContainer.set('maskContent', false);

    // Y axis — minimal labels
    const yRenderer = am5xy.AxisRendererY.new(root, { minGridDistance: 25 });
    yRenderer.labels.template.setAll({ fill: am5.color(textColor), fontSize: 9 });
    yRenderer.grid.template.setAll({ stroke: am5.color(isDark ? 0xffffff : 0x000000), strokeOpacity: 0.05 });
    const yAxis = chart.yAxes.push(am5xy.ValueAxis.new(root, { renderer: yRenderer, min: 0 }));

    // X axis — GaplessDateAxis, same base interval
    const xRenderer = am5xy.AxisRendererX.new(root, { minorGridEnabled: true });
    xRenderer.labels.template.setAll({ fill: am5.color(textColor), fontSize: 9 });
    xRenderer.grid.template.setAll({ stroke: am5.color(isDark ? 0xffffff : 0x000000), strokeOpacity: 0.05 });
    const xAxis = chart.xAxes.push(
      am5xy.GaplessDateAxis.new(root, {
        baseInterval: { timeUnit: 'minute', count: 1 },
        renderer: xRenderer,
        groupData: false,
      })
    );
    xAxisRef.current = xAxis;

    // ColumnSeries — colour driven by data field
    const series = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        xAxis,
        yAxis,
        valueYField: 'value',
        valueXField: 'date',
        tooltip: am5.Tooltip.new(root, {
          labelText: 'Vol: {valueY}',
        }),
      })
    );

    // Template: read `isGreen` from the data item
    series.columns.template.setAll({ width: am5.percent(80), strokeOpacity: 0 });
    series.columns.template.adapters.add('fill', (_fill, target) => {
      const di = target.dataItem as any;
      if (!di) return am5.color(0x22c55e);
      return di.dataContext?.isGreen ? am5.color(0x22c55e) : am5.color(0xf43f5e);
    });
    series.columns.template.adapters.add('stroke', (_stroke, target) => {
      const di = target.dataItem as any;
      if (!di) return am5.color(0x22c55e);
      return di.dataContext?.isGreen ? am5.color(0x22c55e) : am5.color(0xf43f5e);
    });

    seriesRef.current = series;

    chart.set('cursor', am5xy.XYCursor.new(root, { behavior: 'none', xAxis }));

    xAxis.on('start', () => {
      if (isSyncingRef.current) return;
      const fullMin = xAxis.getPrivate('min' as any) as number | undefined;
      const fullMax = xAxis.getPrivate('max' as any) as number | undefined;
      if (fullMin == null || fullMax == null || fullMax === fullMin) return;
      const s = xAxis.get('start') ?? 0;
      const e = xAxis.get('end') ?? 1;
      const span = fullMax - fullMin;
      onRangeChangeRef.current?.({ from: (fullMin + s * span) / 1000, to: (fullMin + e * span) / 1000 });
    });

    return () => { root.dispose(); rootRef.current = null; seriesRef.current = null; xAxisRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDark]);

  // Push data
  useEffect(() => {
    if (!seriesRef.current || data.length === 0) return;
    seriesRef.current.data.setAll(data);
  }, [data]);

  // Apply sync
  useEffect(() => {
    const xAxis = xAxisRef.current;
    if (!xAxis || !syncRange) return;
    const fullMin = xAxis.getPrivate('min' as any) as number | undefined;
    const fullMax = xAxis.getPrivate('max' as any) as number | undefined;
    if (fullMin == null || fullMax == null || fullMax === fullMin) return;
    const span = fullMax - fullMin;
    isSyncingRef.current = true;
    xAxis.zoom((syncRange.from * 1000 - fullMin) / span, (syncRange.to * 1000 - fullMin) / span);
    setTimeout(() => { isSyncingRef.current = false; }, 300);
  }, [syncRange]);

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', background: bg, borderRadius: '8px' }}>
      <div style={{
        position: 'absolute', top: 4, left: 10, zIndex: 10,
        fontSize: '10px', fontWeight: '600', color: textColor, pointerEvents: 'none', opacity: 0.7,
      }}>
        {title}
      </div>
      <div ref={divRef} style={{ width: '100%', height: '100%' }} />
    </div>
  );
}

// ── Strike types ──────────────────────────────────────────────────────────────
interface StrikeEntry {
  strikePrice: number;
  callKey: string;
  putKey: string;
}


// ── Main OIPane ────────────────────────────────────────────────────────────────
export default function OIPane({ theme = 'dark' }: OIPaneProps) {
  const isDark = theme === 'dark';

  const [instruments, setInstruments] = useState<InstrumentConfig[]>([]);
  const [selectedInstrument, setSelectedInstrument] = useState('');
  const [expiries, setExpiries] = useState<string[]>([]);
  const [selectedExpiry, setSelectedExpiry] = useState('');

  // chart data
  const [oiCall, setOiCall] = useState<LineData[]>([]);
  const [oiPut, setOiPut] = useState<LineData[]>([]);
  const [oiChgCall, setOiChgCall] = useState<LineData[]>([]);
  const [oiChgPut, setOiChgPut] = useState<LineData[]>([]);
  const [deltaOiCall, setDeltaOiCall] = useState<LineData[]>([]);
  const [deltaOiPut, setDeltaOiPut] = useState<LineData[]>([]);
  const [oiSpread, setOiSpread] = useState<LineData[]>([]);
  const [oiChgSpread, setOiChgSpread] = useState<LineData[]>([]);

  // Volume bars (green/red based on LTP direction)
  const [volumeBars, setVolumeBars] = useState<VolBar[]>([]);

  // Per-column sync — each column (OI, OI Change, Delta OI) syncs only within itself
  const [syncRangeCol1, setSyncRangeCol1] = useState<TimeRange | null>(null);
  const [syncRangeCol2, setSyncRangeCol2] = useState<TimeRange | null>(null);
  const [syncRangeCol3, setSyncRangeCol3] = useState<TimeRange | null>(null);
  const syncSourceCol1 = useRef<string | null>(null);
  const syncSourceCol2 = useRef<string | null>(null);
  const syncSourceCol3 = useRef<string | null>(null);

  const makeColRangeHandler = useCallback((
    col: 1 | 2 | 3,
    source: string,
  ) => (range: TimeRange) => {
    if (col === 1) {
      syncSourceCol1.current = source;
      startTransition(() => setSyncRangeCol1(prev => {
        if (prev && Math.abs(prev.from - range.from) < 0.5 && Math.abs(prev.to - range.to) < 0.5) return prev;
        return { from: range.from, to: range.to };
      }));
    } else if (col === 2) {
      syncSourceCol2.current = source;
      startTransition(() => setSyncRangeCol2(prev => {
        if (prev && Math.abs(prev.from - range.from) < 0.5 && Math.abs(prev.to - range.to) < 0.5) return prev;
        return { from: range.from, to: range.to };
      }));
    } else {
      syncSourceCol3.current = source;
      startTransition(() => setSyncRangeCol3(prev => {
        if (prev && Math.abs(prev.from - range.from) < 0.5 && Math.abs(prev.to - range.to) < 0.5) return prev;
        return { from: range.from, to: range.to };
      }));
    }
  }, []);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const refreshIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Strike state
  const [availableStrikes, setAvailableStrikes] = useState<StrikeEntry[]>([]);
  const [strikePane1, setStrikePane1] = useState<number | null>(null);
  const [strikePane2, setStrikePane2] = useState<number | null>(null);
  const [strikePane3, setStrikePane3] = useState<number | null>(null);

  type StrikeChartData = { callOI: LineData[]; putOI: LineData[]; callVol: LineData[]; putVol: LineData[] };
  const EMPTY_STRIKE_DATA: StrikeChartData = { callOI: [], putOI: [], callVol: [], putVol: [] };
  const [strikeData1, setStrikeData1] = useState<StrikeChartData>(EMPTY_STRIKE_DATA);
  const [strikeData2, setStrikeData2] = useState<StrikeChartData>(EMPTY_STRIKE_DATA);
  const [strikeData3, setStrikeData3] = useState<StrikeChartData>(EMPTY_STRIKE_DATA);

  const [strikeLoading1, setStrikeLoading1] = useState(false);
  const [strikeLoading2, setStrikeLoading2] = useState(false);
  const [strikeLoading3, setStrikeLoading3] = useState(false);
  const [strikeError1, setStrikeError1] = useState<string | null>(null);
  const [strikeError2, setStrikeError2] = useState<string | null>(null);
  const [strikeError3, setStrikeError3] = useState<string | null>(null);

  const strikeIntervalRef1 = useRef<ReturnType<typeof setInterval> | null>(null);
  const strikeIntervalRef2 = useRef<ReturnType<typeof setInterval> | null>(null);
  const strikeIntervalRef3 = useRef<ReturnType<typeof setInterval> | null>(null);

  const [, setPrevTs1] = useState<number | null>(null);
  const [, setPrevTs2] = useState<number | null>(null);
  const [, setPrevTs3] = useState<number | null>(null);

  const computeStrikeSpread = (data: { callOI: LineData[]; putOI: LineData[] }): LineData[] => {
    const callMap = new Map<number, number>();
    const putMap  = new Map<number, number>();
    data.callOI.forEach(d => callMap.set(d.time as number, d.value as number));
    data.putOI.forEach(d  => putMap.set(d.time as number, d.value as number));
    const allTs = Array.from(new Set([...callMap.keys(), ...putMap.keys()])).sort((a, b) => a - b);
    return allTs.map(ts => ({ time: ts as any, value: (putMap.get(ts) ?? 0) - (callMap.get(ts) ?? 0) }));
  };

  const strikeSpread1 = useMemo(() =>
    strikePane1 !== null && (strikeData1.callOI.length > 0 || strikeData1.putOI.length > 0)
      ? computeStrikeSpread(strikeData1) : [],
  [strikePane1, strikeData1]);

  const strikeSpread2 = useMemo(() =>
    strikePane2 !== null && (strikeData2.callOI.length > 0 || strikeData2.putOI.length > 0)
      ? computeStrikeSpread(strikeData2) : [],
  [strikePane2, strikeData2]);

  const strikeSpread3 = useMemo(() =>
    strikePane3 !== null && (strikeData3.callOI.length > 0 || strikeData3.putOI.length > 0)
      ? computeStrikeSpread(strikeData3) : [],
  [strikePane3, strikeData3]);

  // colours
  const bg        = isDark ? '#0a0a0a' : '#f5f5f7';
  const cardBg    = isDark ? '#111111' : '#ffffff';
  const border    = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.1)';
  const text      = isDark ? '#e5e7eb' : '#111827';
  const subtle    = isDark ? '#6b7280' : '#9ca3af';
  const inputBg   = isDark ? '#1c1c1e' : '#ffffff';
  const inputBorder   = isDark ? '#38383a' : 'rgba(0,0,0,0.2)';
  const resizeHandle  = isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)';

  // fetch instruments
  useEffect(() => {
    const fetchInstruments = async () => {
      try {
        const res = await fetch(`${BACKEND_URL}/api/instruments/configs`);
        const result = await res.json();
        if (result.success && result.data?.configs) {
          const configs: InstrumentConfig[] = result.data.configs;
          setInstruments(configs);
          if (configs.length > 0) {
            setSelectedInstrument(configs[0].instrument_key);
            setExpiries(configs[0].expiry_dates);
            if (configs[0].expiry_dates.length > 0) setSelectedExpiry(configs[0].expiry_dates[0]);
          }
        }
      } catch { /* silent */ }
    };
    fetchInstruments();
  }, []);

  const handleInstrumentChange = (key: string) => {
    setSelectedInstrument(key);
    const inst = instruments.find(i => i.instrument_key === key);
    if (inst) {
      setExpiries(inst.expiry_dates);
      if (inst.expiry_dates.length > 0) setSelectedExpiry(inst.expiry_dates[0]);
    }
  };

  // Fetch available strikes
  useEffect(() => {
    if (!selectedExpiry || !selectedInstrument) return;
    let underlying = '';
    if (selectedInstrument === 'NSE_INDEX|Nifty 50') underlying = 'NIFTY';
    else if (selectedInstrument === 'NSE_INDEX|Nifty Bank') underlying = 'BANKNIFTY';
    else if (selectedInstrument === 'NSE_INDEX|NIFTY FIN SERVICE') underlying = 'FINNIFTY';
    else if (selectedInstrument === 'NSE_INDEX|NIFTY MID SELECT') underlying = 'MIDCPNIFTY';
    else if (selectedInstrument === 'BSE_INDEX|SENSEX' || selectedInstrument === 'BSE_INDEX|Sensex') underlying = 'SENSEX';
    else {
      const parts = selectedInstrument.split('|');
      underlying = parts.length > 1 ? parts[1].replace(/\s+\d+$/, '').toUpperCase() : selectedInstrument;
    }

    const fetchStrikes = async () => {
      try {
        const params = new URLSearchParams({ expiry: selectedExpiry, underlying });
        const res = await fetch(`${BACKEND_URL}/api/series-config?${params}`);
        const json = await res.json();
        if (!json.success || !Array.isArray(json.data)) return;

        const strikeMap = new Map<number, { callKey: string; putKey: string }>();
        for (const row of json.data as [string, number, string][]) {
          const [key, strike, optType] = row;
          if (!strikeMap.has(strike)) strikeMap.set(strike, { callKey: '', putKey: '' });
          const entry = strikeMap.get(strike)!;
          if (optType === 'CE') entry.callKey = key;
          else if (optType === 'PE') entry.putKey = key;
        }

        const entries: StrikeEntry[] = Array.from(strikeMap.entries())
          .filter(([, v]) => v.callKey && v.putKey)
          .sort((a, b) => a[0] - b[0])
          .map(([strikePrice, { callKey, putKey }]) => ({ strikePrice, callKey, putKey }));

        setAvailableStrikes(entries);
        setStrikePane1(null); setStrikePane2(null); setStrikePane3(null);
        setStrikeData1(EMPTY_STRIKE_DATA); setStrikeData2(EMPTY_STRIKE_DATA); setStrikeData3(EMPTY_STRIKE_DATA);
      } catch { /* silent */ }
    };
    fetchStrikes();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedExpiry, selectedInstrument]);

  const todayIstMidnightSec = (() => {
    const istDatePart = new Date().toLocaleString('en-CA', { timeZone: 'Asia/Kolkata', hour12: false }).split(',')[0];
    return Math.floor(new Date(istDatePart + 'T00:00:00+05:30').getTime() / 1000);
  })();
  const CANDLE_CLOSE_OFFSET_SEC = 15 * 3600 + 30 * 60;

  const parseCandleJson = (json: any): { oi: LineData[]; oiChg: LineData[]; vol: LineData[]; prevTimestamp: number | null } => {
    const candles: any[][] = json?.data?.data?.candles ?? json?.data?.candles ?? [];
    const prevTimestamp: number | null = json?.data?.data?.meta?.prevTimestamp ?? json?.data?.meta?.prevTimestamp ?? null;
    const oiMap = new Map<number, number>();
    const volMap = new Map<number, number>();
    for (const c of candles) {
      const tsSec = Math.floor(Number(c[0]) / 1000);
      oiMap.set(tsSec, Number(c[6]) || 0);
      volMap.set(tsSec, Number(c[5]) || 0);
    }
    const toArr = (m: Map<number, number>): LineData[] =>
      Array.from(m.entries()).sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ time: t as any, value: v }));

    const rawOI = toArr(oiMap);
    let baseOI = 0, bestTs = -1;
    for (const { time, value } of rawOI) {
      const ts = time as number;
      if (ts >= todayIstMidnightSec) continue;
      const istTimeOfDay = (ts + 19800) % 86400;
      if (istTimeOfDay <= CANDLE_CLOSE_OFFSET_SEC && ts > bestTs) { bestTs = ts; baseOI = value as number; }
    }
    const oiChgArr: LineData[] = rawOI.map(({ time, value }) => {
      const ts = time as number;
      const v = value as number;
      return { time, value: (ts >= todayIstMidnightSec && bestTs > 0) ? v - baseOI : v };
    });
    return { oi: rawOI, oiChg: oiChgArr, vol: toArr(volMap), prevTimestamp };
  };

  const fetchStrikeCandles = useCallback(async (
    entry: StrikeEntry,
    setter: (d: StrikeChartData) => void,
    setPrevTsFn: (v: number | null) => void,
    setLoadingFn: (v: boolean) => void,
    setErrorFn: (v: string | null) => void,
    isInitial: boolean,
    useOiChg = false,
  ) => {
    if (isInitial) setLoadingFn(true);
    setErrorFn(null);
    try {
      const today = new Date(); today.setHours(23, 59, 59, 999);
      const fromMs = today.getTime().toString();
      const [callRes, putRes] = await Promise.all([
        fetch(`${BACKEND_URL}/api/public-candles?instrument_key=${encodeURIComponent(entry.callKey)}&interval=I1&from=${fromMs}&limit=390`),
        fetch(`${BACKEND_URL}/api/public-candles?instrument_key=${encodeURIComponent(entry.putKey)}&interval=I1&from=${fromMs}&limit=390`),
      ]);
      const [callJson, putJson] = await Promise.all([callRes.json(), putRes.json()]);
      const call = parseCandleJson(callJson);
      const put  = parseCandleJson(putJson);

      // Fetch previous day candles using prevTimestamp (same pattern as SpreadAnalyzer)
      const prevTs = call.prevTimestamp ?? put.prevTimestamp;
      let callOI  = call.oi;
      let putOI   = put.oi;
      let callVol = call.vol;
      let putVol  = put.vol;

      if (prevTs !== null) {
        const prevFromMs = prevTs.toString();
        const [callPrevRes, putPrevRes] = await Promise.all([
          fetch(`${BACKEND_URL}/api/public-candles?instrument_key=${encodeURIComponent(entry.callKey)}&interval=I1&from=${prevFromMs}&limit=390`),
          fetch(`${BACKEND_URL}/api/public-candles?instrument_key=${encodeURIComponent(entry.putKey)}&interval=I1&from=${prevFromMs}&limit=390`),
        ]);
        const [callPrevJson, putPrevJson] = await Promise.all([callPrevRes.json(), putPrevRes.json()]);
        const callPrev = parseCandleJson(callPrevJson);
        const putPrev  = parseCandleJson(putPrevJson);
        callOI  = [...callPrev.oi,  ...call.oi];
        putOI   = [...putPrev.oi,   ...put.oi];
        callVol = [...callPrev.vol, ...call.vol];
        putVol  = [...putPrev.vol,  ...put.vol];
      }

      let callOIData = callOI;
      let putOIData  = putOI;

      if (useOiChg) {
        const prevDayClose330Ms = ((todayIstMidnightSec - 30600) * 1000).toString();
        const [cBaseRes, pBaseRes] = await Promise.all([
          fetch(`${BACKEND_URL}/api/public-candles?instrument_key=${encodeURIComponent(entry.callKey)}&interval=I1&from=${prevDayClose330Ms}&limit=2`),
          fetch(`${BACKEND_URL}/api/public-candles?instrument_key=${encodeURIComponent(entry.putKey)}&interval=I1&from=${prevDayClose330Ms}&limit=2`),
        ]);
        const [cBaseJson, pBaseJson] = await Promise.all([cBaseRes.json(), pBaseRes.json()]);
        const cBase = parseCandleJson(cBaseJson);
        const pBase = parseCandleJson(pBaseJson);
        const callBaseOI = cBase.oi.length > 0 ? (cBase.oi[cBase.oi.length - 1].value as number) : 0;
        const putBaseOI  = pBase.oi.length > 0 ? (pBase.oi[pBase.oi.length - 1].value as number) : 0;
        callOIData = callOI.map(d => ({ time: d.time, value: (d.value as number) - callBaseOI }));
        putOIData  = putOI.map(d => ({ time: d.time, value: (d.value as number) - putBaseOI }));
      }

      setter({ callOI: callOIData, putOI: putOIData, callVol: callVol, putVol: putVol });
      setPrevTsFn(prevTs);
    } catch (e: any) {
      setErrorFn(e.message || 'Fetch error');
    } finally {
      if (isInitial) setLoadingFn(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [todayIstMidnightSec]);


  // Per-pane strike effects
  useEffect(() => {
    if (strikeIntervalRef1.current) clearInterval(strikeIntervalRef1.current);
    setPrevTs1(null);
    if (strikePane1 === null) { setStrikeData1(EMPTY_STRIKE_DATA); return; }
    const entry = availableStrikes.find(s => s.strikePrice === strikePane1);
    if (!entry) return;
    fetchStrikeCandles(entry, setStrikeData1, setPrevTs1, setStrikeLoading1, setStrikeError1, true);
    strikeIntervalRef1.current = setInterval(() => fetchStrikeCandles(entry, setStrikeData1, setPrevTs1, setStrikeLoading1, setStrikeError1, false), 60_000);
    return () => { if (strikeIntervalRef1.current) clearInterval(strikeIntervalRef1.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strikePane1, availableStrikes]);

  useEffect(() => {
    if (strikeIntervalRef2.current) clearInterval(strikeIntervalRef2.current);
    setPrevTs2(null);
    if (strikePane2 === null) { setStrikeData2(EMPTY_STRIKE_DATA); return; }
    const entry = availableStrikes.find(s => s.strikePrice === strikePane2);
    if (!entry) return;
    fetchStrikeCandles(entry, setStrikeData2, setPrevTs2, setStrikeLoading2, setStrikeError2, true, true);
    strikeIntervalRef2.current = setInterval(() => fetchStrikeCandles(entry, setStrikeData2, setPrevTs2, setStrikeLoading2, setStrikeError2, false, true), 60_000);
    return () => { if (strikeIntervalRef2.current) clearInterval(strikeIntervalRef2.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strikePane2, availableStrikes]);

  useEffect(() => {
    if (strikeIntervalRef3.current) clearInterval(strikeIntervalRef3.current);
    setPrevTs3(null);
    if (strikePane3 === null) { setStrikeData3(EMPTY_STRIKE_DATA); return; }
    const entry = availableStrikes.find(s => s.strikePrice === strikePane3);
    if (!entry) return;
    fetchStrikeCandles(entry, setStrikeData3, setPrevTs3, setStrikeLoading3, setStrikeError3, true);
    strikeIntervalRef3.current = setInterval(() => fetchStrikeCandles(entry, setStrikeData3, setPrevTs3, setStrikeLoading3, setStrikeError3, false), 60_000);
    return () => { if (strikeIntervalRef3.current) clearInterval(strikeIntervalRef3.current); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strikePane3, availableStrikes]);

  // ── Main data fetch ──────────────────────────────────────────────────────────
  const fetchData = useCallback(async (isInitial = false) => {
    if (!selectedExpiry) return;
    if (isInitial) setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ expiry: selectedExpiry, limit: '5000', instrument: selectedInstrument });
      const res = await fetch(`${DB_STORAGE_URL}/api/historical-exposure?${params}`);
      const json = await res.json();

      if (!json.success) { setError(json.error || 'Failed to fetch data'); return; }
      const rows: number[][] = json.data ?? [];
      if (rows.length === 0) { setError('No historical data for selected expiry'); return; }

      const oiCallMap    = new Map<number, number>();
      const oiPutMap     = new Map<number, number>();
      const oiChgCallMap = new Map<number, number>();
      const oiChgPutMap  = new Map<number, number>();
      const deltaCallMap = new Map<number, number>();
      const deltaPutMap  = new Map<number, number>();
      const ltpMap       = new Map<number, number>(); // timestamp → ltp (index 16 if present)
      const volTotalMap  = new Map<number, number>(); // total call+put volume per ts

      const istDatePart = new Date().toLocaleString('en-CA', { timeZone: 'Asia/Kolkata', hour12: false }).split(',')[0];
      const todayMidSec = Math.floor(new Date(istDatePart + 'T00:00:00+05:30').getTime() / 1000);
      const CLOSE_OFFSET = 15 * 3600 + 30 * 60;

      let baseCallOI = 0, basePutOI = 0, bestClosingTs = -1;
      for (const row of rows) {
        const ts: number = row[0];
        if (ts >= todayMidSec) continue;
        const istTimeOfDaySec = (ts + 19800) % 86400;
        if (istTimeOfDaySec <= CLOSE_OFFSET && ts > bestClosingTs) {
          bestClosingTs = ts; baseCallOI = row[8]; basePutOI = row[9];
        }
      }

      for (const row of rows) {
        const ts: number = row[0];
        oiCallMap.set(ts, row[8]);
        oiPutMap.set(ts, row[9]);
        if (ts >= todayMidSec && bestClosingTs > 0) {
          oiChgCallMap.set(ts, row[8] - baseCallOI);
          oiChgPutMap.set(ts, row[9] - basePutOI);
        } else {
          oiChgCallMap.set(ts, row[10]);
          oiChgPutMap.set(ts, row[11]);
        }
        deltaCallMap.set(ts, row[1]);
        deltaPutMap.set(ts, row[2]);
        // LTP at index 16 (may not exist in older data)
        if (row.length > 16 && row[16] != null) ltpMap.set(ts, row[16]);
        // Total volume = call vol + put vol
        const callVol = row[13] ?? 0;
        const putVol  = row[14] ?? 0;
        volTotalMap.set(ts, callVol + putVol);
      }

      const toSorted = (m: Map<number, number>): LineData[] =>
        Array.from(m.entries()).sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ time: t as any, value: v }));

      const sortedOiCall    = toSorted(oiCallMap);
      const sortedOiPut     = toSorted(oiPutMap);
      const sortedOiChgCall = toSorted(oiChgCallMap);
      const sortedOiChgPut  = toSorted(oiChgPutMap);

      setOiCall(sortedOiCall);
      setOiPut(sortedOiPut);
      setOiChgCall(sortedOiChgCall);
      setOiChgPut(sortedOiChgPut);
      setDeltaOiCall(toSorted(deltaCallMap));
      setDeltaOiPut(toSorted(deltaPutMap));

      const spreadMap    = new Map<number, number>();
      const spreadChgMap = new Map<number, number>();
      sortedOiCall.forEach(d => spreadMap.set(d.time as number, -(d.value as number)));
      sortedOiPut.forEach(d  => spreadMap.set(d.time as number, (spreadMap.get(d.time as number) ?? 0) + (d.value as number)));
      sortedOiChgCall.forEach(d => spreadChgMap.set(d.time as number, -(d.value as number)));
      sortedOiChgPut.forEach(d  => spreadChgMap.set(d.time as number, (spreadChgMap.get(d.time as number) ?? 0) + (d.value as number)));
      setOiSpread(Array.from(spreadMap.entries()).sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ time: t as any, value: v })));
      setOiChgSpread(Array.from(spreadChgMap.entries()).sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ time: t as any, value: v })));

      // ── Build volume bars with green/red coloring ──────────────────────────
      // Sort timestamps ascending
      const sortedTs = Array.from(volTotalMap.keys()).sort((a, b) => a - b);
      const bars: VolBar[] = sortedTs.map((ts, i) => {
        const vol = volTotalMap.get(ts) ?? 0;
        let isGreen = true; // default green
        if (ltpMap.size > 0) {
          // Color by LTP direction: green if current LTP >= previous LTP
          const ltp = ltpMap.get(ts);
          if (ltp != null && i > 0) {
            const prevTs = sortedTs[i - 1];
            const prevLtp = ltpMap.get(prevTs);
            if (prevLtp != null) isGreen = ltp >= prevLtp;
          }
        }
        return { date: ts * 1000, value: vol, isGreen };
      });
      setVolumeBars(bars);

      setLastUpdated(new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }));
    } catch (e: any) {
      setError(e.message || 'Fetch error');
    } finally {
      if (isInitial) setLoading(false);
    }
  }, [selectedExpiry, selectedInstrument]);

  useEffect(() => {
    if (!selectedExpiry) return;
    fetchData(true);
    if (refreshIntervalRef.current) clearInterval(refreshIntervalRef.current);
    refreshIntervalRef.current = setInterval(() => fetchData(false), 60_000);
    return () => { if (refreshIntervalRef.current) clearInterval(refreshIntervalRef.current); };
  }, [selectedExpiry, fetchData]);

  const selectStyle: React.CSSProperties = {
    background: inputBg, border: `1px solid ${inputBorder}`, borderRadius: '6px',
    padding: '6px 12px', fontSize: '13px', color: text, outline: 'none', cursor: 'pointer',
  };

  const strikeSelectStyle: React.CSSProperties = {
    background: inputBg, border: `1px solid ${inputBorder}`, borderRadius: '5px',
    padding: '3px 8px', fontSize: '11px', color: text, outline: 'none', cursor: 'pointer', maxWidth: '130px',
  };

  // ── Helper: OI+Spread (combined) pane + Volume (bottom) — 2-panel vertical stack ──
  // Aggregate: OIWithSpreadChart (top, 85%) → Volume bars (bottom, 15%)
  // Strike selected: StrikeChart (top, 85%) → Volume bars (bottom, 15%)
  const renderOIPaneWithVolume = (
    paneTitle: string,
    oiCallData: LineData[],
    oiPutData: LineData[],
    oiCallColor: string,
    oiPutColor: string,
    oiCallLabel: string,
    oiPutLabel: string,
    selectedStrike: number | null,
    setSelectedStrike: (v: number | null) => void,
    strikeData: StrikeChartData,
    isStrikeLoading: boolean,
    strikeErr: string | null,
    chartKey: string,
    spreadData: LineData[],
    spreadTitle: string,
    col: 1 | 2 | 3,
    precomputedStrikeSpread: LineData[],
  ) => {
    const syncSource = col === 1 ? syncSourceCol1 : col === 2 ? syncSourceCol2 : syncSourceCol3;
    const syncRange  = col === 1 ? syncRangeCol1  : col === 2 ? syncRangeCol2  : syncRangeCol3;
    const strikeKey  = chartKey + '-strike';

    const activeOiCallData  = selectedStrike !== null ? strikeData.callOI : oiCallData;
    const activeOiPutData   = selectedStrike !== null ? strikeData.putOI  : oiPutData;
    const activeSpreadData  = selectedStrike !== null ? precomputedStrikeSpread : spreadData;
    const activeOiTitle     = selectedStrike !== null ? `${paneTitle} — ${selectedStrike}` : paneTitle;
    const activeSpreadTitle = selectedStrike !== null ? `${selectedStrike} Spread (P−C)` : spreadTitle;
    const activeChartKey    = selectedStrike !== null ? strikeKey + '-' + selectedStrike : chartKey;

    return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', border: `1px solid ${border}`, borderRadius: '8px' }}>
      {/* ── Strike selector header ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 10px', background: cardBg, borderBottom: `1px solid ${border}`, flexShrink: 0, zIndex: 5 }}>
        <span style={{ fontSize: '11px', color: subtle, whiteSpace: 'nowrap' }}>{paneTitle}</span>
        {availableStrikes.length > 0 && (
          <>
            <span style={{ fontSize: '11px', color: subtle }}>Strike:</span>
            <select value={selectedStrike ?? ''} onChange={e => setSelectedStrike(e.target.value ? Number(e.target.value) : null)} style={strikeSelectStyle}>
              <option value=''>Aggregate</option>
              {availableStrikes.map(s => <option key={s.strikePrice} value={s.strikePrice}>{s.strikePrice}</option>)}
            </select>
            {selectedStrike !== null && (
              <button onClick={() => setSelectedStrike(null)} style={{ background: 'transparent', border: 'none', color: subtle, cursor: 'pointer', fontSize: '11px', padding: '0 4px' }} title="Clear strike">✕</button>
            )}
            {isStrikeLoading && <span style={{ fontSize: '10px', color: subtle }}>Loading…</span>}
            {strikeErr && <span style={{ fontSize: '10px', color: '#ef4444' }}>{strikeErr}</span>}
          </>
        )}
      </div>
      {/* ── Charts area ── */}
      <div style={{ flex: 1, minHeight: 0 }}>
        <PanelGroup orientation="vertical" style={{ height: '100%' }}>
          {/* ── OI + Spread combined (top, 85%) ── */}
          <Panel defaultSize={85} minSize={50}>
            <OIWithSpreadChart
              key={activeChartKey}
              oiTitle={activeOiTitle}
              spreadTitle={activeSpreadTitle}
              callData={activeOiCallData}
              putData={activeOiPutData}
              callColor={oiCallColor}
              putColor={oiPutColor}
              callLabel={oiCallLabel}
              putLabel={oiPutLabel}
              spreadData={activeSpreadData}
              callVolData={selectedStrike !== null ? strikeData.callVol : []}
              putVolData={selectedStrike  !== null ? strikeData.putVol  : []}
              isDark={isDark}
              onRangeChange={makeColRangeHandler(col, activeChartKey)}
              syncRange={syncSource.current !== activeChartKey ? syncRange : null}
            />
          </Panel>
          <PanelResizeHandle style={{ height: '4px', background: 'transparent', cursor: 'row-resize', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ width: '30px', height: '2px', borderRadius: '2px', background: resizeHandle }} />
          </PanelResizeHandle>
          {/* ── Volume panel (bottom, 15%) ── */}
          <Panel defaultSize={15} minSize={8}>
            <div style={{ height: '100%', border: `1px solid ${border}`, borderRadius: '8px' }}>
              <VolumePanel
                key={chartKey + '-vol'}
                title="Volume"
                data={volumeBars}
                isDark={isDark}
                onRangeChange={makeColRangeHandler(col, chartKey + '-vol')}
                syncRange={syncSource.current !== chartKey + '-vol' ? syncRange : null}
              />
            </div>
          </Panel>
        </PanelGroup>
      </div>
    </div>
    );
  };

  return (
    <div style={{
      background: bg, minHeight: '100vh', paddingTop: '50px',
      display: 'flex', flexDirection: 'column',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    }}>
      {/* Header */}
      <div style={{ background: cardBg, borderBottom: `1px solid ${border}`, padding: '10px 20px', display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '15px', fontWeight: '600', color: text }}>OI Pane</span>

        {instruments.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '12px', color: subtle }}>Instrument</span>
            <select value={selectedInstrument} onChange={e => handleInstrumentChange(e.target.value)} style={selectStyle}>
              {instruments.map(inst => <option key={inst.instrument_key} value={inst.instrument_key}>{inst.instrument_key.split('|')[1] ?? inst.instrument_key}</option>)}
            </select>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '12px', color: subtle }}>Expiry</span>
          {expiries.length > 0 ? (
            <select value={selectedExpiry} onChange={e => setSelectedExpiry(e.target.value)} style={selectStyle}>
              {expiries.map(exp => <option key={exp} value={exp}>{exp}</option>)}
            </select>
          ) : (
            <input type="date" value={selectedExpiry} onChange={e => setSelectedExpiry(e.target.value)} style={selectStyle} />
          )}
        </div>

        <button onClick={() => fetchData(true)} disabled={loading} style={{ background: isDark ? 'rgba(59,130,246,0.15)' : 'rgba(59,130,246,0.1)', border: '1px solid rgba(59,130,246,0.4)', borderRadius: '6px', color: '#3b82f6', padding: '6px 14px', fontSize: '12px', fontWeight: '500', cursor: loading ? 'not-allowed' : 'pointer', opacity: loading ? 0.6 : 1 }}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>

        {lastUpdated && <span style={{ fontSize: '11px', color: subtle, marginLeft: 'auto' }}>Updated: {lastUpdated}</span>}
      </div>

      {error && (
        <div style={{ margin: '12px 20px 0', background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', borderRadius: '8px', padding: '10px 16px', color: '#ef4444', fontSize: '13px' }}>
          {error}
        </div>
      )}

      {/* ── Layout: 2 rows of OI columns, each with OI→Spread→Volume stacked ── */}
      <div style={{ flex: 1, padding: '12px 16px', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <PanelGroup orientation="vertical" style={{ flex: 1 }}>

          {/* ── Top row: OI | OI Change ── */}
          <Panel defaultSize={50} minSize={20}>
            <PanelGroup orientation="horizontal" style={{ height: '100%' }}>

              {/* OI column */}
              <Panel defaultSize={50} minSize={20}>
                {renderOIPaneWithVolume(
                  'OI',
                  oiCall, oiPut,
                  '#3b82f6', '#f43f5e',
                  'Call OI', 'Put OI',
                  strikePane1, setStrikePane1,
                  strikeData1, strikeLoading1, strikeError1,
                  selectedInstrument + selectedExpiry + '-oi',
                  oiSpread,
                  'OI Spread (P−C)',
                  1,
                  strikeSpread1,
                )}
              </Panel>

              <PanelResizeHandle style={{ width: '6px', background: 'transparent', cursor: 'col-resize', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div style={{ width: '2px', height: '40px', borderRadius: '2px', background: resizeHandle }} />
              </PanelResizeHandle>

              {/* OI Change column */}
              <Panel defaultSize={50} minSize={20}>
                {renderOIPaneWithVolume(
                  'OI Change',
                  oiChgCall, oiChgPut,
                  '#22c55e', '#f97316',
                  'Call OI Chg', 'Put OI Chg',
                  strikePane2, setStrikePane2,
                  strikeData2, strikeLoading2, strikeError2,
                  selectedInstrument + selectedExpiry + '-oichg',
                  oiChgSpread,
                  'OI Chg Spread (P−C)',
                  2,
                  strikeSpread2,
                )}
              </Panel>

            </PanelGroup>
          </Panel>

          <PanelResizeHandle style={{ height: '6px', background: 'transparent', cursor: 'row-resize', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div style={{ width: '40px', height: '2px', borderRadius: '2px', background: resizeHandle }} />
          </PanelResizeHandle>

          {/* ── Bottom row: Delta OI | Blank ── */}
          <Panel defaultSize={50} minSize={20}>
            <PanelGroup orientation="horizontal" style={{ height: '100%' }}>

              {/* Delta OI column */}
              <Panel defaultSize={50} minSize={20}>
                {renderOIPaneWithVolume(
                  'Delta OI',
                  deltaOiCall, deltaOiPut,
                  '#a78bfa', '#fb7185',
                  'Call Delta OI', 'Put Delta OI',
                  strikePane3, setStrikePane3,
                  strikeData3, strikeLoading3, strikeError3,
                  selectedInstrument + selectedExpiry + '-delta',
                  oiSpread,
                  'OI Spread (P−C)',
                  3,
                  strikeSpread3,
                )}
              </Panel>

              <PanelResizeHandle style={{ width: '6px', background: 'transparent', cursor: 'col-resize', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div style={{ width: '2px', height: '40px', borderRadius: '2px', background: resizeHandle }} />
              </PanelResizeHandle>

              <Panel defaultSize={50} minSize={20}>
                <div style={{ height: '100%', border: `1px solid ${border}`, borderRadius: '8px', background: cardBg }} />
              </Panel>

            </PanelGroup>
          </Panel>

        </PanelGroup>
      </div>
    </div>
  );
}
