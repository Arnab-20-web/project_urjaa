/**
 * useMarketDataStore — Zustand store for WS metadata only.
 *
 * Live tick data (LTP, greeks, OI, etc.) is no longer stored here.
 * Use wsManager.get(key) or useMarketData(key) / useMarketDataMap(keys) for that.
 *
 * What remains:
 *  - isConnected  (still useful for UI indicators — driven by wsManager listener)
 *  - subscribedInstrumentKeys  (displayed in Navbar / settings)
 *  - instrumentKeysByExpiry  (lookup cache so OptionChain doesn't re-fetch)
 *  - currentExpiry
 *  - WS URL cache helpers
 */

import { create } from 'zustand';
import { wsManager } from '../lib/WebSocketManager';

// Helper functions for WebSocket URL caching
const WS_URL_CACHE_KEY = 'upstox_ws_url_cache';

const getCachedWsUrl = (): string | null => {
  try {
    const cached = localStorage.getItem(WS_URL_CACHE_KEY);
    if (!cached) return null;

    const { url, timestamp } = JSON.parse(cached);
    const cachedDate = new Date(timestamp);
    const today = new Date();

    if (
      cachedDate.getDate() === today.getDate() &&
      cachedDate.getMonth() === today.getMonth() &&
      cachedDate.getFullYear() === today.getFullYear()
    ) {
      return url;
    }

    localStorage.removeItem(WS_URL_CACHE_KEY);
    return null;
  } catch {
    return null;
  }
};

const setCachedWsUrl = (url: string): void => {
  try {
    localStorage.setItem(WS_URL_CACHE_KEY, JSON.stringify({ url, timestamp: Date.now() }));
  } catch { /* ignore */ }
};

// ─── Store interface ────────────────────────────────────────────────────────

interface MarketDataStore {
  isConnected: boolean;

  // Displayed in Navbar / settings — union of all subscribed keys
  subscribedInstrumentKeys: string[];

  // Instrument keys cached by expiry (e.g., "2024-01-31" -> ["NSE_FO|45450", ...])
  instrumentKeysByExpiry: Map<string, string[]>;

  // Currently selected expiry
  currentExpiry: string | null;

  // Actions
  setConnected: (connected: boolean) => void;
  setSubscribedInstrumentKeys: (keys: string[]) => void;
  setInstrumentKeysForExpiry: (expiry: string, keys: string[]) => void;
  getInstrumentKeysForExpiry: (expiry: string) => string[] | undefined;
  setCurrentExpiry: (expiry: string | null) => void;

  // WS URL helpers (kept for any legacy call sites)
  getCachedWsUrl: () => string | null;
  setCachedWsUrl: (url: string) => void;
}

// ─── Store ──────────────────────────────────────────────────────────────────

export const useMarketDataStore = create<MarketDataStore>((set, get) => {
  // Keep isConnected in sync with wsManager (outside React's reconciler)
  wsManager.onConnectionChange((connected) => {
    set({ isConnected: connected });
  });

  return {
    isConnected: wsManager.isConnected,
    subscribedInstrumentKeys: [],
    instrumentKeysByExpiry: new Map(),
    currentExpiry: null,

    setConnected: (connected) => set({ isConnected: connected }),

    setSubscribedInstrumentKeys: (keys) => set({ subscribedInstrumentKeys: keys }),

    setInstrumentKeysForExpiry: (expiry, keys) => {
      const currentKeys = new Map(get().instrumentKeysByExpiry);
      currentKeys.set(expiry, keys);
      set({ instrumentKeysByExpiry: currentKeys });
    },

    getInstrumentKeysForExpiry: (expiry) => get().instrumentKeysByExpiry.get(expiry),

    setCurrentExpiry: (expiry) => set({ currentExpiry: expiry }),

    getCachedWsUrl: () => getCachedWsUrl(),
    setCachedWsUrl: (url) => setCachedWsUrl(url),
  };
});
