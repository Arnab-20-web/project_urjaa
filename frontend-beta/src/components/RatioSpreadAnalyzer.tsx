import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import DataEditor, { GridCellKind, GridColumn, Item } from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { useMarketDataStore } from '../stores/useMarketDataStore';
import { useOptionChainWebSocket } from '../hooks/useOptionChainWebSocket';
import MTMAnalyzer, { Position as MTMPosition, INITIAL_STRATEGY_COUNT } from './MTMAnalyzer';
import MTMChart from './MTMChart';
import { Panel, Group, Separator } from 'react-resizable-panels';
import { BasketOrderPanel, ExecuteDestinationModal, useBasketOrder } from './BasketOrder';
import type { ViewType } from '../App';

// Helper function to get spot index key based on instrument
const getSpotIndexKey = (instrumentKey: string): string => {
  return instrumentKey;
};

// Helper function to get lot size based on instrument key or display name
const getLotSize = (instrumentKey: string): number => {
  const key = instrumentKey.toUpperCase();
  if (key.includes('SENSEX')) {
    return 20;
  } else if (key.includes('BANKNIFTY') || key.includes('NIFTY BANK')) {
    return 30;
  } else if (key.includes('FINNIFTY') || key.includes('NIFTY FIN')) {
    return 40;
  } else if (key.includes('MIDCPNIFTY') || key.includes('NIFTY MID')) {
    return 75;
  } else if (key.includes('NIFTY')) {
    return 65;
  }
  return 50;
};

// Get lot size by display name (more reliable for option contract keys)
const getLotSizeByName = (instrumentName: string): number => {
  const name = instrumentName.toUpperCase();
  if (name === 'SENSEX') return 20;
  if (name === 'BANKNIFTY') return 30;
  if (name === 'FINNIFTY') return 40;
  if (name === 'MIDCPNIFTY') return 75;
  if (name === 'NIFTY') return 65;
  return getLotSize(instrumentName);
};

// Helper function to get display name from instrument key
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

// Helper function to get strike interval based on instrument
const getStrikeInterval = (instrumentKey: string): number => {
  if (instrumentKey.includes('SENSEX')) {
    return 100;
  } else if (instrumentKey.includes('Nifty Bank') || instrumentKey.includes('BANKNIFTY')) {
    return 100;
  } else if (instrumentKey.includes('FINNIFTY') || instrumentKey.includes('NIFTY FIN SERVICE')) {
    return 50;
  } else if (instrumentKey.includes('MIDCPNIFTY') || instrumentKey.includes('NIFTY MID SELECT')) {
    return 25;
  } else if (instrumentKey.includes('Nifty 50') || instrumentKey.includes('NIFTY')) {
    return 50;
  }
  return 50;
};

// Calculate ATM strike price based on spot LTP with dynamic interval
const calculateATMStrike = (spotPrice: number, interval: number): number => {
  if (spotPrice <= 0 || interval <= 0) return 0;

  const remainder = spotPrice % interval;
  const adjustedStrike = spotPrice - remainder;

  if (remainder > interval / 2) {
    return adjustedStrike + interval;
  }
  return adjustedStrike;
};

interface StrikePriceData {
  strike_price: number;
  [key: string]: number; // Dynamic properties for different expiries
}

interface RatioSpreadAnalyzerProps {
  theme?: 'light' | 'dark';
  onNavigate?: (view: ViewType) => void;
}

interface InstrumentConfig {
  instrument_key: string;
  expiry_dates: string[];
}

interface SelectedInstrumentConfig {
  instrumentKey: string;
  expiries: string[];
}

const SESSION_TOKEN_KEY = 'optionlogy_upstox_token';
const RATIO_SPREAD_CFG_KEY = 'optionlogy_ratio_spread_cfg';

