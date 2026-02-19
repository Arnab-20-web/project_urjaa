import { useEffect, useRef, useState } from 'react';
import { wsManager } from '../lib/WebSocketManager';
import type {
  StrikeData,
  CalculationInput,
  WorkerResponse
} from '../workers/exposureCalculator.worker';

// Helper function to get spot index key based on instrument
const getSpotIndexKey = (instrumentKey: string): string => {
  return instrumentKey;
};

// Helper function to get lot size based on instrument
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
  instrumentKey: string;
}

export const useOptionChainExposure = ({ strikeInstruments, enabled, instrumentKey }: UseOptionChainExposureProps) => {
  const workerRef = useRef<Worker | null>(null);
  const [exposureData, setExposureData] = useState<Map<number, ExposureData>>(new Map());
  const [spotPrice, setSpotPrice] = useState<number>(0);
  const [isCalculating, setIsCalculating] = useState(false);
  const runCalculationRef = useRef<((spot: number) => void) | null>(null);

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

  // Subscribe to spot price via wsManager (no Zustand, no raw WS)
  useEffect(() => {
    if (!enabled || !spotIndexKey) return;
    // Ensure spot key is requested on the WS
    wsManager.requestKeys([spotIndexKey]);
    // Subscribe for live updates
    return wsManager.subscribe(spotIndexKey, (d) => {
      if (d.ltp > 0) setSpotPrice(d.ltp);
    });
  }, [enabled, spotIndexKey]);

  // When strikeInstruments changes, trigger recalculation using current wsManager data
  // We use a wildcard subscription so worker runs on every tick for subscribed keys
  useEffect(() => {
    if (!enabled || strikeInstruments.length === 0) return;

    // Collect all keys we need to watch
    const watchedKeys = new Set<string>();
    for (const s of strikeInstruments) {
      if (s.callKey) watchedKeys.add(s.callKey);
      if (s.putKey) watchedKeys.add(s.putKey);
    }
    watchedKeys.add(spotIndexKey);

    // Debounce: avoid sending to worker on every single tick
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const runCalculation = (currentSpot: number) => {
      if (!workerRef.current || currentSpot === 0) return;

      const strikeData: StrikeData[] = strikeInstruments.map((strikeInst) => {
        const callData = wsManager.get(strikeInst.callKey);
        const putData = wsManager.get(strikeInst.putKey);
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

      const strikesWithData = strikeData.filter(s => s.call_oi > 0 || s.put_oi > 0).length;
      const input: CalculationInput = { spotLTP: currentSpot, strikes: strikeData, lotSize };
      workerRef.current.postMessage({ type: 'calculate', data: input });
      setIsCalculating(true);
      console.log(`🔄 Worker calculating exposures: ${strikesWithData}/${strikeInstruments.length} strikes | Spot: ₹${currentSpot.toFixed(2)} | Lot: ${lotSize}`);
    };

    // Store ref so the spot-price watcher effect can trigger recalculation
    runCalculationRef.current = runCalculation;

    // Subscribe to all watched keys — schedule a debounced recalculation on any tick
    // Fix: always read spot from wsManager directly to avoid stale closure
    const unsub = wsManager.subscribeAll((key) => {
      if (!watchedKeys.has(key)) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        const spot = wsManager.get(spotIndexKey)?.ltp || 0;
        if (spot > 0) runCalculation(spot);
      }, 250); // 250ms debounce — worker runs at most 4×/sec
    });

    // Run immediately with existing data (spot may already be cached)
    const currentSpot = wsManager.get(spotIndexKey)?.ltp || 0;
    if (currentSpot > 0) runCalculation(currentSpot);

    return () => {
      runCalculationRef.current = null;
      unsub();
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, strikeInstruments, spotIndexKey, lotSize]);

  // When spot price state updates (from the WS spot subscriber above), re-run
  // calculation in case the seed above was skipped because spot wasn't ready yet.
  useEffect(() => {
    if (spotPrice > 0 && runCalculationRef.current) {
      runCalculationRef.current(spotPrice);
    }
  }, [spotPrice]);

  return {
    exposureData,
    spotPrice,
    isCalculating,
  };
};
