import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import DataEditor, { GridCellKind, GridColumn, Item } from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import ChartModal, { ChartModalRef } from './ChartModal';
import { useMarketDataStore } from '../stores/useMarketDataStore';
import { useOptionChainWebSocket } from '../hooks/useOptionChainWebSocket';
import type { WorkerMessage, WorkerResponse, StrikeData } from '../workers/exposureCalculator.worker';
import { LineData, LineSeries } from 'lightweight-charts';

// Helper function to get spot index key based on instrument
const getSpotIndexKey = (instrumentKey: string): string => {
  // For index options, the instrument_key IS the spot index key
  // e.g., "NSE_INDEX|Nifty 50" or "NSE_INDEX|Nifty Bank" or "BSE_INDEX|SENSEX"
  return instrumentKey;
};

// Helper function to get lot size based on instrument
const getLotSize = (instrumentKey: string): number => {
  if (instrumentKey.includes('SENSEX')) {
    return 20; // Sensex lot size
  } else if (instrumentKey.includes('Nifty Bank') || instrumentKey.includes('BANKNIFTY')) {
    return 30; // Bank Nifty lot size
  } else if (instrumentKey.includes('FINNIFTY') || instrumentKey.includes('NIFTY FIN SERVICE')) {
    return 40; // Fin Nifty lot size
  } else if (instrumentKey.includes('MIDCPNIFTY') || instrumentKey.includes('NIFTY MID SELECT')) {
    return 75; // Midcap Nifty lot size
  } else if (instrumentKey.includes('Nifty 50') || instrumentKey.includes('NIFTY')) {
    return 65; // Nifty lot size
  }
  return 50; // Default fallback
};

// Helper function to get display name from instrument key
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
  if (instrumentKey.includes('SENSEX')) {
    return 100; // Sensex has 100 point intervals
  } else if (instrumentKey.includes('Nifty Bank') || instrumentKey.includes('BANKNIFTY')) {
    return 100; // Bank Nifty has 100 point intervals
  } else if (instrumentKey.includes('FINNIFTY') || instrumentKey.includes('NIFTY FIN SERVICE')) {
    return 50; // Fin Nifty has 50 point intervals
  } else if (instrumentKey.includes('MIDCPNIFTY') || instrumentKey.includes('NIFTY MID SELECT')) {
    return 25; // Midcap Nifty has 25 point intervals
  } else if (instrumentKey.includes('Nifty 50') || instrumentKey.includes('NIFTY')) {
    return 50; // Nifty has 50 point intervals
  }
  return 50; // Default fallback
};

// Calculate ATM strike price based on spot LTP with dynamic interval
const calculateATMStrike = (spotPrice: number, interval: number): number => {
  if (spotPrice <= 0 || interval <= 0) return 0;

  const remainder = spotPrice % interval;
  const adjustedStrike = spotPrice - remainder;

  // Round to nearest strike (if remainder > half interval, round up)
  if (remainder > interval / 2) {
    return adjustedStrike + interval;
  }
  return adjustedStrike;
};

// Helper function to parse expiry date string (format: "YYYY-MM-DD" or "DD-MMM-YYYY")
const parseExpiryDate = (expiryStr: string): Date => {
  // Try parsing as ISO format first (YYYY-MM-DD)
  const isoDate = new Date(expiryStr);
  if (!isNaN(isoDate.getTime())) {
    return isoDate;
  }

  // Try parsing DD-MMM-YYYY format (e.g., "07-Feb-2025")
  const parts = expiryStr.split('-');
  if (parts.length === 3) {
    const monthMap: { [key: string]: number } = {
      'Jan': 0, 'Feb': 1, 'Mar': 2, 'Apr': 3, 'May': 4, 'Jun': 5,
      'Jul': 6, 'Aug': 7, 'Sep': 8, 'Oct': 9, 'Nov': 10, 'Dec': 11
    };
    const day = parseInt(parts[0], 10);
    const month = monthMap[parts[1]];
    const year = parseInt(parts[2], 10);
    if (!isNaN(day) && month !== undefined && !isNaN(year)) {
      return new Date(year, month, day);
    }
  }

  return new Date(expiryStr); // Fallback
};

// Helper function to determine near and far expiry from selected calendar expiries
// Near expiry = earlier date (closer to today)
// Far expiry = later date (further from today)
// Returns { nearExpiry, farExpiry, nearLTP, farLTP } for spread calculation
const determineNearFarExpiries = (
  selectedExpiries: string[],
  expiryDataMap: Map<string, Map<number, any>>,
  strikePrice: number,
  optionType: 'call' | 'put'
): { nearExpiry: string; farExpiry: string; nearLTP: number; farLTP: number } | null => {
  if (selectedExpiries.length < 2) return null;

  const firstExpiry = selectedExpiries[0];
  const secondExpiry = selectedExpiries[1];

  // Parse dates to determine which is near and which is far
  const firstDate = parseExpiryDate(firstExpiry);
  const secondDate = parseExpiryDate(secondExpiry);

  let nearExpiry: string;
  let farExpiry: string;

  // Near expiry = earlier date
  if (firstDate < secondDate) {
    nearExpiry = firstExpiry;
    farExpiry = secondExpiry;
  } else {
    nearExpiry = secondExpiry;
    farExpiry = firstExpiry;
  }

  // Get LTP values
  const nearExpiryData = expiryDataMap.get(nearExpiry);
  const farExpiryData = expiryDataMap.get(farExpiry);

  if (!nearExpiryData || !farExpiryData) return null;

  const nearStrikeData = nearExpiryData.get(strikePrice);
  const farStrikeData = farExpiryData.get(strikePrice);

  if (!nearStrikeData || !farStrikeData) return null;

  const nearLTP = optionType === 'call' ? (nearStrikeData.call_ltp || 0) : (nearStrikeData.put_ltp || 0);
  const farLTP = optionType === 'call' ? (farStrikeData.call_ltp || 0) : (farStrikeData.put_ltp || 0);

  return { nearExpiry, farExpiry, nearLTP, farLTP };
};

interface StrikePriceData {
  strike_price: number;
  call_ltp: number;
  put_ltp: number;
  straddle: number;
  call_close: number;
  put_close: number;
  closing_straddle: number;
  straddle_chg: number;
  straddle_chg_percent: number;
  call_oi: number;
  call_oi_chg: number;
  put_oi: number;
  put_oi_chg: number;
  call_delta_oi: number;
  put_delta_oi: number;
  straddle_pcr: number;
  delta_oi_pcr: number;
  straddle_oi: number;
  straddle_volume: number;
  call_gamma_exposure: number;
  put_gamma_exposure: number;
  net_gamma_exposure: number;
  call_delta: number;
  put_delta: number;
  net_delta: number;
  call_gamma: number;
  put_gamma: number;
  net_gamma: number;
  call_theta: number;
  put_theta: number;
  net_theta: number;
  call_vega: number;
  put_vega: number;
  net_vega: number;
  call_iv: number;
  put_iv: number;
}

interface SpreadAnalyzerProps {
  theme?: 'light' | 'dark';
}

interface InstrumentConfig {
  instrument_key: string;
  expiry_dates: string[];
}

