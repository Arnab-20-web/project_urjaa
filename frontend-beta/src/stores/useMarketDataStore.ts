import { create } from 'zustand';

// Market data from WebSocket for a single instrument
interface InstrumentMarketData {
  ltp: number;
  ltt: string;
  ltq: string;
  cp: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  rho: number;
  iv: number;
  oi: number;
  atp: number;
  vtt: string;
  bidAskQuote: Array<{
    bidQ: string;
    bidP: number;
    askQ: string;
    askP: number;
  }>;
  ohlc: Array<{
    interval: string;
    open: number;
    high: number;
    low: number;
    close: number;
    vol: string;
    ts: string;
  }>;
}

// Helper functions for WebSocket URL caching
const WS_URL_CACHE_KEY = 'upstox_ws_url_cache';

const getCachedWsUrl = (): string | null => {
  try {
    const cached = localStorage.getItem(WS_URL_CACHE_KEY);
    if (!cached) return null;

    const { url, timestamp } = JSON.parse(cached);

    // Check if cached URL is from today
    const cachedDate = new Date(timestamp);
    const today = new Date();

    if (
      cachedDate.getDate() === today.getDate() &&
      cachedDate.getMonth() === today.getMonth() &&
      cachedDate.getFullYear() === today.getFullYear()
    ) {
      console.log('Using cached WebSocket URL from', cachedDate.toLocaleString());
      return url;
    }

    // Cache is from a different day, clear it
    localStorage.removeItem(WS_URL_CACHE_KEY);
    return null;
  } catch (error) {
    console.error('Error reading WebSocket URL cache:', error);
    return null;
  }
};

const setCachedWsUrl = (url: string): void => {
  try {
    const cacheData = {
      url,
      timestamp: Date.now(),
    };
    localStorage.setItem(WS_URL_CACHE_KEY, JSON.stringify(cacheData));
    console.log('Cached WebSocket URL for the day');
  } catch (error) {
    console.error('Error caching WebSocket URL:', error);
  }
};

// Store structure
interface MarketDataStore {
  // WebSocket connection instance
  ws: WebSocket | null;
  isConnected: boolean;

  // Market data by instrument key (e.g., "NSE_FO|45450")
  marketData: Map<string, InstrumentMarketData>;

  // Instrument keys cached by expiry (e.g., "2024-01-31" -> ["NSE_FO|45450", ...])
  instrumentKeysByExpiry: Map<string, string[]>;

  // Currently subscribed expiry
  currentExpiry: string | null;

  // Actions
  setWebSocket: (ws: WebSocket | null) => void;
  setConnected: (connected: boolean) => void;
  updateMarketData: (instrumentKey: string, data: InstrumentMarketData) => void;
  setInstrumentKeysForExpiry: (expiry: string, keys: string[]) => void;
  getInstrumentKeysForExpiry: (expiry: string) => string[] | undefined;
  setCurrentExpiry: (expiry: string | null) => void;
  clearMarketData: () => void;
  getCachedWsUrl: () => string | null;
  setCachedWsUrl: (url: string) => void;
}

export const useMarketDataStore = create<MarketDataStore>((set, get) => ({
  ws: null,
  isConnected: false,
  marketData: new Map(),
  instrumentKeysByExpiry: new Map(),
  currentExpiry: null,

  setWebSocket: (ws) => set({ ws }),

  setConnected: (connected) => set({ isConnected: connected }),

  updateMarketData: (instrumentKey, data) => {
    const currentData = new Map(get().marketData);
    currentData.set(instrumentKey, data);
    set({ marketData: currentData });
  },

  setInstrumentKeysForExpiry: (expiry, keys) => {
    const currentKeys = new Map(get().instrumentKeysByExpiry);
    currentKeys.set(expiry, keys);
    set({ instrumentKeysByExpiry: currentKeys });
  },

  getInstrumentKeysForExpiry: (expiry) => {
    return get().instrumentKeysByExpiry.get(expiry);
  },

  setCurrentExpiry: (expiry) => set({ currentExpiry: expiry }),

  clearMarketData: () => set({ marketData: new Map() }),

  getCachedWsUrl: () => getCachedWsUrl(),

  setCachedWsUrl: (url) => setCachedWsUrl(url),
}));
