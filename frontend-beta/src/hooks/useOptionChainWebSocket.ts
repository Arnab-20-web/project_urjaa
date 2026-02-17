import { useEffect, useRef, useId } from 'react';
import { Buffer } from 'buffer';
import * as protobuf from 'protobufjs';
import { useMarketDataStore } from '../stores/useMarketDataStore';
import { useAppDispatch, store } from '../store';
import { subscribe as subscribeAction, unsubscribe as unsubscribeAction } from '../store/slices/subscriptionSlice';

// Proto definition as string for browser environment
const protoDefinition = `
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

let protobufRoot: any = null;

const initProtobuf = async () => {
  if (!protobufRoot) {
    protobufRoot = protobuf.parse(protoDefinition).root;
    console.log('Protobuf initialized for OptionChain WebSocket');
  }
};

const getUrl = async (token: string) => {
  const apiUrl = 'https://api.upstox.com/v3/feed/market-data-feed/authorize';
  const headers = {
    'Content-type': 'application/json',
    Authorization: 'Bearer ' + token,
  };
  const response = await fetch(apiUrl, {
    method: 'GET',
    headers: headers,
  });
  if (!response.ok) {
    throw new Error('Network response was not ok');
  }
  const res = await response.json();
  return res.data.authorizedRedirectUri;
};

const blobToArrayBuffer = async (blob: Blob) => {
  if ('arrayBuffer' in blob) return await blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject();
    reader.readAsArrayBuffer(blob);
  });
};

const decodeProtobuf = (buffer: Buffer) => {
  if (!protobufRoot) {
    console.warn('Protobuf part not initialized yet!');
    return null;
  }
  const FeedResponse = protobufRoot.lookupType(
    'com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse'
  );
  return FeedResponse.decode(buffer);
};

// ---------------------------------------------------------------------------
// Module-level singleton — one WebSocket connection shared across all hook
// instances. Navigation between pages no longer tears down the connection.
// ---------------------------------------------------------------------------
let singleton: {
  ws: WebSocket | null;
  token: string;
  retryCount: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  isConnecting: boolean;
} = {
  ws: null,
  token: '',
  retryCount: 0,
  reconnectTimer: null,
  isConnecting: false,
};

const MAX_RETRIES = 5;
const BASE_DELAY = 2000;

// Queue of subscribe messages to flush once the WS opens
let pendingSubscriptions: string[][] = [];

function flushPending(ws: WebSocket) {
  if (pendingSubscriptions.length === 0) return;
  const allKeys = Array.from(new Set(pendingSubscriptions.flat()));
  pendingSubscriptions = [];
  if (allKeys.length === 0) return;
  const msg = {
    guid: 'optionchain_flush_' + Date.now(),
    method: 'sub',
    data: { mode: 'full', instrumentKeys: allKeys },
  };
  ws.send(Buffer.from(JSON.stringify(msg)));
  console.log(`✅ Flushed ${allKeys.length} pending subscriptions after WS opened`);
}

function sendSubscribe(keys: string[]) {
  const ws = singleton.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    // Queue for when the connection opens
    if (keys.length > 0) pendingSubscriptions.push(keys);
    return;
  }
  if (keys.length === 0) return;
  const msg = {
    guid: 'optionchain_' + Date.now(),
    method: 'sub',
    data: { mode: 'full', instrumentKeys: keys },
  };
  ws.send(Buffer.from(JSON.stringify(msg)));
}

function sendUnsubscribe(keys: string[]) {
  const ws = singleton.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN || keys.length === 0) return;
  const msg = {
    guid: 'optionchain_unsub_' + Date.now(),
    method: 'unsub',
    data: { mode: 'full', instrumentKeys: keys },
  };
  ws.send(Buffer.from(JSON.stringify(msg)));
}

function connectSingleton(
  token: string,
  updateMarketData: (key: string, data: any) => void,
  setConnected: (v: boolean) => void,
  setWebSocket: (ws: WebSocket | null) => void,
) {
  if (singleton.isConnecting) {
    console.log('WS singleton already connecting, skipping');
    return;
  }
  if (singleton.ws && (singleton.ws.readyState === WebSocket.OPEN || singleton.ws.readyState === WebSocket.CONNECTING)) {
    console.log('WS singleton already alive, skipping connect');
    return;
  }
  if (singleton.retryCount >= MAX_RETRIES) {
    console.error('Max WS reconnection attempts reached. Refresh the page.');
    return;
  }

  singleton.isConnecting = true;

  (async () => {
    try {
      await initProtobuf();
      console.log('Fetching fresh WebSocket authorization URL...');
      const wsUrl = await getUrl(token);
      if (!wsUrl) throw new Error('No WS URL returned');

      singleton.isConnecting = false;
      const ws = new WebSocket(wsUrl);
      singleton.ws = ws;
      setWebSocket(ws);

      ws.onopen = () => {
        console.log('WS singleton connected');
        singleton.retryCount = 0;
        setConnected(true);
        flushPending(ws);
      };

      ws.onclose = () => {
        console.log('WS singleton disconnected');
        singleton.ws = null;
        setWebSocket(null);
        setConnected(false);

        if (singleton.retryCount < MAX_RETRIES) {
          singleton.retryCount += 1;
          const delay = Math.min(BASE_DELAY * Math.pow(2, singleton.retryCount - 1), 30000);
          console.log(`WS reconnect attempt ${singleton.retryCount}/${MAX_RETRIES} in ${delay}ms`);
          singleton.reconnectTimer = setTimeout(() => {
            connectSingleton(token, updateMarketData, setConnected, setWebSocket);
          }, delay);
        } else {
          console.error('Max WS reconnection attempts reached. Refresh the page.');
        }
      };

      ws.onerror = () => {
        // onclose will handle reconnect
      };

      ws.onmessage = async (event) => {
        try {
          const arrayBuffer = await blobToArrayBuffer(event.data);
          const buffer = Buffer.from(arrayBuffer as ArrayBuffer);
          const response = decodeProtobuf(buffer);
          if (!response || !response.feeds) return;

          Object.keys(response.feeds).forEach((instrumentKey) => {
            const feed = response.feeds[instrumentKey];

            if (feed.fullFeed && feed.fullFeed.marketFF) {
              const marketFF = feed.fullFeed.marketFF;
              const ltpc = marketFF.ltpc || {};
              const optionGreeks = marketFF.optionGreeks || {};
              const marketLevel = marketFF.marketLevel || {};
              const marketOHLC = marketFF.marketOHLC || {};
              updateMarketData(instrumentKey, {
                ltp: ltpc.ltp || 0,
                ltt: ltpc.ltt?.toString() || '',
                ltq: ltpc.ltq?.toString() || '',
                cp: ltpc.cp || 0,
                delta: optionGreeks.delta || 0,
                gamma: optionGreeks.gamma || 0,
                theta: optionGreeks.theta || 0,
                vega: optionGreeks.vega || 0,
                rho: optionGreeks.rho || 0,
                iv: (marketFF.iv || 0) * 100,
                oi: marketFF.oi || 0,
                atp: marketFF.atp || 0,
                vtt: marketFF.vtt?.toString() || '',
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
              });
            } else if (feed.fullFeed && feed.fullFeed.indexFF) {
              const indexFF = feed.fullFeed.indexFF;
              const ltpc = indexFF.ltpc || {};
              const marketOHLC = indexFF.marketOHLC || {};
              updateMarketData(instrumentKey, {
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
              });
            }
          });
        } catch (error) {
          console.error('Error processing WebSocket message:', error);
        }
      };
    } catch (error) {
      singleton.isConnecting = false;
      console.error('Error connecting WS singleton:', error);
      setConnected(false);
      if (singleton.retryCount < MAX_RETRIES) {
        singleton.retryCount += 1;
        const delay = Math.min(BASE_DELAY * Math.pow(2, singleton.retryCount - 1), 30000);
        singleton.reconnectTimer = setTimeout(() => {
          connectSingleton(token, updateMarketData, setConnected, setWebSocket);
        }, delay);
      }
    }
  })();
}

// ---------------------------------------------------------------------------

interface UseOptionChainWebSocketProps {
  token: string;
  instrumentKeys: string[];
  enabled: boolean;
}

export const useOptionChainWebSocket = ({ token, instrumentKeys, enabled }: UseOptionChainWebSocketProps) => {
  // Start with empty array — the subscription effect below handles the initial subscribe
  const instrumentKeysRef = useRef<string[]>([]);
  const { setConnected, setWebSocket, updateMarketData } = useMarketDataStore();

  const componentId = useId();
  const dispatch = useAppDispatch();

  // Ensure singleton connection is alive when enabled
  useEffect(() => {
    if (!enabled || !token) return;
    connectSingleton(token, updateMarketData, setConnected, setWebSocket);
  }, [token, enabled, updateMarketData, setConnected, setWebSocket]);

  // Single effect handles mount (initial subscribe), updates (diff), and unmount (cleanup).
  // instrumentKeysRef starts empty so first run treats all keys as new → subscribe all.
  useEffect(() => {
    if (!enabled || !token) return;

    const previousKeys = instrumentKeysRef.current;
    const keysToAdd = instrumentKeys.filter(k => !previousKeys.includes(k));
    const keysToRemove = previousKeys.filter(k => !instrumentKeys.includes(k));

    // Unsubscribe removed keys (only if no other component needs them)
    if (keysToRemove.length > 0) {
      dispatch(unsubscribeAction({ componentId, instrumentKeys: keysToRemove }));
      const subscribed = store.getState().subscription.subscribedKeys;
      const toUnsub = keysToRemove.filter(k => {
        const rec = subscribed[k];
        return !rec || rec.refCount === 0;
      });
      if (toUnsub.length > 0) {
        sendUnsubscribe(toUnsub);
        console.log(`📤 Unsubscribed ${toUnsub.length} instruments`);
      }
    }

    // Subscribe new keys (skip any already subscribed by another component)
    if (keysToAdd.length > 0) {
      dispatch(subscribeAction({ componentId, instrumentKeys: keysToAdd }));
      const subscribed = store.getState().subscription.subscribedKeys;
      // After dispatch the refCount is already incremented — only send WS message
      // for keys whose refCount just became 1 (i.e. we are the first subscriber)
      const toSub = keysToAdd.filter(k => {
        const rec = subscribed[k];
        return rec && rec.refCount === 1;
      });
      if (toSub.length > 0) {
        sendSubscribe(toSub);
        console.log(`📥 Subscribed ${toSub.length} new instruments (${keysToAdd.length - toSub.length} already shared)`);
      } else if (keysToAdd.length > 0) {
        console.log(`ℹ️ All ${keysToAdd.length} instruments already shared by another component`);
      }
    }

    instrumentKeysRef.current = instrumentKeys;

    // Cleanup: unsubscribe all this component's keys when it unmounts
    return () => {
      const keys = instrumentKeysRef.current;
      if (keys.length === 0) return;
      dispatch(unsubscribeAction({ componentId, instrumentKeys: keys }));
      const subscribed = store.getState().subscription.subscribedKeys;
      const toUnsub = keys.filter(k => {
        const rec = subscribed[k];
        return !rec || rec.refCount === 0;
      });
      if (toUnsub.length > 0) {
        sendUnsubscribe(toUnsub);
        console.log(`🔌 Unmount: unsubscribed ${toUnsub.length} instruments`);
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instrumentKeys, enabled, token]);

  return {
    isConnected: useMarketDataStore((state) => state.isConnected),
  };
};
