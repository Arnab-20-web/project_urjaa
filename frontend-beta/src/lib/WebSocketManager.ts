/**
 * WebSocketManager — singleton that owns the Upstox market-data WebSocket.
 *
 * Key design goals (TradingView-style):
 *  - Zero Zustand / React state in the hot path.
 *  - Components subscribe to specific instrument keys; only those callbacks fire.
 *  - Data is stored in a plain Map — reads are O(1), no re-allocation on every tick.
 *  - Protobuf decode happens once per message, then dispatched to listeners.
 *  - `isConnected` is the only thing exposed to React (via a tiny listener set).
 */

import { Buffer } from 'buffer';
import * as protobuf from 'protobufjs';

// ─────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────

export interface InstrumentMarketData {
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
  bidAskQuote: Array<{ bidQ: string; bidP: number; askQ: string; askP: number }>;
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

export type MarketDataListener = (data: InstrumentMarketData) => void;
export type ConnectionListener = (connected: boolean) => void;

// ─────────────────────────────────────────────────────────────
// Protobuf definition (identical to original hook)
// ─────────────────────────────────────────────────────────────

const PROTO_DEFINITION = `
syntax = "proto3";
package com.upstox.marketdatafeederv3udapi.rpc.proto;

message LTPC {
  double ltp = 1;
  int64 ltt = 2;
  int64 ltq = 3;
  double cp = 4;
}
message MarketLevel {
  repeated Quote bidAskQuote = 1;
}
message MarketOHLC {
  repeated OHLC ohlc = 1;
}
message Quote {
  int64 bidQ = 1;
  double bidP = 2;
  int64 askQ = 3;
  double askP = 4;
}
message OptionGreeks {
  double delta = 1;
  double theta = 2;
  double gamma = 3;
  double vega = 4;
  double rho = 5;
}
message OHLC {
  string interval = 1;
  double open = 2;
  double high = 3;
  double low = 4;
  double close = 5;
  int64 vol = 6;
  int64 ts = 7;
}
enum Type {
  initial_feed = 0;
  live_feed = 1;
  market_info = 2;
}
message MarketFullFeed {
  LTPC ltpc = 1;
  MarketLevel marketLevel = 2;
  OptionGreeks optionGreeks = 3;
  MarketOHLC marketOHLC = 4;
  double atp = 5;
  int64 vtt = 6;
  double oi = 7;
  double iv = 8;
  double tbq = 9;
  double tsq = 10;
}
message IndexFullFeed {
  LTPC ltpc = 1;
  MarketOHLC marketOHLC = 2;
}
message FullFeed {
  oneof FullFeedUnion {
    MarketFullFeed marketFF = 1;
    IndexFullFeed indexFF = 2;
  }
}
message FirstLevelWithGreeks {
  LTPC ltpc = 1;
  Quote firstDepth = 2;
  OptionGreeks optionGreeks = 3;
  int64 vtt = 4;
  double oi = 5;
  double iv = 6;
}
message Feed {
  oneof FeedUnion {
    LTPC ltpc = 1;
    FullFeed fullFeed = 2;
    FirstLevelWithGreeks firstLevelWithGreeks = 3;
  }
  RequestMode requestMode = 4;
}
enum RequestMode {
  ltpc = 0;
  full_d5 = 1;
  option_greeks = 2;
  full_d30 = 3;
}
enum MarketStatus {
  PRE_OPEN_START = 0;
  PRE_OPEN_END = 1;
  NORMAL_OPEN = 2;
  NORMAL_CLOSE = 3;
  CLOSING_START = 4;
  CLOSING_END = 5;
}
message MarketInfo {
  map<string, MarketStatus> segmentStatus = 1;
}
message FeedResponse {
  Type type = 1;
  map<string, Feed> feeds = 2;
  int64 currentTs = 3;
  MarketInfo marketInfo = 4;
}
`;

// ─────────────────────────────────────────────────────────────
// WS URL cache key (used only to clear stale entries on close)
// ─────────────────────────────────────────────────────────────

const WS_URL_CACHE_KEY = 'upstox_ws_url_cache';

// ─────────────────────────────────────────────────────────────
// WebSocketManager class
// ─────────────────────────────────────────────────────────────

class WebSocketManager {
  // ── singleton state ──────────────────────────────────────

