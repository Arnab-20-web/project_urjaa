import { useState, useCallback, useEffect, useRef } from 'react';
import DataEditor, { GridColumn, GridCell, GridCellKind, Item } from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
const API_BASE = 'http://localhost:8080';

interface InstrumentConfig {
  instrument_key: string;
  expiry_dates: string[];
}

interface StrikeOption {
  strike: number;
  callKey: string;
  putKey: string;
}

interface OIRow {
  timestamp: number;
  date: string;
  time: string;
  spot_price: number;
  call_price: number;
  put_price: number;
  call_oi: number;
  put_oi: number;
  call_oi_chg: number;      // absolute change from 9:15 open OI
  put_oi_chg: number;
  call_oi_chg_pct: number;  // % change from 9:15 open OI
  put_oi_chg_pct: number;
  straddle_ltp: number;
  straddle_oi: number;
}

interface OIAnalyzerProps {
  theme: 'light' | 'dark';
}

const getDisplayName = (instrumentKey: string): string => {
  if (instrumentKey === 'NSE_INDEX|Nifty 50') return 'NIFTY';
  if (instrumentKey === 'NSE_INDEX|Nifty Bank') return 'BANKNIFTY';
  if (instrumentKey === 'NSE_INDEX|NIFTY FIN SERVICE') return 'FINNIFTY';
  if (instrumentKey === 'NSE_INDEX|NIFTY MID SELECT') return 'MIDCPNIFTY';
  if (instrumentKey === 'BSE_INDEX|SENSEX' || instrumentKey === 'BSE_INDEX|Sensex' || instrumentKey === 'BSE_INDEX|SENSEX 50') return 'SENSEX';
  const parts = instrumentKey.split('|');
  return parts.length > 1 ? parts[1].trim() : instrumentKey;
};

const formatDate = (tsSec: number): string => {
  return new Date(tsSec * 1000).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', year: 'numeric',
  });
};

const formatTime = (tsSec: number): string => {
  return new Date(tsSec * 1000).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false,
  });
};

const formatNumber = (n: number, decimals = 2): string => {
  if (!n && n !== 0) return '-';
  return n.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
};

const COLUMNS: GridColumn[] = [
  { title: 'Date', id: 'date', width: 110 },
  { title: 'Time', id: 'time', width: 80 },
  { title: 'Spot Price', id: 'spot_price', width: 110 },
  { title: 'Call Price', id: 'call_price', width: 110 },
  { title: 'Put Price', id: 'put_price', width: 110 },
  { title: 'Call OI', id: 'call_oi', width: 120 },
  { title: 'Call OI Chg', id: 'call_oi_chg', width: 110 },
  { title: 'Call OI Chg %', id: 'call_oi_chg_pct', width: 110 },
  { title: 'Put OI', id: 'put_oi', width: 120 },
  { title: 'Put OI Chg', id: 'put_oi_chg', width: 110 },
  { title: 'Put OI Chg %', id: 'put_oi_chg_pct', width: 110 },
  { title: 'Straddle LTP', id: 'straddle_ltp', width: 120 },
  { title: 'Straddle OI', id: 'straddle_oi', width: 120 },
];

interface CacheEntry {
  rows: OIRow[];
  lastTsSec: number; // highest timestamp in cached rows (unix seconds)
}

