import { useEffect, useRef, useState, useMemo } from 'react';
import * as am5 from '@amcharts/amcharts5';
import * as am5xy from '@amcharts/amcharts5/xy';
import * as am5percent from '@amcharts/amcharts5/percent';
import am5themes_Dark from '@amcharts/amcharts5/themes/Dark';
import { api } from '../api/index';
import DeltaPCRChartModal, { DeltaPCRChartModalRef } from './DeltaPCRChartModal';
import { useMarketDataStore } from '../stores/useMarketDataStore';
import { useOptionChainWebSocket } from '../hooks/useOptionChainWebSocket';
import type { WorkerMessage, WorkerResponse, StrikeData } from '../workers/exposureCalculator.worker';

interface OIData {
  success: boolean;
  data: {
    oi_data: Array<any>;
    total_call_oi: number;
    total_put_oi: number;
    total_call_oi_chg: number;
    total_put_oi_chg: number;
    total_call_volume: number;
    total_put_volume: number;
  };
  error?: string;
}

interface ExposureData {
  success: boolean;
  data: {
    exposure_data: Array<any>; // Array of exposure items with strike, call_delta_oi, put_delta_oi, etc.
    total_call_delta_oi: number;
    total_put_delta_oi: number;
    total_call_delta_oi_chg?: number;
    total_put_delta_oi_chg?: number;
  };
  error?: string;
}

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

const getLotSize = (instrumentKey: string): number => {
  if (instrumentKey.includes('Nifty Bank') || instrumentKey.includes('BANKNIFTY')) {
    return 30;
  } else if (instrumentKey.includes('SENSEX')) {
    return 20;
  } else if (instrumentKey.includes('Nifty 50') || instrumentKey.includes('NIFTY')) {
    return 65;
  } else if (instrumentKey.includes('FINNIFTY') || instrumentKey.includes('Nifty Fin')) {
    return 40;
  } else if (instrumentKey.includes('MIDCPNIFTY') || instrumentKey.includes('NIFTY MID SELECT')) {
    return 75;
  }
  return 50;
};

// Helper function to format numbers in Lakh/Cr
const formatOI = (num: number): string => {
  if (num >= 10000000) {
    return `${(num / 10000000).toFixed(2)} Cr`;
  } else if (num >= 100000) {
    return `${(num / 100000).toFixed(2)} L`;
  }
  return num.toLocaleString('en-IN');
};

// Helper function to filter strikes around ATM
const filterStrikes = (data: any[], strikeCount: number | 'all'): any[] => {
  if (strikeCount === 'all') return data;

  // Sort by strike price
  const sorted = [...data].sort((a, b) => {
    const strikeA = a.strike_price || a.strike || 0;
    const strikeB = b.strike_price || b.strike || 0;
    return strikeA - strikeB;
  });

  // Find middle index (ATM approximation)
  const midIndex = Math.floor(sorted.length / 2);
  const halfCount = Math.floor(strikeCount / 2);

  // Calculate start and end indices
  const startIndex = Math.max(0, midIndex - halfCount);
  const endIndex = Math.min(sorted.length, startIndex + strikeCount);

  return sorted.slice(startIndex, endIndex);
};

interface DashboardProps {
  isMcxEnabled: boolean;
  theme: 'light' | 'dark';
}

interface InstrumentConfig {
  instrument_key: string;
  expiry_dates: string[];
}

