import { useEffect, useRef, useState } from 'react';
import { useMarketDataStore } from '../stores/useMarketDataStore';
import type {
  StrikeData,
  CalculationInput,
  WorkerResponse
} from '../workers/exposureCalculator.worker';

// Helper function to get spot index key based on instrument
const getSpotIndexKey = (instrumentKey: string): string => {
  // For index options, the instrument_key IS the spot index key
  // e.g., "NSE_INDEX|Nifty 50" or "NSE_INDEX|Nifty Bank" or "BSE_INDEX|SENSEX"
  return instrumentKey;
};

// Helper function to get lot size based on instrument
const getLotSize = (instrumentKey: string): number => {
  if (instrumentKey.includes('Nifty Bank') || instrumentKey.includes('BANKNIFTY')) {
    return 30; // Bank Nifty lot size
  } else if (instrumentKey.includes('SENSEX')) {
    return 20; // Sensex lot size
  } else if (instrumentKey.includes('Nifty 50') || instrumentKey.includes('NIFTY')) {
    return 65; // Nifty lot size
  } else if (instrumentKey.includes('FINNIFTY') || instrumentKey.includes('Nifty Fin')) {
    return 40; // Fin Nifty lot size
  } else if (instrumentKey.includes('MIDCPNIFTY') || instrumentKey.includes('NIFTY MID SELECT')) {
    return 75; // Midcap Nifty lot size
  }
  return 50; // Default lot size
};

export interface ExposureData {
  strike: number;
  call_delta_oi: number;
  put_delta_oi: number;
  call_gamma_exposure: number;
  put_gamma_exposure: number;
  net_delta_oi: number;
  net_gamma_exposure: number;
}

export interface StrikeInstrumentMap {
  strike: number;
  callKey: string;
  putKey: string;
}

interface UseOptionChainExposureProps {
  strikeInstruments: StrikeInstrumentMap[];
  enabled: boolean;
  instrumentKey: string; // Selected instrument key to determine lot size
}

export const useOptionChainExposure = ({ strikeInstruments, enabled, instrumentKey }: UseOptionChainExposureProps) => {
  const workerRef = useRef<Worker | null>(null);
  const [exposureData, setExposureData] = useState<Map<number, ExposureData>>(new Map());
  const [spotPrice, setSpotPrice] = useState<number>(0);
  const [isCalculating, setIsCalculating] = useState(false);

  const marketData = useMarketDataStore((state) => state.marketData);
  const ws = useMarketDataStore((state) => state.ws);

  // Get lot size and spot index key for the selected instrument
  const lotSize = getLotSize(instrumentKey);
  const spotIndexKey = getSpotIndexKey(instrumentKey);

  // Initialize worker
  useEffect(() => {
    if (!enabled) return;

    workerRef.current = new Worker(
      new URL('../workers/exposureCalculator.worker.ts', import.meta.url),
      { type: 'module' }
    );

    workerRef.current.onmessage = (event: MessageEvent<WorkerResponse>) => {
      if (event.data.type === 'result') {
        const results = event.data.data;

        // Convert results to Map and calculate net values
        const newExposureData = new Map<number, ExposureData>();
        results.forEach((result) => {
          newExposureData.set(result.strike, {
            ...result,
            net_delta_oi: result.call_delta_oi - result.put_delta_oi,
            net_gamma_exposure: result.call_gamma_exposure + result.put_gamma_exposure,
          });
        });

        setExposureData(newExposureData);
        setIsCalculating(false);

        console.log('✅ Exposure calculations updated! Total strikes:', results.length);
      }
    };

    workerRef.current.onerror = (error) => {
      console.error('Exposure Calculator Worker Error:', error);
      setIsCalculating(false);
    };

    console.log('✅ Exposure Calculator Worker initialized');

    return () => {
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
        console.log('🔴 Exposure Calculator Worker terminated');
      }
    };
  }, [enabled]);

  // Subscribe to spot price (dynamic based on selected instrument)
  useEffect(() => {
    if (!enabled || !ws || ws.readyState !== WebSocket.OPEN || !spotIndexKey) return;

    console.log('📡 Subscribing to spot price (FULL mode):', spotIndexKey);

    const subscribeMessage = {
      guid: 'spot_' + Date.now(),
      method: 'sub',
      data: {
        mode: 'full',
        instrumentKeys: [spotIndexKey],
      },
    };

    ws.send(JSON.stringify(subscribeMessage));

    return () => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        const unsubscribeMessage = {
          guid: 'spot_unsub_' + Date.now(),
          method: 'unsub',
          data: {
            mode: 'full',
            instrumentKeys: [spotIndexKey],
          },
        };
        ws.send(JSON.stringify(unsubscribeMessage));
        console.log('📴 Unsubscribed from spot price:', spotIndexKey);
      }
    };
  }, [enabled, ws, spotIndexKey]);

  // Monitor spot price updates (real-time tick-by-tick) - dynamic based on instrument
  useEffect(() => {
    if (!enabled || !spotIndexKey) return;

    const spotData = marketData.get(spotIndexKey);
    if (spotData && spotData.ltp > 0) {
      setSpotPrice(spotData.ltp);
    }
  }, [marketData, enabled, spotIndexKey]);

  // Calculate exposures when market data changes (real-time tick-by-tick)
  useEffect(() => {
    if (!enabled || !workerRef.current || strikeInstruments.length === 0 || spotPrice === 0) {
      return;
    }

    setIsCalculating(true);

    // Build strike data from market data using actual instrument keys
    const strikeData: StrikeData[] = strikeInstruments.map((strikeInst) => {
      const callData = marketData.get(strikeInst.callKey);
      const putData = marketData.get(strikeInst.putKey);

      return {
        strike: strikeInst.strike,
        call_delta: callData?.delta || 0,
        call_gamma: callData?.gamma || 0,
        call_oi: callData?.oi || 0,
        put_delta: putData?.delta || 0,
        put_gamma: putData?.gamma || 0,
        put_oi: putData?.oi || 0,
      };
    });

    // Count how many strikes have actual data
    const strikesWithData = strikeData.filter(s => s.call_oi > 0 || s.put_oi > 0).length;

    // Send calculation request to worker
    const input: CalculationInput = {
      spotLTP: spotPrice,
      strikes: strikeData,
      lotSize: lotSize,
    };

    workerRef.current.postMessage({
      type: 'calculate',
      data: input,
    });

    console.log(`🔄 Worker calculating exposures: ${strikesWithData}/${strikeInstruments.length} strikes with data | Spot: ₹${spotPrice.toFixed(2)} | Lot Size: ${lotSize}`);
  }, [marketData, spotPrice, enabled, strikeInstruments, lotSize]);

  return {
    exposureData,
    spotPrice,
    isCalculating,
  };
};