export default function RatioSpreadAnalyzer({ theme = 'dark', onNavigate }: RatioSpreadAnalyzerProps = {}) {
  // Theme colors
  const bgColor = theme === 'light' ? '#f8f9fa' : '#0a0a0a';
  const cardBg = theme === 'light' ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.03)';
  const cardBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)';
  const textColor = theme === 'light' ? '#000000' : '#ffffff';
  const subtleTextColor = theme === 'light' ? '#6b7280' : '#9ca3af';
  const inputBg = theme === 'light' ? '#ffffff' : '#1a1a1a';
  const inputBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.1)';

  const [data, setData] = useState<StrikePriceData[]>([]);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);

  // Token modal state
  const [showTokenModal, setShowTokenModal] = useState(false);
  const [tokenInput, setTokenInput] = useState('');

  // Refs for DataEditor grids
  const gridRef1 = useRef<any>(null);
  const gridRef2 = useRef<any>(null);

  // Track if user has manually scrolled away from ATM
  const hasManuallyScrolled1 = useRef(false);
  const hasManuallyScrolled2 = useRef(false);
  const isAutoScrolling1 = useRef(false);
  const isAutoScrolling2 = useRef(false);
  const atmRowIndex1 = useRef<number>(-1);
  const atmRowIndex2 = useRef<number>(-1);
  const [showScrollDialog1, setShowScrollDialog1] = useState(false);
  const [showScrollDialog2, setShowScrollDialog2] = useState(false);

  // Order dialog state
  const [showOrderDialog, setShowOrderDialog] = useState(false);
  const [dialogLotMultiplier, setDialogLotMultiplier] = useState<number>(1);
  const [selectedTransactionType, setSelectedTransactionType] = useState<'BUY' | 'SELL' | null>(null);
  // Historical entry override
  const [dialogHistorical, setDialogHistorical] = useState(false);
  const [dialogHistDate, setDialogHistDate] = useState('');
  const [dialogHistTime, setDialogHistTime] = useState('');
  const [dialogHistLtp, setDialogHistLtp] = useState<string>('');
  const [orderDialogData, setOrderDialogData] = useState<{
    instrument: string;
    instrumentKey: string;
    strike: number;
    optionType: string;
    expiry: string;
    ltp: number;
    columnId: string;
    instrumentIndex: number;
  } | null>(null);

  // MTM Analyzer state
  const [showMTMAnalyzer, setShowMTMAnalyzer] = useState(false);
  const [showMTMChart, setShowMTMChart] = useState(false); // Track if MTMChart should be shown
  const [mtmPositions, setMtmPositions] = useState<MTMPosition[]>([]); // active tab positions
  const [allMtmPositions, setAllMtmPositions] = useState<MTMPosition[]>([]); // all tabs, for WS subscription
  // Pending external positions for MTMAnalyzer — includes strategyIndex
  const [pendingExternal, setPendingExternal] = useState<{ positions: MTMPosition[]; strategyIndex: number } | null>(null);
  const [mtmStrategyCount, setMtmStrategyCount] = useState<number>(INITIAL_STRATEGY_COUNT);
  const [mtmStrategyName, setMtmStrategyName] = useState<string>('Strategy 1');
  const [mtmActiveStrategy, setMtmActiveStrategy] = useState<number>(0);
  const [mtmExitEvents, setMtmExitEvents] = useState<({ timestamp: number; kind: 'target' | 'sl'; slAmount?: number } | null)[]>([]);
  // Pending direct-to-MTM order waiting for strategy destination selection
  const [pendingMtmOrder, setPendingMtmOrder] = useState<{
    instrument: string;
    instrumentKey: string;
    strike: number;
    optionType: string;
    expiry: string;
    ltp: number;
    lotSize: number;
    totalQty: number;
    transactionType: 'BUY' | 'SELL';
    entryDateTime?: number;   // historical override
    histLtp?: number;         // historical LTP override
    histSpotPrice?: number;   // historical spot price at entry time
  } | null>(null);
  const [showMtmDestinationModal, setShowMtmDestinationModal] = useState(false);
  const [mtmOrderData, setMtmOrderData] = useState<{
    instrument: string;
    instrumentKey: string;
    strike: number;
    optionType: string;
    expiry: string;
    ltp: number;
    defaultLotSize?: number;
    defaultTotalQty?: number;
  } | null>(null);

  // Zustand store for market data (declared before useBasketOrder so the callback can read live LTPs)
  const {
    marketData,
    getInstrumentKeysForExpiry,
    setInstrumentKeysForExpiry,
  } = useMarketDataStore();

  // Basket order state
  const {
    basketItems,
    isExecuting: isBasketExecuting,
    showBasket,
    setShowBasket,
    showDestinationModal,
    strategyCount: _strategyCount,
    confirmExecute,
    cancelExecute,
    addToBasket,
    removeFromBasket,
    clearBasket,
    closeOrder: closeBasketOrder,
    executeAll: executeAllBasket,
  } = useBasketOrder((executedItems, strategyIndex) => {
    const now = Date.now();

    // Helper: build positions from live store data (always works, no async needed)
    const buildPositionsFromStore = () => {
      const storeData = useMarketDataStore.getState().marketData;
      return executedItems.map((item, i) => {
        const liveLTP = storeData.get(item.instrumentKey)?.ltp ?? 0;
        const entryLTP = item.price > 0 ? item.price : liveLTP;
        const spotKey = getSpotIndexKey(
          selectedInstruments.find(inst =>
            getDisplayName(inst.instrumentKey) === item.instrument
          )?.instrumentKey ?? selectedInstruments[0]?.instrumentKey ?? ''
        );
        const entrySpotPrice = spotKey ? (storeData.get(spotKey)?.ltp ?? undefined) : undefined;
        const optMd = storeData.get(item.instrumentKey);
        return {
          id: `${now}-${i}-${Math.random()}`,
          instrument: item.instrument,
          instrumentKey: item.instrumentKey,
          strike: item.strike,
          lotSize: item.lots,
          totalQty: item.lots * item.lotSize,
          expiry: item.expiry,
          optionType: item.optionType,
          transactionType: item.transactionType,
          entryLTP,
          currentLTP: entryLTP,
          pnl: 0,
          entryDateTime: now,
          entrySpotPrice,
          entryDelta: optMd?.delta || undefined,
          entryGamma: optMd?.gamma || undefined,
          entryTheta: optMd?.theta || undefined,
          entryVega: optMd?.vega || undefined,
          entryIV: optMd?.iv || undefined,
        } as MTMPosition;
      });
    };

    // Helper: fetch closest 1-min candle close price at a given timestamp
    const fetchCandleClose = async (instrumentKey: string, atMs: number): Promise<number | undefined> => {
      try {
        const url = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(instrumentKey)}&interval=I1&from=${atMs}&limit=5`;
        const res = await fetch(url);
        const data = await res.json();
        const candles: any[][] = data.data?.data?.candles || data.data?.candles || [];
        if (candles.length === 0) return undefined;
        const targetSec = Math.floor(atMs / 1000);
        let closest = candles[0];
        let minDiff = Math.abs(Math.floor(candles[0][0] / 1000) - targetSec);
        candles.forEach(c => {
          const diff = Math.abs(Math.floor(c[0] / 1000) - targetSec);
          if (diff < minDiff) { minDiff = diff; closest = c; }
        });
        return closest[4]; // close price
      } catch {
        return undefined;
      }
    };

    (async () => {
      try {
        const storeData = useMarketDataStore.getState().marketData;
        // For each item, fetch option LTP (if price=0) and spot price in parallel
        const results = await Promise.all(
          executedItems.map(async (item) => {
            // If historical overrides are already set on the item (from handleSendToBasket), use them directly
            if (item.price > 0 && item.entrySpotPrice !== undefined) {
              return { item, entryLTP: item.price, entrySpotPrice: item.entrySpotPrice, entryDateTime: item.entryDateTime };
            }

            const liveLTP = storeData.get(item.instrumentKey)?.ltp ?? 0;
            const needsLtp = item.price === 0;
            const spotKey = getSpotIndexKey(
              selectedInstruments.find(inst =>
                getDisplayName(inst.instrumentKey) === item.instrument
              )?.instrumentKey ?? selectedInstruments[0]?.instrumentKey ?? ''
            );
            // Only fetch historical candles when there is an explicit historical entryDateTime.
            // For live MARKET orders (no entryDateTime), use the live store LTP directly to
            // avoid getting the last completed 1-min candle close which is always stale.
            const isHistorical = !!item.entryDateTime;
            let entryLTP: number;
            let entrySpotPrice: number | undefined;
            if (isHistorical) {
              const atMs = item.entryDateTime!;
              const [fetchedLtp, fetchedSpot] = await Promise.all([
                needsLtp ? fetchCandleClose(item.instrumentKey, atMs) : Promise.resolve(undefined),
                (spotKey && !item.entrySpotPrice) ? fetchCandleClose(spotKey, atMs) : Promise.resolve(undefined),
              ]);
              entryLTP = item.price > 0 ? item.price : (fetchedLtp ?? liveLTP);
              entrySpotPrice = item.entrySpotPrice ?? fetchedSpot ?? (spotKey ? (storeData.get(spotKey)?.ltp ?? undefined) : undefined);
            } else {
              // Live order — use the freshest store LTP, no candle fetch
              entryLTP = item.price > 0 ? item.price : liveLTP;
              entrySpotPrice = item.entrySpotPrice ?? (spotKey ? (storeData.get(spotKey)?.ltp ?? undefined) : undefined);
            }
            return { item, entryLTP, entrySpotPrice, entryDateTime: item.entryDateTime };
          })
        );

        const newPositions: MTMPosition[] = results.map(({ item, entryLTP, entrySpotPrice, entryDateTime }, i) => {
          const storeDataNow = useMarketDataStore.getState().marketData;
          const currentLTP = storeDataNow.get(item.instrumentKey)?.ltp ?? entryLTP;
          const optMd = storeDataNow.get(item.instrumentKey);
          const qty = item.lots * item.lotSize;
          const pnl = item.transactionType === 'BUY'
            ? (currentLTP - entryLTP) * qty
            : (entryLTP - currentLTP) * qty;
          return {
            id: `${now}-${i}-${Math.random()}`,
            instrument: item.instrument,
            instrumentKey: item.instrumentKey,
            strike: item.strike,
            lotSize: item.lots,
            totalQty: qty,
            expiry: item.expiry,
            optionType: item.optionType,
            transactionType: item.transactionType,
            entryLTP,
            currentLTP,
            pnl,
            entryDateTime: entryDateTime ?? now,
            entrySpotPrice,
            entryDelta: optMd?.delta || undefined,
            entryGamma: optMd?.gamma || undefined,
            entryTheta: optMd?.theta || undefined,
            entryVega: optMd?.vega || undefined,
            entryIV: optMd?.iv || undefined,
          };
        });

        // Write to localStorage for standalone MTM page
        try {
          localStorage.setItem('mtm_pending_external_positions', JSON.stringify({
            positions: newPositions,
            strategyIndex,
            timestamp: Date.now(),
          }));
        } catch { /* ignore */ }

        if (onNavigate) {
          onNavigate('mtm');
        } else {
          setPendingExternal({ positions: newPositions, strategyIndex });
          setShowMTMAnalyzer(true);
        }
      } catch {
        // Candle fetch failed — fall back to live store data so positions always get created
        const fallbackPositions = buildPositionsFromStore();
        try {
          localStorage.setItem('mtm_pending_external_positions', JSON.stringify({
            positions: fallbackPositions,
            strategyIndex,
            timestamp: Date.now(),
          }));
        } catch { /* ignore */ }

        if (onNavigate) {
          onNavigate('mtm');
        } else {
          setPendingExternal({ positions: fallbackPositions, strategyIndex });
          setShowMTMAnalyzer(true);
        }
      }
    })();
  }, mtmStrategyCount);

  // Instrument configuration state
  const [instruments, setInstruments] = useState<InstrumentConfig[]>([]);

  // Selected instruments for ratio spread (2 instruments)
  const [selectedInstruments, setSelectedInstruments] = useState<SelectedInstrumentConfig[]>([
    { instrumentKey: '', expiries: ['', ''] }, // Instrument 1 with 2 expiries
    { instrumentKey: '', expiries: ['', ''] }  // Instrument 2 with 2 expiries
  ]);

  // Available expiries for each instrument
  const [availableExpiries, setAvailableExpiries] = useState<{ [key: string]: string[] }>({});

  // WebSocket integration state
  const [upstoxToken, setUpstoxToken] = useState<string>('');
  const [instrumentKeys, setInstrumentKeys] = useState<string[]>([]);
  const [instrumentMap, setInstrumentMap] = useState<Map<string, any>>(new Map());
  const [spotLTPs, setSpotLTPs] = useState<{ [key: string]: number }>({});

  // Store market data by instrument and expiry
  const [expiryDataMap, setExpiryDataMap] = useState<Map<string, Map<number, any>>>(new Map());

  // Calculate ATM strikes for both instruments
  const atmStrikes = useMemo(() => {
    return selectedInstruments.map(inst => {
      const spotLTP = spotLTPs[inst.instrumentKey] || 0;
      const strikeInterval = getStrikeInterval(inst.instrumentKey);
      return calculateATMStrike(spotLTP, strikeInterval);
    });
  }, [spotLTPs, selectedInstruments]);

  // Memoize instrument keys for WebSocket subscription
  const wsInstrumentKeys = useMemo(() => {
    const keysSet = new Set(instrumentKeys);

    // Add spot index keys for both selected instruments
    selectedInstruments.forEach(inst => {
      if (inst.instrumentKey) {
        const spotIndexKey = getSpotIndexKey(inst.instrumentKey);
        keysSet.add(spotIndexKey);
      }
    });

    // Add all MTM analyzer position keys across all strategy tabs
    allMtmPositions.forEach(pos => {
      if (pos.instrumentKey) keysSet.add(pos.instrumentKey);
    });

    return Array.from(keysSet);
  }, [instrumentKeys, selectedInstruments, allMtmPositions]);

  // WebSocket connection
  const { isConnected } = useOptionChainWebSocket({
    token: upstoxToken,
    instrumentKeys: wsInstrumentKeys,
    enabled: upstoxToken !== '' && wsInstrumentKeys.length > 0,
  });

  // Define grid columns dynamically based on selected instruments and expiries
  const columns: GridColumn[] = useMemo(() => {
    const dynamicColumns: GridColumn[] = [];

    const inst1 = selectedInstruments[0];
    const inst2 = selectedInstruments[1];

    // Left side: Instrument 1 Calls (reverse order like calendar spread)
    if (inst1?.expiries[1]) {
      // Expiry 2 - Call
      dynamicColumns.push({
        id: `inst1_exp2_call`,
        title: 'Call LTP',
        width: 135,
        group: inst1.expiries[1],
      });
    }
    if (inst1?.expiries[0]) {
      // Expiry 1 - Call
      dynamicColumns.push({
        id: `inst1_exp1_call`,
        title: 'Call LTP',
        width: 135,
        group: inst1.expiries[0],
      });
    }

    // Strike Price for Instrument 1
    dynamicColumns.push({
      id: 'strike_price_inst1',
      title: 'Strike',
      width: 100,
    });

    // Instrument 1 Puts (normal order)
    if (inst1?.expiries[0]) {
      // Expiry 1 - Put
      dynamicColumns.push({
        id: `inst1_exp1_put`,
        title: 'Put LTP',
        width: 135,
        group: inst1.expiries[0],
      });
    }
    if (inst1?.expiries[1]) {
      // Expiry 2 - Put
      dynamicColumns.push({
        id: `inst1_exp2_put`,
        title: 'Put LTP',
        width: 135,
        group: inst1.expiries[1],
      });
    }

    // Straddle for Instrument 1 (First Expiry)
    if (inst1?.expiries[0]) {
      dynamicColumns.push({
        id: `inst1_straddle`,
        title: 'Straddle',
        width: 120,
        group: inst1.expiries[0],
      });
    }

    // Calendar Spreads for Instrument 1 (if both expiries exist)
    if (inst1?.expiries[0] && inst1?.expiries[1]) {
      dynamicColumns.push({
        id: `inst1_ce_calendar`,
        title: 'CE Calendar',
        width: 120,
      });
      dynamicColumns.push({
        id: `inst1_pe_calendar`,
        title: 'PE Calendar',
        width: 120,
      });
    }

    // Separator / Spacer
    dynamicColumns.push({
      id: 'separator',
      title: '│',
      width: 40,
    });

    // Right side: Instrument 2 Calls (reverse order)
    if (inst2?.expiries[1]) {
      // Expiry 2 - Call
      dynamicColumns.push({
        id: `inst2_exp2_call`,
        title: 'Call LTP',
        width: 135,
        group: inst2.expiries[1],
      });
    }
    if (inst2?.expiries[0]) {
      // Expiry 1 - Call
      dynamicColumns.push({
        id: `inst2_exp1_call`,
        title: 'Call LTP',
        width: 135,
        group: inst2.expiries[0],
      });
    }

    // Strike Price for Instrument 2
    dynamicColumns.push({
      id: 'strike_price_inst2',
      title: 'Strike',
      width: 100,
    });

    // Instrument 2 Puts (normal order)
    if (inst2?.expiries[0]) {
      // Expiry 1 - Put
      dynamicColumns.push({
        id: `inst2_exp1_put`,
        title: 'Put LTP',
        width: 135,
        group: inst2.expiries[0],
      });
    }
    if (inst2?.expiries[1]) {
      // Expiry 2 - Put
      dynamicColumns.push({
        id: `inst2_exp2_put`,
        title: 'Put LTP',
        width: 135,
        group: inst2.expiries[1],
      });
    }

    // Straddle for Instrument 2 (First Expiry)
    if (inst2?.expiries[0]) {
      dynamicColumns.push({
        id: `inst2_straddle`,
        title: 'Straddle',
        width: 120,
        group: inst2.expiries[0],
      });
    }

    // Calendar Spreads for Instrument 2 (if both expiries exist)
    if (inst2?.expiries[0] && inst2?.expiries[1]) {
      dynamicColumns.push({
        id: `inst2_ce_calendar`,
        title: 'CE Calendar',
        width: 120,
      });
      dynamicColumns.push({
        id: `inst2_pe_calendar`,
        title: 'PE Calendar',
        width: 120,
      });
    }

    return dynamicColumns;
  }, [selectedInstruments]);

  // Fetch instrument configs on mount
  useEffect(() => {
    const fetchInstruments = async () => {
      try {
        const response = await fetch('http://localhost:8080/api/instruments/configs');
        const result = await response.json();
        console.log('RatioSpreadAnalyzer - Instrument configs received:', result);

        if (result.success && result.data && result.data.configs) {
          const configs: InstrumentConfig[] = result.data.configs;
          setInstruments(configs);
          console.log('RatioSpreadAnalyzer - ✅ Instruments set:', configs.length, 'items');

          // Build available expiries map for all configs
          const newAvailableExpiries: { [key: string]: string[] } = {};
          configs.forEach(c => { newAvailableExpiries[c.instrument_key] = c.expiry_dates; });
          setAvailableExpiries(newAvailableExpiries);

          // Try to restore saved selection from localStorage
          let restored = false;
          try {
            const saved = localStorage.getItem(RATIO_SPREAD_CFG_KEY);
            if (saved) {
              const parsed: SelectedInstrumentConfig[] = JSON.parse(saved);
              // Validate: both slots must reference instruments that still exist
              const allKeys = new Set(configs.map(c => c.instrument_key));
              const valid = Array.isArray(parsed) && parsed.length === 2 &&
                parsed.every(p => p.instrumentKey && allKeys.has(p.instrumentKey));
              if (valid) {
                // Filter expiries to only those still available
                const validated = parsed.map(p => {
                  const available = newAvailableExpiries[p.instrumentKey] ?? [];
                  return {
                    instrumentKey: p.instrumentKey,
                    expiries: [
                      available.includes(p.expiries[0]) ? p.expiries[0] : (available[0] ?? ''),
                      available.includes(p.expiries[1]) ? p.expiries[1] : (available[1] ?? ''),
                    ],
                  };
                });
                setSelectedInstruments(validated);
                restored = true;
                console.log('RatioSpreadAnalyzer - ✅ Restored selection from localStorage');
              }
            }
          } catch { /* ignore parse errors */ }

          if (!restored) {
            // Auto-select: instrument 1 = first config, instrument 2 = second config (fallback to first)
            const config1 = configs[0];
            const config2 = configs[1] ?? configs[0];
            setSelectedInstruments([
              {
                instrumentKey: config1?.instrument_key ?? '',
                expiries: [config1?.expiry_dates[0] ?? '', config1?.expiry_dates[1] ?? ''],
              },
              {
                instrumentKey: config2?.instrument_key ?? '',
                expiries: [config2?.expiry_dates[0] ?? '', config2?.expiry_dates[1] ?? ''],
              },
            ]);
          }
        } else {
          console.error('RatioSpreadAnalyzer - Failed to load instrument configurations');
        }
      } catch (error) {
        console.error('RatioSpreadAnalyzer - Failed to fetch instrument configs:', error);
      }
    };

    fetchInstruments();
  }, []);

  // Debug: Log instruments state changes
  useEffect(() => {
    console.log('📊 RatioSpreadAnalyzer - Instruments state changed:', instruments);
    console.log('📊 RatioSpreadAnalyzer - Instruments count:', instruments.length);
  }, [instruments]);

  // Save selection to localStorage whenever user changes instrument or expiry
  useEffect(() => {
    // Only save when instruments are loaded and at least one slot has a real selection
    if (instruments.length === 0) return;
    const hasSelection = selectedInstruments.some(i => i.instrumentKey !== '');
    if (!hasSelection) return;
    try {
      localStorage.setItem(RATIO_SPREAD_CFG_KEY, JSON.stringify(selectedInstruments));
    } catch { /* ignore storage errors */ }
  }, [selectedInstruments, instruments.length]);

  // Token init — check sessionStorage first, else show modal
  useEffect(() => {
    const saved = sessionStorage.getItem(SESSION_TOKEN_KEY);
    if (saved) {
      setUpstoxToken(saved);
      console.log('RatioSpreadAnalyzer - ✅ Token restored from session');
    } else {
      setShowTokenModal(true);
    }
  }, []);

  // Handler for instrument selection change
  const handleInstrumentChange = (index: number, instrumentKey: string) => {
    console.log(`RatioSpreadAnalyzer - Instrument ${index + 1} changed to:`, instrumentKey);

    const instrument = instruments.find(inst => inst.instrument_key === instrumentKey);
    if (instrument) {
      // Update available expiries for this instrument
      setAvailableExpiries(prev => ({
        ...prev,
        [instrumentKey]: instrument.expiry_dates
      }));

      // Update selected instruments
      const newSelectedInstruments = [...selectedInstruments];
      newSelectedInstruments[index] = {
        instrumentKey,
        expiries: ['', ''] // Reset expiries when instrument changes
      };
      setSelectedInstruments(newSelectedInstruments);
    }
  };

  // Handler for expiry selection change
  const handleExpiryChange = (instrumentIndex: number, expiryIndex: number, expiry: string) => {
    console.log(`RatioSpreadAnalyzer - Instrument ${instrumentIndex + 1}, Expiry ${expiryIndex + 1} changed to:`, expiry);

    const newSelectedInstruments = [...selectedInstruments];
    newSelectedInstruments[instrumentIndex].expiries[expiryIndex] = expiry;
    setSelectedInstruments(newSelectedInstruments);
  };

  // Fetch instrument keys for selected expiries
  useEffect(() => {
    const fetchInstrumentKeysForExpiry = async () => {
      try {
        const allKeys: string[] = [];

        for (const selectedInst of selectedInstruments) {
          if (!selectedInst.instrumentKey) continue;

          for (const expiry of selectedInst.expiries) {
            if (!expiry) continue;

            const cacheKey = `${selectedInst.instrumentKey}|${expiry}`;
            const cachedKeys = getInstrumentKeysForExpiry(cacheKey);

            if (cachedKeys && cachedKeys.length > 0) {
              console.log('RatioSpreadAnalyzer - Using cached keys for:', cacheKey);
              allKeys.push(...cachedKeys);
            } else {
              console.log('RatioSpreadAnalyzer - Fetching keys for:', cacheKey);
              const response = await fetch(`http://localhost:8080/api/config?instrument_key=${encodeURIComponent(selectedInst.instrumentKey)}&expiry=${encodeURIComponent(expiry)}`);
              const result = await response.json();

              if (result.success && result.data && result.data.instrument_keys) {
                const keys = result.data.instrument_keys;
                setInstrumentKeysForExpiry(cacheKey, keys);
                allKeys.push(...keys);
              }
            }
          }
        }

        setInstrumentKeys(allKeys);
        console.log('RatioSpreadAnalyzer - ✅ Total instrument keys:', allKeys.length);
      } catch (error) {
        console.error('RatioSpreadAnalyzer - Failed to fetch instrument keys:', error);
      }
    };

    fetchInstrumentKeysForExpiry();
  }, [selectedInstruments, getInstrumentKeysForExpiry, setInstrumentKeysForExpiry]);

  // Fetch initial data when instruments and expiries are selected
  useEffect(() => {
    const fetchInitialData = async () => {
      // Check if both instruments have at least one expiry selected
      const inst1 = selectedInstruments[0];
      const inst2 = selectedInstruments[1];

      if (!inst1?.instrumentKey || !inst1?.expiries[0] || !inst2?.instrumentKey || !inst2?.expiries[0]) {
        console.log('RatioSpreadAnalyzer - Waiting for instrument and expiry selection');
        return;
      }

      try {
        console.log('RatioSpreadAnalyzer - Fetching initial data for:', {
          inst1: inst1.instrumentKey,
          inst1Expiries: inst1.expiries,
          inst2: inst2.instrumentKey,
          inst2Expiries: inst2.expiries
        });

        // Extract underlying names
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

        const underlying1 = extractUnderlyingName(inst1.instrumentKey);
        const underlying2 = extractUnderlyingName(inst2.instrumentKey);

        console.log('RatioSpreadAnalyzer - Underlying names:', { underlying1, underlying2 });
        console.log('RatioSpreadAnalyzer - Expiries:', {
          inst1: inst1.expiries,
          inst2: inst2.expiries
        });

        // Fetch LTP data for all expiries of both instruments
        const fetchPromises: Promise<Response>[] = [];

        // Instrument 1 expiries
        if (inst1.expiries[0]) {
          const url1 = `http://localhost:8080/api/ltp?expiry=${encodeURIComponent(inst1.expiries[0])}&underlying=${encodeURIComponent(underlying1)}`;
          console.log('RatioSpreadAnalyzer - Fetching Inst1 Exp1:', url1);
          fetchPromises.push(fetch(url1));
        }
        if (inst1.expiries[1]) {
          const url2 = `http://localhost:8080/api/ltp?expiry=${encodeURIComponent(inst1.expiries[1])}&underlying=${encodeURIComponent(underlying1)}`;
          console.log('RatioSpreadAnalyzer - Fetching Inst1 Exp2:', url2);
          fetchPromises.push(fetch(url2));
        }

        // Instrument 2 expiries
        if (inst2.expiries[0]) {
          const url3 = `http://localhost:8080/api/ltp?expiry=${encodeURIComponent(inst2.expiries[0])}&underlying=${encodeURIComponent(underlying2)}`;
          console.log('RatioSpreadAnalyzer - Fetching Inst2 Exp1:', url3);
          fetchPromises.push(fetch(url3));
        }
        if (inst2.expiries[1]) {
          const url4 = `http://localhost:8080/api/ltp?expiry=${encodeURIComponent(inst2.expiries[1])}&underlying=${encodeURIComponent(underlying2)}`;
          console.log('RatioSpreadAnalyzer - Fetching Inst2 Exp2:', url4);
          fetchPromises.push(fetch(url4));
        }

        // Also fetch instruments data to build instrumentMap
        fetchPromises.push(fetch('http://localhost:8080/api/instruments'));

        const responses = await Promise.all(fetchPromises);
        const results = await Promise.all(responses.map(r => r.json()));

        // Last result is instruments data
        const instrumentsResult = results[results.length - 1];

        // Build instrument map and ID-to-instrument map from instruments API
        const idToInstrument = new Map<number, any>();
        const newInstrumentMap = new Map();

        if (instrumentsResult.success && instrumentsResult.data && instrumentsResult.data.instruments_by_underlying) {
          // For both instruments, add their instruments to the map
          [inst1, inst2].forEach((inst, instIndex) => {
            if (!inst?.instrumentKey) return;

            const underlying = extractUnderlyingName(inst.instrumentKey);
            const expiries = inst.expiries.filter(e => e); // Filter out empty expiries

            if (instrumentsResult.data.instruments_by_underlying[underlying]) {
              const instruments = instrumentsResult.data.instruments_by_underlying[underlying];
              instruments.forEach((instrument: any) => {
                if (expiries.includes(instrument.expiry)) {
                  // Add to WebSocket instrument map
                  if (instrument.instrument_key) {
                    newInstrumentMap.set(instrument.instrument_key, {
                      id: instrument.id,
                      strike: instrument.strike_price,
                      optionType: instrument.option_type,
                      expiry: instrument.expiry,
                    });
                  }

                  // Add to ID-to-instrument map for LTP processing
                  // Include the underlying name so we can filter by it later
                  idToInstrument.set(instrument.id, {
                    strike_price: instrument.strike_price,
                    option_type: instrument.option_type,
                    expiry: instrument.expiry,
                    underlying: underlying,
                  });
                }
              });
            }
          });

          console.log('RatioSpreadAnalyzer - Instrument map built with', newInstrumentMap.size, 'instruments');
          console.log('RatioSpreadAnalyzer - ID map built with', idToInstrument.size, 'instruments');
          setInstrumentMap(newInstrumentMap);
        }

        // Create separate maps for each instrument's strike prices
        const inst1StrikeMap = new Map<number, any>();
        const inst2StrikeMap = new Map<number, any>();
        const ltpResults = results.slice(0, -1); // Exclude instruments result

        let resultIndex = 0;

        // Process Instrument 1 Expiry 1
        if (inst1.expiries[0] && ltpResults[resultIndex]?.success && ltpResults[resultIndex]?.data) {
          console.log('RatioSpreadAnalyzer - Inst1 Exp1 data sample:', ltpResults[resultIndex].data.slice(0, 3));

          // API returns [id, ltp] pairs, need to map to strikes
          ltpResults[resultIndex].data.forEach((row: any[]) => {
            const [id, ltp] = row;
            const instrument = idToInstrument.get(id);

            if (instrument && instrument.expiry === inst1.expiries[0]) {
              const strike = instrument.strike_price;
              if (!inst1StrikeMap.has(strike)) {
                inst1StrikeMap.set(strike, {
                  strike_price_inst1: strike,
                });
              }
              const existing = inst1StrikeMap.get(strike)!;
              if (instrument.option_type === 'CE') {
                existing.inst1_exp1_call = ltp || 0;
              } else if (instrument.option_type === 'PE') {
                existing.inst1_exp1_put = ltp || 0;
              }
            }
          });
          resultIndex++;
        }

        // Process Instrument 1 Expiry 2
        if (inst1.expiries[1] && ltpResults[resultIndex]?.success && ltpResults[resultIndex]?.data) {
          ltpResults[resultIndex].data.forEach((row: any[]) => {
            const [id, ltp] = row;
            const instrument = idToInstrument.get(id);

            if (instrument && instrument.expiry === inst1.expiries[1]) {
              const strike = instrument.strike_price;
              if (!inst1StrikeMap.has(strike)) {
                inst1StrikeMap.set(strike, {
                  strike_price_inst1: strike,
                });
              }
              const existing = inst1StrikeMap.get(strike)!;
              if (instrument.option_type === 'CE') {
                existing.inst1_exp2_call = ltp || 0;
              } else if (instrument.option_type === 'PE') {
                existing.inst1_exp2_put = ltp || 0;
              }
            }
          });
          resultIndex++;
        }

        // Process Instrument 2 Expiry 1
        if (inst2.expiries[0] && ltpResults[resultIndex]?.success && ltpResults[resultIndex]?.data) {
          console.log('RatioSpreadAnalyzer - Inst2 Exp1 data sample:', ltpResults[resultIndex].data.slice(0, 3));
          console.log('RatioSpreadAnalyzer - Looking for expiry:', inst2.expiries[0]);

          let matchedCount = 0;
          ltpResults[resultIndex].data.forEach((row: any[]) => {
            const [id, ltp] = row;
            const instrument = idToInstrument.get(id);

            if (instrument) {
              if (matchedCount < 3) {
                console.log('RatioSpreadAnalyzer - Instrument found:', {
                  id,
                  ltp,
                  instrument,
                  matches: instrument.expiry === inst2.expiries[0]
                });
              }

              if (instrument.expiry === inst2.expiries[0]) {
                matchedCount++;
                const strike = instrument.strike_price;
                if (!inst2StrikeMap.has(strike)) {
                  inst2StrikeMap.set(strike, {
                    strike_price_inst2: strike,
                  });
                }
                const existing = inst2StrikeMap.get(strike)!;
                if (instrument.option_type === 'CE') {
                  existing.inst2_exp1_call = ltp || 0;
                } else if (instrument.option_type === 'PE') {
                  existing.inst2_exp1_put = ltp || 0;
                }
              }
            }
          });
          console.log('RatioSpreadAnalyzer - Inst2 Exp1 matched instruments:', matchedCount);
          resultIndex++;
        }

        // Process Instrument 2 Expiry 2
        if (inst2.expiries[1] && ltpResults[resultIndex]?.success && ltpResults[resultIndex]?.data) {
          ltpResults[resultIndex].data.forEach((row: any[]) => {
            const [id, ltp] = row;
            const instrument = idToInstrument.get(id);

            if (instrument && instrument.expiry === inst2.expiries[1]) {
              const strike = instrument.strike_price;
              if (!inst2StrikeMap.has(strike)) {
                inst2StrikeMap.set(strike, {
                  strike_price_inst2: strike,
                });
              }
              const existing = inst2StrikeMap.get(strike)!;
              if (instrument.option_type === 'CE') {
                existing.inst2_exp2_call = ltp || 0;
              } else if (instrument.option_type === 'PE') {
                existing.inst2_exp2_put = ltp || 0;
              }
            }
          });
        }

        // Merge the two strike maps by taking all strikes from both instruments
        const allStrikes = new Set<number>();
        inst1StrikeMap.forEach((_, strike) => allStrikes.add(strike));
        inst2StrikeMap.forEach((_, strike) => allStrikes.add(strike));

        const strikeData: StrikePriceData[] = [];
        allStrikes.forEach(strike => {
          const inst1Data = inst1StrikeMap.get(strike) || {};
          const inst2Data = inst2StrikeMap.get(strike) || {};

          strikeData.push({
            strike_price: strike,
            strike_price_inst1: inst1Data.strike_price_inst1 || strike,
            strike_price_inst2: inst2Data.strike_price_inst2 || strike,
            inst1_exp1_call: inst1Data.inst1_exp1_call || 0,
            inst1_exp1_put: inst1Data.inst1_exp1_put || 0,
            inst1_exp2_call: inst1Data.inst1_exp2_call || 0,
            inst1_exp2_put: inst1Data.inst1_exp2_put || 0,
            inst2_exp1_call: inst2Data.inst2_exp1_call || 0,
            inst2_exp1_put: inst2Data.inst2_exp1_put || 0,
            inst2_exp2_call: inst2Data.inst2_exp2_call || 0,
            inst2_exp2_put: inst2Data.inst2_exp2_put || 0,
          });
        });

        strikeData.sort((a, b) => a.strike_price - b.strike_price);

        setData(strikeData);
        console.log('RatioSpreadAnalyzer - ✅ Initial data loaded:', strikeData.length, 'strikes');
        console.log('RatioSpreadAnalyzer - Inst1 strikes:', inst1StrikeMap.size);
        console.log('RatioSpreadAnalyzer - Inst2 strikes:', inst2StrikeMap.size);
        console.log('RatioSpreadAnalyzer - Sample data row:', strikeData[0]);
      } catch (error) {
        console.error('RatioSpreadAnalyzer - Failed to fetch initial data:', error);
      }
    };

    fetchInitialData();
  }, [selectedInstruments]);

  // Build expiry data map from WebSocket data (similar to SpreadAnalyzer)
  useEffect(() => {
    if (instrumentMap.size === 0 || data.length === 0) {
      return;
    }

    // Build expiry data map for all expiries
    const newExpiryDataMap = new Map<string, Map<number, any>>();

    // Group instruments by expiry
    instrumentMap.forEach((instrumentInfo, instrumentKey) => {
      const { expiry, strike, optionType } = instrumentInfo;

      if (!newExpiryDataMap.has(expiry)) {
        newExpiryDataMap.set(expiry, new Map());
      }

      const strikeMap = newExpiryDataMap.get(expiry)!;

      if (!strikeMap.has(strike)) {
        strikeMap.set(strike, {
          call_ltp: 0,
          put_ltp: 0,
        });
      }

      const strikeData = strikeMap.get(strike)!;
      const marketDataForInstrument = marketData.get(instrumentKey);

      if (marketDataForInstrument) {
        if (optionType === 'CE') {
          strikeData.call_ltp = marketDataForInstrument.ltp;
        } else if (optionType === 'PE') {
          strikeData.put_ltp = marketDataForInstrument.ltp;
        }
      }
    });

    setExpiryDataMap(newExpiryDataMap);

    // Update data state with WebSocket values
    const inst1 = selectedInstruments[0];
    const inst2 = selectedInstruments[1];

    setData(prevData => {
      return prevData.map(row => {
        const updatedRow = { ...row };

        // Update Instrument 1 data
        if (inst1?.expiries[0]) {
          const expiryData = newExpiryDataMap.get(inst1.expiries[0]);
          if (expiryData && expiryData.has(row.strike_price)) {
            const strikeData = expiryData.get(row.strike_price)!;
            if (strikeData.call_ltp > 0) updatedRow.inst1_exp1_call = strikeData.call_ltp;
            if (strikeData.put_ltp > 0) updatedRow.inst1_exp1_put = strikeData.put_ltp;
          }
        }

        if (inst1?.expiries[1]) {
          const expiryData = newExpiryDataMap.get(inst1.expiries[1]);
          if (expiryData && expiryData.has(row.strike_price)) {
            const strikeData = expiryData.get(row.strike_price)!;
            if (strikeData.call_ltp > 0) updatedRow.inst1_exp2_call = strikeData.call_ltp;
            if (strikeData.put_ltp > 0) updatedRow.inst1_exp2_put = strikeData.put_ltp;
          }
        }

        // Update Instrument 2 data
        if (inst2?.expiries[0]) {
          const expiryData = newExpiryDataMap.get(inst2.expiries[0]);
          if (expiryData && expiryData.has(row.strike_price)) {
            const strikeData = expiryData.get(row.strike_price)!;
            if (strikeData.call_ltp > 0) updatedRow.inst2_exp1_call = strikeData.call_ltp;
            if (strikeData.put_ltp > 0) updatedRow.inst2_exp1_put = strikeData.put_ltp;
          }
        }

        if (inst2?.expiries[1]) {
          const expiryData = newExpiryDataMap.get(inst2.expiries[1]);
          if (expiryData && expiryData.has(row.strike_price)) {
            const strikeData = expiryData.get(row.strike_price)!;
            if (strikeData.call_ltp > 0) updatedRow.inst2_exp2_call = strikeData.call_ltp;
            if (strikeData.put_ltp > 0) updatedRow.inst2_exp2_put = strikeData.put_ltp;
          }
        }

        return updatedRow;
      });
    });

    // Extract spot LTPs for both instruments
    const newSpotLTPs: { [key: string]: number } = { ...spotLTPs };

    selectedInstruments.forEach(inst => {
      if (inst.instrumentKey) {
        const spotIndexKey = getSpotIndexKey(inst.instrumentKey);
        const spotData = marketData.get(spotIndexKey);
        if (spotData && spotData.ltp > 0) {
          newSpotLTPs[inst.instrumentKey] = spotData.ltp;
        }
      }
    });

    setSpotLTPs(newSpotLTPs);
    setLastUpdate(new Date());
  }, [marketData, instrumentMap, selectedInstruments]);

  // getCellContent callback for DataEditor
  const getCellContent = useCallback(
    ([col, row]: Item): any => {
      const rowData = data[row];
      const column = columns[col];

      if (!rowData || !column || !column.id) {
        return {
          kind: GridCellKind.Text,
          data: '',
          displayData: '',
          allowOverlay: false,
        };
      }

      // Separator column
      if (column.id === 'separator') {
        return {
          kind: GridCellKind.Text,
          data: '│',
          displayData: '│',
          allowOverlay: false,
          readonly: true,
        };
      }

      // Strike price columns - show strike only if data exists for that instrument
      if (column.id === 'strike_price_inst1') {
        // Only show strike if this row has Instrument 1 data
        const hasInst1Data = (rowData.inst1_exp1_call && rowData.inst1_exp1_call > 0) ||
                             (rowData.inst1_exp1_put && rowData.inst1_exp1_put > 0) ||
                             (rowData.inst1_exp2_call && rowData.inst1_exp2_call > 0) ||
                             (rowData.inst1_exp2_put && rowData.inst1_exp2_put > 0);

        if (hasInst1Data) {
          const strikeValue = rowData.strike_price_inst1 ?? rowData.strike_price ?? 0;
          return {
            kind: GridCellKind.Number,
            data: strikeValue,
            displayData: strikeValue.toString(),
            allowOverlay: false,
          };
        } else {
          return {
            kind: GridCellKind.Text,
            data: '',
            displayData: '',
            allowOverlay: false,
          };
        }
      }

      if (column.id === 'strike_price_inst2') {
        // Only show strike if this row has Instrument 2 data
        const hasInst2Data = (rowData.inst2_exp1_call && rowData.inst2_exp1_call > 0) ||
                             (rowData.inst2_exp1_put && rowData.inst2_exp1_put > 0) ||
                             (rowData.inst2_exp2_call && rowData.inst2_exp2_call > 0) ||
                             (rowData.inst2_exp2_put && rowData.inst2_exp2_put > 0);

        if (hasInst2Data) {
          const strikeValue = rowData.strike_price_inst2 ?? rowData.strike_price ?? 0;
          return {
            kind: GridCellKind.Number,
            data: strikeValue,
            displayData: strikeValue.toString(),
            allowOverlay: false,
          };
        } else {
          return {
            kind: GridCellKind.Text,
            data: '',
            displayData: '',
            allowOverlay: false,
          };
        }
      }

      // Handle straddle columns
      if (column.id === 'inst1_straddle') {
        const straddleValue = (rowData.inst1_exp1_call || 0) + (rowData.inst1_exp1_put || 0);
        return {
          kind: GridCellKind.Number,
          data: straddleValue,
          displayData: straddleValue > 0 ? straddleValue.toFixed(2) : '0.00',
          allowOverlay: false,
          themeOverride: {
            textDark: '#3b82f6',
          },
        };
      }

      if (column.id === 'inst2_straddle') {
        const straddleValue = (rowData.inst2_exp1_call || 0) + (rowData.inst2_exp1_put || 0);
        return {
          kind: GridCellKind.Number,
          data: straddleValue,
          displayData: straddleValue > 0 ? straddleValue.toFixed(2) : '0.00',
          allowOverlay: false,
          themeOverride: {
            textDark: '#10b981',
          },
        };
      }

      // Handle calendar spread columns (Near - Far)
      if (column.id === 'inst1_ce_calendar') {
        const calendarValue = (rowData.inst1_exp1_call || 0) - (rowData.inst1_exp2_call || 0);
        const displayValue = calendarValue >= 0 ? `+${calendarValue.toFixed(2)}` : calendarValue.toFixed(2);
        return {
          kind: GridCellKind.Text,
          data: calendarValue.toString(),
          displayData: displayValue,
          allowOverlay: false,
          themeOverride: {
            textDark: calendarValue >= 0 ? '#10b981' : '#ef4444',
          },
        };
      }

      if (column.id === 'inst1_pe_calendar') {
        const calendarValue = (rowData.inst1_exp1_put || 0) - (rowData.inst1_exp2_put || 0);
        const displayValue = calendarValue >= 0 ? `+${calendarValue.toFixed(2)}` : calendarValue.toFixed(2);
        return {
          kind: GridCellKind.Text,
          data: calendarValue.toString(),
          displayData: displayValue,
          allowOverlay: false,
          themeOverride: {
            textDark: calendarValue >= 0 ? '#10b981' : '#ef4444',
          },
        };
      }

      if (column.id === 'inst2_ce_calendar') {
        const calendarValue = (rowData.inst2_exp1_call || 0) - (rowData.inst2_exp2_call || 0);
        const displayValue = calendarValue >= 0 ? `+${calendarValue.toFixed(2)}` : calendarValue.toFixed(2);
        return {
          kind: GridCellKind.Text,
          data: calendarValue.toString(),
          displayData: displayValue,
          allowOverlay: false,
          themeOverride: {
            textDark: calendarValue >= 0 ? '#10b981' : '#ef4444',
          },
        };
      }

      if (column.id === 'inst2_pe_calendar') {
        const calendarValue = (rowData.inst2_exp1_put || 0) - (rowData.inst2_exp2_put || 0);
        const displayValue = calendarValue >= 0 ? `+${calendarValue.toFixed(2)}` : calendarValue.toFixed(2);
        return {
          kind: GridCellKind.Text,
          data: calendarValue.toString(),
          displayData: displayValue,
          allowOverlay: false,
          themeOverride: {
            textDark: calendarValue >= 0 ? '#10b981' : '#ef4444',
          },
        };
      }

      // Handle dynamic columns - use rowData directly (it's updated from WebSocket)
      let ltpValue = 0;

      // Get value from rowData first (now updated with WebSocket data)
      if (column.id && rowData[column.id] !== undefined) {
        ltpValue = (rowData[column.id] as number) ?? 0;
      }

      return {
        kind: GridCellKind.Number,
        data: ltpValue,
        displayData: ltpValue.toFixed(2),
        allowOverlay: false,
      };
    },
    [data, columns, expiryDataMap, selectedInstruments]
  );

  // Split data into two separate datasets for each instrument
  const data1 = useMemo(() => {
    return data.map(row => ({
      strike_price: row.strike_price_inst1 || row.strike_price,
      inst1_exp1_call: row.inst1_exp1_call || 0,
      inst1_exp1_put: row.inst1_exp1_put || 0,
      inst1_exp2_call: row.inst1_exp2_call || 0,
      inst1_exp2_put: row.inst1_exp2_put || 0,
    })).filter(row => row.strike_price > 0);
  }, [data]);

  const data2 = useMemo(() => {
    return data.map(row => ({
      strike_price: row.strike_price_inst2 || row.strike_price,
      inst2_exp1_call: row.inst2_exp1_call || 0,
      inst2_exp1_put: row.inst2_exp1_put || 0,
      inst2_exp2_call: row.inst2_exp2_call || 0,
      inst2_exp2_put: row.inst2_exp2_put || 0,
    })).filter(row => row.strike_price > 0);
  }, [data]);

  // Separate columns for each instrument
  const columns1: GridColumn[] = useMemo(() => {
    const inst1 = selectedInstruments[0];
    const cols: GridColumn[] = [];

    if (inst1?.expiries[1]) {
      cols.push({ id: 'inst1_exp2_call', title: 'Call LTP', width: 95, group: inst1.expiries[1] });
    }
    if (inst1?.expiries[0]) {
      cols.push({ id: 'inst1_exp1_call', title: 'Call LTP', width: 95, group: inst1.expiries[0] });
    }
    cols.push({ id: 'strike_price', title: 'Strike', width: 90 });
    if (inst1?.expiries[0]) {
      cols.push({ id: 'inst1_exp1_put', title: 'Put LTP', width: 95, group: inst1.expiries[0] });
    }
    if (inst1?.expiries[1]) {
      cols.push({ id: 'inst1_exp2_put', title: 'Put LTP', width: 95, group: inst1.expiries[1] });
    }
    if (inst1?.expiries[0]) {
      cols.push({ id: 'inst1_straddle', title: 'Straddle', width: 95, group: inst1.expiries[0] });
    }
    if (inst1?.expiries[1]) {
      cols.push({ id: 'inst1_straddle_exp2', title: 'Straddle', width: 95, group: inst1.expiries[1] });
    }
    if (inst1?.expiries[0] && inst1?.expiries[1]) {
      cols.push({ id: 'inst1_ce_calendar', title: 'CE Cal', width: 90 });
      cols.push({ id: 'inst1_pe_calendar', title: 'PE Cal', width: 90 });
    }
    return cols;
  }, [selectedInstruments]);

  const columns2: GridColumn[] = useMemo(() => {
    const inst2 = selectedInstruments[1];
    const cols: GridColumn[] = [];

    if (inst2?.expiries[1]) {
      cols.push({ id: 'inst2_exp2_call', title: 'Call LTP', width: 95, group: inst2.expiries[1] });
    }
    if (inst2?.expiries[0]) {
      cols.push({ id: 'inst2_exp1_call', title: 'Call LTP', width: 95, group: inst2.expiries[0] });
    }
    cols.push({ id: 'strike_price', title: 'Strike', width: 90 });
    if (inst2?.expiries[0]) {
      cols.push({ id: 'inst2_exp1_put', title: 'Put LTP', width: 95, group: inst2.expiries[0] });
    }
    if (inst2?.expiries[1]) {
      cols.push({ id: 'inst2_exp2_put', title: 'Put LTP', width: 95, group: inst2.expiries[1] });
    }
    if (inst2?.expiries[0]) {
      cols.push({ id: 'inst2_straddle', title: 'Straddle', width: 95, group: inst2.expiries[0] });
    }
    if (inst2?.expiries[1]) {
      cols.push({ id: 'inst2_straddle_exp2', title: 'Straddle', width: 95, group: inst2.expiries[1] });
    }
    if (inst2?.expiries[0] && inst2?.expiries[1]) {
      cols.push({ id: 'inst2_ce_calendar', title: 'CE Cal', width: 90 });
      cols.push({ id: 'inst2_pe_calendar', title: 'PE Cal', width: 90 });
    }
    return cols;
  }, [selectedInstruments]);

  // getCellContent for instrument 1
  const getCellContent1 = useCallback((cell: Item): any => {
    const [col, row] = cell;
    const rowData = data1[row];
    if (!rowData) return { kind: GridCellKind.Text, data: '', displayData: '', allowOverlay: false };

    const column = columns1[col];
    if (!column) return { kind: GridCellKind.Text, data: '', displayData: '', allowOverlay: false };

    // Handle strike price column
    if (column.id === 'strike_price') {
      const value = rowData.strike_price;
      return {
        kind: GridCellKind.Number,
        data: value,
        displayData: value.toString(),
        allowOverlay: false,
      };
    }

    // Handle straddle column (Expiry 1)
    if (column.id === 'inst1_straddle') {
      const straddleValue = (rowData.inst1_exp1_call || 0) + (rowData.inst1_exp1_put || 0);
      return {
        kind: GridCellKind.Number,
        data: straddleValue,
        displayData: straddleValue > 0 ? straddleValue.toFixed(2) : '0.00',
        allowOverlay: false,
        themeOverride: {
          textDark: '#3b82f6',
        },
      };
    }

    // Handle straddle column (Expiry 2)
    if (column.id === 'inst1_straddle_exp2') {
      const straddleValue = (rowData.inst1_exp2_call || 0) + (rowData.inst1_exp2_put || 0);
      return {
        kind: GridCellKind.Number,
        data: straddleValue,
        displayData: straddleValue > 0 ? straddleValue.toFixed(2) : '0.00',
        allowOverlay: false,
        themeOverride: {
          textDark: '#fbbf24',
        },
      };
    }

    // Handle calendar spread columns (Near - Far)
    if (column.id === 'inst1_ce_calendar') {
      const calendarValue = (rowData.inst1_exp1_call || 0) - (rowData.inst1_exp2_call || 0);
      const displayValue = calendarValue >= 0 ? `+${calendarValue.toFixed(2)}` : calendarValue.toFixed(2);
      return {
        kind: GridCellKind.Text,
        data: calendarValue.toString(),
        displayData: displayValue,
        allowOverlay: false,
        themeOverride: {
          textDark: calendarValue >= 0 ? '#10b981' : '#ef4444',
        },
      };
    }

    if (column.id === 'inst1_pe_calendar') {
      const calendarValue = (rowData.inst1_exp1_put || 0) - (rowData.inst1_exp2_put || 0);
      const displayValue = calendarValue >= 0 ? `+${calendarValue.toFixed(2)}` : calendarValue.toFixed(2);
      return {
        kind: GridCellKind.Text,
        data: calendarValue.toString(),
        displayData: displayValue,
        allowOverlay: false,
        themeOverride: {
          textDark: calendarValue >= 0 ? '#10b981' : '#ef4444',
        },
      };
    }

    // Handle LTP columns
    let value = 0;
    if (column.id === 'inst1_exp1_call') value = rowData.inst1_exp1_call || 0;
    else if (column.id === 'inst1_exp1_put') value = rowData.inst1_exp1_put || 0;
    else if (column.id === 'inst1_exp2_call') value = rowData.inst1_exp2_call || 0;
    else if (column.id === 'inst1_exp2_put') value = rowData.inst1_exp2_put || 0;

    return {
      kind: GridCellKind.Number,
      data: value,
      displayData: value > 0 ? value.toFixed(2) : '0.00',
      allowOverlay: false,
    };
  }, [data1, columns1]);

  // getCellContent for instrument 2
  const getCellContent2 = useCallback((cell: Item): any => {
    const [col, row] = cell;
    const rowData = data2[row];
    if (!rowData) return { kind: GridCellKind.Text, data: '', displayData: '', allowOverlay: false };

    const column = columns2[col];
    if (!column) return { kind: GridCellKind.Text, data: '', displayData: '', allowOverlay: false };

    // Handle strike price column
    if (column.id === 'strike_price') {
      const value = rowData.strike_price;
      return {
        kind: GridCellKind.Number,
        data: value,
        displayData: value.toString(),
        allowOverlay: false,
      };
    }

    // Handle straddle column (Expiry 1)
    if (column.id === 'inst2_straddle') {
      const straddleValue = (rowData.inst2_exp1_call || 0) + (rowData.inst2_exp1_put || 0);
      return {
        kind: GridCellKind.Number,
        data: straddleValue,
        displayData: straddleValue > 0 ? straddleValue.toFixed(2) : '0.00',
        allowOverlay: false,
        themeOverride: {
          textDark: '#10b981',
        },
      };
    }

    // Handle straddle column (Expiry 2)
    if (column.id === 'inst2_straddle_exp2') {
      const straddleValue = (rowData.inst2_exp2_call || 0) + (rowData.inst2_exp2_put || 0);
      return {
        kind: GridCellKind.Number,
        data: straddleValue,
        displayData: straddleValue > 0 ? straddleValue.toFixed(2) : '0.00',
        allowOverlay: false,
        themeOverride: {
          textDark: '#fbbf24',
        },
      };
    }

    // Handle calendar spread columns (Near - Far)
    if (column.id === 'inst2_ce_calendar') {
      const calendarValue = (rowData.inst2_exp1_call || 0) - (rowData.inst2_exp2_call || 0);
      const displayValue = calendarValue >= 0 ? `+${calendarValue.toFixed(2)}` : calendarValue.toFixed(2);
      return {
        kind: GridCellKind.Text,
        data: calendarValue.toString(),
        displayData: displayValue,
        allowOverlay: false,
        themeOverride: {
          textDark: calendarValue >= 0 ? '#10b981' : '#ef4444',
        },
      };
    }

    if (column.id === 'inst2_pe_calendar') {
      const calendarValue = (rowData.inst2_exp1_put || 0) - (rowData.inst2_exp2_put || 0);
      const displayValue = calendarValue >= 0 ? `+${calendarValue.toFixed(2)}` : calendarValue.toFixed(2);
      return {
        kind: GridCellKind.Text,
        data: calendarValue.toString(),
        displayData: displayValue,
        allowOverlay: false,
        themeOverride: {
          textDark: calendarValue >= 0 ? '#10b981' : '#ef4444',
        },
      };
    }

    // Handle LTP columns
    let value = 0;
    if (column.id === 'inst2_exp1_call') value = rowData.inst2_exp1_call || 0;
    else if (column.id === 'inst2_exp1_put') value = rowData.inst2_exp1_put || 0;
    else if (column.id === 'inst2_exp2_call') value = rowData.inst2_exp2_call || 0;
    else if (column.id === 'inst2_exp2_put') value = rowData.inst2_exp2_put || 0;

    return {
      kind: GridCellKind.Number,
      data: value,
      displayData: value > 0 ? value.toFixed(2) : '0.00',
      allowOverlay: false,
    };
  }, [data2, columns2]);

  // Custom cell renderer for Instrument 1 - ATM highlighting and cell coloring
  const drawCell1 = useCallback((args: any) => {
    const { ctx, rect, cell, theme, col, row } = args;

    const rowData = data1[row];
    const column = columns1[col];

    if (!rowData || !column) return false;

    const columnId = column.id as string;
    const atmStrike = atmStrikes[0];

    // Check if this row is the ATM strike
    const isATMRow = atmStrike > 0 && rowData.strike_price === atmStrike;

    // Check if this is an ITM option
    const isCallITM = atmStrike > 0 && rowData.strike_price < atmStrike;
    const isPutITM = atmStrike > 0 && rowData.strike_price > atmStrike;

    // Check if current column is on call or put side
    const isCallColumn = columnId.includes('call');
    const isPutColumn = columnId.includes('put');

    // Special handling for strike_price column
    if (columnId === 'strike_price') {
      // Fill background with ATM/hover highlight or blue tint
      if (isATMRow) {
        ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
      } else {
        ctx.fillStyle = 'rgba(59, 130, 246, 0.08)'; // Blue tint for strike column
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

      // Draw strike price text
      ctx.fillStyle = isATMRow ? '#fbbf24' : theme.textDark;
      ctx.font = isATMRow ? 'bold 13px Inter, system-ui, sans-serif' : theme.baseFontStyle;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(rowData.strike_price.toString(), rect.x + rect.width / 2, rect.y + rect.height / 2);

      return true;
    }

    // Fill cell background
    if (isATMRow) {
      // ATM row: yellow highlight
      ctx.fillStyle = 'rgba(251, 191, 36, 0.25)';
    } else if (isCallColumn && isCallITM) {
      // Call options below ATM: yellow tint (ITM/favorable)
      ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
    } else if (isPutColumn && isPutITM) {
      // Put options above ATM: yellow tint (ITM/favorable)
      ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
    } else {
      ctx.fillStyle = theme.bgCell;
    }
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);

    // Draw yellow border for ATM row
    if (isATMRow) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.8)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(rect.x, rect.y);
      ctx.lineTo(rect.x + rect.width, rect.y);
      ctx.moveTo(rect.x, rect.y + rect.height);
      ctx.lineTo(rect.x + rect.width, rect.y + rect.height);
      ctx.stroke();
    }

    // Draw text
    const displayData = cell.displayData || '';

    // Use yellow color for straddle_exp2 column
    if (columnId === 'inst1_straddle_exp2') {
      ctx.fillStyle = '#fbbf24'; // Yellow text
    } else {
      ctx.fillStyle = theme.textDark;
    }

    ctx.font = theme.baseFontStyle;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(displayData, rect.x + rect.width / 2, rect.y + rect.height / 2);

    return true;
  }, [data1, columns1, atmStrikes]);

  // Custom cell renderer for Instrument 2 - ATM highlighting and cell coloring
  const drawCell2 = useCallback((args: any) => {
    const { ctx, rect, cell, theme, col, row } = args;

    const rowData = data2[row];
    const column = columns2[col];

    if (!rowData || !column) return false;

    const columnId = column.id as string;
    const atmStrike = atmStrikes[1];

    // Check if this row is the ATM strike
    const isATMRow = atmStrike > 0 && rowData.strike_price === atmStrike;

    // Check if this is an ITM option
    const isCallITM = atmStrike > 0 && rowData.strike_price < atmStrike;
    const isPutITM = atmStrike > 0 && rowData.strike_price > atmStrike;

    // Check if current column is on call or put side
    const isCallColumn = columnId.includes('call');
    const isPutColumn = columnId.includes('put');

    // Special handling for strike_price column
    if (columnId === 'strike_price') {
      // Fill background with ATM/hover highlight or blue tint
      if (isATMRow) {
        ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
      } else {
        ctx.fillStyle = 'rgba(59, 130, 246, 0.08)'; // Blue tint for strike column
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

      // Draw strike price text
      ctx.fillStyle = isATMRow ? '#fbbf24' : theme.textDark;
      ctx.font = isATMRow ? 'bold 13px Inter, system-ui, sans-serif' : theme.baseFontStyle;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(rowData.strike_price.toString(), rect.x + rect.width / 2, rect.y + rect.height / 2);

      return true;
    }

    // Fill cell background
    if (isATMRow) {
      // ATM row: yellow highlight
      ctx.fillStyle = 'rgba(251, 191, 36, 0.25)';
    } else if (isCallColumn && isCallITM) {
      // Call options below ATM: yellow tint (ITM/favorable)
      ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
    } else if (isPutColumn && isPutITM) {
      // Put options above ATM: yellow tint (ITM/favorable)
      ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
    } else {
      ctx.fillStyle = theme.bgCell;
    }
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);

    // Draw yellow border for ATM row
    if (isATMRow) {
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.8)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(rect.x, rect.y);
      ctx.lineTo(rect.x + rect.width, rect.y);
      ctx.moveTo(rect.x, rect.y + rect.height);
      ctx.lineTo(rect.x + rect.width, rect.y + rect.height);
      ctx.stroke();
    }

    // Draw text
    const displayData = cell.displayData || '';

    // Use yellow color for straddle_exp2 column
    if (columnId === 'inst2_straddle_exp2') {
      ctx.fillStyle = '#fbbf24'; // Yellow text
    } else {
      ctx.fillStyle = theme.textDark;
    }

    ctx.font = theme.baseFontStyle;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(displayData, rect.x + rect.width / 2, rect.y + rect.height / 2);

    return true;
  }, [data2, columns2, atmStrikes]);

  // Handle scroll events for Instrument 1
  const handleScroll1 = useCallback((region: any) => {
    if (isAutoScrolling1.current) {
      return;
    }

    // Check if user has scrolled significantly away from ATM
    if (atmRowIndex1.current >= 0 && data1.length > 0) {
      const currentVisibleRow = region.y || 0;
      const distanceFromATM = Math.abs(currentVisibleRow - atmRowIndex1.current);

      if (distanceFromATM > 5 && !hasManuallyScrolled1.current) {
        hasManuallyScrolled1.current = true;
        setShowScrollDialog1(true);
      }
    }
  }, [data1]);

  // Handle scroll events for Instrument 2
  const handleScroll2 = useCallback((region: any) => {
    if (isAutoScrolling2.current) {
      return;
    }

    // Check if user has scrolled significantly away from ATM
    if (atmRowIndex2.current >= 0 && data2.length > 0) {
      const currentVisibleRow = region.y || 0;
      const distanceFromATM = Math.abs(currentVisibleRow - atmRowIndex2.current);

      if (distanceFromATM > 5 && !hasManuallyScrolled2.current) {
        hasManuallyScrolled2.current = true;
        setShowScrollDialog2(true);
      }
    }
  }, [data2]);

  // Handle cell click for Instrument 1
  const handleCellClick1 = useCallback((cell: Item) => {
    const [col, row] = cell;
    const column = columns1[col];
    const rowData = data1[row];

    if (!column || !rowData || column.id === 'strike_price' || !column.id) return;

    // Determine option type and expiry
    let optionType = '';
    let expiry = '';
    let ltp = 0;

    if (column.id === 'inst1_exp1_call') {
      optionType = 'CE';
      expiry = selectedInstruments[0].expiries[0];
      ltp = rowData.inst1_exp1_call || 0;
    } else if (column.id === 'inst1_exp2_call') {
      optionType = 'CE';
      expiry = selectedInstruments[0].expiries[1];
      ltp = rowData.inst1_exp2_call || 0;
    } else if (column.id === 'inst1_exp1_put') {
      optionType = 'PE';
      expiry = selectedInstruments[0].expiries[0];
      ltp = rowData.inst1_exp1_put || 0;
    } else if (column.id === 'inst1_exp2_put') {
      optionType = 'PE';
      expiry = selectedInstruments[0].expiries[1];
      ltp = rowData.inst1_exp2_put || 0;
    }

    if (optionType && ltp > 0) {
      // Find the correct option contract instrumentKey from instrumentMap
      let optionInstrumentKey = selectedInstruments[0].instrumentKey; // fallback to spot key
      const underlyingName = getDisplayName(selectedInstruments[0].instrumentKey);

      console.log(`RatioSpreadAnalyzer - Searching for option contract:`);
      console.log(`  Underlying: ${underlyingName}`);
      console.log(`  Strike: ${rowData.strike_price}`);
      console.log(`  Expiry: ${expiry}`);
      console.log(`  Type: ${optionType}`);
      console.log(`  InstrumentMap size: ${instrumentMap.size}`);

      // Search through instrumentMap - removed the includes() check that was failing
      let foundCount = 0;
      instrumentMap.forEach((instrumentInfo, key) => {
        const matches =
          instrumentInfo.strike === rowData.strike_price &&
          instrumentInfo.expiry === expiry &&
          instrumentInfo.optionType === optionType;

        if (matches) {
          foundCount++;
          optionInstrumentKey = key;
          console.log(`✅ Found matching option contract key: ${key}`);
        }
      });

      if (foundCount === 0) {
        console.error(`❌ No matching option contract found in instrumentMap!`);
        console.log('Sample keys from instrumentMap:');
        let sampleCount = 0;
        instrumentMap.forEach((info, key) => {
          if (sampleCount < 5) {
            console.log(`  ${key} -> Strike: ${info.strike}, Expiry: ${info.expiry}, Type: ${info.optionType}`);
            sampleCount++;
          }
        });
      }

      // Show order dialog
      setDialogLotMultiplier(1);
      setOrderDialogData({
        instrument: underlyingName,
        instrumentKey: optionInstrumentKey,
        strike: rowData.strike_price,
        optionType,
        expiry,
        ltp,
        columnId: column.id,
        instrumentIndex: 0
      });
      setShowOrderDialog(true);
    }
  }, [columns1, data1, selectedInstruments, instrumentMap]);

  // Handle cell click for Instrument 2
  const handleCellClick2 = useCallback((cell: Item) => {
    const [col, row] = cell;
    const column = columns2[col];
    const rowData = data2[row];

    if (!column || !rowData || column.id === 'strike_price' || !column.id) return;

    // Determine option type and expiry
    let optionType = '';
    let expiry = '';
    let ltp = 0;

    if (column.id === 'inst2_exp1_call') {
      optionType = 'CE';
      expiry = selectedInstruments[1].expiries[0];
      ltp = rowData.inst2_exp1_call || 0;
    } else if (column.id === 'inst2_exp2_call') {
      optionType = 'CE';
      expiry = selectedInstruments[1].expiries[1];
      ltp = rowData.inst2_exp2_call || 0;
    } else if (column.id === 'inst2_exp1_put') {
      optionType = 'PE';
      expiry = selectedInstruments[1].expiries[0];
      ltp = rowData.inst2_exp1_put || 0;
    } else if (column.id === 'inst2_exp2_put') {
      optionType = 'PE';
      expiry = selectedInstruments[1].expiries[1];
      ltp = rowData.inst2_exp2_put || 0;
    }

    if (optionType && ltp > 0) {
      // Find the correct option contract instrumentKey from instrumentMap
      let optionInstrumentKey = selectedInstruments[1].instrumentKey; // fallback to spot key
      const underlyingName = getDisplayName(selectedInstruments[1].instrumentKey);

      console.log(`RatioSpreadAnalyzer - Searching for option contract (Inst 2):`);
      console.log(`  Underlying: ${underlyingName}`);
      console.log(`  Strike: ${rowData.strike_price}`);
      console.log(`  Expiry: ${expiry}`);
      console.log(`  Type: ${optionType}`);

      // Search through instrumentMap - removed the includes() check that was failing
      let foundCount = 0;
      instrumentMap.forEach((instrumentInfo, key) => {
        const matches =
          instrumentInfo.strike === rowData.strike_price &&
          instrumentInfo.expiry === expiry &&
          instrumentInfo.optionType === optionType;

        if (matches) {
          foundCount++;
          optionInstrumentKey = key;
          console.log(`✅ Found matching option contract key: ${key}`);
        }
      });

      if (foundCount === 0) {
        console.error(`❌ No matching option contract found in instrumentMap!`);
      }

      // Show order dialog
      setDialogLotMultiplier(1);
      setOrderDialogData({
        instrument: underlyingName,
        instrumentKey: optionInstrumentKey,
        strike: rowData.strike_price,
        optionType,
        expiry,
        ltp,
        columnId: column.id,
        instrumentIndex: 1
      });
      setShowOrderDialog(true);
    }
  }, [columns2, data2, selectedInstruments, instrumentMap]);

  // Update LTP in dialog when data changes
  useEffect(() => {
    if (!showOrderDialog || !orderDialogData) return;

    const { instrumentIndex, columnId, strike } = orderDialogData;
    const dataSource = instrumentIndex === 0 ? data1 : data2;

    // Find the row with matching strike price
    const rowData = dataSource.find(row => row.strike_price === strike);

    if (rowData) {
      let newLtp = 0;

      // Get the current LTP from the data using type-safe access
      const rowDataAny = rowData as any;

      if (columnId === 'inst1_exp1_call') newLtp = rowDataAny.inst1_exp1_call || 0;
      else if (columnId === 'inst1_exp2_call') newLtp = rowDataAny.inst1_exp2_call || 0;
      else if (columnId === 'inst1_exp1_put') newLtp = rowDataAny.inst1_exp1_put || 0;
      else if (columnId === 'inst1_exp2_put') newLtp = rowDataAny.inst1_exp2_put || 0;
      else if (columnId === 'inst2_exp1_call') newLtp = rowDataAny.inst2_exp1_call || 0;
      else if (columnId === 'inst2_exp2_call') newLtp = rowDataAny.inst2_exp2_call || 0;
      else if (columnId === 'inst2_exp1_put') newLtp = rowDataAny.inst2_exp1_put || 0;
      else if (columnId === 'inst2_exp2_put') newLtp = rowDataAny.inst2_exp2_put || 0;

      // Update LTP if it changed
      if (newLtp > 0 && newLtp !== orderDialogData.ltp) {
        setOrderDialogData(prev => prev ? { ...prev, ltp: newLtp } : null);
      }
    }
  }, [data1, data2, showOrderDialog, orderDialogData]);

  // Handle Send to MTM action — show destination modal to pick which strategy
  const handleSendToMTM = useCallback(async () => {
    if (!orderDialogData || !selectedTransactionType) return;

    const lotFactor = getLotSizeByName(orderDialogData.instrument);
    // Resolve historical overrides
    const histDateTime = (dialogHistorical && dialogHistDate && dialogHistTime)
      ? new Date(`${dialogHistDate}T${dialogHistTime}`).getTime()
      : undefined;
    // If user typed a manual LTP use it; otherwise we'll auto-fetch below
    let histLtpVal = (dialogHistorical && dialogHistLtp) ? parseFloat(dialogHistLtp) : undefined;

    // Helper: fetch closest 1-min candle close price at a given timestamp
    const fetchHistClose = async (instrumentKey: string, atMs: number): Promise<number | undefined> => {
      try {
        const url = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(instrumentKey)}&interval=I1&from=${atMs}&limit=5`;
        const res = await fetch(url);
        const data = await res.json();
        const candles: any[][] = data.data?.data?.candles || data.data?.candles || [];
        if (candles.length === 0) return undefined;
        const targetSec = Math.floor(atMs / 1000);
        let closest = candles[0];
        let minDiff = Math.abs(Math.floor(candles[0][0] / 1000) - targetSec);
        candles.forEach(c => {
          const diff = Math.abs(Math.floor(c[0] / 1000) - targetSec);
          if (diff < minDiff) { minDiff = diff; closest = c; }
        });
        return closest[4]; // close price
      } catch (e) {
        console.error('Failed to fetch historical candle:', e);
        return undefined;
      }
    };

    // Fetch historical option LTP + spot price in parallel when historical mode is on
    let histSpotPrice: number | undefined;
    if (dialogHistorical && histDateTime) {
      const spotKey = getSpotIndexKey(
        selectedInstruments.find(i => getDisplayName(i.instrumentKey) === orderDialogData.instrument)?.instrumentKey
        ?? selectedInstruments[0]?.instrumentKey ?? ''
      );

      const [fetchedOptionLtp, fetchedSpot] = await Promise.all([
        // Auto-fetch option LTP only if user left the field blank
        !histLtpVal ? fetchHistClose(orderDialogData.instrumentKey, histDateTime) : Promise.resolve(undefined),
        spotKey ? fetchHistClose(spotKey, histDateTime) : Promise.resolve(undefined),
      ]);

      if (fetchedOptionLtp) histLtpVal = fetchedOptionLtp;
      histSpotPrice = fetchedSpot;
    }

    setPendingMtmOrder({
      instrument: orderDialogData.instrument,
      instrumentKey: orderDialogData.instrumentKey,
      strike: orderDialogData.strike,
      optionType: orderDialogData.optionType,
      expiry: orderDialogData.expiry,
      ltp: orderDialogData.ltp,
      lotSize: dialogLotMultiplier,
      totalQty: dialogLotMultiplier * lotFactor,
      transactionType: selectedTransactionType,
      entryDateTime: histDateTime,
      histLtp: histLtpVal,
      histSpotPrice,
    });
    setShowMtmDestinationModal(true);
    setShowOrderDialog(false);
    setOrderDialogData(null);
    setSelectedTransactionType(null);
    setDialogLotMultiplier(1);
    setDialogHistorical(false);
    setDialogHistDate('');
    setDialogHistTime('');
    setDialogHistLtp('');
  }, [orderDialogData, dialogLotMultiplier, selectedTransactionType, dialogHistorical, dialogHistDate, dialogHistTime, dialogHistLtp, selectedInstruments]);

  // Confirm destination for direct-to-MTM order
  const confirmMtmOrder = useCallback((strategyIndex: number) => {
    if (!pendingMtmOrder) return;
    setShowMtmDestinationModal(false);
    const now = Date.now();
    // Capture spot price — use the index keys already subscribed by this component
    const storeData = useMarketDataStore.getState().marketData;
    const spotKey = getSpotIndexKey(
      selectedInstruments.find(i => getDisplayName(i.instrumentKey) === pendingMtmOrder.instrument)?.instrumentKey
      ?? selectedInstruments[0]?.instrumentKey ?? ''
    );
    // Prefer historical spot price if captured, else fall back to live store
    const entrySpotPrice = pendingMtmOrder.histSpotPrice
      ?? (spotKey ? (storeData.get(spotKey)?.ltp ?? undefined) : undefined);
    const finalEntryDateTime = pendingMtmOrder.entryDateTime ?? now;
    const finalEntryLTP = (pendingMtmOrder.histLtp && pendingMtmOrder.histLtp > 0) ? pendingMtmOrder.histLtp : pendingMtmOrder.ltp;
    // Use the freshest live LTP from market data store for currentLTP
    const liveLTP = storeData.get(pendingMtmOrder.instrumentKey)?.ltp ?? pendingMtmOrder.ltp;
    const qty = pendingMtmOrder.totalQty;
    const initialPnl = pendingMtmOrder.transactionType === 'BUY'
      ? (liveLTP - finalEntryLTP) * qty
      : (finalEntryLTP - liveLTP) * qty;
    const optMd = storeData.get(pendingMtmOrder.instrumentKey);
    const position: MTMPosition = {
      id: `${now}-${Math.random()}`,
      instrument: pendingMtmOrder.instrument,
      instrumentKey: pendingMtmOrder.instrumentKey,
      strike: pendingMtmOrder.strike,
      lotSize: pendingMtmOrder.lotSize,
      totalQty: pendingMtmOrder.totalQty,
      expiry: pendingMtmOrder.expiry,
      optionType: pendingMtmOrder.optionType as 'CE' | 'PE',
      transactionType: pendingMtmOrder.transactionType,
      entryLTP: finalEntryLTP,
      currentLTP: liveLTP,
      pnl: initialPnl,
      entryDateTime: finalEntryDateTime,
      entrySpotPrice,
      entryDelta: optMd?.delta || undefined,
      entryGamma: optMd?.gamma || undefined,
      entryTheta: optMd?.theta || undefined,
      entryVega: optMd?.vega || undefined,
      entryIV: optMd?.iv || undefined,
    };
    // Write to localStorage for the standalone MTM page to pick up
    try {
      localStorage.setItem('mtm_pending_external_positions', JSON.stringify({
        positions: [position],
        strategyIndex,
        timestamp: now,
      }));
    } catch { /* ignore storage errors */ }

    // Navigate to standalone MTM page if onNavigate is available
    if (onNavigate) {
      onNavigate('mtm');
    } else {
      // Fallback: use embedded MTMAnalyzer
      setPendingExternal({ positions: [position], strategyIndex });
      setShowMTMAnalyzer(true);
    }
    setPendingMtmOrder(null);
  }, [pendingMtmOrder, selectedInstruments, onNavigate]);

  // Handle Send to Basket action (BUY or SELL based on selectedTransactionType)
  const handleSendToBasket = useCallback(async () => {
    if (!orderDialogData || !selectedTransactionType) return;

    const lotFactor = getLotSizeByName(orderDialogData.instrument);

    // Resolve historical overrides (same logic as handleSendToMTM)
    const histDateTime = (dialogHistorical && dialogHistDate && dialogHistTime)
      ? new Date(`${dialogHistDate}T${dialogHistTime}`).getTime()
      : undefined;
    let histLtpVal = (dialogHistorical && dialogHistLtp) ? parseFloat(dialogHistLtp) : undefined;
    let histSpotPrice: number | undefined;

    if (dialogHistorical && histDateTime) {
      // Reuse the same candle-fetch helper
      const fetchHistClose = async (instrumentKey: string, atMs: number): Promise<number | undefined> => {
        try {
          const url = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(instrumentKey)}&interval=I1&from=${atMs}&limit=5`;
          const res = await fetch(url);
          const json = await res.json();
          const candles: any[][] = json.data?.data?.candles || json.data?.candles || [];
          if (candles.length === 0) return undefined;
          const targetSec = Math.floor(atMs / 1000);
          let closest = candles[0];
          let minDiff = Math.abs(Math.floor(candles[0][0] / 1000) - targetSec);
          candles.forEach(c => {
            const diff = Math.abs(Math.floor(c[0] / 1000) - targetSec);
            if (diff < minDiff) { minDiff = diff; closest = c; }
          });
          return closest[4];
        } catch {
          return undefined;
        }
      };

      const spotKey = getSpotIndexKey(
        selectedInstruments.find(i => getDisplayName(i.instrumentKey) === orderDialogData.instrument)?.instrumentKey
        ?? selectedInstruments[0]?.instrumentKey ?? ''
      );
      const [fetchedLtp, fetchedSpot] = await Promise.all([
        !histLtpVal ? fetchHistClose(orderDialogData.instrumentKey, histDateTime) : Promise.resolve(undefined),
        spotKey ? fetchHistClose(spotKey, histDateTime) : Promise.resolve(undefined),
      ]);
      if (fetchedLtp) histLtpVal = fetchedLtp;
      histSpotPrice = fetchedSpot;
    }

    const entryPrice = (dialogHistorical && histLtpVal && histLtpVal > 0) ? histLtpVal : 0;

    addToBasket({
      instrument: orderDialogData.instrument,
      instrumentKey: orderDialogData.instrumentKey,
      strike: orderDialogData.strike,
      optionType: orderDialogData.optionType as 'CE' | 'PE',
      expiry: orderDialogData.expiry,
      transactionType: selectedTransactionType,
      lotSize: lotFactor,
      lots: dialogLotMultiplier,
      price: entryPrice,
      orderType: entryPrice > 0 ? 'LIMIT' : 'MARKET',
      entryDateTime: histDateTime,
      entrySpotPrice: histSpotPrice,
    });
    setShowOrderDialog(false);
    setOrderDialogData(null);
    setSelectedTransactionType(null);
    setDialogLotMultiplier(1);
    setDialogHistorical(false);
    setDialogHistDate('');
    setDialogHistTime('');
    setDialogHistLtp('');
  }, [orderDialogData, dialogLotMultiplier, selectedTransactionType, dialogHistorical, dialogHistDate, dialogHistTime, dialogHistLtp, selectedInstruments, addToBasket]);

  // Function to scroll to ATM for Instrument 1
  const scrollToATM1 = useCallback(() => {
    if (data1.length > 0 && atmStrikes[0] > 0 && gridRef1.current) {
      const atmStrike = atmStrikes[0];
      let closestIndex = 0;
      let minDiff = Math.abs(data1[0].strike_price - atmStrike);

      data1.forEach((row, index) => {
        const diff = Math.abs(row.strike_price - atmStrike);
        if (diff < minDiff) {
          minDiff = diff;
          closestIndex = index;
        }
      });

      atmRowIndex1.current = closestIndex;
      console.log('RatioSpreadAnalyzer - [Inst1] Scrolling to ATM:', atmStrike, 'at row:', closestIndex);

      isAutoScrolling1.current = true;
      setTimeout(() => {
        if (gridRef1.current?.scrollTo) {
          gridRef1.current.scrollTo(0, closestIndex, 'vertical', 0, 0, {
            vAlign: 'center',
          });
        }
        setTimeout(() => {
          isAutoScrolling1.current = false;
        }, 500);
      }, 100);
    }
  }, [data1, atmStrikes]);

  // Scroll to ATM strike for Instrument 1 on initial load
  useEffect(() => {
    if (data1.length > 0 && atmStrikes[0] > 0 && !hasManuallyScrolled1.current) {
      scrollToATM1();
    }
  }, [data1, atmStrikes, scrollToATM1]);

  // Function to scroll to ATM for Instrument 2
  const scrollToATM2 = useCallback(() => {
    if (data2.length > 0 && atmStrikes[1] > 0 && gridRef2.current) {
      const atmStrike = atmStrikes[1];
      let closestIndex = 0;
      let minDiff = Math.abs(data2[0].strike_price - atmStrike);

      data2.forEach((row, index) => {
        const diff = Math.abs(row.strike_price - atmStrike);
        if (diff < minDiff) {
          minDiff = diff;
          closestIndex = index;
        }
      });

      atmRowIndex2.current = closestIndex;
      console.log('RatioSpreadAnalyzer - [Inst2] Scrolling to ATM:', atmStrike, 'at row:', closestIndex);

      isAutoScrolling2.current = true;
      setTimeout(() => {
        if (gridRef2.current?.scrollTo) {
          gridRef2.current.scrollTo(0, closestIndex, 'vertical', 0, 0, {
            vAlign: 'center',
          });
        }
        setTimeout(() => {
          isAutoScrolling2.current = false;
        }, 500);
      }, 100);
    }
  }, [data2, atmStrikes]);

  // Scroll to ATM strike for Instrument 2 on initial load
  useEffect(() => {
    if (data2.length > 0 && atmStrikes[1] > 0 && !hasManuallyScrolled2.current) {
      scrollToATM2();
    }
  }, [data2, atmStrikes, scrollToATM2]);

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: '100vh',
      background: bgColor,
      paddingTop: '50px'
    }}>
      {/* ── Auth Token Modal ── */}
      {showTokenModal && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9000,
          background: 'rgba(0,0,0,0.75)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <div style={{
            background: theme === 'dark' ? '#18181b' : '#ffffff',
            border: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.12)'}`,
            borderRadius: '14px',
            padding: '32px',
            width: '460px',
            maxWidth: '94vw',
            boxShadow: '0 24px 64px rgba(0,0,0,0.6)',
            fontFamily: 'Inter, -apple-system, sans-serif',
          }}>
            {/* Header */}
            <div style={{ marginBottom: '24px' }}>
              <div style={{ fontSize: '18px', fontWeight: '700', color: theme === 'dark' ? '#f1f5f9' : '#111827', marginBottom: '6px' }}>
                Connect to AlphaHedge Server
              </div>
              <div style={{ fontSize: '13px', color: theme === 'dark' ? '#6b7280' : '#9ca3af', lineHeight: '1.5' }}>
                Enter your AlphaHedge Server access token to enable live market data. This will be saved for your current browser session.
              </div>
            </div>

            {/* Token input */}
            <div style={{ marginBottom: '8px' }}>
              <label style={{ fontSize: '12px', fontWeight: '600', color: theme === 'dark' ? '#9ca3af' : '#6b7280', display: 'block', marginBottom: '6px', letterSpacing: '0.4px', textTransform: 'uppercase' }}>
                Access Token
              </label>
              <textarea
                rows={3}
                placeholder="Paste your AlphaHedge Server access token here..."
                value={tokenInput}
                onChange={e => setTokenInput(e.target.value)}
                style={{
                  width: '100%', boxSizing: 'border-box',
                  background: theme === 'dark' ? '#0f0f12' : '#f9fafb',
                  border: `1.5px solid ${tokenInput.length > 10 ? 'rgba(59,130,246,0.5)' : (theme === 'dark' ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.15)')}`,
                  borderRadius: '8px',
                  padding: '10px 12px',
                  fontSize: '12px',
                  fontFamily: 'monospace',
                  color: theme === 'dark' ? '#e2e8f0' : '#111827',
                  resize: 'none',
                  outline: 'none',
                  lineHeight: '1.6',
                  transition: 'border-color 0.15s',
                }}
                autoFocus
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && tokenInput.trim().length > 10) {
                    e.preventDefault();
                    const token = tokenInput.trim();
                    sessionStorage.setItem(SESSION_TOKEN_KEY, token);
                    setUpstoxToken(token);
                    setShowTokenModal(false);
                    setTokenInput('');
                  }
                }}
              />
              <div style={{ fontSize: '11px', color: theme === 'dark' ? '#4b5563' : '#9ca3af', marginTop: '5px' }}>
                Press Enter or click Connect to save for this session
              </div>
            </div>

            {/* Buttons */}
            <div style={{ display: 'flex', gap: '10px', marginTop: '20px' }}>
              <button
                onClick={() => {
                  const token = tokenInput.trim();
                  if (token.length < 10) return;
                  sessionStorage.setItem(SESSION_TOKEN_KEY, token);
                  setUpstoxToken(token);
                  setShowTokenModal(false);
                  setTokenInput('');
                }}
                disabled={tokenInput.trim().length < 10}
                style={{
                  flex: 1, padding: '11px',
                  background: tokenInput.trim().length >= 10 ? '#2563eb' : 'rgba(37,99,235,0.3)',
                  border: 'none', borderRadius: '8px',
                  color: '#fff', fontSize: '14px', fontWeight: '700',
                  cursor: tokenInput.trim().length >= 10 ? 'pointer' : 'not-allowed',
                  transition: 'background 0.15s',
                }}
              >
                Connect
              </button>
              <button
                onClick={() => setShowTokenModal(false)}
                style={{
                  padding: '11px 20px',
                  background: 'transparent',
                  border: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.12)'}`,
                  borderRadius: '8px',
                  color: theme === 'dark' ? '#6b7280' : '#9ca3af',
                  fontSize: '13px', fontWeight: '600',
                  cursor: 'pointer',
                }}
              >
                Skip
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header Controls - Compact Figma Style */}
      <div style={{
        padding: '0 1.25rem',
        height: '46px',
        background: theme === 'dark' ? '#111111' : '#ffffff',
        borderBottom: `1px solid ${cardBorder}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '0.75rem',
      }}>
        {/* Left Section: Title + Instruments Selection */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.875rem', flex: 1 }}>
          {/* Title */}
          <h2 style={{
            margin: 0,
            fontSize: '12px',
            fontWeight: '700',
            color: theme === 'dark' ? '#9ca3af' : '#6b7280',
            whiteSpace: 'nowrap',
            textTransform: 'uppercase',
            letterSpacing: '0.06em',
          }}>
            Ratio Spread
          </h2>

          {/* Vertical Divider */}
          <div style={{ width: '1px', height: '24px', background: cardBorder }} />

          {/* Instrument 1 Group */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <select
              value={selectedInstruments[0]?.instrumentKey || ''}
              onChange={(e) => handleInstrumentChange(0, e.target.value)}
              style={{
                padding: '6px 28px 6px 10px',
                background: inputBg,
                border: `1px solid ${inputBorder}`,
                borderRadius: '6px',
                color: textColor,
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
              <option value="">Select</option>
              {instruments.map((inst) => (
                <option key={inst.instrument_key} value={inst.instrument_key}>
                  {getDisplayName(inst.instrument_key)}
                </option>
              ))}
            </select>
            <select
              value={selectedInstruments[0]?.expiries[0] || ''}
              onChange={(e) => handleExpiryChange(0, 0, e.target.value)}
              disabled={!selectedInstruments[0]?.instrumentKey}
              style={{
                padding: '6px 28px 6px 10px',
                background: inputBg,
                border: `1px solid ${inputBorder}`,
                borderRadius: '6px',
                color: textColor,
                fontSize: '12px',
                fontWeight: '500',
                cursor: 'pointer',
                outline: 'none',
                minWidth: '100px',
                opacity: !selectedInstruments[0]?.instrumentKey ? 0.5 : 1,
                appearance: 'none',
                WebkitAppearance: 'none',
                MozAppearance: 'none' as never,
                backgroundImage: `url("data:image/svg+xml,%3Csvg width='12' height='12' viewBox='0 0 12 12' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M3 5L6 8L9 5' stroke='${encodeURIComponent(subtleTextColor)}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'right 8px center'
              }}
            >
              <option value="">Expiry 1</option>
              {(availableExpiries[selectedInstruments[0]?.instrumentKey] || []).map((expiry) => (
                <option key={expiry} value={expiry}>{expiry}</option>
              ))}
            </select>
            <select
              value={selectedInstruments[0]?.expiries[1] || ''}
              onChange={(e) => handleExpiryChange(0, 1, e.target.value)}
              disabled={!selectedInstruments[0]?.instrumentKey}
              style={{
                padding: '6px 28px 6px 10px',
                background: inputBg,
                border: `1px solid ${inputBorder}`,
                borderRadius: '6px',
                color: textColor,
                fontSize: '12px',
                fontWeight: '500',
                cursor: 'pointer',
                outline: 'none',
                minWidth: '100px',
                opacity: !selectedInstruments[0]?.instrumentKey ? 0.5 : 1,
                appearance: 'none',
                WebkitAppearance: 'none',
                MozAppearance: 'none' as never,
                backgroundImage: `url("data:image/svg+xml,%3Csvg width='12' height='12' viewBox='0 0 12 12' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M3 5L6 8L9 5' stroke='${encodeURIComponent(subtleTextColor)}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'right 8px center'
              }}
            >
              <option value="">Expiry 2</option>
              {(availableExpiries[selectedInstruments[0]?.instrumentKey] || []).map((expiry) => (
                <option key={expiry} value={expiry}>{expiry}</option>
              ))}
            </select>
            {spotLTPs[selectedInstruments[0]?.instrumentKey] > 0 && (
              <div style={{
                padding: '6px 10px',
                background: 'rgba(59, 130, 246, 0.12)',
                borderRadius: '6px',
                border: '1px solid rgba(59, 130, 246, 0.25)',
                fontSize: '12px',
                color: '#3b82f6',
                fontWeight: '600',
                minWidth: '70px',
                textAlign: 'center'
              }}>
                {spotLTPs[selectedInstruments[0]?.instrumentKey].toFixed(2)}
              </div>
            )}
          </div>

          {/* Vertical Divider */}
          <div style={{ width: '1px', height: '24px', background: cardBorder }} />

          {/* Instrument 2 Group */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <select
              value={selectedInstruments[1]?.instrumentKey || ''}
              onChange={(e) => handleInstrumentChange(1, e.target.value)}
              style={{
                padding: '6px 28px 6px 10px',
                background: inputBg,
                border: `1px solid ${inputBorder}`,
                borderRadius: '6px',
                color: textColor,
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
              <option value="">Select</option>
              {instruments.map((inst) => (
                <option key={inst.instrument_key} value={inst.instrument_key}>
                  {getDisplayName(inst.instrument_key)}
                </option>
              ))}
            </select>
            <select
              value={selectedInstruments[1]?.expiries[0] || ''}
              onChange={(e) => handleExpiryChange(1, 0, e.target.value)}
              disabled={!selectedInstruments[1]?.instrumentKey}
              style={{
                padding: '6px 28px 6px 10px',
                background: inputBg,
                border: `1px solid ${inputBorder}`,
                borderRadius: '6px',
                color: textColor,
                fontSize: '12px',
                fontWeight: '500',
                cursor: 'pointer',
                outline: 'none',
                minWidth: '100px',
                opacity: !selectedInstruments[1]?.instrumentKey ? 0.5 : 1,
                appearance: 'none',
                WebkitAppearance: 'none',
                MozAppearance: 'none' as never,
                backgroundImage: `url("data:image/svg+xml,%3Csvg width='12' height='12' viewBox='0 0 12 12' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M3 5L6 8L9 5' stroke='${encodeURIComponent(subtleTextColor)}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'right 8px center'
              }}
            >
              <option value="">Expiry 1</option>
              {(availableExpiries[selectedInstruments[1]?.instrumentKey] || []).map((expiry) => (
                <option key={expiry} value={expiry}>{expiry}</option>
              ))}
            </select>
            <select
              value={selectedInstruments[1]?.expiries[1] || ''}
              onChange={(e) => handleExpiryChange(1, 1, e.target.value)}
              disabled={!selectedInstruments[1]?.instrumentKey}
              style={{
                padding: '6px 28px 6px 10px',
                background: inputBg,
                border: `1px solid ${inputBorder}`,
                borderRadius: '6px',
                color: textColor,
                fontSize: '12px',
                fontWeight: '500',
                cursor: 'pointer',
                outline: 'none',
                minWidth: '100px',
                opacity: !selectedInstruments[1]?.instrumentKey ? 0.5 : 1,
                appearance: 'none',
                WebkitAppearance: 'none',
                MozAppearance: 'none' as never,
                backgroundImage: `url("data:image/svg+xml,%3Csvg width='12' height='12' viewBox='0 0 12 12' fill='none' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M3 5L6 8L9 5' stroke='${encodeURIComponent(subtleTextColor)}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E")`,
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'right 8px center'
              }}
            >
              <option value="">Expiry 2</option>
              {(availableExpiries[selectedInstruments[1]?.instrumentKey] || []).map((expiry) => (
                <option key={expiry} value={expiry}>{expiry}</option>
              ))}
            </select>
            {spotLTPs[selectedInstruments[1]?.instrumentKey] > 0 && (
              <div style={{
                padding: '6px 10px',
                background: 'rgba(59, 130, 246, 0.12)',
                borderRadius: '6px',
                border: '1px solid rgba(59, 130, 246, 0.25)',
                fontSize: '12px',
                color: '#3b82f6',
                fontWeight: '600',
                minWidth: '70px',
                textAlign: 'center'
              }}>
                {spotLTPs[selectedInstruments[1]?.instrumentKey].toFixed(2)}
              </div>
            )}
          </div>
        </div>

        {/* Right Section: Status + MTM Button */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          {/* Connection Status */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.35rem',
            padding: '6px 10px',
            background: 'rgba(255, 255, 255, 0.02)',
            borderRadius: '6px',
            border: `1px solid ${cardBorder}`
          }}>
            <div style={{
              width: '6px',
              height: '6px',
              borderRadius: '50%',
              background: isConnected ? '#34c759' : '#ff3b30',
              boxShadow: isConnected ? '0 0 6px rgba(52, 199, 89, 0.6)' : '0 0 6px rgba(255, 59, 48, 0.6)'
            }} />
            <span style={{ fontSize: '11px', color: isConnected ? '#34c759' : '#ff3b30', fontWeight: '500' }}>
              {isConnected ? 'Live' : 'Offline'}
            </span>
          </div>

          {/* Token button — shows key icon, opens modal to change token */}
          <button
            onClick={() => { setTokenInput(upstoxToken); setShowTokenModal(true); }}
            title={upstoxToken ? 'Token active — click to change' : 'No token — click to set'}
            style={{
              display: 'flex', alignItems: 'center', gap: '5px',
              padding: '6px 10px',
              background: 'transparent',
              border: `1px solid ${upstoxToken ? 'rgba(59,130,246,0.35)' : 'rgba(239,68,68,0.4)'}`,
              borderRadius: '6px',
              color: upstoxToken ? '#3b82f6' : '#ef4444',
              fontSize: '11px', fontWeight: '600',
              cursor: 'pointer', transition: 'all 0.15s',
            }}
            onMouseEnter={e => { e.currentTarget.style.background = upstoxToken ? 'rgba(59,130,246,0.08)' : 'rgba(239,68,68,0.08)'; }}
            onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
          >
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
              <circle cx="4.5" cy="4.5" r="2.5" stroke="currentColor" strokeWidth="1.3"/>
              <path d="M6.5 6.5L10 10" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
              <path d="M8 9.5H10M9 8.5V10.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round"/>
            </svg>
            {upstoxToken ? 'Token' : 'Set Token'}
          </button>

          {/* Debug Status - Compact */}
          {instruments.length > 0 && (
            <div style={{
              padding: '6px 10px',
              background: 'rgba(34, 197, 94, 0.08)',
              border: '1px solid rgba(34, 197, 94, 0.25)',
              borderRadius: '6px',
              fontSize: '11px',
              color: '#22c55e',
              fontWeight: '500'
            }}>
              {instruments.length} inst
            </div>
          )}

          {/* MTM Analyzer Button */}
          <button
            onClick={() => setShowMTMAnalyzer(!showMTMAnalyzer)}
            style={{
              padding: '7px 14px',
              background: showMTMAnalyzer ? '#059669' : 'transparent',
              border: `1.5px solid ${showMTMAnalyzer ? '#059669' : 'rgba(16,185,129,0.45)'}`,
              borderRadius: '7px',
              color: showMTMAnalyzer ? '#ffffff' : '#10b981',
              fontSize: '12px',
              fontWeight: '600',
              letterSpacing: '0.3px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              transition: 'all 0.15s ease',
              boxShadow: showMTMAnalyzer ? '0 2px 10px rgba(5,150,105,0.35)' : 'none',
            }}
            onMouseEnter={(e) => {
              if (!showMTMAnalyzer) {
                e.currentTarget.style.background = 'rgba(16,185,129,0.1)';
                e.currentTarget.style.borderColor = 'rgba(16,185,129,0.7)';
              }
            }}
            onMouseLeave={(e) => {
              if (!showMTMAnalyzer) {
                e.currentTarget.style.background = 'transparent';
                e.currentTarget.style.borderColor = 'rgba(16,185,129,0.45)';
              }
            }}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
              <rect x="1" y="7" width="2.5" height="6" rx="1" fill="currentColor" opacity="0.7"/>
              <rect x="5.25" y="4" width="2.5" height="9" rx="1" fill="currentColor" opacity="0.85"/>
              <rect x="9.5" y="1" width="2.5" height="12" rx="1" fill="currentColor"/>
            </svg>
            MTM
          </button>

          {/* Basket Order Button */}
          <button
            onClick={() => setShowBasket(!showBasket)}
            style={{
              padding: '7px 14px',
              background: showBasket ? '#2563eb' : 'transparent',
              border: `1.5px solid ${showBasket ? '#2563eb' : 'rgba(59,130,246,0.45)'}`,
              borderRadius: '7px',
              color: showBasket ? '#ffffff' : '#3b82f6',
              fontSize: '12px',
              fontWeight: '600',
              letterSpacing: '0.3px',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              transition: 'all 0.15s ease',
              boxShadow: showBasket ? '0 2px 10px rgba(37,99,235,0.35)' : 'none',
              position: 'relative',
            }}
            onMouseEnter={(e) => {
              if (!showBasket) {
                e.currentTarget.style.background = 'rgba(59,130,246,0.1)';
                e.currentTarget.style.borderColor = 'rgba(59,130,246,0.7)';
              }
            }}
            onMouseLeave={(e) => {
              if (!showBasket) {
                e.currentTarget.style.background = 'transparent';
                e.currentTarget.style.borderColor = 'rgba(59,130,246,0.45)';
              }
            }}
          >
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path d="M2 3.5h10l-1.2 5.5a1 1 0 01-.98.8H4.18a1 1 0 01-.98-.8L2 3.5z" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinejoin="round"/>
              <path d="M1 2h1.5l.5 1.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
              <circle cx="5" cy="12" r="0.8" fill="currentColor"/>
              <circle cx="9" cy="12" r="0.8" fill="currentColor"/>
            </svg>
            Basket
            {basketItems.filter(i => i.status === 'PENDING').length > 0 && (
              <span style={{
                background: '#ef4444',
                color: '#fff',
                fontSize: '10px',
                fontWeight: '700',
                borderRadius: '9px',
                padding: '1px 5px',
                minWidth: '16px',
                textAlign: 'center',
                lineHeight: '14px',
              }}>
                {basketItems.filter(i => i.status === 'PENDING').length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Main Content Area with Resizable Panels */}
      <div style={{ flex: 1, position: 'relative', padding: '0 1.5rem', overflow: 'hidden' }}>
        <Group orientation="vertical">
          {/* Top Panel - Tables */}
          <Panel defaultSize={showMTMAnalyzer ? 50 : 100} minSize={30}>
            {/* Data Grid - Two Separate Tables Side by Side */}
            <div style={{ height: '100%', display: 'flex', gap: '1rem' }}>
        {/* Instrument 1 Table */}
        <div style={{ flex: 1, position: 'relative', display: 'flex', flexDirection: 'column' }}>
          <h3 style={{
            margin: '0 0 0.5rem 0',
            fontSize: '14px',
            fontWeight: '600',
            color: textColor,
            padding: '0.5rem',
            background: cardBg,
            borderRadius: '6px 6px 0 0',
            border: `1px solid ${cardBorder}`,
            borderBottom: 'none'
          }}>
            {selectedInstruments[0]?.instrumentKey ? getDisplayName(selectedInstruments[0].instrumentKey) : 'Instrument 1'}
          </h3>
          <div style={{ position: 'relative', flex: 1 }}>
          {data1.length > 0 ? (
            <>
            <DataEditor
              ref={gridRef1}
              getCellContent={getCellContent1}
              columns={columns1}
              rows={data1.length}
              width="100%"
              height="100%"
              onVisibleRegionChanged={handleScroll1}
              onCellClicked={handleCellClick1}
              drawCell={drawCell1}
              theme={{
                accentColor: '#3b82f6',
                accentLight: 'rgba(59, 130, 246, 0.1)',
                textDark: textColor,
                textMedium: subtleTextColor,
                textLight: subtleTextColor,
                textBubble: textColor,
                bgIconHeader: theme === 'light' ? '#e5e7eb' : '#1f2937',
                fgIconHeader: theme === 'light' ? '#4b5563' : '#ffffff',
                textHeader: theme === 'light' ? '#000000' : '#ffffff',
                textHeaderSelected: theme === 'light' ? '#000000' : '#ffffff',
                textGroupHeader: theme === 'light' ? '#000000' : '#ffffff',
                bgCell: theme === 'light' ? '#ffffff' : '#0a0a0a',
                bgCellMedium: theme === 'light' ? '#f8f9fa' : '#111111',
                bgHeader: theme === 'light' ? '#f1f5f9' : '#1a1a1a',
                bgHeaderHasFocus: theme === 'light' ? '#e2e8f0' : '#1e1e1e',
                bgHeaderHovered: theme === 'light' ? '#e2e8f0' : '#1e1e1e',
                borderColor: cardBorder,
                horizontalBorderColor: cardBorder,
                fontFamily: 'Inter, system-ui, sans-serif',
                headerFontStyle: '600 13px',
                baseFontStyle: '13px',
                editorFontSize: '13px',
              }}
              smoothScrollX={true}
              smoothScrollY={true}
              rowMarkers="none"
              getCellsForSelection={true}
            />
            {/* Move to ATM Button for Instrument 1 */}
            {atmStrikes[0] > 0 && hasManuallyScrolled1.current && (
              <button
                onClick={() => {
                  hasManuallyScrolled1.current = false;
                  scrollToATM1();
                }}
                style={{
                  position: 'absolute',
                  bottom: '1rem',
                  right: '1rem',
                  padding: '0.75rem 1.25rem',
                  background: 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)',
                  border: 'none',
                  borderRadius: '8px',
                  color: '#ffffff',
                  fontSize: '13px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  boxShadow: '0 4px 12px rgba(245, 158, 11, 0.4)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  zIndex: 100,
                  transition: 'all 0.2s ease',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.transform = 'translateY(-2px)';
                  e.currentTarget.style.boxShadow = '0 6px 16px rgba(245, 158, 11, 0.5)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.transform = 'translateY(0)';
                  e.currentTarget.style.boxShadow = '0 4px 12px rgba(245, 158, 11, 0.4)';
                }}
              >
                <span style={{ fontSize: '16px' }}>🎯</span>
                Move to ATM ({atmStrikes[0]})
              </button>
            )}
            </>
          ) : (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: '100%',
              color: subtleTextColor,
              fontSize: '13px',
              background: cardBg,
              border: `1px solid ${cardBorder}`,
              borderRadius: '0 0 6px 6px'
            }}>
              Select instrument and expiry
            </div>
          )}
          </div>
        </div>

        {/* Instrument 2 Table */}
        <div style={{ flex: 1, position: 'relative', display: 'flex', flexDirection: 'column' }}>
          <h3 style={{
            margin: '0 0 0.5rem 0',
            fontSize: '14px',
            fontWeight: '600',
            color: textColor,
            padding: '0.5rem',
            background: cardBg,
            borderRadius: '6px 6px 0 0',
            border: `1px solid ${cardBorder}`,
            borderBottom: 'none'
          }}>
            {selectedInstruments[1]?.instrumentKey ? getDisplayName(selectedInstruments[1].instrumentKey) : 'Instrument 2'}
          </h3>
          <div style={{ position: 'relative', flex: 1 }}>
          {data2.length > 0 ? (
            <>
            <DataEditor
              ref={gridRef2}
              getCellContent={getCellContent2}
              columns={columns2}
              rows={data2.length}
              width="100%"
              height="100%"
              onVisibleRegionChanged={handleScroll2}
              onCellClicked={handleCellClick2}
              drawCell={drawCell2}
              theme={{
                accentColor: '#10b981',
                accentLight: 'rgba(16, 185, 129, 0.1)',
                textDark: textColor,
                textMedium: subtleTextColor,
                textLight: subtleTextColor,
                textBubble: textColor,
                bgIconHeader: theme === 'light' ? '#e5e7eb' : '#1f2937',
                fgIconHeader: theme === 'light' ? '#4b5563' : '#ffffff',
                textHeader: theme === 'light' ? '#000000' : '#ffffff',
                textHeaderSelected: theme === 'light' ? '#000000' : '#ffffff',
                textGroupHeader: theme === 'light' ? '#000000' : '#ffffff',
                bgCell: theme === 'light' ? '#ffffff' : '#0a0a0a',
                bgCellMedium: theme === 'light' ? '#f8f9fa' : '#111111',
                bgHeader: theme === 'light' ? '#f1f5f9' : '#1a1a1a',
                bgHeaderHasFocus: theme === 'light' ? '#e2e8f0' : '#1e1e1e',
                bgHeaderHovered: theme === 'light' ? '#e2e8f0' : '#1e1e1e',
                borderColor: cardBorder,
                horizontalBorderColor: cardBorder,
                fontFamily: 'Inter, system-ui, sans-serif',
                headerFontStyle: '600 13px',
                baseFontStyle: '13px',
                editorFontSize: '13px',
              }}
              smoothScrollX={true}
              smoothScrollY={true}
              rowMarkers="none"
              getCellsForSelection={true}
            />
            {/* Move to ATM Button for Instrument 2 */}
            {atmStrikes[1] > 0 && hasManuallyScrolled2.current && (
              <button
                onClick={() => {
                  hasManuallyScrolled2.current = false;
                  scrollToATM2();
                }}
                style={{
                  position: 'absolute',
                  bottom: '1rem',
                  right: '1rem',
                  padding: '0.75rem 1.25rem',
                  background: 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)',
                  border: 'none',
                  borderRadius: '8px',
                  color: '#ffffff',
                  fontSize: '13px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  boxShadow: '0 4px 12px rgba(245, 158, 11, 0.4)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  zIndex: 100,
                  transition: 'all 0.2s ease',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.transform = 'translateY(-2px)';
                  e.currentTarget.style.boxShadow = '0 6px 16px rgba(245, 158, 11, 0.5)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.transform = 'translateY(0)';
                  e.currentTarget.style.boxShadow = '0 4px 12px rgba(245, 158, 11, 0.4)';
                }}
              >
                <span style={{ fontSize: '16px' }}>🎯</span>
                Move to ATM ({atmStrikes[1]})
              </button>
            )}
            </>
          ) : (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: '100%',
              color: subtleTextColor,
              fontSize: '13px',
              background: cardBg,
              border: `1px solid ${cardBorder}`,
              borderRadius: '0 0 6px 6px'
            }}>
              Select instrument and expiry
            </div>
          )}
          </div>
        </div>
            </div>
          </Panel>

          {/* MTMAnalyzer — always mounted so toast notifications fire even when panel is hidden */}
          {!showMTMAnalyzer && (
            <div style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden', pointerEvents: 'none' }}>
              <MTMAnalyzer
                theme={theme}
                isOpen={false}
                onClose={() => setShowMTMAnalyzer(false)}
                orderData={mtmOrderData}
                embedded={true}
                onOpenChart={() => setShowMTMChart(true)}
                onPositionsChange={setMtmPositions}
                onAllPositionsChange={setAllMtmPositions}
                onOrderProcessed={() => setMtmOrderData(null)}
                externalPositions={pendingExternal}
                onExternalPositionsConsumed={() => setPendingExternal(null)}
                onStrategyCountChange={setMtmStrategyCount}
                onStrategyNameChange={setMtmStrategyName}
                spotInstrumentKeys={selectedInstruments.map(i => i.instrumentKey).filter(Boolean)}
                onExitEvent={(e) => setMtmExitEvents(prev => { const next = [...prev]; if (e) { next[e.tabIdx] = { timestamp: e.timestamp, kind: e.kind, ...(e.slAmount ? { slAmount: e.slAmount } : {}) }; } else { next.fill(null); } return next; })}
                onActiveStrategyChange={setMtmActiveStrategy}
              />
            </div>
          )}

          {/* Resize Handle */}
          {showMTMAnalyzer && (
            <>
              <Separator style={{
                height: '8px',
                background: theme === 'light' ? '#e5e7eb' : '#374151',
                cursor: 'row-resize',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                position: 'relative',
                transition: 'background 0.2s ease'
              }}>
                <div style={{
                  width: '40px',
                  height: '4px',
                  background: theme === 'light' ? '#9ca3af' : '#6b7280',
                  borderRadius: '2px'
                }} />
              </Separator>

              {/* Bottom Panel - MTM Analyzer + Chart */}
              <Panel defaultSize={50} minSize={20}>
                <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                  <Group orientation="horizontal">
                    {/* Left: MTM Analyzer */}
                    <Panel defaultSize={showMTMChart ? 50 : 100} minSize={30}>
                      <div style={{ height: '100%', overflow: 'auto' }}>
                        <MTMAnalyzer
                          theme={theme}
                          isOpen={true}
                          onClose={() => {
                            setShowMTMAnalyzer(false);
                          }}
                          orderData={mtmOrderData}
                          embedded={true}
                          onOpenChart={() => setShowMTMChart(true)}
                          onPositionsChange={setMtmPositions}
                          onAllPositionsChange={setAllMtmPositions}
                          onOrderProcessed={() => setMtmOrderData(null)}
                          externalPositions={pendingExternal}
                          onExternalPositionsConsumed={() => setPendingExternal(null)}
                          onStrategyCountChange={setMtmStrategyCount}
                          onStrategyNameChange={setMtmStrategyName}
                          spotInstrumentKeys={selectedInstruments.map(i => i.instrumentKey).filter(Boolean)}
                          onExitEvent={(e) => setMtmExitEvents(prev => { const next = [...prev]; if (e) { next[e.tabIdx] = { timestamp: e.timestamp, kind: e.kind, ...(e.slAmount ? { slAmount: e.slAmount } : {}) }; } else { next.fill(null); } return next; })}
                          onActiveStrategyChange={setMtmActiveStrategy}
                        />
                      </div>
                    </Panel>

                    {/* Conditional Vertical Resize Handle and Chart */}
                    {showMTMChart && (
                      <>
                        {/* Vertical Resize Handle */}
                        <Separator style={{
                          width: '8px',
                          background: theme === 'light' ? '#e5e7eb' : '#374151',
                          cursor: 'col-resize',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          transition: 'background 0.2s ease'
                        }}>
                          <div style={{
                            width: '4px',
                            height: '40px',
                            background: theme === 'light' ? '#9ca3af' : '#6b7280',
                            borderRadius: '2px'
                          }} />
                        </Separator>

                        {/* Right: Chart */}
                        <Panel defaultSize={50} minSize={30}>
                          <div style={{ height: '100%', overflow: 'hidden', position: 'relative' }}>
                            {/* Close button for chart */}
                            <button
                              onClick={() => setShowMTMChart(false)}
                              style={{
                                position: 'absolute',
                                top: '10px',
                                right: '10px',
                                zIndex: 10,
                                background: 'rgba(239, 68, 68, 0.9)',
                                border: 'none',
                                borderRadius: '6px',
                                color: '#ffffff',
                                padding: '6px 12px',
                                fontSize: '12px',
                                fontWeight: '600',
                                cursor: 'pointer',
                                display: 'flex',
                                alignItems: 'center',
                                gap: '4px',
                                boxShadow: '0 2px 8px rgba(0, 0, 0, 0.3)',
                                transition: 'all 0.2s ease'
                              }}
                              onMouseEnter={(e) => {
                                e.currentTarget.style.background = 'rgba(220, 38, 38, 1)';
                                e.currentTarget.style.transform = 'scale(1.05)';
                              }}
                              onMouseLeave={(e) => {
                                e.currentTarget.style.background = 'rgba(239, 68, 68, 0.9)';
                                e.currentTarget.style.transform = 'scale(1)';
                              }}
                            >
                              ✕ Close Chart
                            </button>
                            <MTMChart strategyId={mtmActiveStrategy} positions={mtmPositions} theme={theme} embedded={true} strategyName={mtmStrategyName} exitEvent={mtmExitEvents[mtmActiveStrategy] ?? undefined} />
                          </div>
                        </Panel>
                      </>
                    )}
                  </Group>
                </div>
              </Panel>
            </>
          )}
        </Group>
      </div>

      {/* Last Update Footer */}
      {lastUpdate && (
        <div style={{
          padding: '0.5rem 1.5rem',
          background: cardBg,
          borderTop: `1px solid ${cardBorder}`,
          fontSize: '11px',
          color: subtleTextColor,
          textAlign: 'center'
        }}>
          Last updated: {lastUpdate.toLocaleTimeString()}
        </div>
      )}

      {/* Order Dialog */}
      {showOrderDialog && orderDialogData && (
        <div style={{
          position: 'fixed',
          top: 0, left: 0, right: 0, bottom: 0,
          background: 'rgba(0,0,0,0.72)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          backdropFilter: 'blur(3px)',
        }}>
          <div style={{
            background: theme === 'light' ? '#ffffff' : '#111114',
            borderRadius: '14px',
            width: '390px',
            boxShadow: '0 24px 64px rgba(0,0,0,0.6)',
            border: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.1)'}`,
            fontFamily: 'Inter, -apple-system, sans-serif',
            overflow: 'hidden',
          }}>

            {/* ── Broker-style colour band at top ── */}
            <div style={{
              height: '4px',
              background: selectedTransactionType === 'SELL'
                ? 'linear-gradient(90deg,#ef4444,#dc2626)'
                : selectedTransactionType === 'BUY'
                  ? 'linear-gradient(90deg,#10b981,#059669)'
                  : 'linear-gradient(90deg,#3b82f6,#6366f1)',
              transition: 'background 0.25s ease',
            }} />

            {/* ── Header: instrument chip + close ── */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '14px 16px 10px',
              borderBottom: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)'}`,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {/* Instrument badge */}
                <span style={{
                  background: theme === 'dark' ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)',
                  border: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)'}`,
                  borderRadius: '6px',
                  padding: '3px 8px',
                  fontSize: '13px',
                  fontWeight: '700',
                  color: textColor,
                  letterSpacing: '0.3px',
                }}>
                  {orderDialogData.instrument}
                </span>
                {/* Strike badge */}
                <span style={{
                  fontSize: '16px', fontWeight: '700', color: textColor,
                }}>
                  {orderDialogData.strike}
                </span>
                {/* CE/PE chip */}
                <span style={{
                  background: orderDialogData.optionType === 'CE'
                    ? 'rgba(59,130,246,0.15)' : 'rgba(239,68,68,0.15)',
                  border: `1px solid ${orderDialogData.optionType === 'CE' ? 'rgba(59,130,246,0.4)' : 'rgba(239,68,68,0.4)'}`,
                  borderRadius: '5px',
                  padding: '2px 7px',
                  fontSize: '12px',
                  fontWeight: '700',
                  color: orderDialogData.optionType === 'CE' ? '#3b82f6' : '#ef4444',
                  letterSpacing: '0.5px',
                }}>
                  {orderDialogData.optionType === 'CE' ? 'CALL' : 'PUT'}
                </span>
              </div>
              {/* Close X */}
              <button
                onClick={() => { setShowOrderDialog(false); setOrderDialogData(null); setDialogLotMultiplier(1); setSelectedTransactionType(null); setDialogHistorical(false); setDialogHistDate(''); setDialogHistTime(''); setDialogHistLtp(''); }}
                style={{
                  width: '26px', height: '26px', borderRadius: '6px',
                  background: 'transparent',
                  border: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)'}`,
                  color: subtleTextColor, fontSize: '14px', cursor: 'pointer',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  transition: 'all 0.15s',
                }}
                onMouseEnter={e => { e.currentTarget.style.background = 'rgba(239,68,68,0.12)'; e.currentTarget.style.color = '#ef4444'; e.currentTarget.style.borderColor = 'rgba(239,68,68,0.3)'; }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = subtleTextColor; e.currentTarget.style.borderColor = theme === 'dark' ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)'; }}
              >✕</button>
            </div>

            {/* ── Expiry + LTP row ── */}
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '10px 16px',
              borderBottom: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)'}`,
            }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                <span style={{ fontSize: '10px', color: subtleTextColor, textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: '600' }}>Expiry</span>
                <span style={{ fontSize: '13px', fontWeight: '600', color: textColor }}>{orderDialogData.expiry}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', alignItems: 'flex-end' }}>
                <span style={{ fontSize: '10px', color: subtleTextColor, textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: '600' }}>LTP</span>
                <span style={{ fontSize: '18px', fontWeight: '700', color: '#10b981', fontVariantNumeric: 'tabular-nums' }}>₹{orderDialogData.ltp.toFixed(2)}</span>
              </div>
            </div>

            {/* ── 5-level Order Book with depth bars ── */}
            {(() => {
              const md = marketData.get(orderDialogData.instrumentKey);
              const quotes = md?.bidAskQuote ?? [];
              const divider = theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)';

              // compute max qty across all 5 levels for bar scaling
              const maxQty = Math.max(
                1,
                ...quotes.slice(0, 5).flatMap(q => [
                  parseFloat(q?.bidQ ?? '0') || 0,
                  parseFloat(q?.askQ ?? '0') || 0,
                ])
              );

              return (
                <div style={{ borderBottom: `1px solid ${divider}` }}>
                  {/* Column headers */}
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 80px 8px 80px 1fr',
                    padding: '5px 12px 4px',
                    borderBottom: `1px solid ${divider}`,
                    background: theme === 'dark' ? 'rgba(255,255,255,0.02)' : 'rgba(0,0,0,0.02)',
                  }}>
                    <span style={{ fontSize: '10px', fontWeight: '700', color: '#10b981', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Qty</span>
                    <span style={{ fontSize: '10px', fontWeight: '700', color: '#10b981', textTransform: 'uppercase', letterSpacing: '0.4px', textAlign: 'right' }}>Bid</span>
                    <span />
                    <span style={{ fontSize: '10px', fontWeight: '700', color: '#ef4444', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Ask</span>
                    <span style={{ fontSize: '10px', fontWeight: '700', color: '#ef4444', textTransform: 'uppercase', letterSpacing: '0.4px', textAlign: 'right' }}>Qty</span>
                  </div>

                  {/* 5 depth rows */}
                  {Array.from({ length: 5 }).map((_, i) => {
                    const q = quotes[i];
                    const bidP = q?.bidP ?? 0;
                    const bidQRaw = parseFloat(q?.bidQ ?? '0') || 0;
                    const askP = q?.askP ?? 0;
                    const askQRaw = parseFloat(q?.askQ ?? '0') || 0;
                    const isTop = i === 0;

                    const bidBarPct = bidP > 0 ? Math.min(100, (bidQRaw / maxQty) * 100) : 0;
                    const askBarPct = askP > 0 ? Math.min(100, (askQRaw / maxQty) * 100) : 0;

                    const emptyColor = theme === 'dark' ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.2)';

                    return (
                      <div key={i} style={{
                        display: 'grid',
                        gridTemplateColumns: '1fr 80px 8px 80px 1fr',
                        borderBottom: i < 4 ? `1px solid ${divider}` : 'none',
                        alignItems: 'stretch',
                        height: '28px',
                      }}>

                        {/* ── Bid qty cell with bar growing from right ── */}
                        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', overflow: 'hidden' }}>
                          {/* depth bar */}
                          <div style={{
                            position: 'absolute', top: 0, right: 0,
                            height: '100%',
                            width: `${bidBarPct}%`,
                            background: isTop ? 'rgba(16,185,129,0.22)' : 'rgba(16,185,129,0.10)',
                            transition: 'width 0.2s ease',
                          }} />
                          <span style={{
                            position: 'relative', zIndex: 1,
                            fontSize: '12px', fontWeight: isTop ? '600' : '400',
                            color: bidP > 0 ? subtleTextColor : emptyColor,
                            fontVariantNumeric: 'tabular-nums',
                            paddingLeft: '12px',
                          }}>
                            {bidP > 0 ? (q?.bidQ ?? '—') : '—'}
                          </span>
                        </div>

                        {/* Bid price */}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', paddingRight: '4px' }}>
                          <span style={{
                            fontSize: isTop ? '13px' : '12px',
                            fontWeight: isTop ? '700' : '500',
                            color: bidP > 0 ? '#10b981' : emptyColor,
                            fontVariantNumeric: 'tabular-nums',
                          }}>
                            {bidP > 0 ? bidP.toFixed(2) : '—'}
                          </span>
                        </div>

                        {/* Centre divider */}
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <div style={{ width: '1px', height: '60%', background: divider }} />
                        </div>

                        {/* Ask price */}
                        <div style={{ display: 'flex', alignItems: 'center', paddingLeft: '4px' }}>
                          <span style={{
                            fontSize: isTop ? '13px' : '12px',
                            fontWeight: isTop ? '700' : '500',
                            color: askP > 0 ? '#ef4444' : emptyColor,
                            fontVariantNumeric: 'tabular-nums',
                          }}>
                            {askP > 0 ? askP.toFixed(2) : '—'}
                          </span>
                        </div>

                        {/* ── Ask qty cell with bar growing from left ── */}
                        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', overflow: 'hidden' }}>
                          {/* depth bar */}
                          <div style={{
                            position: 'absolute', top: 0, left: 0,
                            height: '100%',
                            width: `${askBarPct}%`,
                            background: isTop ? 'rgba(239,68,68,0.22)' : 'rgba(239,68,68,0.10)',
                            transition: 'width 0.2s ease',
                          }} />
                          <span style={{
                            position: 'relative', zIndex: 1,
                            fontSize: '12px', fontWeight: isTop ? '600' : '400',
                            color: askP > 0 ? subtleTextColor : emptyColor,
                            fontVariantNumeric: 'tabular-nums',
                            paddingRight: '12px',
                          }}>
                            {askP > 0 ? (q?.askQ ?? '—') : '—'}
                          </span>
                        </div>

                      </div>
                    );
                  })}
                </div>
              );
            })()}

            {/* ── Qty / Lots control ── */}
            <div style={{ padding: '12px 16px', borderBottom: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)'}` }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                <div>
                  <span style={{ fontSize: '12px', fontWeight: '700', color: textColor }}>Lots</span>
                  <span style={{ fontSize: '11px', color: subtleTextColor, marginLeft: '6px' }}>
                    1 lot = {getLotSizeByName(orderDialogData.instrument)} qty
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <button
                    onClick={() => setDialogLotMultiplier(prev => Math.max(1, prev - 1))}
                    style={{
                      width: '28px', height: '28px', borderRadius: '7px',
                      background: theme === 'dark' ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)',
                      border: `1px solid ${cardBorder}`,
                      color: textColor, fontSize: '17px', cursor: 'pointer',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontWeight: '600', transition: 'background 0.15s',
                    }}
                    onMouseEnter={e => { e.currentTarget.style.background = theme === 'dark' ? 'rgba(255,255,255,0.13)' : 'rgba(0,0,0,0.1)'; }}
                    onMouseLeave={e => { e.currentTarget.style.background = theme === 'dark' ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)'; }}
                  >−</button>
                  <div style={{ textAlign: 'center', minWidth: '52px' }}>
                    <div style={{ fontSize: '20px', fontWeight: '700', color: textColor, lineHeight: 1 }}>{dialogLotMultiplier}</div>
                    <div style={{ fontSize: '10px', color: '#10b981', fontWeight: '600', marginTop: '2px' }}>= {dialogLotMultiplier * getLotSizeByName(orderDialogData.instrument)} qty</div>
                  </div>
                  <button
                    onClick={() => setDialogLotMultiplier(prev => prev + 1)}
                    style={{
                      width: '28px', height: '28px', borderRadius: '7px',
                      background: theme === 'dark' ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)',
                      border: `1px solid ${cardBorder}`,
                      color: textColor, fontSize: '17px', cursor: 'pointer',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontWeight: '600', transition: 'background 0.15s',
                    }}
                    onMouseEnter={e => { e.currentTarget.style.background = theme === 'dark' ? 'rgba(255,255,255,0.13)' : 'rgba(0,0,0,0.1)'; }}
                    onMouseLeave={e => { e.currentTarget.style.background = theme === 'dark' ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)'; }}
                  >+</button>
                </div>
              </div>
              {/* Preset chips */}
              <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                {[1, 10, 15, 20, 25, 50, 100, 200].map(preset => (
                  <button
                    key={preset}
                    onClick={() => setDialogLotMultiplier(preset)}
                    style={{
                      padding: '4px 10px',
                      borderRadius: '6px',
                      border: dialogLotMultiplier === preset
                        ? '1.5px solid #3b82f6'
                        : `1px solid ${cardBorder}`,
                      background: dialogLotMultiplier === preset
                        ? 'rgba(59,130,246,0.2)'
                        : theme === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)',
                      color: dialogLotMultiplier === preset ? '#3b82f6' : subtleTextColor,
                      fontSize: '12px', fontWeight: '600',
                      cursor: 'pointer', transition: 'all 0.12s',
                    }}
                  >{preset}</button>
                ))}
              </div>
            </div>

            {/* ── BUY / SELL toggle ── */}
            <div style={{ padding: '12px 16px', borderBottom: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)'}` }}>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  onClick={() => setSelectedTransactionType('BUY')}
                  style={{
                    flex: 1, padding: '10px',
                    background: selectedTransactionType === 'BUY'
                      ? 'linear-gradient(135deg,#10b981,#059669)' : 'transparent',
                    border: selectedTransactionType === 'BUY'
                      ? '1.5px solid #10b981' : '1.5px solid rgba(16,185,129,0.35)',
                    borderRadius: '8px',
                    color: selectedTransactionType === 'BUY' ? '#fff' : '#10b981',
                    fontSize: '14px', fontWeight: '700',
                    cursor: 'pointer',
                    boxShadow: selectedTransactionType === 'BUY' ? '0 3px 10px rgba(16,185,129,0.35)' : 'none',
                    transition: 'all 0.18s ease',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                  }}
                >
                  <span style={{
                    width: '8px', height: '8px', borderRadius: '50%',
                    background: selectedTransactionType === 'BUY' ? '#fff' : '#10b981',
                    display: 'inline-block', flexShrink: 0,
                    boxShadow: selectedTransactionType === 'BUY' ? '0 0 5px rgba(255,255,255,0.6)' : 'none',
                  }} />
                  BUY
                </button>
                <button
                  onClick={() => setSelectedTransactionType('SELL')}
                  style={{
                    flex: 1, padding: '10px',
                    background: selectedTransactionType === 'SELL'
                      ? 'linear-gradient(135deg,#ef4444,#dc2626)' : 'transparent',
                    border: selectedTransactionType === 'SELL'
                      ? '1.5px solid #ef4444' : '1.5px solid rgba(239,68,68,0.35)',
                    borderRadius: '8px',
                    color: selectedTransactionType === 'SELL' ? '#fff' : '#ef4444',
                    fontSize: '14px', fontWeight: '700',
                    cursor: 'pointer',
                    boxShadow: selectedTransactionType === 'SELL' ? '0 3px 10px rgba(239,68,68,0.35)' : 'none',
                    transition: 'all 0.18s ease',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                  }}
                >
                  <span style={{
                    width: '8px', height: '8px', borderRadius: '50%',
                    background: selectedTransactionType === 'SELL' ? '#fff' : '#ef4444',
                    display: 'inline-block', flexShrink: 0,
                    boxShadow: selectedTransactionType === 'SELL' ? '0 0 5px rgba(255,255,255,0.6)' : 'none',
                  }} />
                  SELL
                </button>
              </div>
            </div>

            {/* ── Historical Entry Toggle ── */}
            <div style={{ padding: '10px 16px', borderBottom: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)'}` }}>
              <button
                onClick={() => setDialogHistorical(h => !h)}
                style={{
                  display: 'flex', alignItems: 'center', gap: '8px',
                  background: 'none', border: 'none', cursor: 'pointer', padding: 0, width: '100%',
                }}
              >
                <div style={{
                  width: '32px', height: '18px', borderRadius: '9px',
                  background: dialogHistorical
                    ? 'rgba(251,191,36,0.8)'
                    : theme === 'dark' ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.15)',
                  position: 'relative', transition: 'background 0.2s', flexShrink: 0,
                }}>
                  <div style={{
                    position: 'absolute', top: '2px',
                    left: dialogHistorical ? '16px' : '2px',
                    width: '14px', height: '14px', borderRadius: '50%',
                    background: '#fff', transition: 'left 0.2s',
                    boxShadow: '0 1px 3px rgba(0,0,0,0.3)',
                  }} />
                </div>
                <span style={{ fontSize: '12px', fontWeight: '600', color: dialogHistorical ? '#fbbf24' : subtleTextColor }}>
                  Historical Entry
                </span>
              </button>

              {dialogHistorical && (
                <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {/* Date + Time row */}
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: '10px', color: subtleTextColor, fontWeight: '600', marginBottom: '4px', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Date</div>
                      <input
                        type="date"
                        value={dialogHistDate}
                        onChange={e => setDialogHistDate(e.target.value)}
                        style={{
                          width: '100%', padding: '6px 8px', borderRadius: '7px',
                          background: theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)',
                          border: `1px solid ${theme === 'dark' ? 'rgba(251,191,36,0.35)' : 'rgba(251,191,36,0.5)'}`,
                          color: textColor, fontSize: '12px', outline: 'none',
                          colorScheme: theme === 'dark' ? 'dark' : 'light',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: '10px', color: subtleTextColor, fontWeight: '600', marginBottom: '4px', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Time</div>
                      <input
                        type="time"
                        value={dialogHistTime}
                        onChange={e => setDialogHistTime(e.target.value)}
                        style={{
                          width: '100%', padding: '6px 8px', borderRadius: '7px',
                          background: theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)',
                          border: `1px solid ${theme === 'dark' ? 'rgba(251,191,36,0.35)' : 'rgba(251,191,36,0.5)'}`,
                          color: textColor, fontSize: '12px', outline: 'none',
                          colorScheme: theme === 'dark' ? 'dark' : 'light',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>
                  </div>
                  {/* Historical LTP */}
                  <div>
                    <div style={{ fontSize: '10px', color: subtleTextColor, fontWeight: '600', marginBottom: '4px', textTransform: 'uppercase', letterSpacing: '0.4px' }}>Entry LTP ₹ <span style={{ color: '#6b7280', fontWeight: '400', textTransform: 'none' }}>(auto-fetched if blank)</span></div>
                    <input
                      type="number"
                      value={dialogHistLtp}
                      placeholder={`Auto from candle (live: ${orderDialogData.ltp.toFixed(2)})`}
                      onChange={e => setDialogHistLtp(e.target.value)}
                      style={{
                        width: '100%', padding: '6px 8px', borderRadius: '7px',
                        background: theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)',
                        border: `1px solid ${theme === 'dark' ? 'rgba(251,191,36,0.35)' : 'rgba(251,191,36,0.5)'}`,
                        color: '#fbbf24', fontSize: '13px', fontWeight: '600', outline: 'none',
                        boxSizing: 'border-box',
                      }}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* ── Send To ── */}
            <div style={{ padding: '12px 16px 16px' }}>
              <div style={{ fontSize: '10px', color: subtleTextColor, textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: '700', marginBottom: '8px' }}>
                Send To
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                {/* MTM button */}
                <button
                  onClick={handleSendToMTM}
                  disabled={!selectedTransactionType}
                  style={{
                    flex: 1, padding: '11px 8px',
                    background: selectedTransactionType ? 'rgba(139,92,246,0.12)' : 'transparent',
                    border: `1.5px solid ${selectedTransactionType ? 'rgba(139,92,246,0.55)' : 'rgba(139,92,246,0.15)'}`,
                    borderRadius: '9px',
                    color: selectedTransactionType ? '#a78bfa' : 'rgba(167,139,250,0.3)',
                    fontSize: '13px', fontWeight: '700',
                    cursor: selectedTransactionType ? 'pointer' : 'not-allowed',
                    transition: 'all 0.18s ease',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '7px',
                  }}
                  onMouseEnter={e => { if (selectedTransactionType) { e.currentTarget.style.background = 'rgba(139,92,246,0.2)'; e.currentTarget.style.borderColor = 'rgba(139,92,246,0.75)'; } }}
                  onMouseLeave={e => { if (selectedTransactionType) { e.currentTarget.style.background = 'rgba(139,92,246,0.12)'; e.currentTarget.style.borderColor = 'rgba(139,92,246,0.55)'; } }}
                >
                  {/* Mini bar-chart icon */}
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" style={{ opacity: selectedTransactionType ? 1 : 0.35 }}>
                    <rect x="1" y="7" width="2.5" height="6" rx="1" fill="currentColor" opacity="0.7"/>
                    <rect x="5.25" y="4" width="2.5" height="9" rx="1" fill="currentColor" opacity="0.85"/>
                    <rect x="9.5" y="1" width="2.5" height="12" rx="1" fill="currentColor"/>
                  </svg>
                  MTM
                </button>
                {/* Basket button */}
                <button
                  onClick={handleSendToBasket}
                  disabled={!selectedTransactionType}
                  style={{
                    flex: 1, padding: '11px 8px',
                    background: selectedTransactionType ? 'rgba(59,130,246,0.12)' : 'transparent',
                    border: `1.5px solid ${selectedTransactionType ? 'rgba(59,130,246,0.55)' : 'rgba(59,130,246,0.15)'}`,
                    borderRadius: '9px',
                    color: selectedTransactionType ? '#3b82f6' : 'rgba(59,130,246,0.3)',
                    fontSize: '13px', fontWeight: '700',
                    cursor: selectedTransactionType ? 'pointer' : 'not-allowed',
                    transition: 'all 0.18s ease',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '7px',
                  }}
                  onMouseEnter={e => { if (selectedTransactionType) { e.currentTarget.style.background = 'rgba(59,130,246,0.2)'; e.currentTarget.style.borderColor = 'rgba(59,130,246,0.75)'; } }}
                  onMouseLeave={e => { if (selectedTransactionType) { e.currentTarget.style.background = 'rgba(59,130,246,0.12)'; e.currentTarget.style.borderColor = 'rgba(59,130,246,0.55)'; } }}
                >
                  <svg width="14" height="14" viewBox="0 0 14 14" fill="none" style={{ opacity: selectedTransactionType ? 1 : 0.35 }}>
                    <path d="M2 3.5h10l-1.2 5.5a1 1 0 01-.98.8H4.18a1 1 0 01-.98-.8L2 3.5z" stroke="currentColor" strokeWidth="1.3" fill="none" strokeLinejoin="round"/>
                    <path d="M1 2h1.5l.5 1.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"/>
                    <circle cx="5" cy="12" r="0.8" fill="currentColor"/>
                    <circle cx="9" cy="12" r="0.8" fill="currentColor"/>
                  </svg>
                  Basket
                </button>
              </div>
              {!selectedTransactionType && (
                <div style={{ fontSize: '11px', color: subtleTextColor, marginTop: '7px', textAlign: 'center', opacity: 0.7 }}>
                  Select BUY or SELL first
                </div>
              )}
            </div>

          </div>
        </div>
      )}

      {/* Basket Order Panel */}
      {showBasket && (
        <BasketOrderPanel
          items={basketItems}
          isDark={theme === 'dark'}
          onClose={() => setShowBasket(false)}
          onRemove={removeFromBasket}
          onCloseOrder={closeBasketOrder}
          onExecuteAll={executeAllBasket}
          onClearAll={clearBasket}
          isExecuting={isBasketExecuting}
        />
      )}

      {/* Execute Destination Modal — shown when user clicks Execute in basket */}
      {showDestinationModal && (
        <ExecuteDestinationModal
          isDark={theme === 'dark'}
          strategyCount={mtmStrategyCount}
          onSelect={confirmExecute}
          onCancel={cancelExecute}
        />
      )}

      {/* Execute Destination Modal — shown when user clicks Send to MTM from order dialog */}
      {showMtmDestinationModal && (
        <ExecuteDestinationModal
          isDark={theme === 'dark'}
          strategyCount={mtmStrategyCount}
          onSelect={confirmMtmOrder}
          onCancel={() => { setShowMtmDestinationModal(false); setPendingMtmOrder(null); }}
        />
      )}

    </div>
  );
}
