import { useState, useCallback, useEffect, useMemo, memo, useRef } from 'react';
import DataEditor, { GridColumn, GridCell, GridCellKind, Item } from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { useMarketDataStore } from '../stores/useMarketDataStore';
import { wsManager } from '../lib/WebSocketManager';
import { useOptionChainWebSocket } from '../hooks/useOptionChainWebSocket';
import { useOptionChainExposure } from '../hooks/useOptionChainExposure';
import ChartModal, { ChartModalRef } from './ChartModal';
import TopContractsTable from './TopContractsTable';

// Helper function to get spot index key based on instrument
const getSpotIndexKey = (instrumentKey: string): string => {
  // For index options, the instrument_key IS the spot index key
  // e.g., "NSE_INDEX|Nifty 50" or "NSE_INDEX|Nifty Bank"
  return instrumentKey;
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

// Helper function to get display name for dropdown
const getDisplayName = (instrumentKey: string): string => {
  // Map instrument keys to user-friendly display names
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
    return parts[1].trim();
  }

  return instrumentKey;
};

// Helper function to get strike interval based on instrument
const getStrikeInterval = (instrumentKey: string): number => {
  if (instrumentKey.includes('Nifty Bank') || instrumentKey.includes('BANKNIFTY')) {
    return 100; // Bank Nifty interval
  } else if (instrumentKey.includes('FINNIFTY') || instrumentKey.includes('Nifty Fin')) {
    return 50; // Fin Nifty interval
  } else if (instrumentKey.includes('SENSEX')) {
    return 100; // Sensex interval
  }
  return 50; // Default Nifty interval
};

// Calculate ATM strike price based on spot LTP with dynamic interval
const calculateATMStrike = (spotPrice: number, interval: number = 50): number => {
  if (spotPrice <= 0 || interval <= 0) return 0;

  const remainder = spotPrice % interval;
  const adjustedStrike = spotPrice - remainder;

  // Round to nearest strike (if remainder > half interval, round up)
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
  // Advanced columns
  call_delta_oi: number;
  put_delta_oi: number;
  call_gamma_exposure: number;
  put_gamma_exposure: number;
}