export default function Dashboard({ isMcxEnabled, theme }: DashboardProps) {
  const [oiData, setOiData] = useState<OIData | null>(null);
  const [exposureData, setExposureData] = useState<ExposureData | null>(null);
  const [selectedInstrument, setSelectedInstrument] = useState<string>('');
  const [instruments, setInstruments] = useState<InstrumentConfig[]>([]);
  const [selectedExpiry, setSelectedExpiry] = useState<string>('');
  const [expiries, setExpiries] = useState<string[]>([]);
  const [selectedStrikes, setSelectedStrikes] = useState<number | 'all'>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Theme colors
  const bgColor = theme === 'light' ? '#f5f5f7' : '#000000';
  const cardBg = theme === 'light' ? '#ffffff' : 'rgba(28, 28, 30, 0.6)';
  const borderColor = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.1)';
  const textColor = theme === 'light' ? '#000000' : '#ffffff';
  const subtleTextColor = theme === 'light' ? '#6b7280' : '#8e8e93';
  const inputBg = theme === 'light' ? '#ffffff' : '#1c1c1e';
  const inputBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.2)' : '#38383a';
  const errorBg = theme === 'light' ? 'rgba(239, 68, 68, 0.1)' : 'rgba(255, 69, 58, 0.1)';
  const errorBorder = theme === 'light' ? 'rgba(239, 68, 68, 0.3)' : 'rgba(255, 69, 58, 0.3)';
  const errorText = theme === 'light' ? '#dc2626' : '#ff453a';
  const spinnerColor = theme === 'light' ? '#0a84ff' : '#0a84ff';
  const cardShadow = theme === 'light' ? '0 2px 8px rgba(0, 0, 0, 0.1)' : '0 8px 32px 0 rgba(0, 0, 0, 0.37)';

  // WebSocket integration for real-time Delta PCR
  const [upstoxToken, setUpstoxToken] = useState<string>('');
  const [instrumentKeys, setInstrumentKeys] = useState<string[]>([]);
  const [instrumentMap, setInstrumentMap] = useState<Map<string, any>>(new Map());
  const [spotLTP, setSpotLTP] = useState<number>(0);
  const [realtimeCallDeltaOI, setRealtimeCallDeltaOI] = useState<number>(0);
  const [realtimePutDeltaOI, setRealtimePutDeltaOI] = useState<number>(0);

  // Zustand store for market data
  const {
    marketData,
    getInstrumentKeysForExpiry,
    setInstrumentKeysForExpiry,
  } = useMarketDataStore();

  // WebSocket connection
  const { isConnected } = useOptionChainWebSocket({
    token: upstoxToken,
    instrumentKeys: instrumentKeys,
    enabled: upstoxToken !== '' && instrumentKeys.length > 0,
  });

  // Log WebSocket connection status changes
  useEffect(() => {
    console.log('🌐 WebSocket Connection Status:', {
      isConnected,
      hasToken: upstoxToken !== '',
      instrumentKeysCount: instrumentKeys.length,
      enabled: upstoxToken !== '' && instrumentKeys.length > 0
    });
  }, [isConnected, upstoxToken, instrumentKeys.length]);

  // Exposure calculator worker ref
  const exposureWorkerRef = useRef<Worker | null>(null);

  // Chart refs
  const oiPieChartRef = useRef<HTMLDivElement>(null);
  const oiChgPieChartRef = useRef<HTMLDivElement>(null);
  const volumePieChartRef = useRef<HTMLDivElement>(null);
  const deltaPcrPieChartRef = useRef<HTMLDivElement>(null);
  const oiBarChartRef = useRef<HTMLDivElement>(null);
  const oiChgBarChartRef = useRef<HTMLDivElement>(null);
  const deltaOiBarChartRef = useRef<HTMLDivElement>(null);
  const deltaOiChgBarChartRef = useRef<HTMLDivElement>(null);

  // Chart root refs to prevent recreation
  const oiPieRootRef = useRef<am5.Root | null>(null);
  const oiChgPieRootRef = useRef<am5.Root | null>(null);
  const volumePieRootRef = useRef<am5.Root | null>(null);
  const deltaPcrPieRootRef = useRef<am5.Root | null>(null);
  const oiBarRootRef = useRef<am5.Root | null>(null);
  const oiChgBarRootRef = useRef<am5.Root | null>(null);
  const deltaOiBarRootRef = useRef<am5.Root | null>(null);
  const deltaOiChgBarRootRef = useRef<am5.Root | null>(null);

  // Chart series refs for data updates
  const oiPieSeriesRef = useRef<am5percent.PieSeries | null>(null);
  const oiChgPieSeriesRef = useRef<am5percent.PieSeries | null>(null);
  const volumePieSeriesRef = useRef<am5percent.PieSeries | null>(null);
  const deltaPcrPieSeriesRef = useRef<am5percent.PieSeries | null>(null);
  const oiBarSeriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; xAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, xAxis: null });
  const oiChgBarSeriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; xAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, xAxis: null });
  const deltaOiBarSeriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; xAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, xAxis: null });
  const deltaOiChgBarSeriesRef = useRef<{ call: am5xy.ColumnSeries | null; put: am5xy.ColumnSeries | null; xAxis: am5xy.CategoryAxis<am5xy.AxisRenderer> | null }>({ call: null, put: null, xAxis: null });

  // Center label refs for pie charts
  const oiPieLabelRef = useRef<am5.Label | null>(null);
  const oiChgPieLabelRef = useRef<am5.Label | null>(null);
  const volumePieLabelRef = useRef<am5.Label | null>(null);
  const deltaPcrPieLabelRef = useRef<am5.Label | null>(null);

  // Chart element refs for theme color updates
  const oiPieChartElementsRef = useRef<{ title: am5.Label | null; labels: any | null }>({ title: null, labels: null });
  const oiChgPieChartElementsRef = useRef<{ title: am5.Label | null; labels: any | null }>({ title: null, labels: null });
  const volumePieChartElementsRef = useRef<{ title: am5.Label | null; labels: any | null }>({ title: null, labels: null });
  const deltaPcrPieChartElementsRef = useRef<{ title: am5.Label | null; labels: any | null }>({ title: null, labels: null });
  const oiBarChartElementsRef = useRef<{ title: am5.Label | null; xAxisLabels: any | null; yAxisLabels: any | null; legend: am5.Legend | null }>({ title: null, xAxisLabels: null, yAxisLabels: null, legend: null });
  const oiChgBarChartElementsRef = useRef<{ title: am5.Label | null; xAxisLabels: any | null; yAxisLabels: any | null; legend: am5.Legend | null }>({ title: null, xAxisLabels: null, yAxisLabels: null, legend: null });
  const deltaOiBarChartElementsRef = useRef<{ title: am5.Label | null; xAxisLabels: any | null; yAxisLabels: any | null; legend: am5.Legend | null }>({ title: null, xAxisLabels: null, yAxisLabels: null, legend: null });
  const deltaOiChgBarChartElementsRef = useRef<{ title: am5.Label | null; xAxisLabels: any | null; yAxisLabels: any | null; legend: am5.Legend | null }>({ title: null, xAxisLabels: null, yAxisLabels: null, legend: null });

  // Delta PCR Chart Modal ref
  const deltaPCRChartModalRef = useRef<DeltaPCRChartModalRef>(null);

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

  // Fetch instruments configurations (only for Upstox, not MCX)
  useEffect(() => {
    if (isMcxEnabled) {
      // For MCX/Dhan, use the old health API approach
      const fetchHealth = async () => {
        try {
          const healthData = await api.getHealth();
          console.log('Health data received:', healthData);

          const dhanExpiries = healthData?.data?.dhan_expiries || [];

          console.log('Setting expiries for MCX mode:', dhanExpiries);

          if (dhanExpiries.length > 0) {
            setExpiries(dhanExpiries);
            setSelectedExpiry(dhanExpiries[0]);
          } else {
            setError('No expiry dates configured for Dhan in .env file');
          }
        } catch (err) {
          setError('Failed to fetch health data');
        }
      };
      fetchHealth();
    } else {
      // For Upstox, fetch instrument configurations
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
              setError('No instruments configured in .env file');
            }
          } else {
            setError('Failed to load instrument configurations');
          }
        } catch (err) {
          console.error('Error fetching instruments:', err);
          setError('Failed to fetch instrument configurations');
        }
      };
      fetchInstruments();
    }
  }, [isMcxEnabled]);

  // Initialize Exposure Calculator Web Worker
  useEffect(() => {
    exposureWorkerRef.current = new Worker(
      new URL('../workers/exposureCalculator.worker.ts', import.meta.url),
      { type: 'module' }
    );

    exposureWorkerRef.current.onmessage = (e: MessageEvent<WorkerResponse>) => {
      if (e.data.type === 'result') {
        const results = e.data.data;

        // Calculate total call delta OI and total put delta OI
        let totalCallDeltaOI = 0;
        let totalPutDeltaOI = 0;

        results.forEach((result) => {
          totalCallDeltaOI += result.call_delta_oi;
          totalPutDeltaOI += result.put_delta_oi;
        });

        // Use absolute value for put delta OI
        setRealtimeCallDeltaOI(totalCallDeltaOI);
        setRealtimePutDeltaOI(Math.abs(totalPutDeltaOI));

        console.log('✅ Real-time Delta OI calculated from WebSocket:', {
          totalCallDeltaOI,
          totalPutDeltaOI: Math.abs(totalPutDeltaOI),
          timestamp: new Date().toLocaleTimeString()
        });
      }
    };

    exposureWorkerRef.current.onerror = (error) => {
      console.error('Exposure calculator worker error:', error);
    };

    console.log('✅ Exposure Calculator Worker initialized for Dashboard');

    return () => {
      exposureWorkerRef.current?.terminate();
      exposureWorkerRef.current = null;
    };
  }, []);

  // Fetch Upstox token on mount (skip for MCX)
  useEffect(() => {
    if (isMcxEnabled) return; // Skip WebSocket for MCX/Dhan

    const fetchUpstoxToken = async () => {
      try {
        const response = await fetch('http://localhost:8080/api/config');
        const result = await response.json();

        if (result.success && result.data && result.data.upstox_token) {
          setUpstoxToken(result.data.upstox_token);
          console.log('Upstox token loaded for Dashboard');
        } else {
          console.warn('Upstox token not found in config');
        }
      } catch (error) {
        console.error('Error fetching Upstox token:', error);
      }
    };

    fetchUpstoxToken();
  }, [isMcxEnabled]);

  // Fetch instrument keys when expiry or instrument changes
  useEffect(() => {
    if (!selectedExpiry || !selectedInstrument || isMcxEnabled) return; // Skip for MCX

    const fetchInstrumentKeysForExpiry = async () => {
      try {
        // Check if we already have cached keys for this expiry
        const cachedKeys = getInstrumentKeysForExpiry(selectedExpiry);
        if (cachedKeys && cachedKeys.length > 0) {
          console.log('Using cached instrument keys for expiry:', selectedExpiry);
          setInstrumentKeys(cachedKeys);
          return;
        }

        // Fetch from API - include instrument_key to filter to selected instrument only
        const response = await fetch(`http://localhost:8080/api/config?instrument_key=${encodeURIComponent(selectedInstrument)}&expiry=${selectedExpiry}`);
        const result = await response.json();

        if (result.success && result.data && result.data.instrument_keys) {
          const keys = result.data.instrument_keys;

          // Cache the keys in Zustand store
          setInstrumentKeysForExpiry(selectedExpiry, keys);
          setInstrumentKeys(keys);

          console.log(`Loaded ${keys.length} instrument keys for Dashboard expiry ${selectedExpiry} instrument ${selectedInstrument}`);
        } else {
          console.warn('Instrument keys not found for expiry:', selectedExpiry);
        }
      } catch (error) {
        console.error('Error fetching instrument keys:', error);
      }
    };

    fetchInstrumentKeysForExpiry();
  }, [selectedExpiry, selectedInstrument, isMcxEnabled, getInstrumentKeysForExpiry, setInstrumentKeysForExpiry]);

  // Merge WebSocket market data and calculate real-time Delta OI
  useEffect(() => {
    if (isMcxEnabled) return; // Skip for MCX
    if (!oiData || !exposureWorkerRef.current) return;
    if (marketData.size === 0 || instrumentKeys.length === 0) {
      console.log('⏳ Waiting for WebSocket data:', {
        marketDataSize: marketData.size,
        instrumentKeysLength: instrumentKeys.length,
        hasOiData: !!oiData,
        hasWorker: !!exposureWorkerRef.current
      });
      return;
    }

    console.log('🔄 Processing WebSocket market data:', {
      marketDataSize: marketData.size,
      instrumentKeysLength: instrumentKeys.length,
      spotLTP: spotLTP
    });

    // Build instrument map for this expiry
    const newInstrumentMap = new Map<string, { strike: number; optionType: string }>();

    oiData.data.oi_data.forEach((item: any) => {
      const strike = item.strike_price || item.strike;

      // Find matching instrument keys for this strike
      instrumentKeys.forEach((key) => {
        // Parse instrument key to extract strike and option type
        // Format: NSE_FO|NIFTY24JAN25000CE or similar
        const parts = key.split('|');
        if (parts.length === 2) {
          const symbol = parts[1];
          // Extract strike from symbol (e.g., NIFTY24JAN25000CE -> 25000)
          const strikeMatch = symbol.match(/(\d+)(CE|PE)$/);
          if (strikeMatch) {
            const keyStrike = parseInt(strikeMatch[1]);
            const optionType = strikeMatch[2];

            if (keyStrike === strike) {
              newInstrumentMap.set(key, { strike, optionType });
            }
          }
        }
      });
    });

    console.log('🗺️ Instrument Key Mapping:', {
      totalInstrumentKeys: instrumentKeys.length,
      totalOIStrikes: oiData.data.oi_data.length,
      mappedKeys: newInstrumentMap.size,
      sampleInstrumentKeys: instrumentKeys.slice(0, 3),
      sampleOIStrikes: oiData.data.oi_data.slice(0, 3).map((d: any) => d.strike_price || d.strike)
    });

    setInstrumentMap(newInstrumentMap);

    // Log sample WebSocket data to check if delta values are present
    const sampleWSEntries = Array.from(marketData.entries()).slice(0, 3);
    console.log('📡 Sample WebSocket Market Data:', sampleWSEntries.map(([key, data]) => ({
      key,
      hasData: !!data,
      delta: data?.delta,
      gamma: data?.gamma,
      oi: data?.oi,
      ltp: data?.ltp
    })));

    // Prepare strike data for exposure calculation
    const strikeDataArray: StrikeData[] = [];

    oiData.data.oi_data.forEach((item: any) => {
      const strike = item.strike_price || item.strike;

      let callDelta = 0;
      let callGamma = 0;
      let callOI = item.call_oi || 0;
      let putDelta = 0;
      let putGamma = 0;
      let putOI = item.put_oi || 0;

      // Find call and put instrument keys for this strike
      newInstrumentMap.forEach((value, key) => {
        if (value.strike === strike) {
          const wsData = marketData.get(key);
          if (wsData) {
            if (value.optionType === 'CE') {
              callDelta = wsData.delta || 0;
              callGamma = wsData.gamma || 0;
              callOI = wsData.oi || callOI;
            } else if (value.optionType === 'PE') {
              putDelta = wsData.delta || 0;
              putGamma = wsData.gamma || 0;
              putOI = wsData.oi || putOI;
            }
          }
        }
      });

      strikeDataArray.push({
        strike,
        call_delta: callDelta,
        call_gamma: callGamma,
        call_oi: callOI,
        put_delta: putDelta,
        put_gamma: putGamma,
        put_oi: putOI,
      });
    });

    // Send to worker for calculation (spot price not needed for Delta OI)
    if (strikeDataArray.length > 0) {
      // Log sample data with delta values
      const strikesWithDelta = strikeDataArray.filter(s => s.call_delta !== 0 || s.put_delta !== 0);
      console.log('📤 Sending data to exposure worker:', {
        strikeCount: strikeDataArray.length,
        strikesWithDeltaCount: strikesWithDelta.length,
        sampleStrike: strikeDataArray[0],
        sampleStrikeWithDelta: strikesWithDelta[0] || 'None found',
        marketDataSize: marketData.size,
        instrumentMapSize: newInstrumentMap.size,
        note: 'Spot price not required for Delta OI calculation'
      });

      const message: WorkerMessage = {
        type: 'calculate',
        data: {
          spotLTP: 0, // Not needed for Delta OI calculation
          strikes: strikeDataArray,
          lotSize: getLotSize(selectedInstrument),
        },
      };

      exposureWorkerRef.current.postMessage(message);
    } else {
      console.log('⚠️ Not sending to worker:', {
        strikeDataArrayLength: strikeDataArray.length
      });
    }
  }, [marketData, oiData, instrumentKeys, isMcxEnabled]);

  // Extract spot LTP from market data (dynamic based on selected instrument)
  useEffect(() => {
    if (isMcxEnabled || !selectedInstrument) return; // Skip for MCX

    const spotIndexKey = getSpotIndexKey(selectedInstrument);
    const spotData = marketData.get(spotIndexKey);

    if (spotData && spotData.ltp > 0) {
      console.log('📈 Spot LTP updated from WebSocket:', {
        instrument: selectedInstrument,
        spotIndexKey,
        previous: spotLTP,
        current: spotData.ltp,
        timestamp: new Date().toLocaleTimeString()
      });
      setSpotLTP(spotData.ltp);
    } else {
      if (marketData.size > 0) {
        console.log('⚠️ Spot data not found in market data. Available keys:',
          Array.from(marketData.keys()).slice(0, 5),
          'Looking for:', spotIndexKey
        );
      }
    }
  }, [marketData, isMcxEnabled, selectedInstrument]);

  // Fetch OI data and Exposure data from backend-go
  useEffect(() => {
    // Don't fetch if selectedExpiry is not set
    if (!selectedExpiry) return;

    let isInitialFetch = true;

    const fetchData = async () => {
      // Only show loading on initial fetch, not on polling updates
      if (isInitialFetch) {
        setLoading(true);
      }

      try {
        // Fetch data with expiry filter from backend
        console.log('Fetching data for expiry:', selectedExpiry, 'MCX enabled:', isMcxEnabled, 'Instrument:', selectedInstrument);

        let oiJson;
        let exposureJson;

        if (isMcxEnabled) {
          // For MCX, use the old API without underlying parameter
          oiJson = await api.getOI(selectedExpiry, isMcxEnabled);

          // Wait 300ms before second call to stay under 5 req/sec limit
          await new Promise(resolve => setTimeout(resolve, 300));

          exposureJson = await api.getExposure(selectedExpiry, isMcxEnabled);
        } else {
          // For Upstox, extract underlying name and use it in API calls
          const targetUnderlying = selectedInstrument ? extractUnderlyingName(selectedInstrument) : '';

          console.log('Fetching data for underlying:', targetUnderlying);

          // Fetch OI data with underlying parameter
          const oiResponse = await fetch(`http://localhost:8080/api/oi?expiry=${encodeURIComponent(selectedExpiry)}&underlying=${encodeURIComponent(targetUnderlying)}`);
          oiJson = await oiResponse.json();

          // Wait 300ms before second call to stay under 5 req/sec limit
          await new Promise(resolve => setTimeout(resolve, 300));

          // Fetch exposure data with underlying parameter
          const exposureResponse = await fetch(`http://localhost:8080/api/exposure?expiry=${encodeURIComponent(selectedExpiry)}&underlying=${encodeURIComponent(targetUnderlying)}`);
          exposureJson = await exposureResponse.json();
        }

        // Validate response structure before accessing nested properties
        if (oiJson?.data?.oi_data) {
          console.log('Received OI data:', oiJson.data.oi_data.length, 'strikes');
          console.log('First few strikes:', oiJson.data.oi_data.slice(0, 3).map((d: any) => d.strike_price || d.strike));
        } else {
          console.warn('OI data structure invalid or missing:', oiJson);
        }

        if (oiJson?.success && oiJson?.data?.oi_data) {
          setOiData(oiJson);
          setError(null);
        } else if (oiJson?.error) {
          setError(oiJson.error);
        }

        if (exposureJson?.success && exposureJson?.data) {
          setExposureData(exposureJson);
        }

      } catch (err: any) {
        const errorMessage = err?.message || String(err);

        // Check if it's a rate limit error
        if (errorMessage.includes('429') || errorMessage.toLowerCase().includes('too many requests')) {
          setError('Rate limited - will retry in 60s. Dhan API allows max 5 requests/second.');
          console.warn('Rate limited - will retry on next interval');
        } else {
          setError('Failed to fetch data - server may be loading');
          console.error('Data fetch error:', err);
        }
      } finally {
        if (isInitialFetch) {
          setLoading(false);
          isInitialFetch = false;
        }
      }
    };

    fetchData();
    // Poll with MUCH LONGER interval to avoid rate limits
    // Changed from 30s to 60s for MCX to be safe with Dhan's 5 req/sec limit
    const pollInterval = isMcxEnabled ? 60000 : 10000; // 60s for MCX, 10s for Upstox
    const interval = setInterval(fetchData, pollInterval);
    return () => clearInterval(interval);
  }, [selectedExpiry, isMcxEnabled, selectedInstrument]);

  // Create OI Pie Chart (Top Left)
  const createOIPieChart = (
    container: HTMLDivElement,
    callOI: number,
    putOI: number
  ) => {
    const root = am5.Root.new(container);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }

    const chartTextColor = theme === 'light' ? 0x000000 : 0xffffff;

    const chart = root.container.children.push(
      am5percent.PieChart.new(root, {
        layout: root.verticalLayout,
        innerRadius: am5.percent(65)
      })
    );

    // Add title
    const titleLabel = am5.Label.new(root, {
      text: 'Total OI Distribution',
      fontSize: 14,
      fontWeight: '600',
      fill: am5.color(chartTextColor),
      x: am5.percent(50),
      centerX: am5.percent(50),
      paddingTop: 0,
      paddingBottom: 8
    });
    chart.children.unshift(titleLabel);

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
        if (category === 'Call OI') {
          return am5.color(0x8b5cf6); // Violet
        } else {
          return am5.color(0xec4899); // Pink
        }
      }
      return fill;
    });

    const data = [
      { category: 'Call OI', value: callOI },
      { category: 'Put OI', value: putOI }
    ];

    series.data.setAll(data);

    // Configure labels to show outside with lines
    series.labels.template.setAll({
      fontSize: 13,
      fill: am5.color(chartTextColor),
      text: "{category}\n{value}",
      textType: "adjusted",
      radius: 15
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

    series.ticks.template.setAll({
      stroke: am5.color(0x666666),
      strokeWidth: 1
    });

    series.appear(1000, 100);

    // Add PCR value in center
    const pcr = putOI / callOI;
    const pcrColor = pcr > 1 ? 0xff453a : 0x30d158; // Red if Put > Call, Green if Call > Put

    const centerLabel = root.container.children.push(
      am5.Label.new(root, {
        text: `PCR\n${pcr.toFixed(2)}`,
        fontSize: 24,
        fontWeight: '700',
        fill: am5.color(pcrColor),
        textAlign: 'center',
        centerX: am5.percent(50),
        centerY: am5.percent(50),
        x: am5.percent(50),
        y: am5.percent(50)
      })
    );

    return { root, series, centerLabel, titleLabel, seriesLabels: series.labels.template };
  };

  // Create OI Change Pie Chart (Top Right)
  const createOIChgPieChart = (
    container: HTMLDivElement,
    callOIChg: number,
    putOIChg: number
  ) => {
    const root = am5.Root.new(container);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }

    const chartTextColor = theme === 'light' ? 0x000000 : 0xffffff;

    const chart = root.container.children.push(
      am5percent.PieChart.new(root, {
        layout: root.verticalLayout,
        innerRadius: am5.percent(65)
      })
    );

    // Add title
    const titleLabel = am5.Label.new(root, {
      text: 'OI Change Distribution',
      fontSize: 14,
      fontWeight: '600',
      fill: am5.color(chartTextColor),
      x: am5.percent(50),
      centerX: am5.percent(50),
      paddingTop: 0,
      paddingBottom: 8
    });
    chart.children.unshift(titleLabel);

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
        if (category === 'Call OI Chg') {
          return am5.color(0x8b5cf6); // Violet
        } else {
          return am5.color(0xec4899); // Pink
        }
      }
      return fill;
    });

    const callSign = callOIChg >= 0 ? '+' : '';
    const putSign = putOIChg >= 0 ? '+' : '';

    const data = [
      { category: 'Call OI Chg', value: Math.abs(callOIChg), signed: `${callSign}${formatOI(callOIChg)}` },
      { category: 'Put OI Chg', value: Math.abs(putOIChg), signed: `${putSign}${formatOI(putOIChg)}` }
    ];

    series.data.setAll(data);

    // Configure labels to show outside with lines
    series.labels.template.setAll({
      fontSize: 13,
      fill: am5.color(chartTextColor),
      text: "{category}\n{signed}",
      textType: "adjusted",
      radius: 15
    });

    series.labels.template.adapters.add("text", (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const dataContext = dataItem.dataContext as any;
        const category = dataContext.category;
        const signed = dataContext.signed;
        return `${category}\n${signed}`;
      }
      return text;
    });

    series.ticks.template.setAll({
      stroke: am5.color(0x666666),
      strokeWidth: 1
    });

    series.appear(1000, 100);

    // Add OI Chg PCR value in center
    const pcrChg = Math.abs(putOIChg) / Math.abs(callOIChg);
    const pcrChgColor = pcrChg > 1 ? 0xff453a : 0x30d158; // Red if Put > Call, Green if Call > Put

    const centerLabel = root.container.children.push(
      am5.Label.new(root, {
        text: `Chg PCR\n${pcrChg.toFixed(2)}`,
        fontSize: 18,
        fontWeight: '700',
        fill: am5.color(pcrChgColor),
        textAlign: 'center',
        centerX: am5.percent(50),
        centerY: am5.percent(50),
        x: am5.percent(50),
        y: am5.percent(50)
      })
    );

    return { root, series, centerLabel, titleLabel, seriesLabels: series.labels.template };
  };

  // Create Volume Pie Chart (Third Row)
  const createVolumePieChart = (
    container: HTMLDivElement,
    callVolume: number,
    putVolume: number
  ) => {
    const root = am5.Root.new(container);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }

    const chartTextColor = theme === 'light' ? 0x000000 : 0xffffff;

    const chart = root.container.children.push(
      am5percent.PieChart.new(root, {
        layout: root.verticalLayout,
        innerRadius: am5.percent(65)
      })
    );

    // Add title
    const titleLabel = am5.Label.new(root, {
      text: 'Total Volume Distribution',
      fontSize: 14,
      fontWeight: '600',
      fill: am5.color(chartTextColor),
      x: am5.percent(50),
      centerX: am5.percent(50),
      paddingTop: 0,
      paddingBottom: 8
    });
    chart.children.unshift(titleLabel);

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
        if (category === 'Call Volume') {
          return am5.color(0x8b5cf6); // Violet
        } else {
          return am5.color(0xec4899); // Pink
        }
      }
      return fill;
    });

    const data = [
      { category: 'Call Volume', value: callVolume },
      { category: 'Put Volume', value: putVolume }
    ];

    series.data.setAll(data);

    // Configure labels to show outside with lines
    series.labels.template.setAll({
      fontSize: 13,
      fill: am5.color(chartTextColor),
      text: "{category}\n{value}",
      textType: "adjusted",
      radius: 15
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

    series.ticks.template.setAll({
      stroke: am5.color(0x666666),
      strokeWidth: 1
    });

    series.appear(1000, 100);

    // Add VCR (Volume Call Ratio) value in center
    const vcr = putVolume / callVolume;
    const vcrColor = vcr > 1 ? 0xff453a : 0x30d158; // Red if Put > Call, Green if Call > Put

    const centerLabel = root.container.children.push(
      am5.Label.new(root, {
        text: `VCR\n${vcr.toFixed(2)}`,
        fontSize: 24,
        fontWeight: '700',
        fill: am5.color(vcrColor),
        textAlign: 'center',
        centerX: am5.percent(50),
        centerY: am5.percent(50),
        x: am5.percent(50),
        y: am5.percent(50)
      })
    );

    return { root, series, centerLabel, titleLabel, seriesLabels: series.labels.template };
  };

  // Create Delta PCR Pie Chart
  const createDeltaPCRPieChart = (
    container: HTMLDivElement,
    callDeltaOI: number,
    putDeltaOI: number
  ) => {
    const root = am5.Root.new(container);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }

    const chartTextColor = theme === 'light' ? 0x000000 : 0xffffff;

    const chart = root.container.children.push(
      am5percent.PieChart.new(root, {
        layout: root.verticalLayout,
        innerRadius: am5.percent(65)
      })
    );

    // Add title
    const titleLabel = am5.Label.new(root, {
      text: 'Delta PCR Distribution',
      fontSize: 14,
      fontWeight: '600',
      fill: am5.color(chartTextColor),
      x: am5.percent(50),
      centerX: am5.percent(50),
      paddingTop: 0,
      paddingBottom: 8
    });
    chart.children.unshift(titleLabel);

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
        if (category === 'Call Delta OI') {
          return am5.color(0x8b5cf6); // Violet
        } else {
          return am5.color(0xec4899); // Pink
        }
      }
      return fill;
    });

    const data = [
      { category: 'Call Delta OI', value: callDeltaOI },
      { category: 'Put Delta OI', value: putDeltaOI }
    ];

    series.data.setAll(data);

    // Configure labels to show outside with lines
    series.labels.template.setAll({
      fontSize: 13,
      fill: am5.color(chartTextColor),
      text: "{category}\n{value}",
      textType: "adjusted",
      radius: 15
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

    series.ticks.template.setAll({
      stroke: am5.color(0x666666),
      strokeWidth: 1
    });

    series.appear(1000, 100);

    // Add Delta PCR value in center
    const deltaPCR = putDeltaOI / callDeltaOI;
    const deltaPCRColor = deltaPCR > 1 ? 0xff453a : 0x30d158; // Red if Put > Call, Green if Call > Put

    const centerLabel = root.container.children.push(
      am5.Label.new(root, {
        text: `ΔPCR\n${deltaPCR.toFixed(2)}`,
        fontSize: 20,
        fontWeight: '700',
        fill: am5.color(deltaPCRColor),
        textAlign: 'center',
        centerX: am5.percent(50),
        centerY: am5.percent(50),
        x: am5.percent(50),
        y: am5.percent(50)
      })
    );

    return { root, series, centerLabel, titleLabel, seriesLabels: series.labels.template };
  };

  // Create Strike-wise OI Bar Chart (Bottom Left)
  const createStrikeOIChart = (
    container: HTMLDivElement,
    oiData: any[]
  ) => {
    const root = am5.Root.new(container);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }

    const chartTextColor = theme === 'light' ? 0x000000 : 0xffffff;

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
    const titleLabel = am5.Label.new(root, {
      text: 'Strike-wise OI',
      fontSize: 18,
      fontWeight: '600',
      fill: am5.color(chartTextColor),
      x: am5.percent(50),
      centerX: am5.percent(50),
      paddingTop: 0,
      paddingBottom: 10
    });
    chart.children.unshift(titleLabel);

    // Create axes
    const xAxis = chart.xAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererX.new(root, {
          minGridDistance: 20
        })
      })
    );

    xAxis.get('renderer').labels.template.setAll({
      fill: am5.color(chartTextColor),
      fontSize: 10,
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
      fill: am5.color(chartTextColor),
      fontSize: 10
    });

    // Format Y-axis labels in Lakh/Cr
    yAxis.get('renderer').labels.template.adapters.add('text', (text) => {
      if (text) {
        const value = parseFloat(text.replace(/,/g, ''));
        if (!isNaN(value)) {
          return formatOI(value);
        }
      }
      return text;
    });

    // Call OI series
    const callSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Call OI',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'call_oi',
        categoryXField: 'strike',
        fill: am5.color(0x8b5cf6),
        stroke: am5.color(0x8b5cf6)
      })
    );

    callSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.8,
      tooltipText: 'Strike: {categoryX}\nCall OI: {valueY}'
    });

    // Put OI series
    const putSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Put OI',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'put_oi',
        categoryXField: 'strike',
        fill: am5.color(0xec4899),
        stroke: am5.color(0xec4899)
      })
    );

    putSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.8,
      tooltipText: 'Strike: {categoryX}\nPut OI: {valueY}'
    });

    // Add legend
    const legend = chart.children.push(
      am5.Legend.new(root, {
        centerX: am5.percent(50),
        x: am5.percent(50)
      })
    );

    legend.labels.template.setAll({
      fill: am5.color(chartTextColor),
      fontSize: 11
    });

    legend.data.setAll(chart.series.values);

    xAxis.data.setAll(oiData);
    callSeries.data.setAll(oiData);
    putSeries.data.setAll(oiData);

    callSeries.appear(1000);
    putSeries.appear(1000);
    chart.appear(1000, 100);

    return { root, callSeries, putSeries, xAxis, yAxis, legend, titleLabel, xAxisLabels: xAxis.get('renderer').labels.template, yAxisLabels: yAxis.get('renderer').labels.template };
  };

  // Create Strike-wise OI Change Bar Chart (Bottom Right)
  const createStrikeOIChgChart = (
    container: HTMLDivElement,
    oiData: any[]
  ) => {
    const root = am5.Root.new(container);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }

    const chartTextColor = theme === 'light' ? 0x000000 : 0xffffff;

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
    const titleLabel = am5.Label.new(root, {
      text: 'Strike-wise OI Change',
      fontSize: 18,
      fontWeight: '600',
      fill: am5.color(chartTextColor),
      x: am5.percent(50),
      centerX: am5.percent(50),
      paddingTop: 0,
      paddingBottom: 10
    });
    chart.children.unshift(titleLabel);

    // Create axes
    const xAxis = chart.xAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererX.new(root, {
          minGridDistance: 20
        })
      })
    );

    xAxis.get('renderer').labels.template.setAll({
      fill: am5.color(chartTextColor),
      fontSize: 10,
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
      fill: am5.color(chartTextColor),
      fontSize: 10
    });

    // Format Y-axis labels in Lakh/Cr
    yAxis.get('renderer').labels.template.adapters.add('text', (text) => {
      if (text) {
        const value = parseFloat(text.replace(/,/g, ''));
        if (!isNaN(value)) {
          return formatOI(value);
        }
      }
      return text;
    });

    // Add zero line
    const range = yAxis.makeDataItem({
      value: 0
    });

    yAxis.createAxisRange(range);

    range.get('grid')?.setAll({
      stroke: am5.color(0xffffff),
      strokeWidth: 2,
      strokeOpacity: 0.5
    });

    // Call OI Change series
    const callSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Call OI Chg',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'call_oi_chg',
        categoryXField: 'strike',
        fill: am5.color(0x8b5cf6),
        stroke: am5.color(0x8b5cf6)
      })
    );

    callSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.8,
      tooltipText: 'Strike: {categoryX}\nCall OI Chg: {valueY}'
    });

    // Put OI Change series
    const putSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Put OI Chg',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'put_oi_chg',
        categoryXField: 'strike',
        fill: am5.color(0xec4899),
        stroke: am5.color(0xec4899)
      })
    );

    putSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.8,
      tooltipText: 'Strike: {categoryX}\nPut OI Chg: {valueY}'
    });

    // Add legend
    const legend = chart.children.push(
      am5.Legend.new(root, {
        centerX: am5.percent(50),
        x: am5.percent(50)
      })
    );

    legend.labels.template.setAll({
      fill: am5.color(chartTextColor),
      fontSize: 11
    });

    legend.data.setAll(chart.series.values);

    xAxis.data.setAll(oiData);
    callSeries.data.setAll(oiData);
    putSeries.data.setAll(oiData);

    callSeries.appear(1000);
    putSeries.appear(1000);
    chart.appear(1000, 100);

    return { root, callSeries, putSeries, xAxis, yAxis, legend, titleLabel, xAxisLabels: xAxis.get('renderer').labels.template, yAxisLabels: yAxis.get('renderer').labels.template };
  };

  // Create Strike-wise Delta OI Bar Chart
  const createStrikeDeltaOIChart = (
    container: HTMLDivElement,
    exposureData: any[]
  ) => {
    const root = am5.Root.new(container);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }

    const chartTextColor = theme === 'light' ? 0x000000 : 0xffffff;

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
    const titleLabel = am5.Label.new(root, {
      text: 'Strike-wise Delta OI',
      fontSize: 18,
      fontWeight: '600',
      fill: am5.color(chartTextColor),
      x: am5.percent(50),
      centerX: am5.percent(50),
      paddingTop: 0,
      paddingBottom: 10
    });
    chart.children.unshift(titleLabel);

    // Create axes
    const xAxis = chart.xAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererX.new(root, {
          minGridDistance: 20
        })
      })
    );

    xAxis.get('renderer').labels.template.setAll({
      fill: am5.color(chartTextColor),
      fontSize: 10,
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
      fill: am5.color(chartTextColor),
      fontSize: 10
    });

    // Format Y-axis labels in Lakh/Cr
    yAxis.get('renderer').labels.template.adapters.add('text', (text) => {
      if (text) {
        const value = parseFloat(text.replace(/,/g, ''));
        if (!isNaN(value)) {
          return formatOI(value);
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
      fillOpacity: 0.8,
      tooltipText: 'Strike: {categoryX}\nCall Delta OI: {valueY}'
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
      fillOpacity: 0.8,
      tooltipText: 'Strike: {categoryX}\nPut Delta OI: {valueY}'
    });

    // Add legend
    const legend = chart.children.push(
      am5.Legend.new(root, {
        centerX: am5.percent(50),
        x: am5.percent(50)
      })
    );

    legend.labels.template.setAll({
      fill: am5.color(chartTextColor),
      fontSize: 11
    });

    legend.data.setAll(chart.series.values);

    xAxis.data.setAll(exposureData);
    callSeries.data.setAll(exposureData);
    putSeries.data.setAll(exposureData);

    callSeries.appear(1000);
    putSeries.appear(1000);
    chart.appear(1000, 100);

    return { root, callSeries, putSeries, xAxis, yAxis, legend, titleLabel, xAxisLabels: xAxis.get('renderer').labels.template, yAxisLabels: yAxis.get('renderer').labels.template };
  };

  // Create Strike-wise Delta OI Change Bar Chart
  const createStrikeDeltaOIChgChart = (
    container: HTMLDivElement,
    exposureData: any[]
  ) => {
    const root = am5.Root.new(container);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }

    const chartTextColor = theme === 'light' ? 0x000000 : 0xffffff;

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
    const titleLabel = am5.Label.new(root, {
      text: 'Strike-wise Delta OI Change',
      fontSize: 18,
      fontWeight: '600',
      fill: am5.color(chartTextColor),
      x: am5.percent(50),
      centerX: am5.percent(50),
      paddingTop: 0,
      paddingBottom: 10
    });
    chart.children.unshift(titleLabel);

    // Create axes
    const xAxis = chart.xAxes.push(
      am5xy.CategoryAxis.new(root, {
        categoryField: 'strike',
        renderer: am5xy.AxisRendererX.new(root, {
          minGridDistance: 20
        })
      })
    );

    xAxis.get('renderer').labels.template.setAll({
      fill: am5.color(chartTextColor),
      fontSize: 10,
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
      fill: am5.color(chartTextColor),
      fontSize: 10
    });

    // Format Y-axis labels in Lakh/Cr
    yAxis.get('renderer').labels.template.adapters.add('text', (text) => {
      if (text) {
        const value = parseFloat(text.replace(/,/g, ''));
        if (!isNaN(value)) {
          return formatOI(value);
        }
      }
      return text;
    });

    // Add zero line
    const range = yAxis.makeDataItem({
      value: 0
    });

    yAxis.createAxisRange(range);

    range.get('grid')?.setAll({
      stroke: am5.color(0xffffff),
      strokeWidth: 2,
      strokeOpacity: 0.5
    });

    // Call Delta OI Change series
    const callSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Call Delta OI Chg',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'call_delta_oi_chg',
        categoryXField: 'strike',
        fill: am5.color(0x8b5cf6),
        stroke: am5.color(0x8b5cf6)
      })
    );

    callSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.8,
      tooltipText: 'Strike: {categoryX}\nCall Delta OI Chg: {valueY}'
    });

    // Put Delta OI Change series
    const putSeries = chart.series.push(
      am5xy.ColumnSeries.new(root, {
        name: 'Put Delta OI Chg',
        xAxis: xAxis,
        yAxis: yAxis,
        valueYField: 'put_delta_oi_chg',
        categoryXField: 'strike',
        fill: am5.color(0xec4899),
        stroke: am5.color(0xec4899)
      })
    );

    putSeries.columns.template.setAll({
      cornerRadiusTL: 5,
      cornerRadiusTR: 5,
      strokeWidth: 0,
      fillOpacity: 0.8,
      tooltipText: 'Strike: {categoryX}\nPut Delta OI Chg: {valueY}'
    });

    // Add legend
    const legend = chart.children.push(
      am5.Legend.new(root, {
        centerX: am5.percent(50),
        x: am5.percent(50)
      })
    );

    legend.labels.template.setAll({
      fill: am5.color(chartTextColor),
      fontSize: 11
    });

    legend.data.setAll(chart.series.values);

    xAxis.data.setAll(exposureData);
    callSeries.data.setAll(exposureData);
    putSeries.data.setAll(exposureData);

    callSeries.appear(1000);
    putSeries.appear(1000);
    chart.appear(1000, 100);

    return { root, callSeries, putSeries, xAxis, yAxis, legend, titleLabel, xAxisLabels: xAxis.get('renderer').labels.template, yAxisLabels: yAxis.get('renderer').labels.template };
  };

  // OI Pie Chart (Top Left) - Create chart once on mount
  useEffect(() => {
    if (!oiPieChartRef.current || !oiData) return;
    if (oiPieRootRef.current) return; // Chart already created

    const callOi = oiData.data.total_call_oi;
    const putOi = oiData.data.total_put_oi;

    const { root, series, centerLabel, titleLabel, seriesLabels } = createOIPieChart(oiPieChartRef.current, callOi, putOi);
    oiPieRootRef.current = root;
    oiPieSeriesRef.current = series;
    oiPieLabelRef.current = centerLabel;
    oiPieChartElementsRef.current = { title: titleLabel, labels: seriesLabels };
  }, [oiData]);

  // Update OI Pie Chart data without recreating
  useEffect(() => {
    if (!oiPieSeriesRef.current || !oiPieLabelRef.current || !oiData) return;

    const callOi = oiData.data.total_call_oi;
    const putOi = oiData.data.total_put_oi;

    const data = [
      { category: 'Call OI', value: callOi },
      { category: 'Put OI', value: putOi }
    ];

    oiPieSeriesRef.current.data.setAll(data);

    // Update PCR label
    const pcr = putOi / callOi;
    const pcrColor = pcr > 1 ? 0xff453a : 0x30d158;
    oiPieLabelRef.current.set('text', `PCR\n${pcr.toFixed(2)}`);
    oiPieLabelRef.current.set('fill', am5.color(pcrColor));
  }, [oiData]);

  // Recreate chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    // Dispose existing chart when expiry or theme changes
    if (oiPieRootRef.current) {
      oiPieRootRef.current.dispose();
      oiPieRootRef.current = null;
      oiPieSeriesRef.current = null;
      oiPieLabelRef.current = null;
    }
  }, [selectedExpiry]);

  // Cleanup OI Pie Chart on unmount
  useEffect(() => {
    return () => {
      if (oiPieRootRef.current) {
        oiPieRootRef.current.dispose();
        oiPieRootRef.current = null;
      }
    };
  }, []);

  // OI Change Pie Chart (Top Right) - Create chart once on mount
  useEffect(() => {
    if (!oiChgPieChartRef.current || !oiData) return;
    if (oiChgPieRootRef.current) return; // Chart already created

    const callOiChg = oiData.data.total_call_oi_chg;
    const putOiChg = oiData.data.total_put_oi_chg;

    const { root, series, centerLabel, titleLabel, seriesLabels } = createOIChgPieChart(oiChgPieChartRef.current, callOiChg, putOiChg);
    oiChgPieRootRef.current = root;
    oiChgPieSeriesRef.current = series;
    oiChgPieLabelRef.current = centerLabel;
    oiChgPieChartElementsRef.current = { title: titleLabel, labels: seriesLabels };
  }, [oiData]);

  // Update OI Change Pie Chart data without recreating
  useEffect(() => {
    if (!oiChgPieSeriesRef.current || !oiChgPieLabelRef.current || !oiData) return;

    const callOiChg = oiData.data.total_call_oi_chg;
    const putOiChg = oiData.data.total_put_oi_chg;

    const callSign = callOiChg >= 0 ? '+' : '';
    const putSign = putOiChg >= 0 ? '+' : '';

    const data = [
      { category: 'Call OI Chg', value: Math.abs(callOiChg), signed: `${callSign}${formatOI(callOiChg)}` },
      { category: 'Put OI Chg', value: Math.abs(putOiChg), signed: `${putSign}${formatOI(putOiChg)}` }
    ];

    oiChgPieSeriesRef.current.data.setAll(data);

    // Update OI Chg PCR label
    const pcrChg = Math.abs(putOiChg) / Math.abs(callOiChg);
    const pcrChgColor = pcrChg > 1 ? 0xff453a : 0x30d158;
    oiChgPieLabelRef.current.set('text', `Chg PCR\n${pcrChg.toFixed(2)}`);
    oiChgPieLabelRef.current.set('fill', am5.color(pcrChgColor));
  }, [oiData]);

  // Recreate OI Change chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    if (oiChgPieRootRef.current) {
      oiChgPieRootRef.current.dispose();
      oiChgPieRootRef.current = null;
      oiChgPieSeriesRef.current = null;
      oiChgPieLabelRef.current = null;
    }
  }, [selectedExpiry]);

  // Cleanup OI Change Pie Chart on unmount
  useEffect(() => {
    return () => {
      if (oiChgPieRootRef.current) {
        oiChgPieRootRef.current.dispose();
        oiChgPieRootRef.current = null;
      }
    };
  }, []);

  // Volume Pie Chart - Create chart once on mount
  useEffect(() => {
    if (!volumePieChartRef.current || !oiData) return;
    if (volumePieRootRef.current) return; // Chart already created

    const callVolume = oiData.data.total_call_volume;
    const putVolume = oiData.data.total_put_volume;

    const { root, series, centerLabel, titleLabel, seriesLabels } = createVolumePieChart(volumePieChartRef.current, callVolume, putVolume);
    volumePieRootRef.current = root;
    volumePieSeriesRef.current = series;
    volumePieLabelRef.current = centerLabel;
    volumePieChartElementsRef.current = { title: titleLabel, labels: seriesLabels };
  }, [oiData]);

  // Update Volume Pie Chart data without recreating
  useEffect(() => {
    if (!volumePieSeriesRef.current || !volumePieLabelRef.current || !oiData) return;

    const callVolume = oiData.data.total_call_volume;
    const putVolume = oiData.data.total_put_volume;

    const data = [
      { category: 'Call Volume', value: callVolume },
      { category: 'Put Volume', value: putVolume }
    ];

    volumePieSeriesRef.current.data.setAll(data);

    // Update VCR label
    const vcr = putVolume / callVolume;
    const vcrColor = vcr > 1 ? 0xff453a : 0x30d158;
    volumePieLabelRef.current.set('text', `VCR\n${vcr.toFixed(2)}`);
    volumePieLabelRef.current.set('fill', am5.color(vcrColor));
  }, [oiData]);

  // Recreate Volume chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    if (volumePieRootRef.current) {
      volumePieRootRef.current.dispose();
      volumePieRootRef.current = null;
      volumePieSeriesRef.current = null;
      volumePieLabelRef.current = null;
    }
  }, [selectedExpiry]);

  // Cleanup Volume Pie Chart on unmount
  useEffect(() => {
    return () => {
      if (volumePieRootRef.current) {
        volumePieRootRef.current.dispose();
        volumePieRootRef.current = null;
      }
    };
  }, []);

  // Delta PCR Pie Chart - Create chart once on mount
  useEffect(() => {
    if (!deltaPcrPieChartRef.current || !exposureData) return;
    if (deltaPcrPieRootRef.current) return; // Chart already created

    const callDeltaOI = exposureData.data.total_call_delta_oi;
    const putDeltaOI = exposureData.data.total_put_delta_oi;

    const { root, series, centerLabel, titleLabel, seriesLabels } = createDeltaPCRPieChart(deltaPcrPieChartRef.current, callDeltaOI, putDeltaOI);
    deltaPcrPieRootRef.current = root;
    deltaPcrPieSeriesRef.current = series;
    deltaPcrPieLabelRef.current = centerLabel;
    deltaPcrPieChartElementsRef.current = { title: titleLabel, labels: seriesLabels };
  }, [exposureData]);

  // Update Delta PCR Pie Chart data without recreating
  useEffect(() => {
    if (!deltaPcrPieSeriesRef.current || !deltaPcrPieLabelRef.current || !exposureData) return;

    // Use real-time WebSocket data if available (for Upstox), otherwise use backend data
    const usingWebSocketData = !isMcxEnabled && realtimeCallDeltaOI > 0 && realtimePutDeltaOI > 0;
    const callDeltaOI = usingWebSocketData
      ? realtimeCallDeltaOI
      : exposureData.data.total_call_delta_oi;
    const putDeltaOI = usingWebSocketData
      ? realtimePutDeltaOI
      : exposureData.data.total_put_delta_oi;

    console.log('📊 Delta PCR Chart Data Source:', {
      dataSource: usingWebSocketData ? '🔴 LIVE WebSocket' : '📁 Backend API',
      isMcxEnabled,
      realtimeCallDeltaOI,
      realtimePutDeltaOI,
      backendCallDeltaOI: exposureData.data.total_call_delta_oi,
      backendPutDeltaOI: exposureData.data.total_put_delta_oi,
      selectedCallDeltaOI: callDeltaOI,
      selectedPutDeltaOI: putDeltaOI,
      deltaPCR: (putDeltaOI / callDeltaOI).toFixed(2),
      timestamp: new Date().toLocaleTimeString()
    });

    const data = [
      { category: 'Call Delta OI', value: callDeltaOI },
      { category: 'Put Delta OI', value: putDeltaOI }
    ];

    deltaPcrPieSeriesRef.current.data.setAll(data);

    // Update Delta PCR label
    const deltaPCR = putDeltaOI / callDeltaOI;
    const deltaPCRColor = deltaPCR > 1 ? 0xff453a : 0x30d158;
    deltaPcrPieLabelRef.current.set('text', `ΔPCR\n${deltaPCR.toFixed(2)}`);
    deltaPcrPieLabelRef.current.set('fill', am5.color(deltaPCRColor));
  }, [exposureData, realtimeCallDeltaOI, realtimePutDeltaOI, isMcxEnabled]);

  // Recreate Delta PCR chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    if (deltaPcrPieRootRef.current) {
      deltaPcrPieRootRef.current.dispose();
      deltaPcrPieRootRef.current = null;
      deltaPcrPieSeriesRef.current = null;
      deltaPcrPieLabelRef.current = null;
    }
  }, [selectedExpiry]);

  // Cleanup Delta PCR Pie Chart on unmount
  useEffect(() => {
    return () => {
      if (deltaPcrPieRootRef.current) {
        deltaPcrPieRootRef.current.dispose();
        deltaPcrPieRootRef.current = null;
      }
    };
  }, []);

  // Strike-wise OI Bar Chart (Bottom Left) - Create chart once on mount
  useEffect(() => {
    if (!oiBarChartRef.current || !oiData) return;
    if (oiBarRootRef.current) return; // Chart already created

    // Transform data for strike-wise display and sort by strike price
    const transformedData = oiData.data.oi_data.map((item: any) => ({
      strike: String(item.strike_price || item.strike || 0),
      strike_num: item.strike_price || item.strike || 0,
      strike_price: item.strike_price || item.strike || 0,
      call_oi: item.call_oi || 0,
      put_oi: item.put_oi || 0,
      call_oi_chg: item.call_oi_chg || 0,
      put_oi_chg: item.put_oi_chg || 0
    }));

    // Apply strike filter
    const filteredData = filterStrikes(transformedData, selectedStrikes);
    const strikeData = filteredData.sort((a, b) => a.strike_num - b.strike_num);

    const { root, callSeries, putSeries, xAxis, yAxis, legend, titleLabel, xAxisLabels, yAxisLabels } = createStrikeOIChart(oiBarChartRef.current, strikeData);
    oiBarRootRef.current = root;
    oiBarSeriesRef.current = { call: callSeries, put: putSeries, xAxis };
    oiBarChartElementsRef.current = { title: titleLabel, xAxisLabels, yAxisLabels, legend };
  }, [oiData, selectedStrikes]);

  // Update Strike-wise OI Bar Chart data without recreating
  useEffect(() => {
    if (!oiBarSeriesRef.current.call || !oiBarSeriesRef.current.put || !oiBarSeriesRef.current.xAxis || !oiData) return;

    // Transform data for strike-wise display and sort by strike price
    const transformedData = oiData.data.oi_data.map((item: any) => ({
      strike: String(item.strike_price || item.strike || 0),
      strike_num: item.strike_price || item.strike || 0,
      strike_price: item.strike_price || item.strike || 0,
      call_oi: item.call_oi || 0,
      put_oi: item.put_oi || 0,
      call_oi_chg: item.call_oi_chg || 0,
      put_oi_chg: item.put_oi_chg || 0
    }));

    // Apply strike filter
    const filteredData = filterStrikes(transformedData, selectedStrikes);
    const strikeData = filteredData.sort((a, b) => a.strike_num - b.strike_num);

    oiBarSeriesRef.current.xAxis.data.setAll(strikeData);
    oiBarSeriesRef.current.call.data.setAll(strikeData);
    oiBarSeriesRef.current.put.data.setAll(strikeData);
  }, [oiData, selectedStrikes]);

  // Recreate Strike OI chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    if (oiBarRootRef.current) {
      oiBarRootRef.current.dispose();
      oiBarRootRef.current = null;
      oiBarSeriesRef.current = { call: null, put: null, xAxis: null };
    }
  }, [selectedExpiry]);

  // Cleanup Strike-wise OI Bar Chart on unmount
  useEffect(() => {
    return () => {
      if (oiBarRootRef.current) {
        oiBarRootRef.current.dispose();
        oiBarRootRef.current = null;
      }
    };
  }, []);

  // Strike-wise OI Change Bar Chart (Bottom Right) - Create chart once on mount
  useEffect(() => {
    if (!oiChgBarChartRef.current || !oiData) return;
    if (oiChgBarRootRef.current) return; // Chart already created

    // Transform data for strike-wise display and sort by strike price
    const transformedData = oiData.data.oi_data.map((item: any) => ({
      strike: String(item.strike_price || item.strike || 0),
      strike_num: item.strike_price || item.strike || 0,
      strike_price: item.strike_price || item.strike || 0,
      call_oi: item.call_oi || 0,
      put_oi: item.put_oi || 0,
      call_oi_chg: item.call_oi_chg || 0,
      put_oi_chg: item.put_oi_chg || 0
    }));

    // Apply strike filter
    const filteredData = filterStrikes(transformedData, selectedStrikes);
    const strikeData = filteredData.sort((a, b) => a.strike_num - b.strike_num);

    const { root, callSeries, putSeries, xAxis, yAxis, legend, titleLabel, xAxisLabels, yAxisLabels } = createStrikeOIChgChart(oiChgBarChartRef.current, strikeData);
    oiChgBarRootRef.current = root;
    oiChgBarSeriesRef.current = { call: callSeries, put: putSeries, xAxis };
    oiChgBarChartElementsRef.current = { title: titleLabel, xAxisLabels, yAxisLabels, legend };
  }, [oiData, selectedStrikes]);

  // Update Strike-wise OI Change Bar Chart data without recreating
  useEffect(() => {
    if (!oiChgBarSeriesRef.current.call || !oiChgBarSeriesRef.current.put || !oiChgBarSeriesRef.current.xAxis || !oiData) return;

    // Transform data for strike-wise display and sort by strike price
    const transformedData = oiData.data.oi_data.map((item: any) => ({
      strike: String(item.strike_price || item.strike || 0),
      strike_num: item.strike_price || item.strike || 0,
      strike_price: item.strike_price || item.strike || 0,
      call_oi: item.call_oi || 0,
      put_oi: item.put_oi || 0,
      call_oi_chg: item.call_oi_chg || 0,
      put_oi_chg: item.put_oi_chg || 0
    }));

    // Apply strike filter
    const filteredData = filterStrikes(transformedData, selectedStrikes);
    const strikeData = filteredData.sort((a, b) => a.strike_num - b.strike_num);

    oiChgBarSeriesRef.current.xAxis.data.setAll(strikeData);
    oiChgBarSeriesRef.current.call.data.setAll(strikeData);
    oiChgBarSeriesRef.current.put.data.setAll(strikeData);
  }, [oiData, selectedStrikes]);

  // Recreate Strike OI Change chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    if (oiChgBarRootRef.current) {
      oiChgBarRootRef.current.dispose();
      oiChgBarRootRef.current = null;
      oiChgBarSeriesRef.current = { call: null, put: null, xAxis: null };
    }
  }, [selectedExpiry]);

  // Cleanup Strike-wise OI Change Bar Chart on unmount
  useEffect(() => {
    return () => {
      if (oiChgBarRootRef.current) {
        oiChgBarRootRef.current.dispose();
        oiChgBarRootRef.current = null;
      }
    };
  }, []);

  // Strike-wise Delta OI Bar Chart - Create chart once on mount
  useEffect(() => {
    if (!deltaOiBarChartRef.current || !exposureData) return;
    if (deltaOiBarRootRef.current) return; // Chart already created

    // Transform exposure data for strike-wise display
    const transformedData = exposureData.data.exposure_data.map((item: any) => ({
      strike: String(item.strike_price || item.strike || 0),
      strike_num: item.strike_price || item.strike || 0,
      strike_price: item.strike_price || item.strike || 0,
      call_delta_oi: Math.abs(item.call_delta_oi || 0),
      put_delta_oi: Math.abs(item.put_delta_oi || 0),
      call_delta_oi_chg: item.call_delta_oi_chg || 0,
      put_delta_oi_chg: item.put_delta_oi_chg || 0
    }));

    // Apply strike filter
    const filteredData = filterStrikes(transformedData, selectedStrikes);
    const strikeData = filteredData.sort((a, b) => a.strike_num - b.strike_num);

    const { root, callSeries, putSeries, xAxis, yAxis, legend, titleLabel, xAxisLabels, yAxisLabels } = createStrikeDeltaOIChart(deltaOiBarChartRef.current, strikeData);
    deltaOiBarRootRef.current = root;
    deltaOiBarSeriesRef.current = { call: callSeries, put: putSeries, xAxis };
    deltaOiBarChartElementsRef.current = { title: titleLabel, xAxisLabels, yAxisLabels, legend };
  }, [exposureData, selectedStrikes]);

  // Update Strike-wise Delta OI Bar Chart data without recreating
  useEffect(() => {
    if (!deltaOiBarSeriesRef.current.call || !deltaOiBarSeriesRef.current.put || !deltaOiBarSeriesRef.current.xAxis || !exposureData) return;

    // Transform exposure data for strike-wise display
    const transformedData = exposureData.data.exposure_data.map((item: any) => ({
      strike: String(item.strike_price || item.strike || 0),
      strike_num: item.strike_price || item.strike || 0,
      strike_price: item.strike_price || item.strike || 0,
      call_delta_oi: Math.abs(item.call_delta_oi || 0),
      put_delta_oi: Math.abs(item.put_delta_oi || 0),
      call_delta_oi_chg: item.call_delta_oi_chg || 0,
      put_delta_oi_chg: item.put_delta_oi_chg || 0
    }));

    // Apply strike filter
    const filteredData = filterStrikes(transformedData, selectedStrikes);
    const strikeData = filteredData.sort((a, b) => a.strike_num - b.strike_num);

    deltaOiBarSeriesRef.current.xAxis.data.setAll(strikeData);
    deltaOiBarSeriesRef.current.call.data.setAll(strikeData);
    deltaOiBarSeriesRef.current.put.data.setAll(strikeData);
  }, [exposureData, selectedStrikes]);

  // Recreate Strike Delta OI chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    if (deltaOiBarRootRef.current) {
      deltaOiBarRootRef.current.dispose();
      deltaOiBarRootRef.current = null;
      deltaOiBarSeriesRef.current = { call: null, put: null, xAxis: null };
    }
  }, [selectedExpiry]);

  // Cleanup Strike-wise Delta OI Bar Chart on unmount
  useEffect(() => {
    return () => {
      if (deltaOiBarRootRef.current) {
        deltaOiBarRootRef.current.dispose();
        deltaOiBarRootRef.current = null;
      }
    };
  }, []);

  // Strike-wise Delta OI Change Bar Chart - Create chart once on mount
  useEffect(() => {
    if (!deltaOiChgBarChartRef.current || !exposureData) return;
    if (deltaOiChgBarRootRef.current) return; // Chart already created

    // Get OI data for checking OI change signs
    const oiDataMap = new Map();
    if (oiData?.data?.oi_data) {
      oiData.data.oi_data.forEach((item: any) => {
        const strike = item.strike_price || item.strike || 0;
        oiDataMap.set(strike, {
          call_oi_chg: item.call_oi_chg || 0,
          put_oi_chg: item.put_oi_chg || 0
        });
      });
    }

    // Transform exposure data for strike-wise display
    const transformedData = exposureData.data.exposure_data.map((item: any) => {
      const strike = item.strike_price || item.strike || 0;
      const oiInfo = oiDataMap.get(strike) || { call_oi_chg: 0, put_oi_chg: 0 };

      // Make delta OI change negative if corresponding OI change is negative
      const callDeltaOiChg = oiInfo.call_oi_chg < 0 ? -Math.abs(item.call_delta_oi_chg || 0) : (item.call_delta_oi_chg || 0);
      const putDeltaOiChg = oiInfo.put_oi_chg < 0 ? -Math.abs(item.put_delta_oi_chg || 0) : (item.put_delta_oi_chg || 0);

      return {
        strike: String(strike),
        strike_num: strike,
        strike_price: strike,
        call_delta_oi: Math.abs(item.call_delta_oi || 0),
        put_delta_oi: Math.abs(item.put_delta_oi || 0),
        call_delta_oi_chg: callDeltaOiChg,
        put_delta_oi_chg: putDeltaOiChg
      };
    });

    // Apply strike filter
    const filteredData = filterStrikes(transformedData, selectedStrikes);
    const strikeData = filteredData.sort((a, b) => a.strike_num - b.strike_num);

    const { root, callSeries, putSeries, xAxis, yAxis, legend, titleLabel, xAxisLabels, yAxisLabels } = createStrikeDeltaOIChgChart(deltaOiChgBarChartRef.current, strikeData);
    deltaOiChgBarRootRef.current = root;
    deltaOiChgBarSeriesRef.current = { call: callSeries, put: putSeries, xAxis };
    deltaOiChgBarChartElementsRef.current = { title: titleLabel, xAxisLabels, yAxisLabels, legend };
  }, [exposureData, selectedStrikes, oiData]);

  // Update Strike-wise Delta OI Change Bar Chart data without recreating
  useEffect(() => {
    if (!deltaOiChgBarSeriesRef.current.call || !deltaOiChgBarSeriesRef.current.put || !deltaOiChgBarSeriesRef.current.xAxis || !exposureData) return;

    // Get OI data for checking OI change signs
    const oiDataMap = new Map();
    if (oiData?.data?.oi_data) {
      oiData.data.oi_data.forEach((item: any) => {
        const strike = item.strike_price || item.strike || 0;
        oiDataMap.set(strike, {
          call_oi_chg: item.call_oi_chg || 0,
          put_oi_chg: item.put_oi_chg || 0
        });
      });
    }

    // Transform exposure data for strike-wise display
    const transformedData = exposureData.data.exposure_data.map((item: any) => {
      const strike = item.strike_price || item.strike || 0;
      const oiInfo = oiDataMap.get(strike) || { call_oi_chg: 0, put_oi_chg: 0 };

      // Make delta OI change negative if corresponding OI change is negative
      const callDeltaOiChg = oiInfo.call_oi_chg < 0 ? -Math.abs(item.call_delta_oi_chg || 0) : (item.call_delta_oi_chg || 0);
      const putDeltaOiChg = oiInfo.put_oi_chg < 0 ? -Math.abs(item.put_delta_oi_chg || 0) : (item.put_delta_oi_chg || 0);

      return {
        strike: String(strike),
        strike_num: strike,
        strike_price: strike,
        call_delta_oi: Math.abs(item.call_delta_oi || 0),
        put_delta_oi: Math.abs(item.put_delta_oi || 0),
        call_delta_oi_chg: callDeltaOiChg,
        put_delta_oi_chg: putDeltaOiChg
      };
    });

    // Apply strike filter
    const filteredData = filterStrikes(transformedData, selectedStrikes);
    const strikeData = filteredData.sort((a, b) => a.strike_num - b.strike_num);

    deltaOiChgBarSeriesRef.current.xAxis.data.setAll(strikeData);
    deltaOiChgBarSeriesRef.current.call.data.setAll(strikeData);
    deltaOiChgBarSeriesRef.current.put.data.setAll(strikeData);
  }, [exposureData, selectedStrikes, oiData]);

  // Recreate Strike Delta OI Change chart when expiry or theme changes
  useEffect(() => {
    if (!selectedExpiry) return;

    if (deltaOiChgBarRootRef.current) {
      deltaOiChgBarRootRef.current.dispose();
      deltaOiChgBarRootRef.current = null;
      deltaOiChgBarSeriesRef.current = { call: null, put: null, xAxis: null };
    }
  }, [selectedExpiry]);

  // Cleanup Strike-wise Delta OI Change Bar Chart on unmount
  useEffect(() => {
    return () => {
      if (deltaOiChgBarRootRef.current) {
        deltaOiChgBarRootRef.current.dispose();
        deltaOiChgBarRootRef.current = null;
      }
    };
  }, []);

  // Update chart colors when theme changes (without recreating charts)
  useEffect(() => {
    const chartTextColor = theme === 'light' ? 0x000000 : 0xffffff;

    // Update pie chart colors
    if (oiPieChartElementsRef.current.title) {
      oiPieChartElementsRef.current.title.set('fill', am5.color(chartTextColor));
    }
    if (oiPieChartElementsRef.current.labels) {
      oiPieChartElementsRef.current.labels.set('fill', am5.color(chartTextColor));
    }

    if (oiChgPieChartElementsRef.current.title) {
      oiChgPieChartElementsRef.current.title.set('fill', am5.color(chartTextColor));
    }
    if (oiChgPieChartElementsRef.current.labels) {
      oiChgPieChartElementsRef.current.labels.set('fill', am5.color(chartTextColor));
    }

    if (volumePieChartElementsRef.current.title) {
      volumePieChartElementsRef.current.title.set('fill', am5.color(chartTextColor));
    }
    if (volumePieChartElementsRef.current.labels) {
      volumePieChartElementsRef.current.labels.set('fill', am5.color(chartTextColor));
    }

    if (deltaPcrPieChartElementsRef.current.title) {
      deltaPcrPieChartElementsRef.current.title.set('fill', am5.color(chartTextColor));
    }
    if (deltaPcrPieChartElementsRef.current.labels) {
      deltaPcrPieChartElementsRef.current.labels.set('fill', am5.color(chartTextColor));
    }

    // Update bar chart colors
    if (oiBarChartElementsRef.current.title) {
      oiBarChartElementsRef.current.title.set('fill', am5.color(chartTextColor));
    }
    if (oiBarChartElementsRef.current.xAxisLabels) {
      oiBarChartElementsRef.current.xAxisLabels.set('fill', am5.color(chartTextColor));
    }
    if (oiBarChartElementsRef.current.yAxisLabels) {
      oiBarChartElementsRef.current.yAxisLabels.set('fill', am5.color(chartTextColor));
    }
    if (oiBarChartElementsRef.current.legend?.labels) {
      oiBarChartElementsRef.current.legend.labels.template.set('fill', am5.color(chartTextColor));
    }

    if (oiChgBarChartElementsRef.current.title) {
      oiChgBarChartElementsRef.current.title.set('fill', am5.color(chartTextColor));
    }
    if (oiChgBarChartElementsRef.current.xAxisLabels) {
      oiChgBarChartElementsRef.current.xAxisLabels.set('fill', am5.color(chartTextColor));
    }
    if (oiChgBarChartElementsRef.current.yAxisLabels) {
      oiChgBarChartElementsRef.current.yAxisLabels.set('fill', am5.color(chartTextColor));
    }
    if (oiChgBarChartElementsRef.current.legend?.labels) {
      oiChgBarChartElementsRef.current.legend.labels.template.set('fill', am5.color(chartTextColor));
    }

    if (deltaOiBarChartElementsRef.current.title) {
      deltaOiBarChartElementsRef.current.title.set('fill', am5.color(chartTextColor));
    }
    if (deltaOiBarChartElementsRef.current.xAxisLabels) {
      deltaOiBarChartElementsRef.current.xAxisLabels.set('fill', am5.color(chartTextColor));
    }
    if (deltaOiBarChartElementsRef.current.yAxisLabels) {
      deltaOiBarChartElementsRef.current.yAxisLabels.set('fill', am5.color(chartTextColor));
    }
    if (deltaOiBarChartElementsRef.current.legend?.labels) {
      deltaOiBarChartElementsRef.current.legend.labels.template.set('fill', am5.color(chartTextColor));
    }

    if (deltaOiChgBarChartElementsRef.current.title) {
      deltaOiChgBarChartElementsRef.current.title.set('fill', am5.color(chartTextColor));
    }
    if (deltaOiChgBarChartElementsRef.current.xAxisLabels) {
      deltaOiChgBarChartElementsRef.current.xAxisLabels.set('fill', am5.color(chartTextColor));
    }
    if (deltaOiChgBarChartElementsRef.current.yAxisLabels) {
      deltaOiChgBarChartElementsRef.current.yAxisLabels.set('fill', am5.color(chartTextColor));
    }
    if (deltaOiChgBarChartElementsRef.current.legend?.labels) {
      deltaOiChgBarChartElementsRef.current.legend.labels.template.set('fill', am5.color(chartTextColor));
    }
  }, [theme]);

  return (
    <div style={{
      minHeight: '100vh',
      backgroundColor: bgColor,
      color: textColor,
      padding: '1.5rem',
      paddingTop: '70px',
      transition: 'background-color 0.3s ease, color 0.3s ease'
    }}>
        {/* Header */}
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: '0.75rem'
        }}>
          <div>
            <h1 style={{
              fontSize: '1.5rem',
              fontWeight: '600',
              letterSpacing: '-0.025em',
              color: textColor
            }}>PCR Dashboard</h1>
            <p style={{
              color: subtleTextColor,
              fontSize: '0.875rem',
              marginTop: '0.25rem'
            }}>
              Real-time Option Chain Analysis
            </p>
          </div>

        {/* Instrument, Expiry and Strikes Selector */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem' }}>
          {/* Instrument Selector - Only for Upstox mode */}
          {!isMcxEnabled && instruments.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <label style={{ color: subtleTextColor, fontSize: '0.875rem' }}>Instrument:</label>
              <div style={{ position: 'relative', display: 'inline-block' }}>
                <select
                  value={selectedInstrument}
                  onChange={(e) => handleInstrumentChange(e.target.value)}
                  style={{
                    backgroundColor: inputBg,
                    border: `1px solid ${inputBorder}`,
                    borderRadius: '0.5rem',
                    padding: '0.5rem 2rem 0.5rem 1rem',
                    fontSize: '0.875rem',
                    outline: 'none',
                    color: textColor,
                    transition: 'border-color 0.2s',
                    minWidth: '200px',
                    appearance: 'none',
                    WebkitAppearance: 'none',
                    MozAppearance: 'none' as never
                  }}
                  onFocus={(e) => e.target.style.borderColor = '#0a84ff'}
                  onBlur={(e) => e.target.style.borderColor = inputBorder}
                >
                  {instruments.map((inst) => (
                    <option key={inst.instrument_key} value={inst.instrument_key}>
                      {inst.instrument_key}
                    </option>
                  ))}
                </select>
                <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={textColor} strokeWidth="2" strokeLinecap="round"/>
                </svg>
              </div>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <label style={{ color: subtleTextColor, fontSize: '0.875rem' }}>Expiry:</label>
            <div style={{ position: 'relative', display: 'inline-block' }}>
              <select
                value={selectedExpiry}
                onChange={(e) => setSelectedExpiry(e.target.value)}
                style={{
                  backgroundColor: inputBg,
                  border: `1px solid ${inputBorder}`,
                  borderRadius: '0.5rem',
                  padding: '0.5rem 2rem 0.5rem 1rem',
                  fontSize: '0.875rem',
                  outline: 'none',
                  color: textColor,
                  transition: 'border-color 0.2s',
                  appearance: 'none',
                  WebkitAppearance: 'none',
                  MozAppearance: 'none' as never
                }}
                onFocus={(e) => e.target.style.borderColor = '#0a84ff'}
                onBlur={(e) => e.target.style.borderColor = inputBorder}
              >
                {expiries.map((exp) => (
                  <option key={exp} value={exp}>
                    {exp}
                  </option>
                ))}
              </select>
              <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={textColor} strokeWidth="2" strokeLinecap="round"/>
              </svg>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <label style={{ color: subtleTextColor, fontSize: '0.875rem' }}>Strikes:</label>
            <div style={{ position: 'relative', display: 'inline-block' }}>
              <select
                value={selectedStrikes}
                onChange={(e) => setSelectedStrikes(e.target.value === 'all' ? 'all' : Number(e.target.value))}
                style={{
                  backgroundColor: inputBg,
                  border: `1px solid ${inputBorder}`,
                  borderRadius: '0.5rem',
                  padding: '0.5rem 2rem 0.5rem 1rem',
                  fontSize: '0.875rem',
                  outline: 'none',
                  color: textColor,
                  transition: 'border-color 0.2s',
                  appearance: 'none',
                  WebkitAppearance: 'none',
                  MozAppearance: 'none' as never
                }}
                onFocus={(e) => e.target.style.borderColor = '#0a84ff'}
                onBlur={(e) => e.target.style.borderColor = inputBorder}
              >
                <option value="all">All Strikes</option>
                <option value="2">2</option>
                <option value="4">4</option>
                <option value="8">8</option>
                <option value="16">16</option>
                <option value="32">32</option>
                <option value="64">64</option>
              </select>
              <svg style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }} width="16" height="16" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M18.7962 4H5.20377C4.34461 4 3.88543 5.01192 4.45119 5.6585L9.75258 11.7172C9.91208 11.8995 10 12.1335 10 12.3757V17.25C10 17.4074 10.0741 17.5556 10.2 17.65L13.2 19.9C13.5296 20.1472 14 19.912 14 19.5V12.3757C14 12.1335 14.0879 11.8995 14.2474 11.7172L19.5488 5.6585C20.1146 5.01192 19.6554 4 18.7962 4Z" stroke={textColor} strokeWidth="2" strokeLinecap="round"/>
              </svg>
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div style={{
          backgroundColor: errorBg,
          border: `1px solid ${errorBorder}`,
          borderRadius: '0.75rem',
          padding: '1rem',
          marginBottom: '1.5rem'
        }}>
          <p style={{ color: errorText, fontSize: '0.875rem' }}>{error}</p>
        </div>
      )}

      {loading && !oiData ? (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          height: '16rem'
        }}>
          <div style={{
            animation: 'spin 1s linear infinite',
            borderRadius: '9999px',
            height: '2rem',
            width: '2rem',
            border: `2px solid ${spinnerColor}`,
            borderTopColor: 'transparent'
          }}></div>
          <style>{`
            @keyframes spin {
              to { transform: rotate(360deg); }
            }
          `}</style>
        </div>
      ) : (
        <>
          {/* Top Row - Four Pie Charts */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(4, 1fr)',
            gap: '1.5vw',
            width: '100%',
            marginBottom: '0.5vw'
          }}>
            {/* OI Pie Chart */}
            <div style={{
              height: '25vh'
            }}>
              <div ref={oiPieChartRef} style={{ width: '100%', height: '100%' }}></div>
            </div>

            {/* OI Change Pie Chart */}
            <div style={{
              height: '25vh'
            }}>
              <div ref={oiChgPieChartRef} style={{ width: '100%', height: '100%' }}></div>
            </div>

            {/* Volume Pie Chart */}
            <div style={{
              height: '25vh'
            }}>
              <div ref={volumePieChartRef} style={{ width: '100%', height: '100%' }}></div>
            </div>

            {/* Delta PCR Pie Chart - Clickable */}
            <div
              style={{
                height: '25vh',
                cursor: 'pointer',
                transition: 'transform 0.2s, box-shadow 0.2s',
              }}
              onClick={() => deltaPCRChartModalRef.current?.show(selectedExpiry)}
              onMouseEnter={(e) => {
                e.currentTarget.style.transform = 'scale(1.02)';
                e.currentTarget.style.boxShadow = '0 0 20px rgba(139, 92, 246, 0.3)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.transform = 'scale(1)';
                e.currentTarget.style.boxShadow = 'none';
              }}
              title="Click to view historical Delta PCR chart"
            >
              <div ref={deltaPcrPieChartRef} style={{ width: '100%', height: '100%' }}></div>
            </div>
          </div>

          {/* Bottom Grid - 4 Bar Charts in 2x2 layout */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(2, 1fr)',
            gridTemplateRows: 'repeat(2, 1fr)',
            gap: '1.5vw',
            width: '100%',
            height: '120vh'
          }}>
            {/* Strike-wise OI Bar Chart - Top Left */}
            <div style={{
              background: cardBg,
              backdropFilter: theme === 'dark' ? 'blur(10px)' : 'none',
              WebkitBackdropFilter: theme === 'dark' ? 'blur(10px)' : 'none',
              borderRadius: '1.5rem',
              padding: '1.5vw',
              border: `1px solid ${borderColor}`,
              boxShadow: cardShadow,
              transition: 'background-color 0.3s ease, border-color 0.3s ease'
            }}>
              <div ref={oiBarChartRef} style={{ width: '100%', height: '100%' }}></div>
            </div>

            {/* Strike-wise OI Change Bar Chart - Top Right */}
            <div style={{
              background: cardBg,
              backdropFilter: theme === 'dark' ? 'blur(10px)' : 'none',
              WebkitBackdropFilter: theme === 'dark' ? 'blur(10px)' : 'none',
              borderRadius: '1.5rem',
              padding: '1.5vw',
              border: `1px solid ${borderColor}`,
              boxShadow: cardShadow,
              transition: 'background-color 0.3s ease, border-color 0.3s ease'
            }}>
              <div ref={oiChgBarChartRef} style={{ width: '100%', height: '100%' }}></div>
            </div>

            {/* Strike-wise Delta OI Bar Chart - Bottom Left */}
            <div style={{
              background: cardBg,
              backdropFilter: theme === 'dark' ? 'blur(10px)' : 'none',
              WebkitBackdropFilter: theme === 'dark' ? 'blur(10px)' : 'none',
              borderRadius: '1.5rem',
              padding: '1.5vw',
              border: `1px solid ${borderColor}`,
              boxShadow: cardShadow,
              transition: 'background-color 0.3s ease, border-color 0.3s ease'
            }}>
              <div ref={deltaOiBarChartRef} style={{ width: '100%', height: '100%' }}></div>
            </div>

            {/* Strike-wise Delta OI Change Bar Chart - Bottom Right */}
            <div style={{
              background: cardBg,
              backdropFilter: theme === 'dark' ? 'blur(10px)' : 'none',
              WebkitBackdropFilter: theme === 'dark' ? 'blur(10px)' : 'none',
              borderRadius: '1.5rem',
              padding: '1.5vw',
              border: `1px solid ${borderColor}`,
              boxShadow: cardShadow,
              transition: 'background-color 0.3s ease, border-color 0.3s ease'
            }}>
              <div ref={deltaOiChgBarChartRef} style={{ width: '100%', height: '100%' }}></div>
            </div>
          </div>

          {/* Instrument Info */}
          <div style={{ marginTop: '2rem', textAlign: 'center' }}>
            <p style={{ color: subtleTextColor, fontSize: '0.875rem' }}>
              Auto-refresh enabled ({isMcxEnabled ? '60s' : '10s'} interval) - {isMcxEnabled ? 'MCX CRUDEOIL' : 'NIFTY'}
            </p>
          </div>
        </>
      )}

      {/* Delta PCR Historical Chart Modal */}
      <DeltaPCRChartModal ref={deltaPCRChartModalRef} selectedExpiry={selectedExpiry} expiries={expiries} />
      </div>
  );
}