  private ws: WebSocket | null = null;
  private token: string = '';
  private protobufRoot: any = null;
  private protobufReady = false;

  // Reconnect bookkeeping
  private destroyed = false;
  private retryCount = 0;
  private readonly MAX_RETRIES = 5;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private isConnecting = false; // guard against concurrent _connect() calls

  // ── data store (plain Map — NO React state) ─────────────
  private data: Map<string, InstrumentMarketData> = new Map();

  // ── subscriber registry ──────────────────────────────────
  // Per-instrument listeners: key → Set<callback>
  private listeners: Map<string, Set<MarketDataListener>> = new Map();
  // Wildcard listeners (receive every update): for bulk consumers (Dashboard charts etc.)
  private wildcardListeners: Set<(key: string, data: InstrumentMarketData) => void> = new Set();
  // Connection state listeners (for React isConnected hooks)
  private connectionListeners: Set<ConnectionListener> = new Set();

  // Keys that have been requested to be subscribed (union of all component requests)
  private requestedKeys: Set<string> = new Set();
  // Keys actually sent to the server on the open WS
  private subscribedKeys: Set<string> = new Set();

  // ── connection state ─────────────────────────────────────
  isConnected = false;

  // ── public API ────────────────────────────────────────────

  /**
   * Connect (or reconnect) with a new token.
   * Safe to call multiple times — re-uses existing connection if token unchanged.
   */
  connect(token: string): void {
    // No-op if already open, connecting, or closing with the same token.
    // readyState: 0=CONNECTING, 1=OPEN, 2=CLOSING, 3=CLOSED
    // We must also guard CLOSING (2) — kicking off a new _connect() while the old socket
    // is still closing races against its onclose handler and causes a double-connect with
    // a stale or consumed Upstox authorized URL.
    if (token === this.token && (this.isConnecting || (this.ws && this.ws.readyState <= WebSocket.CLOSING))) return;
    this.token = token;
    this.destroyed = false;
    this._teardown();
    this._connect();
  }

  /** Disconnect and prevent reconnects. */
  disconnect(): void {
    this.destroyed = true;
    this._teardown();
    this._notifyConnection(false);
  }

  /**
   * Ask the manager to subscribe to `keys`.
   * Returns an unsubscribe function — call it when the component unmounts.
   */
  requestKeys(keys: string[]): () => void {
    for (const k of keys) this.requestedKeys.add(k);
    this._syncSubscription();
    return () => {
      // We don't unsubscribe from the WS when a component leaves
      // (other components may still need the same key).
      // Keys accumulate for the session — this is intentional.
    };
  }

  /**
   * Register a callback that fires whenever `instrumentKey` receives new data.
   * Returns an unsubscribe function.
   */
  subscribe(instrumentKey: string, cb: MarketDataListener): () => void {
    if (!this.listeners.has(instrumentKey)) {
      this.listeners.set(instrumentKey, new Set());
    }
    this.listeners.get(instrumentKey)!.add(cb);
    // Immediately call with cached data if available
    const cached = this.data.get(instrumentKey);
    if (cached) cb(cached);
    return () => {
      this.listeners.get(instrumentKey)?.delete(cb);
    };
  }

  /**
   * Register a wildcard callback: fires for every instrument key update.
   * Useful for Dashboard charts that need all data.
   */
  subscribeAll(cb: (key: string, data: InstrumentMarketData) => void): () => void {
    this.wildcardListeners.add(cb);
    // Replay current snapshot
    this.data.forEach((d, k) => cb(k, d));
    return () => {
      this.wildcardListeners.delete(cb);
    };
  }