export default function OIAnalyzer({ theme }: OIAnalyzerProps) {
  const isDark = theme === 'dark';

  // Colors
  const bg = isDark ? '#0a0a0a' : '#f8f9fa';
  const headerBg = isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)';
  const headerBorder = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.1)';
  const titleColor = isDark ? '#ffffff' : '#000000';
  const labelColor = isDark ? '#9ca3af' : '#6b7280';
  const selectBg = isDark ? '#1a1a1a' : '#ffffff';
  const selectBorder = isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.2)';
  const selectColor = isDark ? '#ffffff' : '#000000';

  // State
  const [instruments, setInstruments] = useState<InstrumentConfig[]>([]);
  const [selectedInstrument, setSelectedInstrument] = useState<string>('');
  const [expiries, setExpiries] = useState<string[]>([]);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [strikeOptions, setStrikeOptions] = useState<StrikeOption[]>([]);
  const [selectedStrike, setSelectedStrike] = useState<number | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>(() => {
    const now = new Date();
    return now.toISOString().slice(0, 10);
  });
  const [tableData, setTableData] = useState<OIRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerHeight, setContainerHeight] = useState(500);

  // Cache: key = "callKey|putKey|YYYY-MM-DD" → CacheEntry
  const cacheRef = useRef<Map<string, CacheEntry>>(new Map());

  // Measure container height for the grid
  useEffect(() => {
    const measure = () => {
      if (containerRef.current) {
        setContainerHeight(containerRef.current.clientHeight);
      }
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  // Step 1: Fetch instruments on mount
  useEffect(() => {
    const fetchInstruments = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/instruments/configs`);
        const result = await res.json();
        if (result.success && result.data && result.data.configs) {
          const configs: InstrumentConfig[] = result.data.configs;
          setInstruments(configs);
          if (configs.length > 0) {
            const first = configs[0];
            setSelectedInstrument(first.instrument_key);
            setExpiries(first.expiry_dates);
            if (first.expiry_dates.length > 0) {
              setSelectedExpiry(first.expiry_dates[0]);
            }
          }
        }
      } catch (err) {
        console.error('Failed to fetch instruments:', err);
      }
    };
    fetchInstruments();
  }, []);

  // Step 2: When instrument changes, update expiries
  const handleInstrumentChange = (instrumentKey: string) => {
    setSelectedInstrument(instrumentKey);
    setStrikeOptions([]);
    setSelectedStrike(null);
    setTableData([]);
    cacheRef.current.clear();
    const inst = instruments.find(i => i.instrument_key === instrumentKey);
    if (inst) {
      setExpiries(inst.expiry_dates);
      if (inst.expiry_dates.length > 0) {
        setSelectedExpiry(inst.expiry_dates[0]);
      } else {
        setSelectedExpiry('');
      }
    }
  };

  // Step 3: When expiry changes, fetch strike options
  useEffect(() => {
    if (!selectedExpiry || !selectedInstrument) return;
    const fetchStrikes = async () => {
      try {
        const res = await fetch(
          `${API_BASE}/api/config?instrument_key=${encodeURIComponent(selectedInstrument)}&expiry=${selectedExpiry}`
        );
        const result = await res.json();
        if (result.success && result.data && result.data.instrument_keys) {
          // instrument_keys is array of strings like "NSE_FO|45450CE" or object map
          // Based on OptionChain.tsx, the API returns a map from instrument key to {strike, optionType}
          // Let's handle it as an array of instrument keys
          const keys: string[] = result.data.instrument_keys;

          // Try to build strike->call/put key map from available data structures

          if (result.data.strike_instrument_map) {
            // If backend provides a map: { strike: { call: key, put: key } }
            const smap = result.data.strike_instrument_map;
            const opts: StrikeOption[] = Object.keys(smap).map(s => ({
              strike: Number(s),
              callKey: smap[s].call || smap[s].CE || '',
              putKey: smap[s].put || smap[s].PE || '',
            })).sort((a, b) => a.strike - b.strike);
            setStrikeOptions(opts);
            if (opts.length > 0) setSelectedStrike(opts[0].strike);
          } else {
            // Parse instrument keys: typical format NSE_FO|45450CE, NSE_FO|45450PE
            // or could be purely numeric IDs — group by CE/PE suffix
            const strikeMapLocal = new Map<number, { callKey: string; putKey: string }>();
            keys.forEach((key: string) => {
              const ceMatch = key.match(/(\d+)CE$/);
              const peMatch = key.match(/(\d+)PE$/);
              if (ceMatch) {
                const strike = Number(ceMatch[1]);
                if (!strikeMapLocal.has(strike)) strikeMapLocal.set(strike, { callKey: '', putKey: '' });
                strikeMapLocal.get(strike)!.callKey = key;
              } else if (peMatch) {
                const strike = Number(peMatch[1]);
                if (!strikeMapLocal.has(strike)) strikeMapLocal.set(strike, { callKey: '', putKey: '' });
                strikeMapLocal.get(strike)!.putKey = key;
              }
            });

            const opts: StrikeOption[] = Array.from(strikeMapLocal.entries())
              .map(([strike, keys]) => ({ strike, ...keys }))
              .sort((a, b) => a.strike - b.strike);

            if (opts.length > 0) {
              setStrikeOptions(opts);
              setSelectedStrike(opts[0].strike);
            } else {
              // Fallback: if keys don't have CE/PE suffix, use the raw instrument_keys array
              // and try to get strike from the key format used by this backend
              // The OptionChain uses a separate instrumentMap built from wsManager subscriptions
              // For OI analyzer we need to call a different endpoint or use series-config
              await fetchStrikesFromSeriesConfig();
            }
          }
        }
      } catch (err) {
        console.error('Failed to fetch instrument config:', err);
        await fetchStrikesFromSeriesConfig();
      }
    };

    const fetchStrikesFromSeriesConfig = async () => {
      try {
        // Try series-config endpoint which gives [instrument_key, strike, option_type] tuples
        const underlying = getDisplayName(selectedInstrument);
        const res = await fetch(
          `${API_BASE}/api/series-config?expiry=${selectedExpiry}&underlying=${underlying}`
        );
        const result = await res.json();
        if (result.success && result.data) {
          // data is array of [instrument_key, strike, option_type]
          const strikeMapLocal = new Map<number, { callKey: string; putKey: string }>();
          const rows: [string, number, string][] = result.data;
          rows.forEach(([key, strike, optType]) => {
            if (!strikeMapLocal.has(strike)) strikeMapLocal.set(strike, { callKey: '', putKey: '' });
            const entry = strikeMapLocal.get(strike)!;
            if (optType === 'CE') entry.callKey = key;
            else if (optType === 'PE') entry.putKey = key;
          });
          const opts: StrikeOption[] = Array.from(strikeMapLocal.entries())
            .map(([strike, k]) => ({ strike, ...k }))
            .sort((a, b) => a.strike - b.strike);
          setStrikeOptions(opts);
          if (opts.length > 0) setSelectedStrike(opts[0].strike);
        }
      } catch (err) {
        console.error('Failed to fetch series config:', err);
      }
    };

    fetchStrikes();
    setTableData([]);
    cacheRef.current.clear();
  }, [selectedExpiry, selectedInstrument]);

  // Parse raw candle JSON exactly as OIPane.parseCandleJson does:
  // candles: [[timestampMs, o, h, l, close, volume, oi], ...]
  // Returns per-minute maps keyed by unix seconds, plus prevTimestamp for chaining
  const parseCandleJson = (json: any): {
    ltpMap: Map<number, number>;  // tsSec -> close price
    oiMap:  Map<number, number>;  // tsSec -> oi
    prevTimestamp: number | null;
  } => {
    const candles: any[][] = json?.data?.data?.candles ?? json?.data?.candles ?? [];
    const prevTimestamp: number | null = json?.data?.data?.meta?.prevTimestamp ?? json?.data?.meta?.prevTimestamp ?? null;
    const ltpMap = new Map<number, number>();
    const oiMap  = new Map<number, number>();
    for (const c of candles) {
      const tsSec = Math.floor(Number(c[0]) / 1000); // ms -> seconds (OIPane line 583)
      ltpMap.set(tsSec, Number(c[4]) || 0); // close = index 4
      oiMap.set(tsSec,  Number(c[6]) || 0); // oi    = index 6
    }
    return { ltpMap, oiMap, prevTimestamp };
  };


  // Step 4: Fetch candle data when strike or date changes — exact OIPane pattern
  const fetchCandleData = useCallback(async () => {
    if (!selectedStrike || !selectedDate) return;
    const option = strikeOptions.find(o => o.strike === selectedStrike);
    if (!option || !option.callKey || !option.putKey) return;

    const cacheKey = `${option.callKey}|${option.putKey}|${selectedDate}`;
    const cached = cacheRef.current.get(cacheKey);

    // IST day boundaries (unix seconds)
    const selectedIstDate = new Date(selectedDate + 'T00:00:00+05:30');
    const dayStartSec = selectedIstDate.getTime() / 1000;
    const dayEndSec   = dayStartSec + 86400 - 1;

    // If we have cached rows for this key, check if we only need a delta fetch
    if (cached) {
      // For past dates (day is fully over), serve from cache directly — no network needed
      const nowSec = Date.now() / 1000;
      if (dayEndSec < nowSec) {
        setTableData(cached.rows);
        return;
      }
      // For today: only fetch candles newer than last cached timestamp
      // Use lastTsSec (in seconds) converted to ms as the `from` for the API
      const deltaFromMs = (cached.lastTsSec * 1000).toString();
      setLoading(true);
      setError(null);
      try {
        const [callRes, putRes, spotRes] = await Promise.all([
          fetch(`${API_BASE}/api/public-candles?instrument_key=${encodeURIComponent(option.callKey)}&interval=I3&from=${deltaFromMs}&limit=390`),
          fetch(`${API_BASE}/api/public-candles?instrument_key=${encodeURIComponent(option.putKey)}&interval=I3&from=${deltaFromMs}&limit=390`),
          fetch(`${API_BASE}/api/public-candles?instrument_key=${encodeURIComponent(selectedInstrument)}&interval=I3&from=${deltaFromMs}&limit=390`),
        ]);
        const [callJson, putJson, spotJson] = await Promise.all([callRes.json(), putRes.json(), spotRes.json()]);
        const call = parseCandleJson(callJson);
        const put  = parseCandleJson(putJson);
        const spot = parseCandleJson(spotJson);

        // Collect only new timestamps (strictly after lastTsSec, within today's IST range)
        const allTs = new Set([...call.ltpMap.keys(), ...put.ltpMap.keys()]);
        // Pull base values from cached rows (same logic as full fetch)
        const oi915CallOI = cached.rows.length > 0 ? cached.rows[0].call_oi : 0;
        const oi915PutOI  = cached.rows.length > 0 ? cached.rows[0].put_oi  : 0;
        const oi918CallOI = cached.rows.length > 1 ? cached.rows[1].call_oi : 0;
        const oi918PutOI  = cached.rows.length > 1 ? cached.rows[1].put_oi  : 0;
        const chg918Call  = oi918CallOI - oi915CallOI;
        const chg918Put   = oi918PutOI  - oi915PutOI;
        const newRows: OIRow[] = Array.from(allTs)
          .filter(tsSec => tsSec > cached.lastTsSec && tsSec >= dayStartSec && tsSec <= dayEndSec)
          .sort((a, b) => a - b)
          .map(tsSec => {
            const callPrice = call.ltpMap.get(tsSec) ?? 0;
            const putPrice  = put.ltpMap.get(tsSec)  ?? 0;
            const callOI    = call.oiMap.get(tsSec)  ?? 0;
            const putOI     = put.oiMap.get(tsSec)   ?? 0;
            const spotPrice = spot.ltpMap.get(tsSec) ?? 0;
            // chg is always call_oi_now - call_oi_9:15
            const callChg = callOI - oi915CallOI;
            const putChg  = putOI  - oi915PutOI;
            // pct: sign(chg) * |chg| / |chg918| * 100
            const callPct = chg918Call !== 0 ? (callChg / Math.abs(chg918Call)) * 100 : 0;
            const putPct  = chg918Put  !== 0 ? (putChg  / Math.abs(chg918Put))  * 100 : 0;
            return {
              timestamp: tsSec,
              date: formatDate(tsSec),
              time: formatTime(tsSec),
              spot_price: spotPrice,
              call_price: callPrice,
              put_price: putPrice,
              call_oi: callOI,
              put_oi: putOI,
              call_oi_chg: callChg,
              put_oi_chg: putChg,
              call_oi_chg_pct: callPct,
              put_oi_chg_pct: putPct,
              straddle_ltp: callPrice + putPrice,
              straddle_oi: callOI + putOI,
            };
          });

        if (newRows.length > 0) {
          const merged = [...cached.rows, ...newRows];
          const newLastTs = newRows[newRows.length - 1].timestamp;
          cacheRef.current.set(cacheKey, { rows: merged, lastTsSec: newLastTs });
          setTableData(merged);
        } else {
          // No new data — show cached as-is
          setTableData(cached.rows);
        }
      } catch (err: any) {
        console.error('Delta fetch failed:', err);
        setError(err.message || 'Failed to load data');
        setTableData(cached.rows); // fall back to cached
      } finally {
        setLoading(false);
      }
      return;
    }

    // No cache — full fetch
    setLoading(true);
    setError(null);
    try {
      // Exact OIPane pattern (line 618-619): end of selected date at 23:59:59 local time
      const refDay = new Date(selectedDate);
      refDay.setHours(23, 59, 59, 999);
      const fromMs = refDay.getTime().toString();

      // Fetch I3 candles for call, put, and spot (index) — limit 390
      const [callRes, putRes, spotRes] = await Promise.all([
        fetch(`${API_BASE}/api/public-candles?instrument_key=${encodeURIComponent(option.callKey)}&interval=I3&from=${fromMs}&limit=390`),
        fetch(`${API_BASE}/api/public-candles?instrument_key=${encodeURIComponent(option.putKey)}&interval=I3&from=${fromMs}&limit=390`),
        fetch(`${API_BASE}/api/public-candles?instrument_key=${encodeURIComponent(selectedInstrument)}&interval=I3&from=${fromMs}&limit=390`),
      ]);
      const [callJson, putJson, spotJson] = await Promise.all([callRes.json(), putRes.json(), spotRes.json()]);

      const call = parseCandleJson(callJson);
      const put  = parseCandleJson(putJson);
      const spot = parseCandleJson(spotJson);

      let callLtp  = call.ltpMap;
      let callOi   = call.oiMap;
      let putLtp   = put.ltpMap;
      let putOi    = put.oiMap;
      let spotLtp  = spot.ltpMap;

      // Use prevTimestamp to also fetch previous day (exact OIPane pattern lines 635-648)
      const prevTs = call.prevTimestamp ?? put.prevTimestamp ?? spot.prevTimestamp;
      if (prevTs !== null) {
        const [callPrevRes, putPrevRes, spotPrevRes] = await Promise.all([
          fetch(`${API_BASE}/api/public-candles?instrument_key=${encodeURIComponent(option.callKey)}&interval=I3&from=${prevTs.toString()}&limit=390`),
          fetch(`${API_BASE}/api/public-candles?instrument_key=${encodeURIComponent(option.putKey)}&interval=I3&from=${prevTs.toString()}&limit=390`),
          fetch(`${API_BASE}/api/public-candles?instrument_key=${encodeURIComponent(selectedInstrument)}&interval=I3&from=${prevTs.toString()}&limit=390`),
        ]);
        const [callPrevJson, putPrevJson, spotPrevJson] = await Promise.all([callPrevRes.json(), putPrevRes.json(), spotPrevRes.json()]);
        const callPrev = parseCandleJson(callPrevJson);
        const putPrev  = parseCandleJson(putPrevJson);
        const spotPrev = parseCandleJson(spotPrevJson);
        // Merge prev + today maps
        callLtp = new Map([...callPrev.ltpMap, ...callLtp]);
        callOi  = new Map([...callPrev.oiMap,  ...callOi]);
        putLtp  = new Map([...putPrev.ltpMap,  ...putLtp]);
        putOi   = new Map([...putPrev.oiMap,   ...putOi]);
        spotLtp = new Map([...spotPrev.ltpMap, ...spotLtp]);
      }

      // Filter to only candles on the selectedDate in IST (9:15 – 15:29)
      const sortedTs = Array.from(new Set([...callLtp.keys(), ...putLtp.keys()]))
        .filter(tsSec => tsSec >= dayStartSec && tsSec <= dayEndSec)
        .sort((a, b) => a - b);
      // OI at 9:15 (idx 0) and 9:18 (idx 1)
      const oi915CallOI = sortedTs.length > 0 ? (callOi.get(sortedTs[0]) ?? 0) : 0;
      const oi915PutOI  = sortedTs.length > 0 ? (putOi.get(sortedTs[0])  ?? 0) : 0;
      const oi918CallOI = sortedTs.length > 1 ? (callOi.get(sortedTs[1]) ?? 0) : 0;
      const oi918PutOI  = sortedTs.length > 1 ? (putOi.get(sortedTs[1])  ?? 0) : 0;
      // chg at 9:18 = base for % calc
      const chg918Call  = oi918CallOI - oi915CallOI;
      const chg918Put   = oi918PutOI  - oi915PutOI;
      const rows: OIRow[] = sortedTs.map((tsSec, idx) => {
          const callPrice = callLtp.get(tsSec) ?? 0;
          const putPrice  = putLtp.get(tsSec)  ?? 0;
          const callOI    = callOi.get(tsSec)  ?? 0;
          const putOI     = putOi.get(tsSec)   ?? 0;
          const spotPrice = spotLtp.get(tsSec) ?? 0;
          // chg: 9:15 → 0, all others → call_oi_now - call_oi_9:15
          const callChg = idx === 0 ? 0 : callOI - oi915CallOI;
          const putChg  = idx === 0 ? 0 : putOI  - oi915PutOI;
          // pct: 9:15 & 9:18 → 0, 9:21+ → sign(chg) * |chg| / |chg918| * 100
          const callPct = idx < 2 ? 0 : chg918Call !== 0 ? (callChg / Math.abs(chg918Call)) * 100 : 0;
          const putPct  = idx < 2 ? 0 : chg918Put  !== 0 ? (putChg  / Math.abs(chg918Put))  * 100 : 0;
          return {
            timestamp: tsSec,
            date: formatDate(tsSec),
            time: formatTime(tsSec),
            spot_price: spotPrice,
            call_price: callPrice,
            put_price: putPrice,
            call_oi: callOI,
            put_oi: putOI,
            call_oi_chg: callChg,
            put_oi_chg: putChg,
            call_oi_chg_pct: callPct,
            put_oi_chg_pct: putPct,
            straddle_ltp: callPrice + putPrice,
            straddle_oi: callOI + putOI,
          };
        });

      if (rows.length > 0) {
        const lastTsSec = rows[rows.length - 1].timestamp;
        cacheRef.current.set(cacheKey, { rows, lastTsSec });
      }
      setTableData(rows);
    } catch (err: any) {
      console.error('Failed to fetch candle data:', err);
      setError(err.message || 'Failed to load data');
    } finally {
      setLoading(false);
    }
  }, [selectedStrike, selectedDate, strikeOptions]);

  useEffect(() => {
    fetchCandleData();
  }, [fetchCandleData]);

  // Glide Data Grid cell provider
  const getCellContent = useCallback(([col, row]: Item): GridCell => {
    const dataRow = tableData[row];
    if (!dataRow) {
      return { kind: GridCellKind.Text, data: '', displayData: '', allowOverlay: false };
    }

    const colId = COLUMNS[col]?.id;
    let value: string;

    switch (colId) {
      case 'date':
        value = dataRow.date;
        break;
      case 'time':
        value = dataRow.time;
        break;
      case 'spot_price':
        value = formatNumber(dataRow.spot_price);
        break;
      case 'call_price':
        value = formatNumber(dataRow.call_price);
        break;
      case 'put_price':
        value = formatNumber(dataRow.put_price);
        break;
      case 'call_oi':
        value = dataRow.call_oi.toLocaleString('en-IN');
        break;
      case 'call_oi_chg': {
        const v = dataRow.call_oi_chg;
        value = (v >= 0 ? '+' : '') + v.toLocaleString('en-IN');
        break;
      }
      case 'call_oi_chg_pct': {
        const v = dataRow.call_oi_chg_pct;
        value = (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
        break;
      }
      case 'put_oi':
        value = dataRow.put_oi.toLocaleString('en-IN');
        break;
      case 'put_oi_chg': {
        const v = dataRow.put_oi_chg;
        value = (v >= 0 ? '+' : '') + v.toLocaleString('en-IN');
        break;
      }
      case 'put_oi_chg_pct': {
        const v = dataRow.put_oi_chg_pct;
        value = (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
        break;
      }
      case 'straddle_ltp':
        value = formatNumber(dataRow.straddle_ltp);
        break;
      case 'straddle_oi':
        value = dataRow.straddle_oi.toLocaleString('en-IN');
        break;
      default:
        value = '';
    }

    return {
      kind: GridCellKind.Text,
      data: value,
      displayData: value,
      allowOverlay: false,
    };
  }, [tableData]);

  const selectStyle = {
    padding: '0.3rem 1.6rem 0.3rem 0.5rem',
    background: selectBg,
    border: `1px solid ${selectBorder}`,
    borderRadius: '4px',
    color: selectColor,
    fontSize: '12px',
    cursor: 'pointer',
    outline: 'none',
    appearance: 'none' as const,
    WebkitAppearance: 'none' as const,
  };

  const dateInputStyle = {
    padding: '0.3rem 0.5rem',
    background: selectBg,
    border: `1px solid ${selectBorder}`,
    borderRadius: '4px',
    color: selectColor,
    fontSize: '12px',
    outline: 'none',
    colorScheme: isDark ? 'dark' : 'light' as 'dark' | 'light',
  };

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: '100vh',
      background: bg,
      paddingTop: '80px', // navbar (50px) + ticker (30px)
      boxSizing: 'border-box',
    }}>
      {/* Header / Toolbar */}
      <div style={{
        padding: '0.75rem 1rem',
        background: headerBg,
        borderBottom: `1px solid ${headerBorder}`,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: '1rem',
        flexWrap: 'wrap',
      }}>
        <h2 style={{ fontSize: '14px', fontWeight: '600', color: titleColor, margin: 0 }}>
          OI Analyzer
        </h2>

        {/* Instrument */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <label style={{ fontSize: '12px', color: labelColor }}>Instrument:</label>
          <div style={{ position: 'relative' }}>
            <select
              value={selectedInstrument}
              onChange={e => handleInstrumentChange(e.target.value)}
              style={selectStyle}
            >
              {instruments.map(inst => (
                <option key={inst.instrument_key} value={inst.instrument_key}>
                  {getDisplayName(inst.instrument_key)}
                </option>
              ))}
            </select>
            <span style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: labelColor, fontSize: '10px' }}>▼</span>
          </div>
        </div>

        {/* Expiry */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <label style={{ fontSize: '12px', color: labelColor }}>Expiry:</label>
          <div style={{ position: 'relative' }}>
            <select
              value={selectedExpiry}
              onChange={e => setSelectedExpiry(e.target.value)}
              style={selectStyle}
            >
              {expiries.map(exp => (
                <option key={exp} value={exp}>{exp}</option>
              ))}
            </select>
            <span style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: labelColor, fontSize: '10px' }}>▼</span>
          </div>
        </div>

        {/* Strike */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <label style={{ fontSize: '12px', color: labelColor }}>Strike:</label>
          <div style={{ position: 'relative' }}>
            <select
              value={selectedStrike ?? ''}
              onChange={e => setSelectedStrike(Number(e.target.value))}
              style={{ ...selectStyle, minWidth: '90px' }}
              disabled={strikeOptions.length === 0}
            >
              {strikeOptions.length === 0 && (
                <option value="">— Loading —</option>
              )}
              {strikeOptions.map(opt => (
                <option key={opt.strike} value={opt.strike}>{opt.strike}</option>
              ))}
            </select>
            <span style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', color: labelColor, fontSize: '10px' }}>▼</span>
          </div>
        </div>

        {/* Date */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <label style={{ fontSize: '12px', color: labelColor }}>From Date:</label>
          <input
            type="date"
            value={selectedDate}
            onChange={e => setSelectedDate(e.target.value)}
            style={dateInputStyle}
          />
        </div>

        {/* Status */}
        {loading && (
          <span style={{ fontSize: '11px', color: '#0a84ff' }}>Loading...</span>
        )}
        {error && !loading && (
          <span style={{ fontSize: '11px', color: '#ff3b30' }}>{error}</span>
        )}
        {!loading && !error && tableData.length > 0 && (
          <span style={{ fontSize: '11px', color: isDark ? '#6b7280' : '#9ca3af' }}>
            {tableData.length} rows
          </span>
        )}
      </div>

      {/* Table */}
      <div
        ref={containerRef}
        style={{ flex: 1, overflow: 'hidden', position: 'relative' }}
      >
        {tableData.length === 0 && !loading ? (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            height: '100%',
            color: labelColor,
            fontSize: '13px',
          }}>
            {strikeOptions.length === 0
              ? 'Select an instrument and expiry to load strikes'
              : selectedStrike === null
                ? 'Select a strike to load data'
                : 'No data available for the selected date range'}
          </div>
        ) : (
          <DataEditor
            columns={COLUMNS}
            rows={tableData.length}
            getCellContent={getCellContent}
            width="100%"
            height={containerHeight}
            rowHeight={28}
            headerHeight={36}
            theme={{
              bgCell: isDark ? '#0d0d0d' : '#ffffff',
              bgHeader: isDark ? '#141414' : '#f5f5f5',
              bgHeaderHasFocus: isDark ? '#1a1a1a' : '#ebebeb',
              bgHeaderHovered: isDark ? '#1a1a1a' : '#ebebeb',
              textHeader: isDark ? '#9ca3af' : '#6b7280',
              textDark: isDark ? '#e5e7eb' : '#111827',
              borderColor: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              baseFontStyle: '12px',
              headerFontStyle: '600 11px',
              accentColor: '#0a84ff',
              accentLight: 'rgba(10,132,255,0.12)',
              bgBubble: isDark ? '#1a1a1a' : '#f0f0f0',
              bgBubbleSelected: '#0a84ff',
              textBubble: isDark ? '#e5e7eb' : '#111827',
              lineHeight: 1.4,
            }}
            smoothScrollX
            smoothScrollY
            rowMarkers="none"
          />
        )}
      </div>
    </div>
  );
}