const OptionChainHeader = memo(({
  instruments,
  selectedInstrument,
  onInstrumentChange,
  expiries,
  selectedExpiry,
  onExpiryChange,
  isWsConnected,
  showAdvanced,
  onToggleAdvanced,
  spotPrice,
  atmStrike,
  theme
}: {
  instruments: InstrumentConfig[];
  selectedInstrument: string;
  onInstrumentChange: (instrumentKey: string) => void;
  expiries: string[];
  selectedExpiry: string;
  onExpiryChange: (expiry: string) => void;
  isWsConnected: boolean;
  showAdvanced: boolean;
  onToggleAdvanced: () => void;
  spotPrice: number;
  atmStrike: number;
  theme: 'light' | 'dark';
}) => {
  const headerBg = theme === 'light' ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.03)';
  const headerBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.08)';
  const titleColor = theme === 'light' ? '#000000' : '#ffffff';
  const labelColor = theme === 'light' ? '#6b7280' : '#9ca3af';
  const selectBg = theme === 'light' ? '#ffffff' : '#1a1a1a';
  const selectBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.2)' : 'rgba(255, 255, 255, 0.1)';
  const selectColor = theme === 'light' ? '#000000' : '#ffffff';
  const btnBg = theme === 'light' ? '#e8e8ed' : '#1a1a1a';
  const spotBg = theme === 'light' ? 'rgba(59, 130, 246, 0.1)' : 'rgba(59, 130, 246, 0.15)';
  const spotBorder = theme === 'light' ? 'rgba(59, 130, 246, 0.25)' : 'rgba(59, 130, 246, 0.3)';
  const atmBg = theme === 'light' ? 'rgba(251, 191, 36, 0.1)' : 'rgba(251, 191, 36, 0.15)';
  const atmBorder = theme === 'light' ? 'rgba(251, 191, 36, 0.25)' : 'rgba(251, 191, 36, 0.3)';

  return (
  <div style={{
    padding: '0.75rem 1rem',
    background: headerBg,
    borderRadius: '0',
    border: 'none',
    borderBottom: `1px solid ${headerBorder}`,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between'
  }}>
    <h2 style={{
      fontSize: '14px',
      fontWeight: '600',
      color: titleColor,
      margin: 0
    }}>
      Option Chain
    </h2>

    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginRight: '0.5rem' }}>
        <div style={{
          width: '8px',
          height: '8px',
          borderRadius: '50%',
          background: isWsConnected ? '#34c759' : '#ff3b30',
          boxShadow: isWsConnected ? '0 0 6px rgba(52, 199, 89, 0.6)' : '0 0 6px rgba(255, 59, 48, 0.6)'
        }} />
        <span style={{ fontSize: '11px', color: isWsConnected ? '#34c759' : '#ff3b30' }}>
          {isWsConnected ? 'Live' : 'Disconnected'}
        </span>
      </div>

      {spotPrice > 0 && selectedInstrument && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.4rem',
          padding: '0.3rem 0.6rem',
          background: spotBg,
          borderRadius: '4px',
          border: `1px solid ${spotBorder}`
        }}>
          <span style={{ fontSize: '11px', color: labelColor }}>
            {getDisplayName(selectedInstrument)}:
          </span>
          <span style={{ fontSize: '12px', color: '#3b82f6', fontWeight: '600' }}>
            {spotPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </div>
      )}

      {atmStrike > 0 && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.4rem',
          padding: '0.3rem 0.6rem',
          background: atmBg,
          borderRadius: '4px',
          border: `1px solid ${atmBorder}`
        }}>
          <span style={{ fontSize: '11px', color: labelColor }}>ATM:</span>
          <span style={{ fontSize: '12px', color: '#fbbf24', fontWeight: '600' }}>
            {atmStrike.toLocaleString()}
          </span>
        </div>
      )}

      <label style={{ fontSize: '12px', color: labelColor }}>Instrument:</label>
      <div style={{ position: 'relative', display: 'inline-block' }}>
        <select
          value={selectedInstrument}
          onChange={(e) => onInstrumentChange(e.target.value)}
          style={{
            padding: '0.3rem 1.6rem 0.3rem 0.5rem',
            background: selectBg,
            border: `1px solid ${selectBorder}`,
            borderRadius: '4px',
            color: selectColor,
            fontSize: '12px',
            cursor: 'pointer',
            outline: 'none',
            appearance: 'none',
            WebkitAppearance: 'none',
            MozAppearance: 'none' as never
          }}
        >
          {instruments.map((inst) => (
            <option key={inst.instrument_key} value={inst.instrument_key}>
              {getDisplayName(inst.instrument_key)}
            </option>
          ))}
        </select>
        <svg style={{ position: 'absolute', right: '5px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="12" height="12" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={selectColor} strokeWidth="2" strokeLinecap="round"/>
        </svg>
      </div>

      <label style={{ fontSize: '12px', color: labelColor }}>Expiry:</label>
      <div style={{ position: 'relative', display: 'inline-block' }}>
        <select
          value={selectedExpiry}
          onChange={(e) => onExpiryChange(e.target.value)}
          style={{
            padding: '0.3rem 1.6rem 0.3rem 0.5rem',
            background: selectBg,
            border: `1px solid ${selectBorder}`,
            borderRadius: '4px',
            color: selectColor,
            fontSize: '12px',
            cursor: 'pointer',
            outline: 'none',
            appearance: 'none',
            WebkitAppearance: 'none',
            MozAppearance: 'none' as never
          }}
        >
          {expiries.map((expiry) => (
            <option key={expiry} value={expiry}>
              {expiry}
            </option>
          ))}
        </select>
        <svg style={{ position: 'absolute', right: '5px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="12" height="12" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={selectColor} strokeWidth="2" strokeLinecap="round"/>
        </svg>
      </div>

      <button
        onClick={onToggleAdvanced}
        style={{
          padding: '0.3rem 0.75rem',
          background: showAdvanced ? '#0a84ff' : btnBg,
          border: `1px solid ${selectBorder}`,
          borderRadius: '4px',
          color: selectColor,
          fontSize: '12px',
          cursor: 'pointer',
          outline: 'none',
          fontWeight: '500',
          transition: 'all 0.2s'
        }}
      >
        Advanced
      </button>
    </div>
  </div>
  );
});

// Helper function to format OI values in Lakhs/Crores
const formatOI = (value: number): string => {
  const absValue = Math.abs(value);
  const sign = value < 0 ? '-' : '';

  if (absValue >= 10000000) { // 1 Crore or more
    return sign + (absValue / 10000000).toFixed(2) + ' Cr';
  } else if (absValue >= 100000) { // 1 Lakh or more
    return sign + (absValue / 100000).toFixed(2) + ' L';
  } else {
    return value.toFixed(0);
  }
};

interface InstrumentConfig {
  instrument_key: string;
  expiry_dates: string[];
}

export default function OptionChain({ theme = 'dark' }: { theme?: 'light' | 'dark' }) {
  const [data, setData] = useState<OptionChainRow[]>([]);
  const [selectedInstrument, setSelectedInstrument] = useState<string>('');
  const [instruments, setInstruments] = useState<InstrumentConfig[]>([]);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [expiries, setExpiries] = useState<string[]>([]);
  const [containerWidth, setContainerWidth] = useState<number>(window.innerWidth);
  const [instrumentKeys, setInstrumentKeys] = useState<string[]>([]);
  const [instrumentMap, setInstrumentMap] = useState<Map<string, any>>(new Map());
  const [upstoxToken, setUpstoxToken] = useState<string>('');
  const [hoveredRow, setHoveredRow] = useState<number | null>(null);
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [instrumentKeysMap, setInstrumentKeysMap] = useState<Map<number, { callKey: string; putKey: string }>>(new Map());
  const chartRef = useRef<ChartModalRef>(null);
  const gridRef = useRef<any>(null);
  const [showMoveToATM, setShowMoveToATM] = useState<boolean>(false);
  const isAutoScrolling = useRef<boolean>(false);

  // Theme colors
  const bgColor = theme === 'light' ? '#f5f5f7' : '#0a0a0a';
  const cardBg = theme === 'light' ? '#ffffff' : 'rgba(255, 255, 255, 0.03)';
  const borderColor = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.08)';
  const textColor = theme === 'light' ? '#000000' : '#ffffff';
  const subtleTextColor = theme === 'light' ? '#6b7280' : '#9ca3af';
  const gridBgCell = theme === 'light' ? '#ffffff' : '#1a1a1a';
  const gridBgCellMedium = theme === 'light' ? '#f5f5f7' : '#0a0a0a';
  const gridBgHeader = theme === 'light' ? '#e8e8ed' : '#2a2a2a';
  const gridBgHeaderHover = theme === 'light' ? '#dcdce2' : '#3a3a3a';
  const gridBorderColor = theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)';
  const gridHorizontalBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.05)';
  const itmCallBg = theme === 'light' ? 'rgba(16, 185, 129, 0.08)' : 'rgba(16, 185, 129, 0.08)';
  const itmPutBg = theme === 'light' ? 'rgba(239, 68, 68, 0.08)' : 'rgba(239, 68, 68, 0.08)';
  const atmRowBg = theme === 'light' ? 'rgba(251, 191, 36, 0.18)' : 'rgba(251, 191, 36, 0.15)';
  const hoverRowBg = theme === 'light' ? 'rgba(59, 130, 246, 0.08)' : 'rgba(59, 130, 246, 0.12)';
  const strikeBg = theme === 'light' ? 'rgba(59, 130, 246, 0.1)' : 'rgba(59, 130, 246, 0.15)';
  const defaultTextForDraw = theme === 'light' ? '#1a1a1a' : '#ffffff';

  // Zustand store (metadata only — tick data comes from wsManager)
  const {
    getInstrumentKeysForExpiry,
    setInstrumentKeysForExpiry,
  } = useMarketDataStore();

  // Memoize instrument keys with spot index key included for WebSocket subscription (dynamic based on selected instrument)
  const wsInstrumentKeys = useMemo(() => {
    if (instrumentKeys.length === 0 || !selectedInstrument) return [];
    const keysSet = new Set(instrumentKeys);
    const spotIndexKey = getSpotIndexKey(selectedInstrument);
    keysSet.add(spotIndexKey);
    return Array.from(keysSet);
  }, [instrumentKeys, selectedInstrument]);

  // WebSocket connection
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

  const { exposureData, spotPrice: hookSpotPrice } = useOptionChainExposure({
    strikeInstruments,
    enabled: upstoxToken !== '' && strikeInstruments.length > 0,
    instrumentKey: selectedInstrument,
  });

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

  // Calculate ATM strike from spot LTP with dynamic interval based on selected instrument
  const atmStrike = useMemo(() => {
    const strikeInterval = getStrikeInterval(selectedInstrument);
    return calculateATMStrike(spotPrice, strikeInterval);
  }, [spotPrice, selectedInstrument]);

  // Track container width for responsive columns with debouncing to avoid excessive re-renders
  useEffect(() => {
    let timeoutId: NodeJS.Timeout;

    const handleResize = () => {
      // Debounce resize events to improve performance (wait 150ms after last resize)
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        setContainerWidth(window.innerWidth);
      }, 150);
    };

    // Set initial width
    setContainerWidth(window.innerWidth);

    window.addEventListener('resize', handleResize);
    return () => {
      clearTimeout(timeoutId);
      window.removeEventListener('resize', handleResize);
    };
  }, []);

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

      console.log('Updated expiries:', instrument.expiry_dates);
    }
  };

  // Fetch instruments on component mount
  useEffect(() => {
    fetchUpstoxToken();
    fetchInstruments();
  }, []);

  // Fetch instrument keys when expiry or instrument changes
  useEffect(() => {
    if (selectedExpiry && selectedInstrument) {
      fetchInstrumentKeysForExpiry(selectedExpiry);
    }
  }, [selectedExpiry, selectedInstrument]);

  // Fetch option chain data when expiry or instrument changes and poll every 5 seconds (only when WebSocket is disconnected)
  useEffect(() => {
    if (selectedExpiry && selectedInstrument) {
      // Fetch immediately
      fetchOptionChainData(selectedExpiry);

      // Only set up polling interval when WebSocket is DISCONNECTED
      if (!isConnected) {
        const intervalId = setInterval(() => {
          fetchOptionChainData(selectedExpiry);
        }, 5000);

        // Cleanup interval on unmount or when expiry/instrument changes
        return () => clearInterval(intervalId);
      }
    }
  }, [selectedExpiry, selectedInstrument, isConnected]);

  // Extract spot LTP from wsManager (real-time tick-by-tick, no Zustand re-render)
  useEffect(() => {
    if (!selectedInstrument) return;
    const spotIndexKey = getSpotIndexKey(selectedInstrument);
    // Seed from cached data immediately
    const cached = wsManager.get(spotIndexKey);
    if (cached && cached.ltp > 0) setSpotLTP(cached.ltp);
    // Subscribe for live updates
    return wsManager.subscribe(spotIndexKey, (d) => {
      if (d.ltp > 0) setSpotLTP(d.ltp);
    });
  }, [selectedInstrument]);

  // OPTIMIZED: Create reverse lookup map from strike to instrument keys (only rebuild when instrumentMap changes)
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

  // Merge WebSocket ticks into option chain rows via wsManager wildcard subscription.
  // Only this component re-renders (not the whole app) and only when a watched key fires.
  useEffect(() => {
    if (strikeToKeysMap.size === 0) return;

    // Build set of all keys this chain cares about for fast membership test
    const watchedKeys = new Set<string>();
    strikeToKeysMap.forEach(({ callKey, putKey }) => {
      if (callKey) watchedKeys.add(callKey);
      if (putKey) watchedKeys.add(putKey);
    });

    // Debounce: collect all ticks that arrive within 50ms and apply in one setState
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const dirty = new Set<string>(); // keys that received a tick since last flush

    const flush = () => {
      debounceTimer = null;
      const changed = new Set(dirty);
      dirty.clear();

      setData((currentData) => {
        let hasChanges = false;
        const updatedData = currentData.map((row) => {
          const keys = strikeToKeysMap.get(row.strike);
          if (!keys) return row;

          // Only process this row if one of its keys got a tick
          const callDirty = keys.callKey && changed.has(keys.callKey);
          const putDirty = keys.putKey && changed.has(keys.putKey);
          if (!callDirty && !putDirty) return row;

          let rowChanged = false;
          const updatedRow = { ...row };

          if (callDirty) {
            const callData = wsManager.get(keys.callKey);
            if (callData && (updatedRow.call_ltp !== callData.ltp || updatedRow.call_oi !== callData.oi)) {
              rowChanged = true;
              updatedRow.call_ltp = callData.ltp;
              updatedRow.call_delta = callData.delta;
              updatedRow.call_gamma = callData.gamma;
              updatedRow.call_theta = callData.theta;
              updatedRow.call_vega = callData.vega;
              updatedRow.call_iv = callData.iv;
              updatedRow.call_oi = callData.oi;
              updatedRow.call_volume = callData.vtt ? parseInt(callData.vtt, 10) : updatedRow.call_volume;
            }
          }

          if (putDirty) {
            const putData = wsManager.get(keys.putKey);
            if (putData && (updatedRow.put_ltp !== putData.ltp || updatedRow.put_oi !== putData.oi)) {
              rowChanged = true;
              updatedRow.put_ltp = putData.ltp;
              updatedRow.put_delta = putData.delta;
              updatedRow.put_gamma = putData.gamma;
              updatedRow.put_theta = putData.theta;
              updatedRow.put_vega = putData.vega;
              updatedRow.put_iv = putData.iv;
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

    // Seed from current snapshot on mount / instrument change
    flush();

    return () => {
      unsub();
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strikeToKeysMap]);

  // OPTIMIZED: Merge Web Worker exposure calculations with option chain data (only update changed rows)
  useEffect(() => {
    if (exposureData.size === 0 || data.length === 0) {
      return;
    }

    setData((currentData) => {
      let hasChanges = false;

      const updatedData = currentData.map((row) => {
        const exposure = exposureData.get(row.strike);
        if (exposure) {
          // Check if values actually changed before creating new object
          if (
            row.call_delta_oi !== exposure.call_delta_oi ||
            row.put_delta_oi !== exposure.put_delta_oi ||
            row.call_gamma_exposure !== exposure.call_gamma_exposure ||
            row.put_gamma_exposure !== exposure.put_gamma_exposure
          ) {
            hasChanges = true;
            return {
              ...row,
              call_delta_oi: exposure.call_delta_oi,
              put_delta_oi: exposure.put_delta_oi,
              call_gamma_exposure: exposure.call_gamma_exposure,
              put_gamma_exposure: exposure.put_gamma_exposure,
            };
          }
        }
        return row;
      });

      // Only trigger re-render if something actually changed
      return hasChanges ? updatedData : currentData;
    });
  }, [exposureData, data.length]);

  // Auto-scroll to ATM strike ONLY when data first loads (not on every change)
  const hasScrolledToATM = useRef<boolean>(false);

  useEffect(() => {
    if (data.length === 0 || atmStrike === 0 || !gridRef.current) {
      return;
    }

    // Only auto-scroll once when data first loads
    if (!hasScrolledToATM.current) {
      const atmRowIndex = data.findIndex(row => row.strike === atmStrike);

      if (atmRowIndex !== -1) {
        isAutoScrolling.current = true;
        setTimeout(() => {
          if (gridRef.current?.scrollTo) {
            gridRef.current.scrollTo(0, atmRowIndex, 'vertical', 0, 0, { vAlign: 'center' });
            hasScrolledToATM.current = true;
            isAutoScrolling.current = false;
          }
        }, 100);
      }
    }
  }, [data.length, atmStrike]);

  // Fetch Upstox access token from config API
  const fetchUpstoxToken = async () => {
    try {
      const response = await fetch('http://localhost:8080/api/config');
      const result = await response.json();

      if (result.success && result.data && result.data.upstox_token) {
        setUpstoxToken(result.data.upstox_token);
      }
    } catch (error) {
      // Error fetching Upstox token
    }
  };

  // Fetch instrument keys for a specific expiry from config API
  const fetchInstrumentKeysForExpiry = async (expiry: string) => {
    try {
      // Create cache key that includes both instrument and expiry to avoid conflicts
      const cacheKey = `${selectedInstrument}|${expiry}`;

      // Check if we already have cached keys for this instrument+expiry combination
      const cachedKeys = getInstrumentKeysForExpiry(cacheKey);
      if (cachedKeys && cachedKeys.length > 0) {
        setInstrumentKeys(cachedKeys);
        return cachedKeys;
      }

      // Fetch from API - include instrument_key to filter to selected instrument only
      const response = await fetch(`http://localhost:8080/api/config?instrument_key=${encodeURIComponent(selectedInstrument)}&expiry=${expiry}`);
      const result = await response.json();

      if (result.success && result.data && result.data.instrument_keys) {
        const keys = result.data.instrument_keys;

        // Cache the keys in Zustand store with instrument+expiry combination
        setInstrumentKeysForExpiry(cacheKey, keys);
        setInstrumentKeys(keys);

        return keys;
      } else {
        return [];
      }
    } catch (error) {
      return [];
    }
  };

  // Fetch instruments configurations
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

          console.log('Auto-selected instrument:', firstInstrument.instrument_key);
          console.log('Available expiries:', firstInstrument.expiry_dates);
        } else {
          console.error('No instruments configured in .env file');
        }
      } else {
        console.error('Failed to load instrument configurations');
      }
    } catch (err) {
      console.error('Error fetching instruments:', err);
    }
  };

  // Fetch and combine data from multiple APIs
  const fetchOptionChainData = async (expiry: string) => {
    try {
      // Extract the underlying name from the selected instrument for filtering
      const targetUnderlying = extractUnderlyingName(selectedInstrument);

      // Single aggregated fetch: [0]=ltp, [1]=prices, [2]=oi, [3]=greeks, [4]=exposure, [5]=gamma, [6]=instruments
      const spreadResponse = await fetch(`http://localhost:8080/api/spread-data?expiry=${encodeURIComponent(expiry)}&underlying=${encodeURIComponent(targetUnderlying)}&gamma_mode=1point`);
      const spreadResult = await spreadResponse.json();

      if (!spreadResult.success || !Array.isArray(spreadResult.data) || spreadResult.data.length < 7) {
        return;
      }

      // Extract from positional array
      const ltpData = { success: true, data: spreadResult.data[0] };
      const pricesData = { success: true, data: spreadResult.data[1] };
      const oiData = { success: true, data: spreadResult.data[2] };
      const greeksData = { success: true, data: spreadResult.data[3] };
      const exposureData = { success: true, data: spreadResult.data[4] };
      const gammaExpData = { success: true, data: spreadResult.data[5] };
      const instrumentsData = { success: true, data: spreadResult.data[6] };

      // Build LTP map: id -> ltp
      const ltpMap = new Map<number, number>();
      ltpData.data.forEach((row: any[]) => {
        const [id, ltp] = row;
        ltpMap.set(id, ltp || 0);
      });

      // Build Close price map: id -> close
      const closeMap = new Map<number, number>();
      pricesData.data.prices.forEach((row: any[]) => {
        const [id, close] = row;
        closeMap.set(id, close || 0);
      });

      // Build Greeks map: id -> {delta, gamma, theta, vega, iv}
      const greeksMap = new Map<number, { delta: number; gamma: number; theta: number; vega: number; iv: number }>();
      greeksData.data.forEach((row: any[]) => {
        const [id, delta, gamma, theta, vega, iv] = row;
        greeksMap.set(id, { delta, gamma, theta, vega, iv });
      });

      // Build Exposure map: strike -> {call_delta_oi, put_delta_oi}
      const exposureMap = new Map<number, { call_delta_oi: number; put_delta_oi: number }>();
      if (exposureData.data.exposure_data) {
        exposureData.data.exposure_data.forEach((strikeData: any) => {
          exposureMap.set(strikeData.strike_price, {
            call_delta_oi: strikeData.call_delta_oi || 0,
            put_delta_oi: strikeData.put_delta_oi || 0
          });
        });
      }

      // Build Gamma Exposure map: strike -> {call_gamma_exp, put_gamma_exp}
      const gammaExpMap = new Map<number, { call_gamma_exp: number; put_gamma_exp: number }>();
      if (gammaExpData.data.gamma_exposure_data) {
        gammaExpData.data.gamma_exposure_data.forEach((strikeData: any) => {
          gammaExpMap.set(strikeData.strike_price, {
            call_gamma_exp: strikeData.call_gamma_exp || 0,
            put_gamma_exp: strikeData.put_gamma_exp || 0
          });
        });
      }

      // Build instrument map: strike+optionType -> id
      const instrumentMap = new Map<string, number>();
      const allInstruments: any[] = [];

      // Flatten instruments from all underlyings
      if (instrumentsData.data.instruments_by_underlying) {
        // Only get instruments for the selected underlying (using targetUnderlying from top of function)
        const underlyingInstruments = instrumentsData.data.instruments_by_underlying[targetUnderlying];
        if (underlyingInstruments && Array.isArray(underlyingInstruments)) {
          allInstruments.push(...underlyingInstruments);
        }
      }

      // Filter by selected expiry and build maps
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

      // Build the option chain rows from OI data
      const strikeMap = new Map<number, OptionChainRow>();

      if (oiData.data.oi_data) {
        oiData.data.oi_data.forEach((strikeData: any) => {
          const strike = strikeData.strike_price;

          // Get IDs for call and put at this strike
          const callId = instrumentMap.get(`${strike}_CE`);
          const putId = instrumentMap.get(`${strike}_PE`);

          // Get LTP and Close prices for call
          const callLtp = callId ? (ltpMap.get(callId) || 0) : 0;
          const callClose = callId ? (closeMap.get(callId) || 0) : 0;
          const callGreeks = callId ? greeksMap.get(callId) : undefined;

          // Get LTP and Close prices for put
          const putLtp = putId ? (ltpMap.get(putId) || 0) : 0;
          const putClose = putId ? (closeMap.get(putId) || 0) : 0;
          const putGreeks = putId ? greeksMap.get(putId) : undefined;

          // Get exposure data for this strike
          const exposureInfo = exposureMap.get(strike);
          const gammaExpInfo = gammaExpMap.get(strike);

          strikeMap.set(strike, {
            strike,
            call_ltp: callLtp,
            call_close: callClose,
            call_delta: callGreeks?.delta || 0,
            call_gamma: callGreeks?.gamma || 0,
            call_theta: callGreeks?.theta || 0,
            call_vega: callGreeks?.vega || 0,
            call_iv: callGreeks?.iv || 0,
            call_oi: strikeData.call_oi, // Keep as full value
            call_oi_chg: strikeData.call_oi_chg,
            call_volume: strikeData.call_volume,
            put_ltp: putLtp,
            put_close: putClose,
            put_delta: putGreeks?.delta || 0,
            put_gamma: putGreeks?.gamma || 0,
            put_theta: putGreeks?.theta || 0,
            put_vega: putGreeks?.vega || 0,
            put_iv: putGreeks?.iv || 0,
            put_oi: strikeData.put_oi,
            put_oi_chg: strikeData.put_oi_chg,
            put_volume: strikeData.put_volume,
            // Advanced columns
            call_delta_oi: exposureInfo?.call_delta_oi || 0,
            put_delta_oi: exposureInfo?.put_delta_oi || 0,
            call_gamma_exposure: gammaExpInfo?.call_gamma_exp || 0,
            put_gamma_exposure: gammaExpInfo?.put_gamma_exp || 0,
          });
        });
      }

      // Convert map to sorted array
      const sortedData = Array.from(strikeMap.values()).sort((a, b) => a.strike - b.strike);
      setData(sortedData);

    } catch (error) {
      // Error fetching option chain data
    }
  };

  // Calculate max values for columns with bars
  const columnMaxValues = useCallback(() => {
    if (data.length === 0) return {};

    const maxValues: { [key: string]: number } = {};

    const columnsWithBars = [
      'call_oi', 'call_oi_chg',
      'put_oi', 'put_oi_chg',
      'call_volume', 'put_volume',
      'call_delta_oi', 'put_delta_oi',
      'call_gamma_exposure', 'put_gamma_exposure'
    ];

    columnsWithBars.forEach(columnId => {
      let maxAbs = 0;
      data.forEach(row => {
        const value = Math.abs(row[columnId as keyof OptionChainRow] as number);
        if (value > maxAbs) maxAbs = value;
      });
      maxValues[columnId] = maxAbs;
    });

    return maxValues;
  }, [data]);

  // Calculate top 5 strikes by OI, Volume, Delta OI, and Gamma Exposure with rankings (separate for Call and Put)
  const topStrikesRanks = useMemo(() => {
    if (data.length === 0) return new Map<number, {
      callOiRank?: number;
      putOiRank?: number;
      callVolumeRank?: number;
      putVolumeRank?: number;
      callDeltaOiRank?: number;
      putDeltaOiRank?: number;
      callGammaExpRank?: number;
      putGammaExpRank?: number;
    }>();

    const ranks = new Map<number, {
      callOiRank?: number;
      putOiRank?: number;
      callVolumeRank?: number;
      putVolumeRank?: number;
      callDeltaOiRank?: number;
      putDeltaOiRank?: number;
      callGammaExpRank?: number;
      putGammaExpRank?: number;
    }>();

    // Top 5 by Call OI
    const topByCallOI = [...data]
      .sort((a, b) => b.call_oi - a.call_oi)
      .slice(0, 5);

    topByCallOI.forEach((row, index) => {
      ranks.set(row.strike, { callOiRank: index + 1 });
    });

    // Top 5 by Put OI
    const topByPutOI = [...data]
      .sort((a, b) => b.put_oi - a.put_oi)
      .slice(0, 5);

    topByPutOI.forEach((row, index) => {
      const existing = ranks.get(row.strike);
      if (existing) {
        existing.putOiRank = index + 1;
      } else {
        ranks.set(row.strike, { putOiRank: index + 1 });
      }
    });

    // Top 5 by Call Volume
    const topByCallVolume = [...data]
      .sort((a, b) => b.call_volume - a.call_volume)
      .slice(0, 5);

    topByCallVolume.forEach((row, index) => {
      const existing = ranks.get(row.strike);
      if (existing) {
        existing.callVolumeRank = index + 1;
      } else {
        ranks.set(row.strike, { callVolumeRank: index + 1 });
      }
    });

    // Top 5 by Put Volume
    const topByPutVolume = [...data]
      .sort((a, b) => b.put_volume - a.put_volume)
      .slice(0, 5);

    topByPutVolume.forEach((row, index) => {
      const existing = ranks.get(row.strike);
      if (existing) {
        existing.putVolumeRank = index + 1;
      } else {
        ranks.set(row.strike, { putVolumeRank: index + 1 });
      }
    });

    // Top 5 by Call Delta OI (highest values)
    const topByCallDeltaOI = [...data]
      .sort((a, b) => b.call_delta_oi - a.call_delta_oi)
      .slice(0, 5);

    topByCallDeltaOI.forEach((row, index) => {
      const existing = ranks.get(row.strike);
      if (existing) {
        existing.callDeltaOiRank = index + 1;
      } else {
        ranks.set(row.strike, { callDeltaOiRank: index + 1 });
      }
    });

    // Top 5 by Put Delta OI (most negative values - highest negative first)
    const topByPutDeltaOI = [...data]
      .sort((a, b) => a.put_delta_oi - b.put_delta_oi) // Ascending sort to get most negative first
      .slice(0, 5);

    topByPutDeltaOI.forEach((row, index) => {
      const existing = ranks.get(row.strike);
      if (existing) {
        existing.putDeltaOiRank = index + 1;
      } else {
        ranks.set(row.strike, { putDeltaOiRank: index + 1 });
      }
    });

    // Top 5 by Call Gamma Exposure (highest values)
    const topByCallGammaExp = [...data]
      .sort((a, b) => b.call_gamma_exposure - a.call_gamma_exposure)
      .slice(0, 5);

    topByCallGammaExp.forEach((row, index) => {
      const existing = ranks.get(row.strike);
      if (existing) {
        existing.callGammaExpRank = index + 1;
      } else {
        ranks.set(row.strike, { callGammaExpRank: index + 1 });
      }
    });

    // Top 5 by Put Gamma Exposure (most negative values - lowest first)
    const topByPutGammaExp = [...data]
      .sort((a, b) => a.put_gamma_exposure - b.put_gamma_exposure) // Ascending sort to get most negative first
      .slice(0, 5);

    topByPutGammaExp.forEach((row, index) => {
      const existing = ranks.get(row.strike);
      if (existing) {
        existing.putGammaExpRank = index + 1;
      } else {
        ranks.set(row.strike, { putGammaExpRank: index + 1 });
      }
    });

    return ranks;
  }, [data]);

  const columns: GridColumn[] = useMemo(() => {
    // Calculate responsive column widths based on container width
    const availableWidth = containerWidth - 20; // Account for padding and scrollbar

    // Define proportional weights for each column type
    const weights = {
      ltp: 1.5,      // LTP columns get more space
      oi: 1.2,       // OI columns
      oi_chg: 1.4,   // OI change columns need more space for percentages
      volume: 1.2,   // Volume columns
      greeks: 0.9,   // Greek columns (Delta, Gamma, Theta, Vega)
      iv: 0.8,       // IV column
      strike: 1.2,   // Strike column
      delta_oi: 1.3, // Delta OI columns (advanced)
      gamma_exp: 1.3 // Gamma Exposure columns (advanced)
    };

    // Total weight units - replace Greek columns with advanced columns if showAdvanced is true
    let totalWeight =
      weights.ltp * 2 +        // call_ltp, put_ltp
      weights.oi * 2 +         // call_oi, put_oi
      weights.oi_chg * 2 +     // call_oi_chg, put_oi_chg
      weights.volume * 2 +     // call_volume, put_volume
      weights.strike;          // strike

    if (showAdvanced) {
      // In advanced mode: show only Delta OI and Gamma Exposure
      totalWeight += weights.delta_oi * 2 + weights.gamma_exp * 2;
    } else {
      // In normal mode: show all Greek columns
      totalWeight += weights.greeks * 8 + weights.iv * 2; // delta, gamma, theta, vega (x2 for calls and puts) + IV
    }

    const unitWidth = availableWidth / totalWeight;

    const cols: GridColumn[] = [
      // CALL side columns (right to left order)
      { title: 'Volume', id: 'call_volume', width: Math.floor(unitWidth * weights.volume), group: 'CALL' },
    ];

    // Add Greek columns for Call side only if NOT in advanced mode
    if (!showAdvanced) {
      cols.push(
        { title: 'IV', id: 'call_iv', width: Math.floor(unitWidth * weights.iv), group: 'CALL' },
        { title: 'Vega', id: 'call_vega', width: Math.floor(unitWidth * weights.greeks), group: 'CALL' },
        { title: 'Gamma', id: 'call_gamma', width: Math.floor(unitWidth * weights.greeks), group: 'CALL' },
        { title: 'Theta', id: 'call_theta', width: Math.floor(unitWidth * weights.greeks), group: 'CALL' },
        { title: 'Delta', id: 'call_delta', width: Math.floor(unitWidth * weights.greeks), group: 'CALL' }
      );
    }

    // Add advanced columns for Call side if in advanced mode
    if (showAdvanced) {
      cols.push(
        { title: 'Gamma Exp', id: 'call_gamma_exposure', width: Math.floor(unitWidth * weights.gamma_exp), group: 'CALL' },
        { title: 'Delta OI', id: 'call_delta_oi', width: Math.floor(unitWidth * weights.delta_oi), group: 'CALL' }
      );
    }

    cols.push(
      { title: 'OI (chg)', id: 'call_oi_chg', width: Math.floor(unitWidth * weights.oi_chg), group: 'CALL' },
      { title: 'OI (lakhs)', id: 'call_oi', width: Math.floor(unitWidth * weights.oi), group: 'CALL' },
      { title: 'LTP', id: 'call_ltp', width: Math.floor(unitWidth * weights.ltp), group: 'CALL' },

      // STRIKE center column
      { title: 'Strike', id: 'strike', width: Math.floor(unitWidth * weights.strike) },

      // PUT side columns (left to right order)
      { title: 'LTP', id: 'put_ltp', width: Math.floor(unitWidth * weights.ltp), group: 'PUT' },
      { title: 'OI (lakhs)', id: 'put_oi', width: Math.floor(unitWidth * weights.oi), group: 'PUT' },
      { title: 'OI (chg)', id: 'put_oi_chg', width: Math.floor(unitWidth * weights.oi_chg), group: 'PUT' }
    );

    // Add advanced columns for Put side if in advanced mode
    if (showAdvanced) {
      cols.push(
        { title: 'Delta OI', id: 'put_delta_oi', width: Math.floor(unitWidth * weights.delta_oi), group: 'PUT' },
        { title: 'Gamma Exp', id: 'put_gamma_exposure', width: Math.floor(unitWidth * weights.gamma_exp), group: 'PUT' }
      );
    }

    // Add Greek columns for Put side only if NOT in advanced mode
    if (!showAdvanced) {
      cols.push(
        { title: 'Delta', id: 'put_delta', width: Math.floor(unitWidth * weights.greeks), group: 'PUT' },
        { title: 'Theta', id: 'put_theta', width: Math.floor(unitWidth * weights.greeks), group: 'PUT' },
        { title: 'Gamma', id: 'put_gamma', width: Math.floor(unitWidth * weights.greeks), group: 'PUT' },
        { title: 'Vega', id: 'put_vega', width: Math.floor(unitWidth * weights.greeks), group: 'PUT' },
        { title: 'IV', id: 'put_iv', width: Math.floor(unitWidth * weights.iv), group: 'PUT' }
      );
    }

    cols.push(
      { title: 'Volume', id: 'put_volume', width: Math.floor(unitWidth * weights.volume), group: 'PUT' }
    );

    return cols;
  }, [containerWidth, showAdvanced]);

  // Draw custom cell with bars
  const drawCell = useCallback((args: any) => {
    const { ctx, theme, rect, col, row, cell } = args;

    const rowData = data[row];
    if (!rowData) return false;

    const column = columns[col];
    if (!column) return false;

    const columnId = column.id as string;

    // Check if this row is the ATM strike
    const isATMRow = atmStrike > 0 && rowData.strike === atmStrike;

    // Columns that should have bars
    const columnsWithBars = [
      'call_oi', 'call_oi_chg',
      'put_oi', 'put_oi_chg',
      'call_volume', 'put_volume',
      'call_delta_oi', 'put_delta_oi',
      'call_gamma_exposure', 'put_gamma_exposure'
    ];
    const shouldShowBar = columnsWithBars.includes(columnId);

    const value = rowData[columnId as keyof OptionChainRow] as number;

    if (value === undefined || value === null || isNaN(value)) return false;

    // Get ranking info for this strike
    const rankInfo = topStrikesRanks.get(rowData.strike);

    // Determine if this strike is ITM/favorable
    const isCallColumn = columnId.startsWith('call_');
    const isPutColumn = columnId.startsWith('put_');
    const isBelowATM = atmStrike > 0 && rowData.strike < atmStrike;
    const isAboveATM = atmStrike > 0 && rowData.strike > atmStrike;

    // Fill cell background
    if (isATMRow) {
      // ATM row: yellow highlight
      ctx.fillStyle = atmRowBg;
    } else if (hoveredRow === row) {
      // Hovered row: blue highlight
      ctx.fillStyle = hoverRowBg;
    } else if (columnId === 'strike') {
      // Strike column: transparent mild blue background
      ctx.fillStyle = strikeBg;
    } else if (isCallColumn && isBelowATM) {
      // Call options below ATM: green tint (ITM/favorable)
      ctx.fillStyle = itmCallBg;
    } else if (isPutColumn && isAboveATM) {
      // Put options above ATM: red tint (ITM/favorable)
      ctx.fillStyle = itmPutBg;
    } else {
      ctx.fillStyle = theme.bgCell;
    }
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);

    // Draw yellow border for ATM row
    if (isATMRow) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.6)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(rect.x, rect.y);
      ctx.lineTo(rect.x + rect.width, rect.y);
      ctx.moveTo(rect.x, rect.y + rect.height);
      ctx.lineTo(rect.x + rect.width, rect.y + rect.height);
      ctx.stroke();
    }

    // Draw subtle border for hovered row
    if (hoveredRow === row) {
      ctx.strokeStyle = 'rgba(59, 130, 246, 0.3)';
      ctx.lineWidth = 1;
      ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
    }

    // Draw bar if this column should have one
    if (shouldShowBar) {
      const maxValues = columnMaxValues();
      const maxValue = maxValues[columnId] || 1;
      const percentage = Math.abs(value) / maxValue;

      const barHeight = rect.height;
      const barWidth = rect.width * percentage;
      const padding = 4;

      // Different colors for different column types
      if (columnId.includes('volume')) {
        // Yellow/orange for volume
        ctx.fillStyle = 'rgba(251, 191, 36, 0.2)';
      } else if (columnId.includes('delta_oi')) {
        // Purple for Delta OI
        ctx.fillStyle = 'rgba(168, 85, 247, 0.2)';
      } else if (columnId.includes('gamma_exposure')) {
        // Blue for Gamma Exposure
        ctx.fillStyle = 'rgba(59, 130, 246, 0.2)';
      } else {
        // Green/red for OI
        ctx.fillStyle = value >= 0
          ? 'rgba(16, 185, 129, 0.15)'  // Green for positive
          : 'rgba(239, 68, 68, 0.15)';   // Red for negative
      }

      if (value >= 0 || columnId.includes('volume')) {
        // Positive or volume: bar from left to right
        ctx.fillRect(rect.x + padding, rect.y, barWidth - padding, barHeight);
      } else {
        // Negative: bar from right to left
        ctx.fillRect(rect.x + rect.width - barWidth, rect.y, barWidth - padding, barHeight);
      }
    }

    // Draw text on top of the bar
    const displayData = cell.displayData;

    // Set text color based on column
    if (columnId === 'strike' && isATMRow) {
      // ATM strike in yellow and bold
      ctx.fillStyle = '#fbbf24';
      ctx.font = 'bold 13px sans-serif';
    } else if (columnId === 'call_oi_chg' || columnId === 'put_oi_chg') {
      ctx.fillStyle = value > 0 ? '#22c55e' : value < 0 ? '#ef4444' : defaultTextForDraw;
      ctx.font = '13px sans-serif';
    } else if (columnId === 'call_ltp' || columnId === 'put_ltp') {
      // Calculate change percentage for LTP columns
      const closeKey = columnId.replace('ltp', 'close') as keyof OptionChainRow;
      const closePrice = rowData[closeKey] as number;
      const changePercent = closePrice !== 0 ? ((value - closePrice) / closePrice) * 100 : 0;
      ctx.fillStyle = changePercent > 0 ? '#00d084' : changePercent < 0 ? '#ff4757' : defaultTextForDraw;
      ctx.font = '13px sans-serif';
    } else {
      ctx.fillStyle = theme.textDark;
      ctx.font = '13px sans-serif';
    }

    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const textX = rect.x + rect.width - 8;
    const textY = rect.y + rect.height / 2;
    ctx.fillText(displayData, textX, textY);

    // Draw ranking label for top strikes on OI and Volume cells
    if (rankInfo) {
      let label = '';

      // Check if this is a Call OI column and has Call OI rank
      if (rankInfo.callOiRank && (columnId === 'call_oi' || columnId === 'call_oi_chg')) {
        label = `OI${rankInfo.callOiRank}`;
      }
      // Check if this is a Put OI column and has Put OI rank
      else if (rankInfo.putOiRank && (columnId === 'put_oi' || columnId === 'put_oi_chg')) {
        label = `OI${rankInfo.putOiRank}`;
      }
      // Check if this is a Call Volume column and has Call Volume rank
      else if (rankInfo.callVolumeRank && columnId === 'call_volume') {
        label = `V${rankInfo.callVolumeRank}`;
      }
      // Check if this is a Put Volume column and has Put Volume rank
      else if (rankInfo.putVolumeRank && columnId === 'put_volume') {
        label = `V${rankInfo.putVolumeRank}`;
      }
      // Check if this is a Call Delta OI column and has Call Delta OI rank
      else if (rankInfo.callDeltaOiRank && columnId === 'call_delta_oi') {
        label = `D${rankInfo.callDeltaOiRank}`;
      }
      // Check if this is a Put Delta OI column and has Put Delta OI rank
      else if (rankInfo.putDeltaOiRank && columnId === 'put_delta_oi') {
        label = `D${rankInfo.putDeltaOiRank}`;
      }
      // Check if this is a Call Gamma Exposure column and has Call Gamma Exposure rank
      else if (rankInfo.callGammaExpRank && columnId === 'call_gamma_exposure') {
        label = `G${rankInfo.callGammaExpRank}`;
      }
      // Check if this is a Put Gamma Exposure column and has Put Gamma Exposure rank
      else if (rankInfo.putGammaExpRank && columnId === 'put_gamma_exposure') {
        label = `G${rankInfo.putGammaExpRank}`;
      }

      // Draw the label if we have one
      if (label) {
        // Draw semi-transparent yellow box background
        ctx.fillStyle = 'rgba(251, 191, 36, 0.3)';
        const labelWidth = 28;
        const labelHeight = 14;
        const labelX = rect.x + 4;
        const labelY = rect.y + rect.height - labelHeight - 4; // Position at bottom-left
        ctx.fillRect(labelX, labelY, labelWidth, labelHeight);

        // Draw label text
        ctx.fillStyle = '#fbbf24';
        ctx.font = 'bold 10px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, labelX + labelWidth / 2, labelY + labelHeight / 2);
      }
    }

    return true;
  }, [data, columnMaxValues, columns, topStrikesRanks, hoveredRow, atmStrike, atmRowBg, hoverRowBg, strikeBg, itmCallBg, itmPutBg, defaultTextForDraw]);

  const getCellContent = useCallback(
    ([col, row]: Item): GridCell => {
      const rowData = data[row];
      if (!rowData) {
        return { kind: GridCellKind.Text, data: '', allowOverlay: false, displayData: '' };
      }

      const columnId = columns[col].id as string;
      let value: any = rowData[columnId as keyof OptionChainRow];
      let displayValue = '';
      let themeOverride: any = undefined;

      // Format the display value based on column type
      if (columnId.includes('delta_oi')) {
        // Delta OI - format as number with commas
        displayValue = value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
      } else if (columnId.includes('gamma_exposure')) {
        // Gamma Exposure - format with commas
        displayValue = value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
      } else if (columnId.includes('ltp')) {
        // Calculate change percentage from close price
        const closeKey = columnId.replace('ltp', 'close') as keyof OptionChainRow;
        const closePrice = rowData[closeKey] as number;
        const changePercent = closePrice !== 0 ? ((value - closePrice) / closePrice) * 100 : 0;

        displayValue = `${value.toFixed(2)} (${changePercent >= 0 ? '+' : ''}${changePercent.toFixed(2)}%)`;

        // Color coding: bright green for positive, bright red for negative
        themeOverride = {
          textDark: changePercent > 0 ? '#00d084' : changePercent < 0 ? '#ff4757' : defaultTextForDraw,
        };
      } else if (columnId.includes('delta') || columnId.includes('gamma')) {
        displayValue = value.toFixed(3);
      } else if (columnId.includes('theta') || columnId.includes('vega') || columnId.includes('iv')) {
        displayValue = value.toFixed(2);
      } else if (columnId === 'call_oi_chg' || columnId === 'put_oi_chg') {
        // Calculate percentage change
        const oiKey = columnId.replace('_chg', '') as keyof OptionChainRow;
        const currentOI = rowData[oiKey] as number;
        const previousOI = currentOI - value;
        const percentage = previousOI !== 0 ? (value / previousOI) * 100 : 0;

        displayValue = `${value.toLocaleString()} (${percentage >= 0 ? '+' : ''}${percentage.toFixed(1)}%)`;

        // Color coding: green for positive, red for negative
        themeOverride = {
          textDark: value > 0 ? '#22c55e' : value < 0 ? '#ef4444' : defaultTextForDraw,
        };
      } else if (columnId.includes('volume')) {
        // Show raw volume numbers with comma formatting to see real-time updates
        displayValue = value.toLocaleString();
      } else if (columnId.includes('oi')) {
        // Format OI in Lakhs/Crores for readability
        displayValue = formatOI(value);
      } else if (columnId === 'strike') {
        displayValue = value.toString();
      }

      return {
        kind: GridCellKind.Text,
        data: displayValue,
        allowOverlay: false,
        displayData: displayValue,
        themeOverride,
      };
    },
    [data, columns, defaultTextForDraw]
  );

  // Draw custom headers with colored backgrounds for group headers
  const drawHeader = useCallback((args: any) => {
    const { ctx, theme, rect, column, isHovered } = args;

    // Check if this column belongs to a group
    const group = column.group;

    if (!group) {
      return false; // Use default rendering for columns without groups
    }

    // Draw the regular column header background
    ctx.fillStyle = isHovered ? theme.bgHeaderHovered : theme.bgHeader;
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);

    // Draw column title
    ctx.fillStyle = theme.textHeader;
    ctx.font = theme.headerFontStyle;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(column.title || '', rect.x + rect.width / 2, rect.y + rect.height / 2);

    return true;
  }, []);

  // Handler to detect manual scrolling and show/hide "Move to ATM" button
  const handleScroll = useCallback((args: any) => {
    if (isAutoScrolling.current || data.length === 0 || atmStrike === 0) {
      return;
    }

    // DataEditor's onVisibleRegionChanged provides: { x, y, width, height }
    // where y is the first visible row, height is the number of visible rows
    const firstVisibleRow = args.y || 0;
    const visibleRowCount = args.height || 20;
    const lastVisibleRow = firstVisibleRow + visibleRowCount;

    // Find the ATM row index
    const atmRowIndex = data.findIndex(row => row.strike === atmStrike);
    if (atmRowIndex === -1) return;

    // Check if ATM row is visible
    const isATMVisible = atmRowIndex >= firstVisibleRow && atmRowIndex <= lastVisibleRow;

    // Show button if ATM is not visible
    setShowMoveToATM(!isATMVisible);
  }, [data, atmStrike]);

  // Function to scroll to ATM strike
  const scrollToATM = useCallback(() => {
    if (data.length === 0 || atmStrike === 0 || !gridRef.current) {
      return;
    }

    const atmRowIndex = data.findIndex(row => row.strike === atmStrike);
    if (atmRowIndex !== -1) {
      isAutoScrolling.current = true;
      if (gridRef.current?.scrollTo) {
        gridRef.current.scrollTo(0, atmRowIndex, 'vertical', 0, 0, { vAlign: 'center' });
      }
      setTimeout(() => {
        isAutoScrolling.current = false;
        setShowMoveToATM(false);
      }, 300);
    }
  }, [data, atmStrike]);

  // Handler for cell clicks - fetch data and show chart
  const handleCellClick = useCallback(async (cell: Item) => {
    const [col, row] = cell;
    const column = columns[col];
    const rowData = data[row];

    if (!column || !rowData) return;

    const columnId = column.id as string;
    const strikePrice = rowData.strike;

    try {
      // Determine which instrument to fetch based on column
      let instrumentKey: string | null = null;
      let chartType: 'ltp' | 'oi' | 'volume' | 'straddle' = 'ltp';
      let optionType: 'CE' | 'PE' | 'both' = 'CE';

      // Map column to chart type and option type
      if (columnId.startsWith('call_ltp')) {
        chartType = 'ltp';
        optionType = 'CE';
      } else if (columnId.startsWith('put_ltp')) {
        chartType = 'ltp';
        optionType = 'PE';
      } else if (columnId === 'call_oi' || columnId === 'call_oi_chg') {
        chartType = 'oi';
        optionType = 'CE';
      } else if (columnId === 'put_oi' || columnId === 'put_oi_chg') {
        chartType = 'oi';
        optionType = 'PE';
      } else if (columnId === 'call_volume') {
        chartType = 'volume';
        optionType = 'CE';
      } else if (columnId === 'put_volume') {
        chartType = 'volume';
        optionType = 'PE';
      } else if (columnId === 'strike') {
        chartType = 'straddle';
        optionType = 'both';
      } else {
        // Not a clickable column
        return;
      }

      // Get instrument keys from cached map (instant lookup!)
      const cachedKeys = instrumentKeysMap.get(strikePrice);
      if (!cachedKeys) {
        return;
      }

      const callInstrumentKey = cachedKeys.callKey;
      const putInstrumentKey = cachedKeys.putKey;

      if (optionType === 'both' && (!callInstrumentKey || !putInstrumentKey)) {
        return;
      }

      if (optionType !== 'both' && !callInstrumentKey && !putInstrumentKey) {
        return;
      }

      // Fetch historical data based on chart type
      if (chartType === 'straddle') {
        // Fetch both call and put data
        const [callResponse, putResponse] = await Promise.all([
          fetch(`http://localhost:8080/api/historical-data?instrument_key=${encodeURIComponent(callInstrumentKey!)}&interval=1`),
          fetch(`http://localhost:8080/api/historical-data?instrument_key=${encodeURIComponent(putInstrumentKey!)}&interval=1`)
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

          chartRef.current?.updateData(callLineData, putLineData, strikePrice, selectedExpiry, straddleInput);
          chartRef.current?.show();
        }
      } else {
        // Fetch single option data
        instrumentKey = optionType === 'CE' ? callInstrumentKey : putInstrumentKey;
        if (!instrumentKey) {
          return;
        }

        const response = await fetch(`http://localhost:8080/api/historical-data?instrument_key=${encodeURIComponent(instrumentKey)}&interval=1`);
        const result = await response.json();

        if (result.success && result.data && Array.isArray(result.data)) {
          let lineData: any[];

          if (chartType === 'ltp') {
            // Use close price (index 4)
            lineData = result.data
              .map((item: any) => ({
                time: new Date(item[0]).getTime() / 1000 as any,
                value: item[4], // close price
              }))
              .sort((a: any, b: any) => a.time - b.time);
          } else if (chartType === 'oi') {
            // Use OI (index 6)
            lineData = result.data
              .map((item: any) => ({
                time: new Date(item[0]).getTime() / 1000 as any,
                value: item[6], // OI
              }))
              .sort((a: any, b: any) => a.time - b.time);
          } else if (chartType === 'volume') {
            // Use volume (index 5)
            lineData = result.data
              .map((item: any) => ({
                time: new Date(item[0]).getTime() / 1000 as any,
                value: item[5], // volume
              }))
              .sort((a: any, b: any) => a.time - b.time);
          } else {
            return;
          }

          // For single series, pass the data in the correct parameter based on type
          if (optionType === 'CE') {
            chartRef.current?.updateData(lineData, [], strikePrice, selectedExpiry, []);
          } else {
            chartRef.current?.updateData([], lineData, strikePrice, selectedExpiry, []);
          }
          chartRef.current?.show();
        }
      }
    } catch (error) {
      // Failed to fetch chart data
    }
  }, [columns, data, selectedExpiry, instrumentKeysMap]);

  // Prepare data for TopContractsTable
  const callContractsData = useMemo(() => {
    return data.map(row => ({
      strike: row.strike,
      ltp: row.call_ltp,
      oi: row.call_oi,
      oi_chg: row.call_oi_chg,
      delta_oi: row.call_delta_oi,
      gamma_exposure: row.call_gamma_exposure,
      iv: row.call_iv,
      volume: row.call_volume,
    }));
  }, [data]);

  const putContractsData = useMemo(() => {
    return data.map(row => ({
      strike: row.strike,
      ltp: row.put_ltp,
      oi: row.put_oi,
      oi_chg: row.put_oi_chg,
      delta_oi: row.put_delta_oi,
      gamma_exposure: row.put_gamma_exposure,
      iv: row.put_iv,
      volume: row.put_volume,
    }));
  }, [data]);

  return (
    <div style={{
      padding: '0',
      height: 'calc(100vh - 80px)',
      marginTop: '80px',
      background: bgColor,
      display: 'flex',
      flexDirection: 'column',
      gap: '0',
      overflow: 'hidden'
    }}>
      <OptionChainHeader
        instruments={instruments}
        selectedInstrument={selectedInstrument}
        onInstrumentChange={handleInstrumentChange}
        expiries={expiries}
        selectedExpiry={selectedExpiry}
        onExpiryChange={setSelectedExpiry}
        isWsConnected={isConnected}
        showAdvanced={showAdvanced}
        onToggleAdvanced={() => setShowAdvanced(!showAdvanced)}
        spotPrice={spotPrice}
        atmStrike={atmStrike}
        theme={theme}
      />

      {/* Top Contracts Tables - Calls and Puts side by side */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: '0',
        height: '220px',
        overflow: 'hidden'
      }}>
        <TopContractsTable
          title="Top Call Contracts"
          data={callContractsData}
          type="call"
          theme={theme}
        />
        <TopContractsTable
          title="Top Put Contracts"
          data={putContractsData}
          type="put"
          theme={theme}
        />
      </div>

      <div style={{
        flex: 1,
        background: cardBg,
        borderRadius: '0',
        border: 'none',
        overflow: 'hidden',
        minHeight: 0,
        position: 'relative'
      }}>
        <DataEditor
          ref={gridRef}
          getCellContent={getCellContent}
          columns={columns}
          rows={data.length}
          drawCell={drawCell}
          drawHeader={drawHeader}
          groupHeaderHeight={40}
          onCellClicked={(cell) => {
            handleCellClick(cell);
          }}
          onItemHovered={(args) => {
            if (args?.location?.[1] !== undefined) {
              setHoveredRow(args.location[1]);
            } else {
              setHoveredRow(null);
            }
          }}
          onVisibleRegionChanged={handleScroll}
          theme={{
            accentColor: '#0a84ff',
            accentLight: 'rgba(10, 132, 255, 0.2)',
            textDark: textColor,
            textMedium: subtleTextColor,
            textLight: theme === 'light' ? '#9ca3af' : '#6b7280',
            textBubble: textColor,
            bgIconHeader: subtleTextColor,
            fgIconHeader: textColor,
            textHeader: textColor,
            textHeaderSelected: textColor,
            textGroupHeader: textColor,
            bgCell: gridBgCell,
            bgCellMedium: gridBgCellMedium,
            bgHeader: gridBgHeader,
            bgHeaderHasFocus: gridBgHeaderHover,
            bgHeaderHovered: gridBgHeaderHover,
            borderColor: gridBorderColor,
            horizontalBorderColor: gridHorizontalBorder,
          }}
          smoothScrollX={true}
          smoothScrollY={true}
          rowMarkers="none"
        />

        {/* Move to ATM button - appears when scrolling away from ATM */}
        {showMoveToATM && (
          <button
            onClick={scrollToATM}
            style={{
              position: 'absolute',
              bottom: '20px',
              right: '20px',
              padding: '0.6rem 1rem',
              background: 'rgba(251, 191, 36, 0.9)',
              border: '1px solid rgba(251, 191, 36, 1)',
              borderRadius: '6px',
              color: '#000000',
              fontSize: '13px',
              fontWeight: '600',
              cursor: 'pointer',
              boxShadow: '0 4px 12px rgba(251, 191, 36, 0.3)',
              transition: 'all 0.2s',
              zIndex: 1000,
              display: 'flex',
              alignItems: 'center',
              gap: '0.4rem'
            }}
            onMouseEnter={(e) => {
              e.currentTarget.style.background = 'rgba(251, 191, 36, 1)';
              e.currentTarget.style.transform = 'translateY(-2px)';
              e.currentTarget.style.boxShadow = '0 6px 16px rgba(251, 191, 36, 0.4)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = 'rgba(251, 191, 36, 0.9)';
              e.currentTarget.style.transform = 'translateY(0)';
              e.currentTarget.style.boxShadow = '0 4px 12px rgba(251, 191, 36, 0.3)';
            }}
          >
            <span style={{ fontSize: '16px' }}>🎯</span>
            Move to ATM ({atmStrike})
          </button>
        )}
      </div>

      {/* Chart Modal - Renders via Portal when visible */}
      <ChartModal ref={chartRef} onClose={() => chartRef.current?.hide()} />
    </div>
  );
}