export default function SpreadAnalyzer({ theme = 'dark' }: SpreadAnalyzerProps = {}) {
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
  const [availableExpiries, setAvailableExpiries] = useState<string[]>([]);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [selectedCalendarExpiries, setSelectedCalendarExpiries] = useState<string[]>([]);
  const hasInitializedCalendarExpiries = useRef<boolean>(false);
  const [gammaExposureMode, setGammaExposureMode] = useState<'1point' | '1percent'>('1percent');
  const [selectedView, setSelectedView] = useState<'exposure' | 'straddle' | 'oi' | 'greeks' | 'calendar' | 'all'>('exposure');
  const [useIntradayChart, setUseIntradayChart] = useState<boolean>(false);
  const workerRef = useRef<Worker | null>(null);
  const exposureWorkerRef = useRef<Worker | null>(null);
  const chartRef = useRef<ChartModalRef>(null);
  const gridRef = useRef<any>(null);
  const [hoveredRow, setHoveredRow] = useState<number | null>(null);
  const [sortColumn, setSortColumn] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc');
  const [showMoveToATM, setShowMoveToATM] = useState<boolean>(false);
  const isAutoScrolling = useRef<boolean>(false);

  // Instrument configuration state
  const [instruments, setInstruments] = useState<InstrumentConfig[]>([]);
  const [selectedInstrument, setSelectedInstrument] = useState<string>('');

  // WebSocket integration state
  const [upstoxToken, setUpstoxToken] = useState<string>('');
  const [instrumentKeys, setInstrumentKeys] = useState<string[]>([]);
  const [instrumentMap, setInstrumentMap] = useState<Map<string, any>>(new Map());
  const [spotLTP, setSpotLTP] = useState<number>(0);

  // Store prevTimestamp for infinite scroll (Reverse Cursor Pagination)
  const [spotChartPrevTimestamp, setSpotChartPrevTimestamp] = useState<number | null>(null);
  const [isLoadingMoreCandles, setIsLoadingMoreCandles] = useState<boolean>(false);

  // Track active chart context for infinite scroll on straddle/spread charts
  const chartContextRef = useRef<{
    type: 'spot' | 'straddle' | 'spread';
    callKey?: string;
    putKey?: string;
    nearKey?: string;
    farKey?: string;
    prevTimestamp: number | null;
  }>({ type: 'spot', prevTimestamp: null });

  // Store market data by expiry for calendar view
  // Map structure: { expiry -> { strike -> { call_ltp, call_iv, put_ltp, put_iv } } }
  const [expiryDataMap, setExpiryDataMap] = useState<Map<string, Map<number, any>>>(new Map());

  // Zustand store for market data
  const {
    marketData,
    getInstrumentKeysForExpiry,
    setInstrumentKeysForExpiry,
  } = useMarketDataStore();

  // Calculate ATM strike from spot LTP with dynamic interval based on selected instrument
  const atmStrike = useMemo(() => {
    const strikeInterval = getStrikeInterval(selectedInstrument);
    return calculateATMStrike(spotLTP, strikeInterval);
  }, [spotLTP, selectedInstrument]);

  // Memoize instrument keys with spot index key included for WebSocket subscription (dynamic based on selected instrument)
  const wsInstrumentKeys = useMemo(() => {
    if (instrumentKeys.length === 0 || !selectedInstrument) {
      return [];
    }
    const keysSet = new Set(instrumentKeys);
    const spotIndexKey = getSpotIndexKey(selectedInstrument);
    keysSet.add(spotIndexKey);
    const keys = Array.from(keysSet);
    return keys;
  }, [instrumentKeys, selectedInstrument]);

  // WebSocket connection
  const { isConnected } = useOptionChainWebSocket({
    token: upstoxToken,
    instrumentKeys: wsInstrumentKeys,
    enabled: upstoxToken !== '' && wsInstrumentKeys.length > 0,
  });

  // Handler for sorting
  const handleSort = (columnId: string) => {
    if (sortColumn === columnId) {
      // Toggle direction if same column
      setSortDirection(sortDirection === 'asc' ? 'desc' : 'asc');
    } else {
      // New column, default to ascending
      setSortColumn(columnId);
      setSortDirection('asc');
    }
  };

  // Define all columns
  const allColumns: GridColumn[] = [
    {
      id: 'strike_price',
      title: 'Strike Price',
      width: 150,
    },
    {
      id: 'call_ltp',
      title: `Call (${selectedExpiry || 'Expiry'})\nLTP / IV`,
      width: 200,
    },
    {
      id: 'put_ltp',
      title: `Put (${selectedExpiry || 'Expiry'})\nIV / LTP`,
      width: 200,
    },
    {
      id: 'straddle',
      title: 'Straddle Price',
      width: 140,
    },
    {
      id: 'straddle_chg',
      title: 'Straddle Chg',
      width: 130,
    },
    {
      id: 'straddle_chg_percent',
      title: 'Straddle Chg%',
      width: 140,
    },
    {
      id: 'call_oi',
      title: 'Call OI',
      width: 120,
    },
    {
      id: 'call_oi_chg',
      title: 'Call OI Chg',
      width: 130,
    },
    {
      id: 'call_delta_oi',
      title: 'Call Delta OI',
      width: 130,
    },
    {
      id: 'put_oi',
      title: 'Put OI',
      width: 120,
    },
    {
      id: 'put_oi_chg',
      title: 'Put OI Chg',
      width: 130,
    },
    {
      id: 'put_delta_oi',
      title: 'Put Delta OI',
      width: 130,
    },
    {
      id: 'straddle_pcr',
      title: 'Straddle PCR',
      width: 130,
    },
    {
      id: 'delta_oi_pcr',
      title: 'Delta OI PCR',
      width: 130,
    },
    {
      id: 'straddle_oi',
      title: 'Straddle OI',
      width: 140,
    },
    {
      id: 'straddle_volume',
      title: 'Straddle Volume',
      width: 140,
    },
    {
      id: 'call_gamma_exposure',
      title: 'Call Gamma Exposure',
      width: 160,
    },
    {
      id: 'put_gamma_exposure',
      title: 'Put Gamma Exposure',
      width: 160,
    },
    {
      id: 'net_gamma_exposure',
      title: 'Net Gamma Exposure',
      width: 160,
    },
    {
      id: 'call_delta',
      title: 'Call Delta',
      width: 120,
    },
    {
      id: 'put_delta',
      title: 'Put Delta',
      width: 120,
    },
    {
      id: 'net_delta',
      title: 'Net Delta',
      width: 120,
    },
    {
      id: 'call_gamma',
      title: 'Call Gamma',
      width: 120,
    },
    {
      id: 'put_gamma',
      title: 'Put Gamma',
      width: 120,
    },
    {
      id: 'net_gamma',
      title: 'Net Gamma',
      width: 120,
    },
    {
      id: 'call_theta',
      title: 'Call Theta',
      width: 120,
    },
    {
      id: 'put_theta',
      title: 'Put Theta',
      width: 120,
    },
    {
      id: 'net_theta',
      title: 'Net Theta',
      width: 120,
    },
    {
      id: 'call_vega',
      title: 'Call Vega',
      width: 120,
    },
    {
      id: 'put_vega',
      title: 'Put Vega',
      width: 120,
    },
    {
      id: 'net_vega',
      title: 'Net Vega',
      width: 120,
    },
    {
      id: 'call_iv',
      title: 'Call IV',
      width: 120,
    },
    {
      id: 'put_iv',
      title: 'Put IV',
      width: 120,
    },
  ];

  // Sort data based on current sort settings
  const sortedData = useMemo(() => {
    if (!sortColumn) return data;

    const sorted = [...data].sort((a, b) => {
      const aValue = a[sortColumn as keyof StrikePriceData];
      const bValue = b[sortColumn as keyof StrikePriceData];

      if (aValue === undefined || aValue === null || isNaN(Number(aValue))) return 1;
      if (bValue === undefined || bValue === null || isNaN(Number(bValue))) return -1;

      const numA = Number(aValue);
      const numB = Number(bValue);

      if (sortDirection === 'asc') {
        return numA - numB;
      } else {
        return numB - numA;
      }
    });

    return sorted;
  }, [data, sortColumn, sortDirection]);

  // Filter columns based on selected view
  const columns = useMemo(() => {
    const alwaysShow = ['strike_price', 'call_ltp', 'put_ltp'];

    let columnsToShow: string[] = [];

    if (selectedView === 'exposure') {
      // Exposure view: Call Delta OI, Put Delta OI, Gamma Exposure columns
      columnsToShow = [
        ...alwaysShow,
        'call_delta_oi',
        'put_delta_oi',
        'call_gamma_exposure',
        'put_gamma_exposure',
        'net_gamma_exposure'
      ];
    } else if (selectedView === 'straddle') {
      // Straddle view: Straddle, Straddle Chg, Delta OI PCR, Straddle PCR, Straddle OI, Straddle Volume
      columnsToShow = [
        ...alwaysShow,
        'straddle',
        'straddle_chg',
        'straddle_chg_percent',
        'straddle_pcr',
        'delta_oi_pcr',
        'straddle_oi',
        'straddle_volume'
      ];
    } else if (selectedView === 'oi') {
      // OI view: Call OI, Put OI, Call OI Chg, Put OI Chg
      columnsToShow = [
        ...alwaysShow,
        'call_oi',
        'put_oi',
        'call_oi_chg',
        'put_oi_chg'
      ];
    } else if (selectedView === 'greeks') {
      // Greeks view: All Greeks with net columns
      columnsToShow = [
        ...alwaysShow,
        'call_delta',
        'put_delta',
        'net_delta',
        'call_gamma',
        'put_gamma',
        'net_gamma',
        'call_theta',
        'put_theta',
        'net_theta',
        'call_vega',
        'put_vega',
        'net_vega',
        'call_iv',
        'put_iv'
      ];
    } else if (selectedView === 'calendar') {
      // Calendar Spread view: Call LTP (left), Strike Price (center), Put LTP (right)
      columnsToShow = ['call_ltp', 'strike_price', 'put_ltp'];
    } else if (selectedView === 'all') {
      // All view: Show all columns
      columnsToShow = allColumns.map(col => col.id).filter((id): id is string => id !== undefined);
    }

    // Update column titles with selected expiry and filter based on view
    let filteredColumns = allColumns
      .map(col => {
        if (col.id === 'call_ltp') {
          return {
            ...col,
            title: `Call (${selectedExpiry || 'Expiry'})\nLTP / IV`,
            width: 200,
            hasMenu: false
          };
        }
        if (col.id === 'put_ltp') {
          return {
            ...col,
            title: `Put (${selectedExpiry || 'Expiry'})\nIV / LTP`,
            width: 200,
            hasMenu: false
          };
        }
        return col;
      })
      .filter(col => col.id && columnsToShow.includes(col.id));

    // For calendar view, create dynamic columns for each selected expiry
    if (selectedView === 'calendar' && selectedCalendarExpiries.length > 0) {
      const dynamicColumns: GridColumn[] = [];

      // Add Call LTP and IV columns for each selected expiry (left side) - in REVERSE order
      [...selectedCalendarExpiries].reverse().forEach((expiry, index) => {
        const reversedIndex = selectedCalendarExpiries.length - 1 - index;
        const isFirstExpiry = reversedIndex === 0;

        if (isFirstExpiry) {
          // First expiry: LTP then IV
          dynamicColumns.push({
            id: `call_ltp_${expiry}`,
            title: 'LTP',
            width: 100,
            group: `CALL (${expiry})`,
          });

          dynamicColumns.push({
            id: `call_iv_${expiry}`,
            title: 'IV',
            width: 100,
            group: `CALL (${expiry})`,
          });
        } else {
          // Secondary expiries: IV then LTP
          dynamicColumns.push({
            id: `call_iv_${expiry}`,
            title: 'IV',
            width: 100,
            group: `CALL (${expiry})`,
          });

          dynamicColumns.push({
            id: `call_ltp_${expiry}`,
            title: 'LTP',
            width: 100,
            group: `CALL (${expiry})`,
          });
        }
      });

      // Add Call Spread column if there are at least 2 expiries
      if (selectedCalendarExpiries.length >= 2) {
        dynamicColumns.push({
          id: 'call_spread',
          title: 'Call Spread\n(1st - 2nd)',
          width: 150,
        });
      }

      // Add Strike Price in the center
      dynamicColumns.push({
        id: 'strike_price',
        title: 'Strike Price',
        width: 180,
      });

      // Add Put Spread column if there are at least 2 expiries
      if (selectedCalendarExpiries.length >= 2) {
        dynamicColumns.push({
          id: 'put_spread',
          title: 'Put Spread\n(1st - 2nd)',
          width: 150,
        });
      }

      // Add Put LTP and IV columns for each selected expiry (right side) - in NORMAL order
      selectedCalendarExpiries.forEach((expiry, index) => {
        const isFirstExpiry = index === 0;

        if (isFirstExpiry) {
          // First expiry: IV then LTP
          dynamicColumns.push({
            id: `put_iv_${expiry}`,
            title: 'IV',
            width: 100,
            group: `PUT (${expiry})`,
          });

          dynamicColumns.push({
            id: `put_ltp_${expiry}`,
            title: 'LTP',
            width: 100,
            group: `PUT (${expiry})`,
          });
        } else {
          // Secondary expiries: LTP then IV
          dynamicColumns.push({
            id: `put_ltp_${expiry}`,
            title: 'LTP',
            width: 100,
            group: `PUT (${expiry})`,
          });

          dynamicColumns.push({
            id: `put_iv_${expiry}`,
            title: 'IV',
            width: 100,
            group: `PUT (${expiry})`,
          });
        }
      });

      filteredColumns = dynamicColumns;
    } else if (selectedView === 'calendar') {
      // If no expiries selected, show default layout
      const callLtpCol = filteredColumns.find(col => col.id === 'call_ltp');
      const strikePriceCol = filteredColumns.find(col => col.id === 'strike_price');
      const putLtpCol = filteredColumns.find(col => col.id === 'put_ltp');

      filteredColumns = [callLtpCol, strikePriceCol, putLtpCol].filter((col): col is GridColumn => col !== undefined);
    }

    // Add sort indicator to column titles
    return filteredColumns.map(col => ({
      ...col,
      title: col.id === sortColumn
        ? `${col.title} ${sortDirection === 'asc' ? '↑' : '↓'}`
        : col.title
    }));
  }, [selectedView, sortColumn, sortDirection, selectedCalendarExpiries, selectedExpiry]);

  // Handler to detect manual scrolling and show/hide "Move to ATM" button
  const handleScroll = useCallback((args: any) => {
    if (isAutoScrolling.current || sortedData.length === 0 || atmStrike === 0) {
      return;
    }

    // DataEditor's onVisibleRegionChanged provides: { x, y, width, height }
    // where y is the first visible row, height is the number of visible rows
    const firstVisibleRow = args.y || 0;
    const visibleRowCount = args.height || 20;
    const lastVisibleRow = firstVisibleRow + visibleRowCount;

    // Find the ATM row index
    const atmRowIndex = sortedData.findIndex(row => row.strike_price === atmStrike);
    if (atmRowIndex === -1) return;

    // Check if ATM row is visible
    const isATMVisible = atmRowIndex >= firstVisibleRow && atmRowIndex <= lastVisibleRow;

    // Show button if ATM is not visible
    setShowMoveToATM(!isATMVisible);
  }, [sortedData, atmStrike]);

  // Function to scroll to ATM strike
  const scrollToATM = useCallback(() => {
    if (sortedData.length === 0 || atmStrike === 0 || !gridRef.current) {
      return;
    }

    const atmRowIndex = sortedData.findIndex(row => row.strike_price === atmStrike);
    if (atmRowIndex !== -1) {
      isAutoScrolling.current = true;
      try {
        gridRef.current.scrollTo(0, atmRowIndex, 'vertical', 0, 0, { vAlign: 'center' });
      } catch (error) {
        console.error('Failed to scroll to ATM strike:', error);
      }
      setTimeout(() => {
        isAutoScrolling.current = false;
        setShowMoveToATM(false);
      }, 300);
    }
  }, [sortedData, atmStrike]);

  // Initialize worker
  useEffect(() => {
    
    workerRef.current = new Worker(new URL('../workers/spreadAnalyzer.worker.ts', import.meta.url), {
      type: 'module'
    });

    workerRef.current.onmessage = (e) => {
      
      const result = e.data;

      // Ignore INSTRUMENT_KEYS messages - they're handled separately
      if (result.type === 'INSTRUMENT_KEYS') {
        return;
      }

      if (result.error) {
        console.error('Worker error:', result.error);
        return;
      }

      // Update available expiries if needed
      if (result.expiries && result.expiries.length > 0) {
        
        setAvailableExpiries(result.expiries);
        // Use functional update to ensure we have the latest state
        setSelectedExpiry(prev => {
          if (!prev) {
            
            return result.expiries[0];
          }
          return prev;
        });
      }

      // Update data state only if data exists
      if (result.data !== undefined) {
        
        
        setData(result.data || []);
        setLastUpdate(new Date());
        
      }
    };

    workerRef.current.onerror = (error) => {
      console.error('Worker error:', error);
    };

    

    return () => {
      
      workerRef.current?.terminate();
    };
  }, []);

  // Initialize Exposure Calculator Web Worker (kept for potential future batch calculations)
  useEffect(() => {
    // Create worker using Vite's worker import syntax
    exposureWorkerRef.current = new Worker(
      new URL('../workers/exposureCalculator.worker.ts', import.meta.url),
      { type: 'module' }
    );

    // Worker is available but not actively used since we calculate inline now
    exposureWorkerRef.current.onerror = (error) => {
      console.error('Exposure calculator worker error:', error);
    };

    

    return () => {
      exposureWorkerRef.current?.terminate();
      exposureWorkerRef.current = null;
    };
  }, []);

  // Initialize calendar expiries with first two expiries when switching to calendar view or when available expiries are loaded
  useEffect(() => {
    if (selectedView === 'calendar' && availableExpiries.length > 0) {
      // Auto-select first two expiries if calendar expiries are empty or have less than 2
      if (selectedCalendarExpiries.length < 2) {
        const expiriesToSelect = availableExpiries.length >= 2
          ? [availableExpiries[0], availableExpiries[1]]
          : [availableExpiries[0]];

        console.log('SpreadAnalyzer - Auto-selecting calendar expiries:', expiriesToSelect);
        setSelectedCalendarExpiries(expiriesToSelect);
        hasInitializedCalendarExpiries.current = true;
      }
    }
  }, [selectedView, availableExpiries]);

  // Fetch instrument configurations on mount
  useEffect(() => {
    const fetchInstruments = async () => {
      try {
        const response = await fetch('http://localhost:8080/api/instruments/configs');
        const result = await response.json();

        console.log('SpreadAnalyzer - Instrument configs received:', result);

        if (result.success && result.data && result.data.configs) {
          const configs: InstrumentConfig[] = result.data.configs;
          setInstruments(configs);

          // Auto-select first instrument
          if (configs.length > 0) {
            const firstInstrument = configs[0];
            setSelectedInstrument(firstInstrument.instrument_key);
            setAvailableExpiries(firstInstrument.expiry_dates);

            // Auto-select first expiry
            if (firstInstrument.expiry_dates.length > 0) {
              setSelectedExpiry(firstInstrument.expiry_dates[0]);
            }

            console.log('SpreadAnalyzer - Auto-selected instrument:', firstInstrument.instrument_key);
            console.log('SpreadAnalyzer - Available expiries:', firstInstrument.expiry_dates);
          }
        } else {
          console.error('SpreadAnalyzer - Failed to load instrument configurations');
        }
      } catch (err) {
        console.error('SpreadAnalyzer - Error fetching instruments:', err);
      }
    };
    fetchInstruments();
  }, []);

  // Fetch Upstox token on mount
  useEffect(() => {
    const fetchUpstoxToken = async () => {
      try {
        const response = await fetch('http://localhost:8080/api/config');
        const result = await response.json();

        if (result.success && result.data && result.data.upstox_token) {
          setUpstoxToken(result.data.upstox_token);
          console.log('SpreadAnalyzer - Upstox token loaded');
        } else {
          console.warn('SpreadAnalyzer - Upstox token not found in config');
        }
      } catch (error) {
        console.error('SpreadAnalyzer - Error fetching Upstox token:', error);
      }
    };

    fetchUpstoxToken();
  }, []);

  // Handler for instrument selection change
  const handleInstrumentChange = (instrumentKey: string) => {
    console.log('SpreadAnalyzer - Instrument changed to:', instrumentKey);
    setSelectedInstrument(instrumentKey);

    // Find the selected instrument's expiry dates
    const instrument = instruments.find(inst => inst.instrument_key === instrumentKey);
    if (instrument) {
      setAvailableExpiries(instrument.expiry_dates);

      // Auto-select first expiry
      if (instrument.expiry_dates.length > 0) {
        setSelectedExpiry(instrument.expiry_dates[0]);
      }

      // Reset calendar expiries flag to allow auto-selection for new instrument
      hasInitializedCalendarExpiries.current = false;

      console.log('SpreadAnalyzer - Updated expiries:', instrument.expiry_dates);
    }
  };

  // Auto-select first expiry when switching to calendar or straddle view
  useEffect(() => {
    if ((selectedView === 'calendar' || selectedView === 'straddle') && availableExpiries.length > 0) {
      // For calendar view, auto-select first expiry if not already selected
      if (!selectedExpiry || selectedExpiry === '') {
        console.log('SpreadAnalyzer - Auto-selecting first expiry for', selectedView, 'view:', availableExpiries[0]);
        setSelectedExpiry(availableExpiries[0]);
      }
    }
  }, [selectedView, availableExpiries]);

  // Fetch instrument keys when expiry changes, instrument changes, or when calendar expiries change
  useEffect(() => {
    const fetchInstrumentKeysForExpiry = async () => {
      try {
        // Determine which expiries to fetch based on view
        let expiriesToFetch: string[] = [];

        if (selectedView === 'calendar') {
          // In calendar view, use selected calendar expiries
          expiriesToFetch = selectedCalendarExpiries;
        } else {
          // In other views, use the main selected expiry
          if (selectedExpiry) {
            expiriesToFetch = [selectedExpiry];
          }
        }

        // Filter out empty strings
        const validExpiries = expiriesToFetch.filter(exp => exp && exp.length > 0);

        if (validExpiries.length === 0 || !selectedInstrument) {
          // Don't clear instrument keys when no valid expiries during initial load
          return;
        }

        console.log('SpreadAnalyzer - Fetching instrument keys for expiries:', validExpiries, 'Instrument:', selectedInstrument);

        // Fetch instrument keys for each expiry using the selected instrument
        const allKeys = new Set<string>();

        for (const expiry of validExpiries) {
          // Create cache key that includes both instrument and expiry to avoid conflicts
          const cacheKey = `${selectedInstrument}|${expiry}`;

          // Check if we already have cached keys for this instrument+expiry combination
          const cachedKeys = getInstrumentKeysForExpiry(cacheKey);
          if (cachedKeys && cachedKeys.length > 0) {
            console.log('SpreadAnalyzer - Using cached keys for', cacheKey);
            cachedKeys.forEach(key => allKeys.add(key));
            continue;
          }

          // Fetch from API using both instrument and expiry
          console.log('SpreadAnalyzer - Fetching from API for expiry:', expiry);
          const response = await fetch(`http://localhost:8080/api/config?instrument_key=${encodeURIComponent(selectedInstrument)}&expiry=${encodeURIComponent(expiry)}`);
          const result = await response.json();

          if (result.success && result.data && result.data.instrument_keys) {
            const keys = result.data.instrument_keys;

            // Cache the keys in Zustand store with instrument+expiry combination
            setInstrumentKeysForExpiry(cacheKey, keys);
            keys.forEach((key: string) => allKeys.add(key));

            console.log('SpreadAnalyzer - Fetched', keys.length, 'instrument keys for', cacheKey);
          } else {
            console.warn('SpreadAnalyzer - ⚠️ Instrument keys not found for expiry:', expiry);
          }
        }

        // Update instrument keys with all fetched keys
        const keysArray = Array.from(allKeys);
        console.log('SpreadAnalyzer - Total instrument keys to subscribe:', keysArray.length);

        // IMPORTANT: Always update instrument keys even if same length to trigger WebSocket re-subscription
        setInstrumentKeys(keysArray);

        console.log('SpreadAnalyzer - ✅ Instrument keys updated');
      } catch (error) {
        console.error('SpreadAnalyzer - ❌ Error fetching instrument keys:', error);
      }
    };

    fetchInstrumentKeysForExpiry();
  }, [selectedExpiry, selectedCalendarExpiries, selectedView, selectedInstrument, getInstrumentKeysForExpiry, setInstrumentKeysForExpiry]);

  // Merge WebSocket market data with spread analyzer data and trigger exposure calculation
  // OPTIMIZED: Create reverse lookup map for fast strike-to-keys lookups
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

  useEffect(() => {
    if (data.length === 0 || !selectedInstrument) {
      console.log('SpreadAnalyzer - WebSocket merge skipped: data.length =', data.length, 'selectedInstrument =', selectedInstrument);
      return;
    }

    // Extract spot LTP from WebSocket data based on selected instrument
    const spotIndexKey = getSpotIndexKey(selectedInstrument);
    const spotData = marketData.get(spotIndexKey);
    if (spotData && spotData.ltp > 0) {
      setSpotLTP(spotData.ltp);
      console.log('SpreadAnalyzer - Spot LTP updated:', spotData.ltp, 'for', spotIndexKey);
    }

    // Only proceed with data updates if we have WebSocket data
    if (marketData.size === 0 || strikeToKeysMap.size === 0) {
      console.log('SpreadAnalyzer - WebSocket merge skipped: marketData.size =', marketData.size, 'strikeToKeysMap.size =', strikeToKeysMap.size);
      return;
    }

    console.log('SpreadAnalyzer - WebSocket merge running. marketData.size =', marketData.size, 'strikeToKeysMap.size =', strikeToKeysMap.size, 'data.length =', data.length);

    let updatedCallsCount = 0;
    let updatedPutsCount = 0;

    // Build expiry data map for calendar view (data organized by expiry and strike)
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
          call_iv: 0,
          put_ltp: 0,
          put_iv: 0,
        });
      }

      const strikeData = strikeMap.get(strike)!;
      const marketDataForInstrument = marketData.get(instrumentKey);

      if (marketDataForInstrument) {
        if (optionType === 'CE') {
          strikeData.call_ltp = marketDataForInstrument.ltp;
          strikeData.call_iv = marketDataForInstrument.iv;
        } else if (optionType === 'PE') {
          strikeData.put_ltp = marketDataForInstrument.ltp;
          strikeData.put_iv = marketDataForInstrument.iv;
        }
      }
    });

    setExpiryDataMap(newExpiryDataMap);

    // OPTIMIZED: Use Map-based O(1) lookups instead of O(n*m) search
    setData((currentData) => {
      let hasChanges = false;

      const updatedData = currentData.map((row) => {
        // Fast O(1) lookup instead of O(m) search through instrumentMap
        const keys = strikeToKeysMap.get(row.strike_price);
        if (!keys) return row;

        let rowChanged = false;
        const updatedRow = { ...row };

        // Update CALL data from WebSocket if available
        if (keys.callKey && marketData.has(keys.callKey)) {
          const callData = marketData.get(keys.callKey)!;
          if (updatedRow.call_ltp !== callData.ltp || updatedRow.call_oi !== callData.oi) {
            rowChanged = true;
            updatedCallsCount++;
            updatedRow.call_ltp = callData.ltp;
            updatedRow.call_delta = callData.delta;
            updatedRow.call_gamma = callData.gamma;
            updatedRow.call_theta = callData.theta;
            updatedRow.call_vega = callData.vega;
            updatedRow.call_iv = callData.iv;
            updatedRow.call_oi = callData.oi;
          }
        }

        // Update PUT data from WebSocket if available
        if (keys.putKey && marketData.has(keys.putKey)) {
          const putData = marketData.get(keys.putKey)!;
          if (updatedRow.put_ltp !== putData.ltp || updatedRow.put_oi !== putData.oi) {
            rowChanged = true;
            updatedPutsCount++;
            updatedRow.put_ltp = putData.ltp;
            updatedRow.put_delta = putData.delta;
            updatedRow.put_gamma = putData.gamma;
            updatedRow.put_theta = putData.theta;
            updatedRow.put_vega = putData.vega;
            updatedRow.put_iv = putData.iv;
            updatedRow.put_oi = putData.oi;
          }
        }

        if (rowChanged) {
          // Recalculate straddle values
          updatedRow.straddle = updatedRow.call_ltp + updatedRow.put_ltp;
          updatedRow.straddle_chg = updatedRow.straddle - updatedRow.closing_straddle;
          updatedRow.straddle_chg_percent = updatedRow.closing_straddle !== 0
            ? (updatedRow.straddle_chg / updatedRow.closing_straddle) * 100
            : 0;

          // Recalculate net Greeks
          updatedRow.net_delta = updatedRow.call_delta + updatedRow.put_delta;
          updatedRow.net_gamma = updatedRow.call_gamma + updatedRow.put_gamma;
          updatedRow.net_theta = updatedRow.call_theta + updatedRow.put_theta;
          updatedRow.net_vega = updatedRow.call_vega + updatedRow.put_vega;

          hasChanges = true;
        }

        return rowChanged ? updatedRow : row; // Return original row object if unchanged
      });

      // Only trigger re-render if something actually changed
      if (hasChanges) {
        console.log('SpreadAnalyzer - WebSocket merge: Updated', updatedCallsCount, 'calls and', updatedPutsCount, 'puts');
      }
      return hasChanges ? updatedData : currentData;
    });
  }, [marketData, strikeToKeysMap, data.length]);

  // Calculate exposure values AFTER WebSocket data is merged
  useEffect(() => {
    if (data.length === 0 || spotLTP === 0 || !selectedInstrument) {
      return;
    }

    setData((currentData) => {
      let hasChanges = false;

      const updatedData = currentData.map((row) => {
        const spotSquared = spotLTP * spotLTP;
        const gammaMultiplier = 0.01;
        const lotSize = getLotSize(selectedInstrument);

        // Calculate Delta OI
        const newCallDeltaOI = Math.round(row.call_delta * row.call_oi * lotSize);
        const newPutDeltaOI = Math.round(row.put_delta * row.put_oi * lotSize);

        // Calculate Gamma Exposure
        const newCallGammaExp = Math.round(
          row.call_gamma * row.call_oi * spotSquared * gammaMultiplier * lotSize
        );
        const newPutGammaExp = Math.round(
          -1 * row.put_gamma * row.put_oi * spotSquared * gammaMultiplier * lotSize
        );
        const newNetGammaExp = newCallGammaExp + newPutGammaExp;

        // Check if any exposure values changed
        if (
          row.call_delta_oi !== newCallDeltaOI ||
          row.put_delta_oi !== newPutDeltaOI ||
          row.call_gamma_exposure !== newCallGammaExp ||
          row.put_gamma_exposure !== newPutGammaExp ||
          row.net_gamma_exposure !== newNetGammaExp
        ) {
          hasChanges = true;
          return {
            ...row,
            call_delta_oi: newCallDeltaOI,
            put_delta_oi: newPutDeltaOI,
            call_gamma_exposure: newCallGammaExp,
            put_gamma_exposure: newPutGammaExp,
            net_gamma_exposure: newNetGammaExp,
          };
        }

        return row;
      });

      return hasChanges ? updatedData : currentData;
    });
  }, [data.length, spotLTP, selectedInstrument]);

  // Note: Exposure calculations are now done in a separate effect after WebSocket data merge
  // for immediate real-time updates. The exposure worker is kept initialized but not used
  // for regular updates. It can be used for batch calculations if needed in the future.

  // Auto-scroll to ATM strike ONLY when data first loads (not on every change)
  const hasScrolledToATM = useRef<boolean>(false);

  // Reset scroll flag when expiry or view changes
  useEffect(() => {
    hasScrolledToATM.current = false;
  }, [selectedExpiry, selectedView]);

  useEffect(() => {
    if (sortedData.length === 0 || atmStrike === 0 || !gridRef.current) return;

    // Only auto-scroll once when data first loads
    if (!hasScrolledToATM.current) {
      const atmRowIndex = sortedData.findIndex(row => row.strike_price === atmStrike);

      if (atmRowIndex !== -1) {
        isAutoScrolling.current = true;
        setTimeout(() => {
          try {
            if (gridRef.current?.scrollTo) {
              gridRef.current.scrollTo(0, atmRowIndex, 'vertical', 0, 0, {
                vAlign: 'center'
              });
              hasScrolledToATM.current = true;
            }
          } catch (error) {
            console.error('Failed to auto-scroll to ATM strike:', error);
          }
          isAutoScrolling.current = false;
        }, 100);
      }
    }
  }, [sortedData.length, atmStrike]);

  // Fetch data from backend
  // Only poll every 1 second when WebSocket is DISCONNECTED
  useEffect(() => {
    // Don't fetch if selectedInstrument or selectedExpiry is not set
    if (!selectedInstrument || !selectedExpiry) return;

    const fetchData = async () => {
      try {
        // Extract underlying name from selected instrument (same as OptionChain)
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

        const targetUnderlying = extractUnderlyingName(selectedInstrument);
        console.log('SpreadAnalyzer - Fetching data for underlying:', targetUnderlying, 'expiry:', selectedExpiry);

        // Single aggregated fetch: [0]=ltp, [1]=prices, [2]=oi, [3]=greeks, [4]=exposure, [5]=gamma, [6]=instruments
        const spreadResponse = await fetch(`http://localhost:8080/api/spread-data?expiry=${encodeURIComponent(selectedExpiry)}&underlying=${encodeURIComponent(targetUnderlying)}&gamma_mode=${gammaExposureMode}`);
        const spreadResult = await spreadResponse.json();

        if (!spreadResult.success || !Array.isArray(spreadResult.data) || spreadResult.data.length < 7) {
          console.error('SpreadAnalyzer - spread-data API failed or invalid format');
          return;
        }

        // Extract from positional array
        const ltpResult = { success: true, data: spreadResult.data[0] };
        const pricesResult = { success: true, data: spreadResult.data[1] };
        const oiResult = { success: true, data: spreadResult.data[2] };
        const greeksResult = { success: true, data: spreadResult.data[3] };
        const exposureResult = { success: true, data: spreadResult.data[4] };
        const gammaExposureResult = { success: true, data: spreadResult.data[5] };
        const instrumentsResult = { success: true, data: spreadResult.data[6] };

        console.log('SpreadAnalyzer - API Results (single call):');
        console.log('  - LTP data:', ltpResult.data ? `${ltpResult.data.length} rows` : 'null');
        console.log('  - Prices data:', pricesResult.data?.prices ? `${pricesResult.data.prices.length} rows` : 'null');
        console.log('  - Instruments:', instrumentsResult.data?.instruments_by_underlying ? Object.keys(instrumentsResult.data.instruments_by_underlying).length + ' underlyings' : 'null');
        console.log('  - OI data:', oiResult.data?.raw_oi ? `${oiResult.data.raw_oi.length} rows` : 'null');
        console.log('  - Greeks data:', greeksResult.data ? `${greeksResult.data.length} rows` : 'null');

        if (ltpResult.data &&
            pricesResult.data &&
            instrumentsResult.data &&
            oiResult.data &&
            exposureResult.data &&
            gammaExposureResult.data &&
            greeksResult.data) {

          // Build instrument map for WebSocket data mapping
          // Include instruments from all relevant expiries based on current view
          if (instrumentsResult.data.instruments_by_underlying) {
            const newInstrumentMap = new Map();

            // Determine which expiries to include in the instrument map
            let expiriesToMap: string[] = [];
            if (selectedView === 'calendar' && selectedCalendarExpiries.length > 0) {
              // In calendar view, include all selected calendar expiries
              expiriesToMap = selectedCalendarExpiries;
            } else if (selectedExpiry) {
              // In other views, use the main selected expiry
              expiriesToMap = [selectedExpiry];
            }

            // Extract underlying name from selected instrument using the same logic as worker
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

            const targetUnderlying = extractUnderlyingName(selectedInstrument);
            console.log('SpreadAnalyzer - Filtering instruments for underlying:', targetUnderlying);

            // Build map ONLY for the target underlying
            if (instrumentsResult.data.instruments_by_underlying[targetUnderlying]) {
              const instruments = instrumentsResult.data.instruments_by_underlying[targetUnderlying];
              instruments.forEach((inst: any) => {
                if (expiriesToMap.includes(inst.expiry) && inst.instrument_key) {
                  newInstrumentMap.set(inst.instrument_key, {
                    id: inst.id,
                    strike: inst.strike_price,
                    optionType: inst.option_type,
                    expiry: inst.expiry,
                  });
                }
              });
            }

            console.log('SpreadAnalyzer - Instrument map built with', newInstrumentMap.size, 'instruments for', targetUnderlying);
            setInstrumentMap(newInstrumentMap);
          }

          const workerInput = {
            ltpData: ltpResult.data,
            pricesData: pricesResult.data.prices,
            oiData: oiResult.data?.raw_oi || [],
            exposureData: exposureResult.data?.exposure_data || [],
            gammaExposureData: gammaExposureResult.data?.gamma_exposure_data || [],
            greeksData: greeksResult.data || [],
            instrumentsByUnderlying: instrumentsResult.data.instruments_by_underlying,
            selectedExpiry: selectedExpiry || '', // Send empty string if no expiry selected yet
            selectedInstrument: selectedInstrument || '' // Send selected instrument for filtering
          };

          console.log('SpreadAnalyzer - Sending to worker:');
          console.log('  - Selected Instrument:', selectedInstrument);
          console.log('  - Selected Expiry:', selectedExpiry);

          workerRef.current?.postMessage(workerInput);
        } else {
          console.error('One or more API calls failed:');
          console.error('- LTP success:', ltpResult.success);
          console.error('- Prices success:', pricesResult.success);
          console.error('- Instruments success:', instrumentsResult.success);
          console.error('- OI success:', oiResult.success);
          console.error('- Exposure success:', exposureResult.success);
          console.error('- Gamma Exposure success:', gammaExposureResult.success);
          console.error('- Greeks success:', greeksResult.success);
        }
      } catch (error) {
        console.error('Failed to fetch spread data:', error);
      }
    };

    // Always fetch once on mount or when dependencies change
    fetchData();

    // Only set up polling when WebSocket is disconnected
    if (!isConnected) {
      const interval = setInterval(fetchData, 10000);
      return () => clearInterval(interval);
    }
  }, [selectedExpiry, selectedCalendarExpiries, selectedView, gammaExposureMode, selectedInstrument, isConnected]);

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

  // Calculate max values for each column that needs bars
  const columnMaxValues = useCallback(() => {
    if (data.length === 0) return {};

    const maxValues: { [key: string]: number } = {};

    // Column IDs that need bars
    const columnsWithBars = [
      'call_oi', 'call_oi_chg', 'call_delta_oi',
      'put_oi', 'put_oi_chg', 'put_delta_oi',
      'call_gamma_exposure', 'put_gamma_exposure', 'net_gamma_exposure',
      'straddle_oi'
    ];

    columnsWithBars.forEach(columnId => {
      let maxAbs = 0;
      data.forEach(row => {
        let value = 0;
        switch (columnId) {
          case 'call_oi': value = Math.abs(row.call_oi); break;
          case 'call_oi_chg': value = Math.abs(row.call_oi_chg); break;
          case 'call_delta_oi': value = Math.abs(row.call_delta_oi); break;
          case 'put_oi': value = Math.abs(row.put_oi); break;
          case 'put_oi_chg': value = Math.abs(row.put_oi_chg); break;
          case 'put_delta_oi': value = Math.abs(row.put_delta_oi); break;
          case 'call_gamma_exposure': value = Math.abs(row.call_gamma_exposure); break;
          case 'put_gamma_exposure': value = Math.abs(row.put_gamma_exposure); break;
          case 'net_gamma_exposure': value = Math.abs(row.net_gamma_exposure); break;
          case 'straddle_oi': value = Math.abs(row.straddle_oi); break;
        }
        if (value > maxAbs) maxAbs = value;
      });
      maxValues[columnId] = maxAbs;
    });

    return maxValues;
  }, [data]);

  // Draw custom cell with bars
  const drawCell = useCallback((args: any) => {
    const { ctx, theme, rect, col, row, cell } = args;

    const rowData = sortedData[row];
    if (!rowData) return false;

    const column = columns[col];
    if (!column) return false;

    const columnId = column.id as string;

    // Check if this row is the ATM strike
    const isATMRow = atmStrike > 0 && rowData.strike_price === atmStrike;

    // Check if this is an ITM option
    // Call ITM: strike < ATM (lower strikes are ITM for calls)
    // Put ITM: strike > ATM (higher strikes are ITM for puts)
    const isCallITM = atmStrike > 0 && rowData.strike_price < atmStrike;
    const isPutITM = atmStrike > 0 && rowData.strike_price > atmStrike;

    // Check if current column is on call or put side
    const isCallColumn = columnId.startsWith('call_');
    const isPutColumn = columnId.startsWith('put_');

    // Special handling for strike_price column - add chart icon
    if (column.id === 'strike_price') {
      // Fill background with ATM/hover highlight
      if (isATMRow) {
        ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
      } else if (hoveredRow === row) {
        ctx.fillStyle = 'rgba(59, 130, 246, 0.15)';
      } else {
        ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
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
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const textX = rect.x + 8;
      const textY = rect.y + rect.height / 2;
      ctx.fillText(rowData.strike_price.toFixed(2), textX, textY);

      // Draw small chart icon on the right
      const iconSize = 16;
      const iconX = rect.x + rect.width - iconSize - 8;
      const iconY = rect.y + (rect.height - iconSize) / 2;

      // Draw chart icon (simple line chart)
      ctx.strokeStyle = isATMRow ? '#fbbf24' : '#3b82f6';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      // Draw a simple candlestick-like icon
      ctx.moveTo(iconX + 2, iconY + iconSize - 4);
      ctx.lineTo(iconX + 4, iconY + 8);
      ctx.lineTo(iconX + 7, iconY + 10);
      ctx.lineTo(iconX + 10, iconY + 4);
      ctx.lineTo(iconX + 13, iconY + 6);
      ctx.lineTo(iconX + iconSize - 2, iconY + 2);
      ctx.stroke();

      return true;
    }

    // Special handling for spread columns
    const isCallSpreadColumn = column.id === 'call_spread';
    const isPutSpreadColumn = column.id === 'put_spread';

    if (isCallSpreadColumn || isPutSpreadColumn) {
      // Fill cell background
      if (isATMRow) {
        // ATM row: yellow highlight
        ctx.fillStyle = 'rgba(251, 191, 36, 0.25)';
      } else if (hoveredRow === row) {
        // Hovered row: blue highlight
        ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
      } else if (isCallSpreadColumn && isCallITM) {
        // Call options below ATM: yellow tint (ITM/favorable)
        ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
      } else if (isPutSpreadColumn && isPutITM) {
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

      // Draw subtle border for hovered row
      if (hoveredRow === row) {
        ctx.strokeStyle = 'rgba(59, 130, 246, 0.3)';
        ctx.lineWidth = 1;
        ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
      }

      // Calculate spread: Near expiry LTP - Far expiry LTP (always near minus far, regardless of selection order)
      let spreadValue = 0;
      if (selectedCalendarExpiries.length >= 2) {
        const optionType = isCallSpreadColumn ? 'call' : 'put';
        const result = determineNearFarExpiries(selectedCalendarExpiries, expiryDataMap, rowData.strike_price, optionType);

        if (result) {
          // Spread = Near Expiry LTP - Far Expiry LTP
          spreadValue = result.nearLTP - result.farLTP;
        }
      }

      // Format spread value
      const spreadDisplay = spreadValue !== 0
        ? spreadValue.toFixed(2)
        : '0.00';

      // Set text color based on positive/negative
      if (spreadValue > 0) {
        ctx.fillStyle = '#10b981'; // Green for positive
      } else if (spreadValue < 0) {
        ctx.fillStyle = '#ef4444'; // Red for negative
      } else {
        ctx.fillStyle = theme.textDark; // Default for zero
      }

      ctx.font = 'bold 14px Inter, system-ui, sans-serif'; // Larger and bold font
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(spreadDisplay, rect.x + rect.width / 2, rect.y + rect.height / 2);

      return true;
    }

    // Special handling for Call/Put LTP and IV columns
    const isCallLtpColumn = column.id === 'call_ltp' || (column.id && column.id.startsWith('call_ltp_'));
    const isPutLtpColumn = column.id === 'put_ltp' || (column.id && column.id.startsWith('put_ltp_'));
    const isCallIvColumn = column.id && column.id.startsWith('call_iv_');
    const isPutIvColumn = column.id && column.id.startsWith('put_iv_');

    if (isCallLtpColumn || isPutLtpColumn || isCallIvColumn || isPutIvColumn) {
      // Fill cell background
      if (isATMRow) {
        // ATM row: yellow highlight
        ctx.fillStyle = 'rgba(251, 191, 36, 0.25)';
      } else if (hoveredRow === row) {
        // Hovered row: blue highlight
        ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
      } else if ((isCallLtpColumn || isCallIvColumn) && isCallITM) {
        // Call options below ATM: yellow tint (ITM/favorable)
        ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
      } else if ((isPutLtpColumn || isPutIvColumn) && isPutITM) {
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

      // Draw subtle border for hovered row
      if (hoveredRow === row) {
        ctx.strokeStyle = 'rgba(59, 130, 246, 0.3)';
        ctx.lineWidth = 1;
        ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
      }

      // Get LTP and IV values - check if this is a dynamic calendar column
      let ltpValue = 0;
      let ivValue = 0;

      if (column.id && column.id.startsWith('call_ltp_') && column.id !== 'call_ltp') {
        // Dynamic call LTP column for specific expiry
        const expiry = column.id.replace('call_ltp_', '');
        const expiryData = expiryDataMap.get(expiry);
        if (expiryData) {
          const strikeData = expiryData.get(rowData.strike_price);
          if (strikeData) {
            ltpValue = strikeData.call_ltp;
          }
        }
      } else if (column.id && column.id.startsWith('call_iv_')) {
        // Dynamic call IV column for specific expiry
        const expiry = column.id.replace('call_iv_', '');
        const expiryData = expiryDataMap.get(expiry);
        if (expiryData) {
          const strikeData = expiryData.get(rowData.strike_price);
          if (strikeData) {
            ivValue = strikeData.call_iv;
          }
        }
      } else if (column.id && column.id.startsWith('put_ltp_') && column.id !== 'put_ltp') {
        // Dynamic put LTP column for specific expiry
        const expiry = column.id.replace('put_ltp_', '');
        const expiryData = expiryDataMap.get(expiry);
        if (expiryData) {
          const strikeData = expiryData.get(rowData.strike_price);
          if (strikeData) {
            ltpValue = strikeData.put_ltp;
          }
        }
      } else if (column.id && column.id.startsWith('put_iv_')) {
        // Dynamic put IV column for specific expiry
        const expiry = column.id.replace('put_iv_', '');
        const expiryData = expiryDataMap.get(expiry);
        if (expiryData) {
          const strikeData = expiryData.get(rowData.strike_price);
          if (strikeData) {
            ivValue = strikeData.put_iv;
          }
        }
      } else {
        // Default columns
        ivValue = isCallLtpColumn || isCallIvColumn ? rowData.call_iv : rowData.put_iv;
        ltpValue = isCallLtpColumn ? rowData.call_ltp : rowData.put_ltp;
      }

      // Format and display based on column type
      let textToDisplay: string;
      if (isCallIvColumn || isPutIvColumn) {
        // IV columns - show IV value with percentage
        textToDisplay = ivValue !== undefined && ivValue !== null && !isNaN(ivValue)
          ? ivValue.toFixed(2) + '%'
          : '-';
      } else {
        // LTP columns - show LTP value
        textToDisplay = ltpValue !== undefined && ltpValue !== null && !isNaN(ltpValue)
          ? ltpValue.toFixed(2)
          : '-';
      }

      ctx.fillStyle = theme.textDark;
      ctx.font = theme.baseFontStyle;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(textToDisplay, rect.x + rect.width / 2, rect.y + rect.height / 2);

      return true;
    }

    // Columns that should have VISIBLE bars
    const columnsWithVisibleBars = [
      'call_oi', 'call_oi_chg', 'call_delta_oi',
      'put_oi', 'put_oi_chg', 'put_delta_oi',
      'call_gamma_exposure', 'put_gamma_exposure', 'net_gamma_exposure',
      'straddle_oi'
    ];
    const shouldShowBar = column.id && columnsWithVisibleBars.includes(column.id);

    let value = 0;
    let isOIChg = false;
    switch (column.id) {
      case 'strike_price': value = rowData.strike_price; break;
      case 'call_ltp': value = rowData.call_ltp; break;
      case 'put_ltp': value = rowData.put_ltp; break;
      case 'straddle': value = rowData.straddle; break;
      case 'straddle_chg': value = rowData.straddle_chg; isOIChg = true; break;
      case 'straddle_chg_percent': value = rowData.straddle_chg_percent; isOIChg = true; break;
      case 'call_oi': value = rowData.call_oi; break;
      case 'call_oi_chg': value = rowData.call_oi_chg; isOIChg = true; break;
      case 'call_delta_oi': value = rowData.call_delta_oi; break;
      case 'put_oi': value = rowData.put_oi; break;
      case 'put_oi_chg': value = rowData.put_oi_chg; isOIChg = true; break;
      case 'put_delta_oi': value = rowData.put_delta_oi; break;
      case 'straddle_pcr': value = rowData.straddle_pcr; break;
      case 'delta_oi_pcr': value = rowData.delta_oi_pcr; break;
      case 'straddle_oi': value = rowData.straddle_oi; break;
      case 'straddle_volume': value = rowData.straddle_volume; break;
      case 'call_gamma_exposure': value = rowData.call_gamma_exposure; break;
      case 'put_gamma_exposure': value = rowData.put_gamma_exposure; break;
      case 'net_gamma_exposure': value = rowData.net_gamma_exposure; isOIChg = true; break;
      case 'call_delta': value = rowData.call_delta; break;
      case 'put_delta': value = rowData.put_delta; break;
      case 'net_delta': value = rowData.net_delta; isOIChg = true; break;
      case 'call_gamma': value = rowData.call_gamma; break;
      case 'put_gamma': value = rowData.put_gamma; break;
      case 'net_gamma': value = rowData.net_gamma; isOIChg = true; break;
      case 'call_theta': value = rowData.call_theta; break;
      case 'put_theta': value = rowData.put_theta; break;
      case 'net_theta': value = rowData.net_theta; isOIChg = true; break;
      case 'call_vega': value = rowData.call_vega; break;
      case 'put_vega': value = rowData.put_vega; break;
      case 'net_vega': value = rowData.net_vega; isOIChg = true; break;
      case 'call_iv': value = rowData.call_iv; break;
      case 'put_iv': value = rowData.put_iv; break;
      default: return false;
    }

    if (value === undefined || value === null || isNaN(value)) return false;

    // Fill cell background
    if (isATMRow) {
      // ATM row: yellow highlight
      ctx.fillStyle = 'rgba(251, 191, 36, 0.15)';
    } else if (hoveredRow === row) {
      // Hovered row: blue highlight
      ctx.fillStyle = 'rgba(59, 130, 246, 0.12)';
    } else if (isCallColumn && isCallITM) {
      // Call options below ATM: green tint (ITM/favorable)
      ctx.fillStyle = 'rgba(16, 185, 129, 0.08)';
    } else if (isPutColumn && isPutITM) {
      // Put options above ATM: red tint (ITM/favorable)
      ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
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

    // Draw bar (visible or invisible)
    if (shouldShowBar && column.id) {
      const maxValues = columnMaxValues();
      const maxValue = maxValues[column.id] || 1;
      const percentage = Math.abs(value) / maxValue;

      const barHeight = rect.height;
      const barWidth = rect.width * percentage;
      const padding = 4;

      // Use different color for straddle_oi column
      if (column.id === 'straddle_oi') {
        ctx.fillStyle = 'rgba(59, 130, 246, 0.15)';  // Blue for straddle_oi
      } else {
        ctx.fillStyle = value >= 0
          ? 'rgba(16, 185, 129, 0.15)'  // Green for positive
          : 'rgba(239, 68, 68, 0.15)';   // Red for negative
      }

      if (value >= 0) {
        // Positive: bar from left to right
        ctx.fillRect(rect.x + padding, rect.y, barWidth - padding, barHeight);
      } else {
        // Negative: bar from right to left
        ctx.fillRect(rect.x + rect.width - barWidth, rect.y, barWidth - padding, barHeight);
      }
    }

    // Draw text on top of the bar
    const displayData = cell.displayData;

    // Set text color
    if (isOIChg) {
      ctx.fillStyle = value > 0 ? '#10b981' : value < 0 ? '#ef4444' : '#ffffff';
    } else {
      ctx.fillStyle = theme.textDark;
    }

    ctx.font = theme.baseFontStyle;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const textX = rect.x + rect.width - 8;
    const textY = rect.y + rect.height / 2;
    ctx.fillText(displayData, textX, textY);

    return true; // Return true since we drew everything including text
  }, [sortedData, columnMaxValues, columns, hoveredRow, expiryDataMap, selectedCalendarExpiries]);

  // Get cell content callback
  const getCellContent = useCallback(
    (cell: Item): any => {
      const [col, row] = cell;
      const rowData = sortedData[row];

      if (!rowData) {
        return {
          kind: GridCellKind.Text,
          data: '',
          displayData: '',
          allowOverlay: false,
        };
      }

      const column = columns[col];
      if (!column) {
        return {
          kind: GridCellKind.Text,
          data: '',
          displayData: '',
          allowOverlay: false,
        };
      }

      let value: number;
      let isPercentage = false;
      let isOI = false;
      let shouldColor = false;
      let isGreek = false;
      let isDeltaOI = false;

      // Handle spread columns
      if (column.id === 'call_spread' || column.id === 'put_spread') {
        // Calculate spread: Near expiry LTP - Far expiry LTP (always near minus far, regardless of selection order)
        if (selectedCalendarExpiries.length >= 2) {
          const optionType = column.id === 'call_spread' ? 'call' : 'put';
          const result = determineNearFarExpiries(selectedCalendarExpiries, expiryDataMap, rowData.strike_price, optionType);

          if (result) {
            // Spread = Near Expiry LTP - Far Expiry LTP
            value = result.nearLTP - result.farLTP;
          } else {
            value = 0;
          }
        } else {
          value = 0;
        }
        shouldColor = true; // Color positive/negative spreads
      }
      // Handle dynamic calendar spread columns
      else if (column.id && column.id.startsWith('call_ltp_')) {
        // Dynamic call column for specific expiry
        const expiry = column.id.replace('call_ltp_', '');
        const expiryData = expiryDataMap.get(expiry);
        if (expiryData) {
          const strikeData = expiryData.get(rowData.strike_price);
          value = strikeData?.call_ltp || 0;
        } else {
          value = 0;
        }
      } else if (column.id && column.id.startsWith('put_ltp_')) {
        // Dynamic put column for specific expiry
        const expiry = column.id.replace('put_ltp_', '');
        const expiryData = expiryDataMap.get(expiry);
        if (expiryData) {
          const strikeData = expiryData.get(rowData.strike_price);
          value = strikeData?.put_ltp || 0;
        } else {
          value = 0;
        }
      } else {
        switch (column.id) {
          case 'strike_price':
            value = rowData.strike_price;
            break;
          case 'call_ltp':
            value = rowData.call_ltp;
            break;
          case 'put_ltp':
            value = rowData.put_ltp;
            break;
          case 'straddle':
            value = rowData.straddle;
            break;
          case 'straddle_chg':
            value = rowData.straddle_chg;
            shouldColor = true;
            break;
          case 'straddle_chg_percent':
            value = rowData.straddle_chg_percent;
            isPercentage = true;
            shouldColor = true;
            break;
          case 'call_oi':
            value = rowData.call_oi;
            isOI = true;
            break;
          case 'call_oi_chg':
            value = rowData.call_oi_chg;
            isOI = true;
            shouldColor = true;
            break;
          case 'call_delta_oi':
            value = rowData.call_delta_oi;
            isDeltaOI = true;
            break;
          case 'put_oi':
            value = rowData.put_oi;
            isOI = true;
            break;
          case 'put_oi_chg':
            value = rowData.put_oi_chg;
            isOI = true;
            shouldColor = true;
            break;
          case 'put_delta_oi':
            value = rowData.put_delta_oi;
            isDeltaOI = true;
            break;
          case 'straddle_pcr':
            value = rowData.straddle_pcr;
            break;
          case 'delta_oi_pcr':
            value = rowData.delta_oi_pcr;
            break;
          case 'straddle_oi':
            value = rowData.straddle_oi;
            isOI = true;
            break;
          case 'straddle_volume':
            value = rowData.straddle_volume;
            isOI = true;
            break;
          case 'call_gamma_exposure':
            value = rowData.call_gamma_exposure;
            isDeltaOI = true;
            break;
          case 'put_gamma_exposure':
            value = rowData.put_gamma_exposure;
            isDeltaOI = true;
            break;
          case 'net_gamma_exposure':
            value = rowData.net_gamma_exposure;
            isDeltaOI = true;
            shouldColor = true;
            break;
          case 'call_delta':
            value = rowData.call_delta;
            isGreek = true;
            break;
          case 'put_delta':
            value = rowData.put_delta;
            isGreek = true;
            break;
          case 'net_delta':
            value = rowData.net_delta;
            isGreek = true;
            shouldColor = true;
            break;
          case 'call_gamma':
            value = rowData.call_gamma;
            isGreek = true;
            break;
          case 'put_gamma':
            value = rowData.put_gamma;
            isGreek = true;
            break;
          case 'net_gamma':
            value = rowData.net_gamma;
            isGreek = true;
            shouldColor = true;
            break;
          case 'call_theta':
            value = rowData.call_theta;
            isGreek = true;
            break;
          case 'put_theta':
            value = rowData.put_theta;
            isGreek = true;
            break;
          case 'net_theta':
            value = rowData.net_theta;
            isGreek = true;
            shouldColor = true;
            break;
          case 'call_vega':
            value = rowData.call_vega;
            isGreek = true;
            break;
          case 'put_vega':
            value = rowData.put_vega;
            isGreek = true;
            break;
          case 'net_vega':
            value = rowData.net_vega;
            isGreek = true;
            shouldColor = true;
            break;
          case 'call_iv':
            value = rowData.call_iv;
            isPercentage = true;
            break;
          case 'put_iv':
            value = rowData.put_iv;
            isPercentage = true;
            break;
          default:
            value = 0;
        }
      }

      // Format display based on type
      let displayData = '';
      if (value === undefined || value === null || isNaN(value)) {
        displayData = '-';
      } else if (isPercentage) {
        displayData = value.toFixed(2) + '%';
      } else if (isDeltaOI) {
        displayData = value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
      } else if (isOI) {
        displayData = formatOI(value);
      } else if (isGreek) {
        displayData = value.toFixed(4);
      } else {
        displayData = value.toFixed(2);
      }

      // Apply color if needed
      if (shouldColor) {
        return {
          kind: GridCellKind.Number,
          data: value,
          displayData: displayData,
          allowOverlay: false,
          themeOverride: {
            textDark: value > 0 ? '#10b981' : value < 0 ? '#ef4444' : '#ffffff',
          },
        };
      }

      return {
        kind: GridCellKind.Number,
        data: value,
        displayData: displayData,
        allowOverlay: false,
      };
    },
    [sortedData, columns, expiryDataMap]
  );

  // Handler for cell clicks - fetch OHLC data and show chart
  const handleCellClick = useCallback(async (cell: Item) => {
    const [col, row] = cell;
    const column = columns[col];
    const rowData = sortedData[row];

    if (!column || !rowData) return;

    const strikePrice = rowData.strike_price;

    // Debug: Log which column was clicked
    

    // Handle spread column clicks - show spread chart
    if (column.id === 'call_spread' || column.id === 'put_spread') {
      if (selectedCalendarExpiries.length < 2) {
        console.error('Need at least 2 expiries selected for spread chart');
        return;
      }

      const firstExpiry = selectedCalendarExpiries[0];
      const secondExpiry = selectedCalendarExpiries[1];
      const isCallSpread = column.id === 'call_spread';

      // Determine near and far expiry based on dates
      const firstDate = parseExpiryDate(firstExpiry);
      const secondDate = parseExpiryDate(secondExpiry);

      let nearExpiry: string;
      let farExpiry: string;

      // Near expiry = earlier date (closer to today)
      if (firstDate < secondDate) {
        nearExpiry = firstExpiry;
        farExpiry = secondExpiry;
      } else {
        nearExpiry = secondExpiry;
        farExpiry = firstExpiry;
      }

      try {
        

        // Get instrument keys for both expiries - SEQUENTIALLY to avoid race condition
        const getInstrumentKeysForExpiry = (expiry: string) => {
          return new Promise<{ callKey: string; putKey: string }>((resolve) => {
            const handleWorkerMessage = (e: MessageEvent) => {
              if (e.data.type === 'INSTRUMENT_KEYS') {
                workerRef.current?.removeEventListener('message', handleWorkerMessage);
                
                resolve({
                  callKey: e.data.callInstrumentKey,
                  putKey: e.data.putInstrumentKey
                });
              }
            };
            workerRef.current?.addEventListener('message', handleWorkerMessage);
            
            workerRef.current?.postMessage({
              type: 'GET_INSTRUMENT_KEYS',
              strikePrice,
              expiry
            });
          });
        };

        // Fetch instrument keys for near and far expiry SEQUENTIALLY
        
        const nearExpiryKeys = await getInstrumentKeysForExpiry(nearExpiry);
        

        
        const farExpiryKeys = await getInstrumentKeysForExpiry(farExpiry);
        

        // Select the appropriate instrument keys based on call/put
        const nearInstrumentKey = isCallSpread ? nearExpiryKeys.callKey : nearExpiryKeys.putKey;
        const farInstrumentKey = isCallSpread ? farExpiryKeys.callKey : farExpiryKeys.putKey;

        

        // Fetch candle data using public-candles API
        const today = new Date();
        today.setHours(23, 59, 59, 999);
        const spreadFromMs = today.getTime();

        const [nearResponse, farResponse] = await Promise.all([
          fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(nearInstrumentKey)}&interval=I1&from=${spreadFromMs}&limit=500`),
          fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(farInstrumentKey)}&interval=I1&from=${spreadFromMs}&limit=500`)
        ]);

        const nearData = await nearResponse.json();
        const farData = await farResponse.json();

        // public-candles returns: { success, data: { data: { candles, meta } } } or { success, data: { candles, meta } }
        let nearCandles = nearData.data?.data?.candles || nearData.data?.candles || [];
        let farCandles = farData.data?.data?.candles || farData.data?.candles || [];

        // Fetch previous day data
        const spreadPrevTimestamp = nearData.data?.data?.meta?.prevTimestamp || nearData.data?.meta?.prevTimestamp
          || farData.data?.data?.meta?.prevTimestamp || farData.data?.meta?.prevTimestamp;

        let spreadScrollPrev: number | null = null;
        if (spreadPrevTimestamp) {
          const [nearPrevResponse, farPrevResponse] = await Promise.all([
            fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(nearInstrumentKey)}&interval=I1&from=${spreadPrevTimestamp}&limit=500`),
            fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(farInstrumentKey)}&interval=I1&from=${spreadPrevTimestamp}&limit=500`)
          ]);
          const nearPrevData = await nearPrevResponse.json();
          const farPrevData = await farPrevResponse.json();
          const prevNearCandles = nearPrevData.data?.data?.candles || nearPrevData.data?.candles || [];
          const prevFarCandles = farPrevData.data?.data?.candles || farPrevData.data?.candles || [];
          // Capture deeper prevTimestamp for infinite scroll
          spreadScrollPrev = nearPrevData.data?.data?.meta?.prevTimestamp || nearPrevData.data?.meta?.prevTimestamp
            || farPrevData.data?.data?.meta?.prevTimestamp || farPrevData.data?.meta?.prevTimestamp || null;
          if (prevNearCandles.length > 0) nearCandles = [...prevNearCandles, ...nearCandles];
          if (prevFarCandles.length > 0) farCandles = [...prevFarCandles, ...farCandles];
        }

        // Store chart context for infinite scroll
        chartContextRef.current = {
          type: 'spread',
          nearKey: nearInstrumentKey,
          farKey: farInstrumentKey,
          prevTimestamp: spreadScrollPrev ?? spreadPrevTimestamp ?? null
        };

        if (nearCandles.length > 0 && farCandles.length > 0) {

          // Create maps for timestamp -> LTP for both expiries
          // public-candles timestamps are in milliseconds
          const nearLTPMap = new Map<number, number>();
          const farLTPMap = new Map<number, number>();

          nearCandles.forEach((item: any) => {
            const timestamp = Math.floor(item[0] / 1000);
            const ltp = item[4]; // Close price at index 4
            nearLTPMap.set(timestamp, ltp);
          });

          farCandles.forEach((item: any) => {
            const timestamp = Math.floor(item[0] / 1000);
            const ltp = item[4]; // Close price at index 4
            farLTPMap.set(timestamp, ltp);
          });

          

          // Create LTP data arrays for both expiries and calculate spread
          const nearExpiryLTPData: LineData[] = [];
          const farExpiryLTPData: LineData[] = [];
          const spreadData: LineData[] = [];

          nearLTPMap.forEach((nearLTP, timestamp) => {
            const farLTP = farLTPMap.get(timestamp);
            if (farLTP !== undefined) {
              // Add individual LTP data points
              nearExpiryLTPData.push({
                time: timestamp as any,
                value: nearLTP
              });
              farExpiryLTPData.push({
                time: timestamp as any,
                value: farLTP
              });

              // Calculate spread: Near expiry LTP - Far expiry LTP (always near minus far)
              const spread = nearLTP - farLTP;
              spreadData.push({
                time: timestamp as any,
                value: spread
              });
            }
          });

          // Sort all arrays by time
          nearExpiryLTPData.sort((a, b) => (a.time as number) - (b.time as number));
          farExpiryLTPData.sort((a, b) => (a.time as number) - (b.time as number));
          spreadData.sort((a, b) => (a.time as number) - (b.time as number));

          

          // Show spread chart with individual LTP data and spread
          // We'll use:
          // - Call series: Near expiry LTP
          // - Put series: Far expiry LTP
          // - Call Volume series: Spread data (Near - Far)
          const optionType = isCallSpread ? 'Call' : 'Put';
          const chartTitle = `${optionType} Spread: ${nearExpiry} (Near) vs ${farExpiry} (Far)`;
          

          // Pass data with custom labels:
          // callData = near expiry LTP
          // putData = far expiry LTP
          // callVolumeData = spread (near - far)
          // Pass undefined for straddle data and empty array for put volume
          // Pass custom labels to distinguish this as a spread chart
          chartRef.current?.updateData(
            nearExpiryLTPData,   // Near expiry LTP (Call series - green)
            farExpiryLTPData,    // Far expiry LTP (Put series - red)
            strikePrice,
            chartTitle,
            undefined,           // No straddle data - this signals it's a spread chart
            spreadData,          // Spread (Call Volume series)
            [],                  // Empty put volume
            {                    // Custom series labels for spread chart
              call: `${optionType} - ${nearExpiry} (Near)`,
              put: `${optionType} - ${farExpiry} (Far)`,
              callVolume: `Spread (${nearExpiry} - ${farExpiry})`
            }
          );
          chartRef.current?.show();
        } else {
          console.error('❌ No candle data found for spread chart');
        }
      } catch (error) {
        console.error('Failed to fetch spread chart data:', error);
      }
      return;
    }

    // Only handle clicks on strike_price column for regular chart
    if (column?.id !== 'strike_price') return;

    try {
      // Create a promise to wait for worker response
      const instrumentKeysPromise = new Promise<{ callInstrumentKey: string; putInstrumentKey: string }>((resolve) => {
        const handleWorkerMessage = (e: MessageEvent) => {
          if (e.data.type === 'INSTRUMENT_KEYS') {
            workerRef.current?.removeEventListener('message', handleWorkerMessage);
            resolve({
              callInstrumentKey: e.data.callInstrumentKey,
              putInstrumentKey: e.data.putInstrumentKey
            });
          }
        };
        workerRef.current?.addEventListener('message', handleWorkerMessage);
      });

      // Request instrument keys from worker for this strike
      workerRef.current?.postMessage({
        type: 'GET_INSTRUMENT_KEYS',
        strikePrice,
        expiry: selectedExpiry
      });

      // Wait for instrument keys
      const { callInstrumentKey, putInstrumentKey } = await instrumentKeysPromise;

      // Fetch candle data using public-candles API (no auth required)
      const today = new Date();
      today.setHours(23, 59, 59, 999);
      const fromMs = today.getTime();

      const [callResponse, putResponse] = await Promise.all([
        fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(callInstrumentKey)}&interval=I1&from=${fromMs}&limit=500`),
        fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(putInstrumentKey)}&interval=I1&from=${fromMs}&limit=500`)
      ]);

      const callData = await callResponse.json();
      const putData = await putResponse.json();

      console.log('📊 First API Response - Call Data:', callData);
      console.log('📊 First API Response - Put Data:', putData);

      // public-candles returns: { success, data: { data: { candles, meta }, ... } } or { success, data: { candles, meta } }
      let allCallCandles: any[] = callData.data?.data?.candles || callData.data?.candles || [];
      let allPutCandles: any[] = putData.data?.data?.candles || putData.data?.candles || [];

      const prevTimestamp = callData.data?.data?.meta?.prevTimestamp || callData.data?.meta?.prevTimestamp
        || putData.data?.data?.meta?.prevTimestamp || putData.data?.meta?.prevTimestamp;

      console.log('📊 Current day candles - Call:', allCallCandles.length, 'Put:', allPutCandles.length);
      console.log('📊 prevTimestamp found:', prevTimestamp);

      // Second API call: Get previous day data with prevTimestamp
      let straddleScrollPrev: number | null = null;
      if (prevTimestamp) {
        const [callPrevResponse, putPrevResponse] = await Promise.all([
          fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(callInstrumentKey)}&interval=I1&from=${prevTimestamp}&limit=500`),
          fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(putInstrumentKey)}&interval=I1&from=${prevTimestamp}&limit=500`)
        ]);

        const callPrevData = await callPrevResponse.json();
        const putPrevData = await putPrevResponse.json();

        const prevCallCandles = callPrevData.data?.data?.candles || callPrevData.data?.candles || [];
        const prevPutCandles = putPrevData.data?.data?.candles || putPrevData.data?.candles || [];

        // Capture the deeper prevTimestamp for infinite scroll
        straddleScrollPrev = callPrevData.data?.data?.meta?.prevTimestamp || callPrevData.data?.meta?.prevTimestamp
          || putPrevData.data?.data?.meta?.prevTimestamp || putPrevData.data?.meta?.prevTimestamp || null;

        console.log('📊 Previous day candles - Call:', prevCallCandles.length, 'Put:', prevPutCandles.length);

        if (prevCallCandles.length > 0) {
          allCallCandles = [...prevCallCandles, ...allCallCandles];
        }
        if (prevPutCandles.length > 0) {
          allPutCandles = [...prevPutCandles, ...allPutCandles];
        }
      }

      // Store chart context for infinite scroll
      chartContextRef.current = {
        type: 'straddle',
        callKey: callInstrumentKey,
        putKey: putInstrumentKey,
        prevTimestamp: straddleScrollPrev ?? prevTimestamp ?? null
      };

      console.log('📊 Total combined candles - Call:', allCallCandles.length, 'Put:', allPutCandles.length);

      // Convert to line series format
      // public-candles timestamps are in milliseconds (divide by 1000 for seconds)
      if (allCallCandles.length > 0 && allPutCandles.length > 0) {

        const callLineData = allCallCandles
          .map((item: any) => ({
            time: Math.floor(item[0] / 1000) as any,
            value: item[4],
          }))
          .sort((a: any, b: any) => a.time - b.time);

        const putLineData = allPutCandles
          .map((item: any) => ({
            time: Math.floor(item[0] / 1000) as any,
            value: item[4],
          }))
          .sort((a: any, b: any) => a.time - b.time);

        // Extract volume data (index 5)
        const callVolumeData = allCallCandles
          .map((item: any) => ({
            time: Math.floor(item[0] / 1000) as any,
            value: item[5],
          }))
          .sort((a: any, b: any) => a.time - b.time);

        const putVolumeData = allPutCandles
          .map((item: any) => ({
            time: Math.floor(item[0] / 1000) as any,
            value: item[5],
          }))
          .sort((a: any, b: any) => a.time - b.time);

        // Prepare straddle data (OI and LTP)
        const straddleDataMap = new Map<number, { callOI: number; putOI: number; callLTP: number; putLTP: number }>();

        allCallCandles.forEach((item: any) => {
          const timestamp = Math.floor(item[0] / 1000);
          const oi = item[6] || 0;
          const ltp = item[4];
          if (!straddleDataMap.has(timestamp)) {
            straddleDataMap.set(timestamp, { callOI: 0, putOI: 0, callLTP: 0, putLTP: 0 });
          }
          const data = straddleDataMap.get(timestamp)!;
          data.callOI = oi;
          data.callLTP = ltp;
        });

        allPutCandles.forEach((item: any) => {
          const timestamp = Math.floor(item[0] / 1000);
          const oi = item[6] || 0;
          const ltp = item[4];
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

        // Update chart with both call and put data
        chartRef.current?.updateData(callLineData, putLineData, strikePrice, selectedExpiry, straddleInput, callVolumeData, putVolumeData);
        chartRef.current?.show();
      }
    } catch (error) {
      console.error('Failed to fetch OHLC data:', error);
    }
  }, [columns, sortedData, selectedExpiry, selectedCalendarExpiries]);

  // Handle loading more historical candles for infinite scroll (Reverse Cursor Pagination)
  const handleLoadMoreCandles = useCallback(async () => {
    const ctx = chartContextRef.current;

    // Spot chart uses its own state; straddle/spread use the ref
    if (ctx.type === 'spot') {
      if (isLoadingMoreCandles || !spotChartPrevTimestamp || !selectedInstrument) return;

      setIsLoadingMoreCandles(true);
      try {
        const spotInstrumentKey = getSpotIndexKey(selectedInstrument);
        const apiUrl = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(spotInstrumentKey)}&interval=I5&from=${spotChartPrevTimestamp}&limit=500`;

        const response = await fetch(apiUrl);
        const data = await response.json();

        const candles = data.data?.data?.candles || data.data?.candles;
        const newPrevTimestamp = data.data?.data?.meta?.prevTimestamp || data.data?.meta?.prevTimestamp;

        if (candles && candles.length > 0) {
          const candleData: LineData[] = candles.map((candle: any[]) => ({
            time: Math.floor(candle[0] / 1000) as any,
            value: candle[4]
          }));
          candleData.sort((a, b) => (a.time as number) - (b.time as number));

          if (newPrevTimestamp) {
            setSpotChartPrevTimestamp(newPrevTimestamp);
            chartContextRef.current.prevTimestamp = newPrevTimestamp;
          }
          chartRef.current?.prependData(candleData, []);
        }
      } catch (error) {
        console.error('❌ Failed to load more spot candles:', error);
      } finally {
        setIsLoadingMoreCandles(false);
      }
      return;
    }

    // Straddle chart infinite scroll
    if (ctx.type === 'straddle') {
      if (isLoadingMoreCandles || !ctx.prevTimestamp || !ctx.callKey || !ctx.putKey) return;

      setIsLoadingMoreCandles(true);
      try {
        const [callRes, putRes] = await Promise.all([
          fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(ctx.callKey)}&interval=I1&from=${ctx.prevTimestamp}&limit=500`),
          fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(ctx.putKey)}&interval=I1&from=${ctx.prevTimestamp}&limit=500`)
        ]);

        const callData = await callRes.json();
        const putData = await putRes.json();

        const callCandles = callData.data?.data?.candles || callData.data?.candles || [];
        const putCandles = putData.data?.data?.candles || putData.data?.candles || [];
        const newPrev = callData.data?.data?.meta?.prevTimestamp || callData.data?.meta?.prevTimestamp
          || putData.data?.data?.meta?.prevTimestamp || putData.data?.meta?.prevTimestamp;

        if (callCandles.length > 0 || putCandles.length > 0) {
          const callLineData: LineData[] = callCandles.map((c: any) => ({
            time: Math.floor(c[0] / 1000) as any,
            value: c[4]
          })).sort((a: any, b: any) => a.time - b.time);

          const putLineData: LineData[] = putCandles.map((c: any) => ({
            time: Math.floor(c[0] / 1000) as any,
            value: c[4]
          })).sort((a: any, b: any) => a.time - b.time);

          // Volume data (index 5)
          const callVolData: LineData[] = callCandles.map((c: any) => ({
            time: Math.floor(c[0] / 1000) as any,
            value: c[5]
          })).sort((a: any, b: any) => a.time - b.time);

          const putVolData: LineData[] = putCandles.map((c: any) => ({
            time: Math.floor(c[0] / 1000) as any,
            value: c[5]
          })).sort((a: any, b: any) => a.time - b.time);

          // Straddle OI (callOI + putOI) and Straddle LTP (callLTP + putLTP)
          const callMap = new Map<number, { ltp: number; oi: number }>();
          callCandles.forEach((c: any) => callMap.set(Math.floor(c[0] / 1000), { ltp: c[4], oi: c[6] || 0 }));
          const putMap = new Map<number, { ltp: number; oi: number }>();
          putCandles.forEach((c: any) => putMap.set(Math.floor(c[0] / 1000), { ltp: c[4], oi: c[6] || 0 }));

          const straddleOIData: LineData[] = [];
          const straddleLTPData: LineData[] = [];
          callMap.forEach((callVal, ts) => {
            const putVal = putMap.get(ts);
            if (putVal) {
              straddleOIData.push({ time: ts as any, value: callVal.oi + putVal.oi });
              straddleLTPData.push({ time: ts as any, value: callVal.ltp + putVal.ltp });
            }
          });
          straddleOIData.sort((a, b) => (a.time as number) - (b.time as number));
          straddleLTPData.sort((a, b) => (a.time as number) - (b.time as number));

          if (newPrev) chartContextRef.current.prevTimestamp = newPrev;
          chartRef.current?.prependData(callLineData, putLineData, undefined, undefined, callVolData, putVolData, straddleOIData, straddleLTPData);
        }
      } catch (error) {
        console.error('❌ Failed to load more straddle candles:', error);
      } finally {
        setIsLoadingMoreCandles(false);
      }
      return;
    }

    // Spread chart infinite scroll
    if (ctx.type === 'spread') {
      if (isLoadingMoreCandles || !ctx.prevTimestamp || !ctx.nearKey || !ctx.farKey) return;

      setIsLoadingMoreCandles(true);
      try {
        const [nearRes, farRes] = await Promise.all([
          fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(ctx.nearKey)}&interval=I1&from=${ctx.prevTimestamp}&limit=500`),
          fetch(`http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(ctx.farKey)}&interval=I1&from=${ctx.prevTimestamp}&limit=500`)
        ]);

        const nearData = await nearRes.json();
        const farData = await farRes.json();

        const nearCandles = nearData.data?.data?.candles || nearData.data?.candles || [];
        const farCandles = farData.data?.data?.candles || farData.data?.candles || [];
        const newPrev = nearData.data?.data?.meta?.prevTimestamp || nearData.data?.meta?.prevTimestamp
          || farData.data?.data?.meta?.prevTimestamp || farData.data?.meta?.prevTimestamp;

        if (nearCandles.length > 0 || farCandles.length > 0) {
          // Build LTP maps and compute spread
          const nearLTPMap = new Map<number, number>();
          const farLTPMap = new Map<number, number>();

          nearCandles.forEach((c: any) => nearLTPMap.set(Math.floor(c[0] / 1000), c[4]));
          farCandles.forEach((c: any) => farLTPMap.set(Math.floor(c[0] / 1000), c[4]));

          const nearLTPData: LineData[] = [];
          const farLTPData: LineData[] = [];
          const spreadLineData: LineData[] = [];

          nearLTPMap.forEach((nearLTP, ts) => {
            const farLTP = farLTPMap.get(ts);
            if (farLTP !== undefined) {
              nearLTPData.push({ time: ts as any, value: nearLTP });
              farLTPData.push({ time: ts as any, value: farLTP });
              spreadLineData.push({ time: ts as any, value: nearLTP - farLTP });
            }
          });

          nearLTPData.sort((a, b) => (a.time as number) - (b.time as number));
          farLTPData.sort((a, b) => (a.time as number) - (b.time as number));
          spreadLineData.sort((a, b) => (a.time as number) - (b.time as number));

          if (newPrev) chartContextRef.current.prevTimestamp = newPrev;
          // For spread chart: callData = near expiry, putData = far expiry, callVolumeData = spread line (near - far)
          chartRef.current?.prependData(nearLTPData, farLTPData, undefined, undefined, spreadLineData);
        }
      } catch (error) {
        console.error('❌ Failed to load more spread candles:', error);
      } finally {
        setIsLoadingMoreCandles(false);
      }
    }
  }, [isLoadingMoreCandles, spotChartPrevTimestamp, selectedInstrument]);

  return (
    <div style={{
      padding: '0',
      height: 'calc(100vh - 50px)',
      marginTop: '50px',
      background: bgColor,
      display: 'flex',
      flexDirection: 'column',
      gap: '0'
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
        borderBottom: `1px solid ${cardBorder}`
      }}>
        {/* Left Section: Title + Main Controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flex: 1 }}>
          <h2 style={{
            fontSize: '14px',
            fontWeight: '600',
            color: textColor,
            margin: 0,
            whiteSpace: 'nowrap'
          }}>
            Spread Analyzer
          </h2>

          {/* Vertical Divider */}
          <div style={{ width: '1px', height: '22px', background: cardBorder }} />

          {/* Instrument Dropdown */}
          {instruments.length > 0 && (
            <div style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '4px'
            }}>
              <label style={{
                fontSize: '11px',
                color: subtleTextColor,
                fontWeight: '500'
              }}>
                Instrument
              </label>
              <div style={{ position: 'relative', display: 'inline-block' }}>
                <select
                  value={selectedInstrument}
                  onChange={(e) => handleInstrumentChange(e.target.value)}
                  style={{
                    padding: '8px 32px 8px 12px',
                    background: inputBg,
                    border: `1px solid ${inputBorder}`,
                    borderRadius: '6px',
                    color: textColor,
                    fontSize: '13px',
                    fontWeight: '500',
                    cursor: 'pointer',
                    outline: 'none',
                    minWidth: '160px',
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
                <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={textColor} strokeWidth="2" strokeLinecap="round"/>
                </svg>
              </div>
            </div>
          )}
          {/* Spot Price - Dynamic based on selected instrument */}
          {spotLTP > 0 && selectedInstrument && (
            <div style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '4px'
            }}>
              <label style={{
                fontSize: '11px',
                color: subtleTextColor,
                fontWeight: '500'
              }}>
                {selectedInstrument.includes('SENSEX') ? 'SENSEX' : selectedInstrument.includes('BANKNIFTY') ? 'BANKNIFTY' : 'NIFTY'}
              </label>
              <div
                onClick={async () => {
                  try {
                    // Get the spot instrument key for the selected instrument
                    const spotInstrumentKey = getSpotIndexKey(selectedInstrument);
                    const displayName = getDisplayName(selectedInstrument);

                    // Fetch latest 500 candles using Upstox's Reverse Cursor Pagination
                    // Initial load: Use end of current day epoch timestamp (23:59:59.999)

                    const today = new Date();
                    today.setHours(23, 59, 59, 999);
                    const from = today.getTime(); // Epoch timestamp in milliseconds

                    console.log('📊 Fetching latest 500 candles - Reverse Cursor Pagination');
                    console.log('From (epoch):', from);

                    // Fetch candle data from backend API
                    const apiUrl = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(spotInstrumentKey)}&interval=I5&from=${from}&limit=500`;
                    console.log('📍 API URL:', apiUrl);

                    const response = await fetch(apiUrl);
                    const data = await response.json();

                    console.log('📊 First API Response - Spot data:', data);

                    // Backend returns: { success: true, data: { success: true, data: { meta: {...}, candles: [...] } } }
                    let allCandles = data.data?.data?.candles || data.data?.candles || [];
                    const prevTimestamp = data.data?.data?.meta?.prevTimestamp || data.data?.meta?.prevTimestamp;

                    console.log('📊 Current day candles:', allCandles.length);
                    console.log('📊 prevTimestamp found:', prevTimestamp);

                    // Store prevTimestamp for infinite scroll (used for loading older data on scroll)
                    if (prevTimestamp) {
                      setSpotChartPrevTimestamp(prevTimestamp);
                      chartContextRef.current = { type: 'spot', prevTimestamp };
                      console.log('⏮️ prevTimestamp stored:', prevTimestamp, '→', new Date(prevTimestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }));
                    }

                    // Second API call: Get previous day data with prevTimestamp
                    console.log('📊 ✅ ✅ ✅ EXECUTING SECOND API CALL with timestamp:', prevTimestamp);
                    const apiUrlPrev = `http://localhost:8080/api/public-candles?instrument_key=${encodeURIComponent(spotInstrumentKey)}&interval=I5&from=${prevTimestamp}&limit=500`;
                    console.log('📍 Second API URL:', apiUrlPrev);

                    const responsePrev = await fetch(apiUrlPrev);
                    const dataPrev = await responsePrev.json();

                    console.log('📊 Second API Response - Previous day data:', dataPrev);

                    const prevCandles = dataPrev.data?.data?.candles || dataPrev.data?.candles || [];
                    console.log('📊 Previous day candles:', prevCandles.length);

                    // Combine previous day candles with current day candles
                    if (prevCandles.length > 0) {
                      allCandles = [...prevCandles, ...allCandles];
                      console.log('📊 Total combined candles:', allCandles.length);
                    }

                    if (allCandles.length > 0) {
                      // Transform candle data to LineData format
                      let candleData: LineData[] = allCandles.map((candle: any[]) => ({
                        time: Math.floor(candle[0] / 1000) as any, // Convert ms to seconds
                        value: candle[4] // Close price
                      }));

                      // Sort by time in ascending order (required by lightweight-charts)
                      candleData.sort((a, b) => (a.time as number) - (b.time as number));

                      console.log('Transformed candle data (first 5):', candleData.slice(0, 5));
                      console.log('Transformed candle data (last 5):', candleData.slice(-5));

                      // Update chart with spot data
                      // Pass candleData as callData, empty array as putData
                      chartRef.current?.updateData(
                        candleData,
                        [], // No put data for spot
                        0, // No strike price for spot
                        displayName, // Use instrument name as expiry label
                        undefined, // No straddle data
                        [], // No call volume
                        [], // No put volume
                        {
                          call: `${displayName} Spot`,
                          put: ''
                        }
                      );
                      chartRef.current?.show();
                    } else {
                      console.error('No candle data found in response');
                    }
                  } catch (error) {
                    console.error('Failed to fetch spot chart data:', error);
                  }
                }}
                style={{
                  padding: '8px 12px',
                  background: 'rgba(59, 130, 246, 0.15)',
                  borderRadius: '6px',
                  border: '1px solid rgba(59, 130, 246, 0.3)',
                  minWidth: '100px',
                  textAlign: 'center',
                  cursor: 'pointer',
                  transition: 'all 0.2s ease'
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.background = 'rgba(59, 130, 246, 0.25)';
                  e.currentTarget.style.transform = 'translateY(-1px)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.background = 'rgba(59, 130, 246, 0.15)';
                  e.currentTarget.style.transform = 'translateY(0)';
                }}
              >
                <span style={{ fontSize: '13px', color: '#3b82f6', fontWeight: '600' }}>
                  {spotLTP.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
            </div>
          )}
          {/* ATM Strike */}
          {atmStrike > 0 && (
            <div style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '4px'
            }}>
              <label style={{
                fontSize: '11px',
                color: subtleTextColor,
                fontWeight: '500'
              }}>
                ATM
              </label>
              <div style={{
                padding: '8px 12px',
                background: theme === 'light' ? 'rgba(251, 191, 36, 0.25)' : 'rgba(251, 191, 36, 0.15)',
                borderRadius: '6px',
                border: theme === 'light' ? '1px solid rgba(251, 191, 36, 0.5)' : '1px solid rgba(251, 191, 36, 0.3)',
                minWidth: '100px',
                textAlign: 'center'
              }}>
                <span style={{ fontSize: '13px', color: theme === 'light' ? '#d97706' : '#fbbf24', fontWeight: '600' }}>
                  {atmStrike.toLocaleString()}
                </span>
              </div>
            </div>
          )}
          {/* WebSocket Connection Status */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.4rem',
            padding: '0.4rem 0.75rem',
            background: 'rgba(255, 255, 255, 0.03)',
            borderRadius: '6px',
            border: '1px solid rgba(255, 255, 255, 0.08)',
          }}>
            <div style={{
              width: '8px',
              height: '8px',
              borderRadius: '50%',
              background: isConnected ? '#34c759' : '#ff3b30',
              boxShadow: isConnected ? '0 0 6px rgba(52, 199, 89, 0.6)' : '0 0 6px rgba(255, 59, 48, 0.6)'
            }} />
            <span style={{ fontSize: '11px', color: isConnected ? '#34c759' : '#ff3b30' }}>
              {isConnected ? 'Live' : 'Disconnected'}
            </span>
          </div>
          {/* Expiry Dropdown - Single select for non-calendar views */}
          {selectedView !== 'calendar' && (
            <div style={{
              display: 'flex',
              flexDirection: 'column',
              gap: '4px'
            }}>
              <label style={{
                fontSize: '11px',
                color: subtleTextColor,
                fontWeight: '500'
              }}>
                Expiry Date
              </label>
              <div style={{ position: 'relative', display: 'inline-block' }}>
                <select
                  value={selectedExpiry}
                  onChange={(e) => setSelectedExpiry(e.target.value)}
                  style={{
                    padding: '8px 32px 8px 12px',
                    background: inputBg,
                    border: `1px solid ${inputBorder}`,
                    borderRadius: '6px',
                    color: textColor,
                    fontSize: '13px',
                    fontWeight: '500',
                    cursor: 'pointer',
                    outline: 'none',
                    minWidth: '140px',
                    appearance: 'none',
                    WebkitAppearance: 'none',
                    MozAppearance: 'none' as never
                  }}
                >
                  {availableExpiries.map((expiry) => (
                    <option key={expiry} value={expiry}>
                      {expiry}
                    </option>
                  ))}
                </select>
                <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={textColor} strokeWidth="2" strokeLinecap="round"/>
                </svg>
              </div>
            </div>
          )}
          {/* Dropdown Expiry Selectors for Calendar Spread */}
          {selectedView === 'calendar' && (
            <div style={{
              display: 'flex',
              gap: '12px',
              alignItems: 'center'
            }}>
              {/* First Expiry Dropdown */}
              <div style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '4px'
              }}>
                <label style={{
                  fontSize: '11px',
                  color: '#9ca3af',
                  fontWeight: '500'
                }}>
                  Expiry 1
                </label>
                <div style={{ position: 'relative', display: 'inline-block' }}>
                  <select
                    value={selectedCalendarExpiries[0] || ''}
                    onChange={(e) => {
                      const newExpiries = [...selectedCalendarExpiries];
                      newExpiries[0] = e.target.value;
                      setSelectedCalendarExpiries(newExpiries);

                    }}
                    style={{
                      padding: '8px 32px 8px 12px',
                      background: inputBg,
                      border: `1px solid ${inputBorder}`,
                      borderRadius: '6px',
                      color: textColor,
                      fontSize: '13px',
                      fontWeight: '500',
                      cursor: 'pointer',
                      outline: 'none',
                      minWidth: '140px',
                      appearance: 'none',
                      WebkitAppearance: 'none',
                      MozAppearance: 'none' as never
                    }}
                  >
                    <option value="">Select Expiry 1</option>
                    {availableExpiries.map((expiry) => (
                      <option key={expiry} value={expiry}>
                        {expiry}
                      </option>
                    ))}
                  </select>
                  <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={textColor} strokeWidth="2" strokeLinecap="round"/>
                  </svg>
                </div>
              </div>

              {/* Second Expiry Dropdown */}
              <div style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '4px'
              }}>
                <label style={{
                  fontSize: '11px',
                  color: '#9ca3af',
                  fontWeight: '500'
                }}>
                  Expiry 2
                </label>
                <div style={{ position: 'relative', display: 'inline-block' }}>
                  <select
                    value={selectedCalendarExpiries[1] || ''}
                    onChange={(e) => {
                      const newExpiries = [...selectedCalendarExpiries];
                      if (e.target.value === '') {
                        // If clearing, only keep first expiry
                        newExpiries.splice(1);
                      } else {
                        newExpiries[1] = e.target.value;
                      }
                      setSelectedCalendarExpiries(newExpiries);

                    }}
                    style={{
                      padding: '8px 32px 8px 12px',
                      background: inputBg,
                      border: `1px solid ${inputBorder}`,
                      borderRadius: '6px',
                      color: textColor,
                      fontSize: '13px',
                      fontWeight: '500',
                      cursor: 'pointer',
                      outline: 'none',
                      minWidth: '140px',
                      appearance: 'none',
                      WebkitAppearance: 'none',
                      MozAppearance: 'none' as never
                    }}
                    disabled={!selectedCalendarExpiries[0]}
                  >
                    <option value="">Select Expiry 2</option>
                    {availableExpiries
                      .filter(expiry => expiry !== selectedCalendarExpiries[0])
                      .map((expiry) => (
                        <option key={expiry} value={expiry}>
                          {expiry}
                        </option>
                      ))}
                  </select>
                  <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                    <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={textColor} strokeWidth="2" strokeLinecap="round"/>
                  </svg>
                </div>
              </div>
            </div>
          )}
          {/* View Selector */}
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '4px'
          }}>
            <label style={{
              fontSize: '11px',
              color: '#9ca3af',
              fontWeight: '500'
            }}>
              View
            </label>
            <div style={{ position: 'relative', display: 'inline-block' }}>
              <select
                value={selectedView}
                onChange={(e) => setSelectedView(e.target.value as 'exposure' | 'straddle' | 'oi' | 'greeks' | 'calendar' | 'all')}
                style={{
                  padding: '8px 32px 8px 12px',
                  background: inputBg,
                  border: `1px solid ${inputBorder}`,
                  borderRadius: '6px',
                  color: textColor,
                  fontSize: '13px',
                  fontWeight: '500',
                  cursor: 'pointer',
                  outline: 'none',
                  minWidth: '140px',
                  appearance: 'none',
                  WebkitAppearance: 'none',
                  MozAppearance: 'none' as never
                }}
              >
                <option value="exposure">Exposure</option>
                <option value="straddle">Straddle</option>
                <option value="oi">OI</option>
                <option value="greeks">Greeks</option>
                <option value="calendar">Calendar Spread</option>
                <option value="all">All</option>
              </select>
              <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={textColor} strokeWidth="2" strokeLinecap="round"/>
              </svg>
            </div>
          </div>
          {/* Gamma Exposure Mode Selector */}
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '4px'
          }}>
            <label style={{
              fontSize: '11px',
              color: '#9ca3af',
              fontWeight: '500'
            }}>
              Gamma Exposure
            </label>
            <div style={{ position: 'relative', display: 'inline-block' }}>
              <select
                value={gammaExposureMode}
                onChange={(e) => setGammaExposureMode(e.target.value as '1point' | '1percent')}
                style={{
                  padding: '8px 32px 8px 12px',
                  background: inputBg,
                  border: `1px solid ${inputBorder}`,
                  borderRadius: '6px',
                  color: textColor,
                  fontSize: '13px',
                  fontWeight: '500',
                  cursor: 'pointer',
                  outline: 'none',
                  minWidth: '140px',
                  appearance: 'none',
                  WebkitAppearance: 'none',
                  MozAppearance: 'none' as never
                }}
              >
                <option value="1point">1 Point Move</option>
                <option value="1percent">1% Move</option>
              </select>
              <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={textColor} strokeWidth="2" strokeLinecap="round"/>
              </svg>
            </div>
          </div>
          {/* Intraday Chart Toggle */}
          <div style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '4px'
          }}>
            <label style={{
              fontSize: '11px',
              color: '#9ca3af',
              fontWeight: '500'
            }}>
              Chart Type
            </label>
            <label style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              padding: '8px 12px',
              background: '#1a1a1a',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              borderRadius: '6px',
              cursor: 'pointer',
              fontSize: '13px',
              color: '#ffffff',
              fontWeight: '500',
              minWidth: '140px'
            }}>
              <input
                type="checkbox"
                checked={useIntradayChart}
                onChange={(e) => setUseIntradayChart(e.target.checked)}
                style={{
                  width: '16px',
                  height: '16px',
                  cursor: 'pointer'
                }}
              />
              Intraday Chart
            </label>
          </div>
          {lastUpdate && (
            <div style={{
              fontSize: '12px',
              color: '#9ca3af'
            }}>
              Last updated: {lastUpdate.toLocaleTimeString()}
            </div>
          )}
        </div>
      </div>

      {/* Glide Data Grid */}
      <div style={{
        flex: 1,
        background: 'rgba(255, 255, 255, 0.03)',
        borderRadius: '0',
        border: 'none',
        overflow: 'hidden',
        position: 'relative',
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        padding: '0'
      }}>
        <DataEditor
          ref={gridRef}
          getCellContent={getCellContent}
          columns={columns}
          rows={sortedData.length}
          width={selectedView === 'calendar' ? '100%' : '100%'}
          height="100%"
          freezeColumns={selectedView === 'calendar' ? 0 : 1}
          drawCell={drawCell}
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
          onHeaderClicked={(col) => {
            const column = columns[col];
            if (!column || !column.id) return;

            handleSort(column.id);
          }}
          onHeaderMenuClick={(col, bounds) => {
            const column = columns[col];
            if (!column || !column.id) return undefined;

            return {
              bounds,
              items: [
                {
                  title: 'Sort Ascending ↑',
                  onClick: () => {
                    setSortColumn(column.id!);
                    setSortDirection('asc');
                  }
                },
                {
                  title: 'Sort Descending ↓',
                  onClick: () => {
                    setSortColumn(column.id!);
                    setSortDirection('desc');
                  }
                },
                ...(sortColumn === column.id ? [
                  {
                    title: 'Clear Sort',
                    onClick: () => {
                      setSortColumn(null);
                      setSortDirection('asc');
                    }
                  }
                ] : [])
              ]
            };
          }}
          theme={{
            accentColor: '#3b82f6',
            accentLight: 'rgba(59, 130, 246, 0.1)',
            textDark: theme === 'light' ? '#000000' : '#ffffff',
            textMedium: theme === 'light' ? '#4b5563' : '#9ca3af',
            textLight: theme === 'light' ? '#6b7280' : '#6b7280',
            textBubble: theme === 'light' ? '#000000' : '#ffffff',
            bgIconHeader: theme === 'light' ? '#e5e7eb' : '#1f2937',
            fgIconHeader: theme === 'light' ? '#4b5563' : '#9ca3af',
            textHeader: theme === 'light' ? '#000000' : '#ffffff',
            textGroupHeader: theme === 'light' ? '#000000' : '#ffffff',
            bgCell: theme === 'light' ? '#ffffff' : '#0a0a0a',
            bgCellMedium: theme === 'light' ? '#f9fafb' : '#111111',
            bgHeader: theme === 'light' ? '#f3f4f6' : '#1a1a1a',
            bgHeaderHasFocus: theme === 'light' ? '#e5e7eb' : '#1f1f1f',
            bgHeaderHovered: theme === 'light' ? '#d1d5db' : '#252525',
            bgBubble: theme === 'light' ? '#e5e7eb' : '#1f2937',
            bgBubbleSelected: theme === 'light' ? '#d1d5db' : '#374151',
            bgSearchResult: 'rgba(59, 130, 246, 0.2)',
            borderColor: theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)',
            drilldownBorder: theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.1)',
            linkColor: '#3b82f6',
            headerFontStyle: '600 13px',
            baseFontStyle: '13px',
            fontFamily: 'Inter, system-ui, sans-serif',
          }}
          smoothScrollX={true}
          smoothScrollY={true}
          rowMarkers="none"
          getCellsForSelection={true}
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
      <ChartModal
        ref={chartRef}
        onClose={() => chartRef.current?.hide()}
        onLoadMore={handleLoadMoreCandles}
      />
    </div>
  );
}
