/**
 * useMarketData — React hook for subscribing to a single instrument key.
 *
 * Only the component that calls this hook re-renders when that key's data arrives.
 * All other components are completely unaffected.
 *
 * Usage:
 *   const data = useMarketData('NSE_FO|45450');
 *   // data is InstrumentMarketData | undefined
 *
 * For reading a value without subscribing (fire-and-forget):
 *   import { wsManager } from '../lib/WebSocketManager';
 *   const ltp = wsManager.get('NSE_FO|45450')?.ltp ?? 0;
 */

import { useEffect, useRef, useState } from 'react';
import { wsManager } from '../lib/WebSocketManager';
import type { InstrumentMarketData } from '../lib/WebSocketManager';

export type { InstrumentMarketData };

/**
 * Subscribe to live market data for a single instrument key.
 * Returns the latest `InstrumentMarketData` or `undefined` if no data yet.
 * Component only re-renders when THIS key receives a new tick.
 */
export function useMarketData(instrumentKey: string | null | undefined): InstrumentMarketData | undefined {
  const [data, setData] = useState<InstrumentMarketData | undefined>(() =>
    instrumentKey ? wsManager.get(instrumentKey) : undefined
  );

  useEffect(() => {
    if (!instrumentKey) {
      setData(undefined);
      return;
    }
    // Subscribe — returns an unsubscribe fn
    const unsub = wsManager.subscribe(instrumentKey, (d) => setData(d));
    return unsub;
  }, [instrumentKey]);

  return data;
}

/**
 * Subscribe to live market data for multiple instrument keys.
 * Returns a Map keyed by instrument key.
 * Component only re-renders when ANY of the watched keys receive a tick.
 *
 * Use this for OptionChain rows, MTMAnalyzer position lists, etc.
 */
export function useMarketDataMap(instrumentKeys: string[]): Map<string, InstrumentMarketData> {
  // Store keys as a stable ref to avoid re-subscribing on every render
  const keysRef = useRef<string[]>(instrumentKeys);

  const [dataMap, setDataMap] = useState<Map<string, InstrumentMarketData>>(() => {
    const m = new Map<string, InstrumentMarketData>();
    for (const k of instrumentKeys) {
      const d = wsManager.get(k);
      if (d) m.set(k, d);
    }
    return m;
  });

  // Keep keysRef in sync (without triggering the effect)
  keysRef.current = instrumentKeys;

  // Stable serialised key to detect meaningful changes
  const keysStr = instrumentKeys.slice().sort().join(',');

  useEffect(() => {
    if (instrumentKeys.length === 0) return;

    // Build a merged updater that batches rapid ticks via a microtask
    let pending = false;
    const scheduled = new Map<string, InstrumentMarketData>();

    const flush = () => {
      pending = false;
      setDataMap(prev => {
        const next = new Map(prev);
        scheduled.forEach((d, k) => next.set(k, d));
        scheduled.clear();
        return next;
      });
    };

    const unsubs: (() => void)[] = instrumentKeys.map(key =>
      wsManager.subscribe(key, (d) => {
        scheduled.set(key, d);
        if (!pending) {
          pending = true;
          // Batch all ticks that arrive in the same microtask queue turn
          queueMicrotask(flush);
        }
      })
    );

    return () => {
      unsubs.forEach(u => u());
      scheduled.clear();
      pending = false;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keysStr]);

  return dataMap;
}

/**
 * Subscribe to WebSocket connection state only.
 * Causes a re-render only when the connection status changes (rarely).
 */
export function useWsConnected(): boolean {
  const [connected, setConnected] = useState(() => wsManager.isConnected);

  useEffect(() => {
    return wsManager.onConnectionChange(setConnected);
  }, []);

  return connected;
}
