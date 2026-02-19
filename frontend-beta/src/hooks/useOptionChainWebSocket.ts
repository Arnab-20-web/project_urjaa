/**
 * useOptionChainWebSocket — thin React adapter over WebSocketManager.
 *
 * All WS logic (protobuf, reconnect, auth) now lives in WebSocketManager.
 * This hook just:
 *   1. Calls wsManager.connect(token) when token/enabled changes.
 *   2. Passes instrumentKeys to wsManager.requestKeys() so they get subscribed.
 *   3. Returns isConnected (from wsManager, NOT from Zustand).
 *
 * Market data is no longer pushed into Zustand.
 * Components read data via useMarketData() / useMarketDataMap() hooks,
 * or call wsManager.get(key) for one-off reads.
 */

import { useEffect } from 'react';
import { wsManager } from '../lib/WebSocketManager';
import { useWsConnected } from './useMarketData';

interface UseOptionChainWebSocketProps {
  token: string;
  instrumentKeys: string[];
  enabled: boolean;
}

export const useOptionChainWebSocket = ({
  token,
  instrumentKeys,
  enabled,
}: UseOptionChainWebSocketProps) => {
  // Connect — wsManager.connect() is idempotent: if already open with same token it's a no-op.
  // Do NOT disconnect on !enabled or unmount — the singleton connection is shared across all
  // components and must survive tab switches. Only disconnect on explicit logout.
  useEffect(() => {
    if (!enabled || !token) return;
    wsManager.connect(token);
  }, [token, enabled]);

  // Subscribe requested instrument keys whenever the list changes.
  // Stable keysStr prevents spurious re-runs on identity-different arrays.
  const keysStr = instrumentKeys.slice().sort().join(',');
  useEffect(() => {
    if (!enabled || !token || instrumentKeys.length === 0) return;
    return wsManager.requestKeys(instrumentKeys);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keysStr, enabled, token]);

  // isConnected comes from the singleton, not Zustand
  const isConnected = useWsConnected();

  return { isConnected };
};