  /** Subscribe to connection state changes. */
  onConnectionChange(cb: ConnectionListener): () => void {
    this.connectionListeners.add(cb);
    cb(this.isConnected);
    return () => {
      this.connectionListeners.delete(cb);
    };
  }

  /** Synchronous read — zero overhead, safe to call in render. */
  get(instrumentKey: string): InstrumentMarketData | undefined {
    return this.data.get(instrumentKey);
  }

  /** Snapshot of all current data (for bulk reads). */
  snapshot(): ReadonlyMap<string, InstrumentMarketData> {
    return this.data;
  }

  // ── private helpers ───────────────────────────────────────

  private async _initProtobuf(): Promise<void> {
    if (this.protobufReady) return;
    this.protobufRoot = protobuf.parse(PROTO_DEFINITION).root;
    this.protobufReady = true;
  }

  private _decode(buffer: Buffer): any | null {
    if (!this.protobufReady || !this.protobufRoot) return null;
    try {
      const FeedResponse = this.protobufRoot.lookupType(
        'com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse'
      );
      return FeedResponse.decode(buffer);
    } catch {
      return null;
    }
  }

  private async _getWsUrl(): Promise<string> {
    // Upstox authorizedRedirectUri is a one-time-use URL — never reuse a cached one
    // across different connection attempts. Cache is only useful within the same connect()
    // call (which never happens), so we skip caching entirely here.
    // The localStorage cache functions are kept for potential future use but not called.
    const res = await fetch('https://api.upstox.com/v3/feed/market-data-feed/authorize', {
      headers: { 'Content-type': 'application/json', Authorization: 'Bearer ' + this.token },
    });
    if (!res.ok) throw new Error('WS auth failed');
    const json = await res.json();
    const url: string = json.data.authorizedRedirectUri;
    return url;
  }

  private _teardown(): void {
    this.isConnecting = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null; // suppress reconnect
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.close();
      this.ws = null;
    }
    this.subscribedKeys.clear();
  }

  private async _connect(): Promise<void> {
    if (this.destroyed || !this.token) return;
    this.isConnecting = true;
    try {
      await this._initProtobuf();
      const url = await this._getWsUrl();
      if (this.destroyed) { this.isConnecting = false; return; }

      const ws = new WebSocket(url);
      this.isConnecting = false;
      this.ws = ws;

      ws.onopen = () => {
        if (this.destroyed) return;
        this.retryCount = 0;
        this._notifyConnection(true);
        // Subscribe all currently requested keys
        this._sendSubscribe([...this.requestedKeys]);
        this.requestedKeys.forEach(k => this.subscribedKeys.add(k));
      };

      ws.onclose = (event) => {
        this.ws = null;
        this.subscribedKeys.clear();
        this._notifyConnection(false);
        // Always clear the cached URL on close — Upstox authorized redirect URIs are
        // one-time-use, so a fresh URL must be fetched for every new connection attempt.
        localStorage.removeItem(WS_URL_CACHE_KEY);
        if (!this.destroyed && this.retryCount < this.MAX_RETRIES) {
          this.retryCount += 1;
          const delay = Math.min(2000 * Math.pow(2, this.retryCount - 1), 30_000);
          console.log(`[WSManager] closed (code=${event.code}) retry ${this.retryCount}/${this.MAX_RETRIES} in ${delay}ms`);
          this.reconnectTimer = setTimeout(() => this._connect(), delay);
        }
      };

      ws.onerror = () => { /* onclose handles it */ };

      ws.onmessage = async (event) => {
        try {
          const ab: ArrayBuffer = event.data instanceof Blob
            ? await event.data.arrayBuffer()
            : event.data;
          const buf = Buffer.from(ab);
          const response = this._decode(buf);
          if (!response?.feeds) return;
          this._processFeed(response.feeds);
        } catch (err) {
          console.error('[WSManager] message error', err);
        }
      };
    } catch (err) {
      this.isConnecting = false;
      console.error('[WSManager] connect error', err);
      if (!this.destroyed && this.retryCount < this.MAX_RETRIES) {
        this.retryCount += 1;
        const delay = Math.min(2000 * Math.pow(2, this.retryCount - 1), 30_000);
        this.reconnectTimer = setTimeout(() => this._connect(), delay);
      }
    }
  }

