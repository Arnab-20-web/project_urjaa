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

// Note: Pre-authorization removed - we now fetch fresh URL on every connection
// This ensures we always have a valid WebSocket URL (Upstox URLs expire quickly)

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

interface UseOptionChainWebSocketProps {
  token: string;
  instrumentKeys: string[];
  enabled: boolean;
}

export const useOptionChainWebSocket = ({ token, instrumentKeys, enabled }: UseOptionChainWebSocketProps) => {
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const instrumentKeysRef = useRef<string[]>(instrumentKeys);
  const retryCountRef = useRef<number>(0);
  const maxRetries = 5;
  const baseRetryDelay = 2000; // 2 seconds
  const isManualDisconnectRef = useRef<boolean>(false);
  const isConnectingRef = useRef<boolean>(false); // guard against in-flight auth fetch
  const { setConnected, setWebSocket, updateMarketData } = useMarketDataStore();

  // Redux integration for subscription management
  const componentId = useId();
  const dispatch = useAppDispatch();

  // Connect WebSocket once when component mounts
  useEffect(() => {
    if (!enabled || !token) {
      return;
    }

    const connectWebSocket = async () => {
      // Don't start a new connection if one is already in-flight
      if (isConnectingRef.current) {
        console.log('WebSocket auth already in-flight, skipping duplicate connect');
        return;
      }

      try {
        isConnectingRef.current = true;
        await initProtobuf();

        // Check if we've exceeded max retries
        if (retryCountRef.current >= maxRetries) {
          console.error(`Max reconnection attempts (${maxRetries}) reached. Please refresh the page.`);
          isConnectingRef.current = false;
          return;
        }

        // If already manually disconnected (unmounted) before auth resolved, abort
        if (isManualDisconnectRef.current) {
          console.log('Component unmounted before auth resolved, aborting WebSocket connect');
          isConnectingRef.current = false;
          return;
        }

        // Always fetch fresh WebSocket authorization URL (no caching)
        console.log('Fetching fresh WebSocket authorization URL...');
        const wsUrl = await getUrl(token);

        // Check again after the async auth fetch — component may have unmounted
        if (isManualDisconnectRef.current) {
          console.log('Component unmounted during auth fetch, discarding WebSocket URL');
          isConnectingRef.current = false;
          return;
        }

        if (!wsUrl) {
          throw new Error('Failed to get WebSocket URL');
        }

        isConnectingRef.current = false;
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;
        setWebSocket(ws);

        ws.onopen = () => {
          setConnected(true);
          retryCountRef.current = 0; // Reset retry count on successful connection
          console.log('OptionChain WebSocket connected');

          // Subscribe to initial instrument keys if available
          if (instrumentKeysRef.current.length > 0) {
            // Check Redux store for new keys (deduplication)
            const currentSubscribedKeys = store.getState().subscription.subscribedKeys;
            const keysToSubscribe = instrumentKeysRef.current.filter(
              (key) => !currentSubscribedKeys[key]
            );

            if (keysToSubscribe.length > 0) {
              const subscribeMessage = {
                guid: 'optionchain_' + Date.now(),
                method: 'sub',
                data: {
                  mode: 'full',
                  instrumentKeys: keysToSubscribe,
                },
              };

              ws.send(Buffer.from(JSON.stringify(subscribeMessage)));
              console.log(`✅ Subscribed to ${keysToSubscribe.length} NEW instruments (from ${instrumentKeysRef.current.length} requested)`);
              console.log(`📊 Already subscribed: ${instrumentKeysRef.current.length - keysToSubscribe.length} instruments`);
            } else {
              console.log(`ℹ️ All ${instrumentKeysRef.current.length} instruments already subscribed, skipping duplicate subscription`);
            }

            // Update Redux store with subscriptions (always register this component)
            dispatch(subscribeAction({ componentId, instrumentKeys: instrumentKeysRef.current }));
          }
        };

        ws.onclose = () => {
          setConnected(false);
          console.log('OptionChain WebSocket disconnected');

          // Don't reconnect if it was a manual disconnect or disabled
          if (!enabled || isManualDisconnectRef.current) {
            isManualDisconnectRef.current = false;
            return;
          }

          // Check if we should retry
          if (retryCountRef.current < maxRetries) {
            retryCountRef.current += 1;

            // Calculate exponential backoff delay
            const delay = Math.min(baseRetryDelay * Math.pow(2, retryCountRef.current - 1), 30000);

            console.log(`Attempting to reconnect WebSocket... (Attempt ${retryCountRef.current}/${maxRetries} in ${delay}ms)`);

            reconnectTimeoutRef.current = setTimeout(() => {
              connectWebSocket();
            }, delay);
          } else {
            console.error(`Max reconnection attempts (${maxRetries}) reached. Please refresh the page.`);
          }
        };

        ws.onmessage = async (event) => {
          try {
            const arrayBuffer = await blobToArrayBuffer(event.data);
            const buffer = Buffer.from(arrayBuffer as ArrayBuffer);
            const response = decodeProtobuf(buffer);

            if (!response || !response.feeds) return;

            // Parse the feeds
            const feeds = response.feeds;

            // Iterate through each instrument key in the feed
            Object.keys(feeds).forEach((instrumentKey) => {
              const feed = feeds[instrumentKey];

              // Check if it's a full feed with market data (for options)
              if (feed.fullFeed && feed.fullFeed.marketFF) {
                const marketFF = feed.fullFeed.marketFF;

                // Extract data
                const ltpc = marketFF.ltpc || {};
                const optionGreeks = marketFF.optionGreeks || {};
                const marketLevel = marketFF.marketLevel || {};
                const marketOHLC = marketFF.marketOHLC || {};

                const instrumentData = {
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
                  bidAskQuote: (marketLevel.bidAskQuote || []).map((quote: any) => ({
                    bidQ: quote.bidQ?.toString() || '',
                    bidP: quote.bidP || 0,
                    askQ: quote.askQ?.toString() || '',
                    askP: quote.askP || 0,
                  })),
                  ohlc: (marketOHLC.ohlc || []).map((candle: any) => ({
                    interval: candle.interval || '',
                    open: candle.open || 0,
                    high: candle.high || 0,
                    low: candle.low || 0,
                    close: candle.close || 0,
                    vol: candle.vol?.toString() || '',
                    ts: candle.ts?.toString() || '',
                  })),
                };

                // Update store
                updateMarketData(instrumentKey, instrumentData);
              }
              // Check if it's an index full feed (for Nifty, Bank Nifty, etc.)
              else if (feed.fullFeed && feed.fullFeed.indexFF) {
                const indexFF = feed.fullFeed.indexFF;

                // Extract index data
                const ltpc = indexFF.ltpc || {};
                const marketOHLC = indexFF.marketOHLC || {};

                const indexData = {
                  ltp: ltpc.ltp || 0,
                  ltt: ltpc.ltt?.toString() || '',
                  ltq: ltpc.ltq?.toString() || '',
                  cp: ltpc.cp || 0,
                  delta: 0,
                  gamma: 0,
                  theta: 0,
                  vega: 0,
                  rho: 0,
                  iv: 0,
                  oi: 0,
                  atp: 0,
                  vtt: '',
                  bidAskQuote: [],
                  ohlc: (marketOHLC.ohlc || []).map((candle: any) => ({
                    interval: candle.interval || '',
                    open: candle.open || 0,
                    high: candle.high || 0,
                    low: candle.low || 0,
                    close: candle.close || 0,
                    vol: candle.vol?.toString() || '',
                    ts: candle.ts?.toString() || '',
                  })),
                };

                // Update store with index data
                updateMarketData(instrumentKey, indexData);
              }
            });
          } catch (error) {
            console.error('Error processing WebSocket message:', error);
          }
        };

        ws.onerror = (error) => {
          console.error('OptionChain WebSocket error:', error);
          // Don't set connected to false here - let onclose handle connection state
          // Error events can fire even when connection is still working
        };
      } catch (error) {
        isConnectingRef.current = false;
        console.error('Error connecting to WebSocket:', error);
        setConnected(false);

        // Retry with exponential backoff if under max retries
        if (enabled && retryCountRef.current < maxRetries) {
          retryCountRef.current += 1;
          const delay = Math.min(baseRetryDelay * Math.pow(2, retryCountRef.current - 1), 30000);

          console.log(`Retrying connection... (Attempt ${retryCountRef.current}/${maxRetries} in ${delay}ms)`);

          reconnectTimeoutRef.current = setTimeout(() => {
            connectWebSocket();
          }, delay);
        } else if (retryCountRef.current >= maxRetries) {
          console.error(`Max reconnection attempts (${maxRetries}) reached. Please refresh the page.`);
        }
      }
    };

    connectWebSocket();

    // Cleanup function
    return () => {
      isManualDisconnectRef.current = true;
      isConnectingRef.current = false; // cancel any in-flight auth
      retryCountRef.current = 0; // Reset retry count on cleanup

      // Unsubscribe from Redux store
      if (instrumentKeysRef.current.length > 0) {
        dispatch(unsubscribeAction({ componentId, instrumentKeys: instrumentKeysRef.current }));
        console.log(`🔌 Component ${componentId} unsubscribed from ${instrumentKeysRef.current.length} instruments`);
      }

      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      setWebSocket(null);
      setConnected(false);
    };
  }, [token, enabled, setConnected, setWebSocket, updateMarketData, componentId, dispatch]);

  // Update subscription when instrument keys change (without reconnecting)
  useEffect(() => {
    // If WebSocket is connected and we have new instrument keys, update subscription
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && instrumentKeys.length > 0) {
      const previousKeys = instrumentKeysRef.current;

      // Determine keys to unsubscribe (keys that were in previous but not in new)
      const keysToRemove = previousKeys.filter((key) => !instrumentKeys.includes(key));

      // Determine keys to add (keys that are in new but not in previous)
      const keysToAdd = instrumentKeys.filter((key) => !previousKeys.includes(key));

      // Unsubscribe this component from removed keys in Redux
      if (keysToRemove.length > 0) {
        dispatch(unsubscribeAction({ componentId, instrumentKeys: keysToRemove }));

        // Check which keys can be actually unsubscribed from WebSocket (refCount = 0 after unsubscribe)
        const currentSubscribedKeys = store.getState().subscription.subscribedKeys;
        const keysToUnsubFromWs = keysToRemove.filter((key) => {
          const record = currentSubscribedKeys[key];
          // Unsubscribe from WS if no other component needs this key
          return !record || record.refCount === 0;
        });

        if (keysToUnsubFromWs.length > 0) {
          const unsubscribeMessage = {
            guid: 'optionchain_unsub_' + Date.now(),
            method: 'unsub',
            data: {
              mode: 'full',
              instrumentKeys: keysToUnsubFromWs,
            },
          };
          wsRef.current.send(Buffer.from(JSON.stringify(unsubscribeMessage)));
          console.log(`📤 Unsubscribed from ${keysToUnsubFromWs.length} instruments (no longer needed)`);
        }
      }

      // Subscribe to new keys
      if (keysToAdd.length > 0) {
        // Check which keys are truly new (not already subscribed by other components)
        const currentSubscribedKeys = store.getState().subscription.subscribedKeys;
        const newKeysToSubscribe = keysToAdd.filter((key) => !currentSubscribedKeys[key]);

        // Subscribe to new keys in Redux
        dispatch(subscribeAction({ componentId, instrumentKeys: keysToAdd }));

        // Subscribe to new keys via WebSocket (only if not already subscribed)
        if (newKeysToSubscribe.length > 0) {
          const subscribeMessage = {
            guid: 'optionchain_' + Date.now(),
            method: 'sub',
            data: {
              mode: 'full',
              instrumentKeys: newKeysToSubscribe,
            },
          };

          wsRef.current.send(Buffer.from(JSON.stringify(subscribeMessage)));
          console.log(`📥 Subscribed to ${newKeysToSubscribe.length} NEW instruments (${keysToAdd.length - newKeysToSubscribe.length} already subscribed by other components)`);
        } else {
          console.log(`ℹ️ All ${keysToAdd.length} new instruments already subscribed by other components`);
        }
      }

      if (keysToRemove.length === 0 && keysToAdd.length === 0) {
        console.log('📋 No subscription changes needed');
      }
    }

    // Update ref after subscription
    instrumentKeysRef.current = instrumentKeys;
  }, [instrumentKeys, componentId, dispatch]);

  return {
    isConnected: useMarketDataStore((state) => state.isConnected),
  };
};