  private _syncSubscription(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const toAdd = [...this.requestedKeys].filter(k => !this.subscribedKeys.has(k));
    if (toAdd.length === 0) return;
    this._sendSubscribe(toAdd);
    toAdd.forEach(k => this.subscribedKeys.add(k));
  }

  private _sendSubscribe(keys: string[]): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || keys.length === 0) return;
    const msg = {
      guid: 'sub_' + Date.now(),
      method: 'sub',
      data: { mode: 'full', instrumentKeys: keys },
    };
    this.ws.send(Buffer.from(JSON.stringify(msg)));
    console.log(`[WSManager] subscribed ${keys.length} keys`);
  }

  private _processFeed(feeds: Record<string, any>): void {
    for (const key of Object.keys(feeds)) {
      const feed = feeds[key];
      let parsed: InstrumentMarketData | null = null;

      if (feed.fullFeed?.marketFF) {
        const { ltpc = {}, optionGreeks = {}, marketLevel = {}, marketOHLC = {}, iv, oi, atp, vtt } =
          feed.fullFeed.marketFF;
        parsed = {
          ltp: ltpc.ltp || 0,
          ltt: ltpc.ltt?.toString() || '',
          ltq: ltpc.ltq?.toString() || '',
          cp: ltpc.cp || 0,
          delta: optionGreeks.delta || 0,
          gamma: optionGreeks.gamma || 0,
          theta: optionGreeks.theta || 0,
          vega: optionGreeks.vega || 0,
          rho: optionGreeks.rho || 0,
          iv: (iv || 0) * 100,
          oi: oi || 0,
          atp: atp || 0,
          vtt: vtt?.toString() || '',
          bidAskQuote: (marketLevel.bidAskQuote || []).map((q: any) => ({
            bidQ: q.bidQ?.toString() || '',
            bidP: q.bidP || 0,
            askQ: q.askQ?.toString() || '',
            askP: q.askP || 0,
          })),
          ohlc: (marketOHLC.ohlc || []).map((c: any) => ({
            interval: c.interval || '',
            open: c.open || 0,
            high: c.high || 0,
            low: c.low || 0,
            close: c.close || 0,
            vol: c.vol?.toString() || '',
            ts: c.ts?.toString() || '',
          })),
        };
      } else if (feed.fullFeed?.indexFF) {
        const { ltpc = {}, marketOHLC = {} } = feed.fullFeed.indexFF;
        parsed = {
          ltp: ltpc.ltp || 0,
          ltt: ltpc.ltt?.toString() || '',
          ltq: ltpc.ltq?.toString() || '',
          cp: ltpc.cp || 0,
          delta: 0, gamma: 0, theta: 0, vega: 0, rho: 0,
          iv: 0, oi: 0, atp: 0, vtt: '',
          bidAskQuote: [],
          ohlc: (marketOHLC.ohlc || []).map((c: any) => ({
            interval: c.interval || '',
            open: c.open || 0,
            high: c.high || 0,
            low: c.low || 0,
            close: c.close || 0,
            vol: c.vol?.toString() || '',
            ts: c.ts?.toString() || '',
          })),
        };
      }

      if (!parsed) continue;

      // Store in plain Map
      this.data.set(key, parsed);

      // Notify per-key subscribers
      const keySubs = this.listeners.get(key);
      if (keySubs) {
        for (const cb of keySubs) cb(parsed);
      }

      // Notify wildcard subscribers
      for (const cb of this.wildcardListeners) cb(key, parsed);
    }
  }

  private _notifyConnection(connected: boolean): void {
    this.isConnected = connected;
    for (const cb of this.connectionListeners) cb(connected);
  }
}

export const wsManager = new WebSocketManager();
