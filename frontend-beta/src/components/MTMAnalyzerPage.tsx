import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import MTMAnalyzer, { Position as MTMPosition, INITIAL_STRATEGY_COUNT } from './MTMAnalyzer';
import AnalyzerPnL from './AnalyzerPnL';
import { Panel, Group, Separator } from 'react-resizable-panels';
import { useOptionChainWebSocket } from '../hooks/useOptionChainWebSocket';

// Map instrument display name -> spot index key (for WebSocket subscription)
const SPOT_KEY_MAP: Record<string, string> = {
  'NIFTY': 'NSE_INDEX|Nifty 50',
  'BANKNIFTY': 'NSE_INDEX|Nifty Bank',
  'FINNIFTY': 'NSE_INDEX|NIFTY FIN SERVICE',
  'MIDCPNIFTY': 'NSE_INDEX|NIFTY MID SELECT',
  'SENSEX': 'BSE_INDEX|SENSEX',
};

const SESSION_TOKEN_KEY = 'optionlogy_upstox_token';
const PENDING_POSITIONS_KEY = 'mtm_pending_external_positions';

interface MTMAnalyzerPageProps {
  theme?: 'light' | 'dark';
}

export default function MTMAnalyzerPage({ theme = 'dark' }: MTMAnalyzerPageProps) {
  const [mtmPositions, setMtmPositions] = useState<MTMPosition[]>([]);
  const [allMtmPositions, setAllMtmPositions] = useState<MTMPosition[]>([]); // all tabs, for WS subscription
  const [allStrategies, setAllStrategies] = useState<{ name: string; positions: MTMPosition[] }[]>([]);
  const [showChart, setShowChart] = useState(true);
  const [strategyName, setStrategyName] = useState<string>('Strategy 1');
  const [activeStrategy, setActiveStrategy] = useState<number>(0);
  const [, setStrategyCount] = useState<number>(INITIAL_STRATEGY_COUNT);
  const [exitEvents, setExitEvents] = useState<({ timestamp: number; kind: 'target' | 'sl'; slAmount?: number } | null)[]>([]);

  // Pending external positions from RatioSpreadAnalyzer
  const [pendingExternal, setPendingExternal] = useState<{ positions: MTMPosition[]; strategyIndex: number } | null>(null);

  // Upstox token from sessionStorage — read synchronously to avoid enabled flip
  const [upstoxToken, setUpstoxToken] = useState<string>(
    () => sessionStorage.getItem(SESSION_TOKEN_KEY) ?? ''
  );
  const [showTokenModal, setShowTokenModal] = useState(false);
  const [tokenInput, setTokenInput] = useState('');

  // Token init — show modal if no token saved
  useEffect(() => {
    if (!upstoxToken) setShowTokenModal(true);
  }, [upstoxToken]);

  // Check for pending positions from RatioSpreadAnalyzer on mount and on focus
  const consumePending = useCallback(() => {
    try {
      const raw = localStorage.getItem(PENDING_POSITIONS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.positions && Array.isArray(parsed.positions) && parsed.positions.length > 0) {
        setPendingExternal({ positions: parsed.positions, strategyIndex: parsed.strategyIndex ?? -1 });
        localStorage.removeItem(PENDING_POSITIONS_KEY);
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    consumePending();
    // Also listen for storage events (cross-tab communication)
    const handleStorage = (e: StorageEvent) => {
      if (e.key === PENDING_POSITIONS_KEY && e.newValue) {
        consumePending();
      }
    };
    window.addEventListener('storage', handleStorage);
    // Also check on window focus (same-tab navigation)
    window.addEventListener('focus', consumePending);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('focus', consumePending);
    };
  }, [consumePending]);

  // Derive WebSocket instrument keys from ALL strategy tabs' positions
  // Also include pendingExternal positions immediately so WS subscribes before
  // positions flow through the full MTMAnalyzer render pipeline.
  // Use a stable array ref — only update when sorted key string actually changes
  // This prevents useOptionChainWebSocket from firing on every positions re-render
  const wsInstrumentKeysRef = useRef<string[]>([]);
  const wsInstrumentKeys = useMemo(() => {
    const keysSet = new Set<string>();
    allMtmPositions.forEach(pos => {
      if (pos.instrumentKey) keysSet.add(pos.instrumentKey);
    });
    // Include positions still pending (not yet consumed by MTMAnalyzer) so the
    // WebSocket subscription is sent as soon as positions arrive, not after
    // they've been processed through multiple React render cycles.
    pendingExternal?.positions.forEach(pos => {
      if (pos.instrumentKey) keysSet.add(pos.instrumentKey);
    });
    const instrumentNames = new Set([
      ...allMtmPositions.map(p => p.instrument?.toUpperCase()),
      ...(pendingExternal?.positions.map(p => p.instrument?.toUpperCase()) ?? []),
    ].filter(Boolean) as string[]);
    instrumentNames.forEach(name => {
      const spotKey = SPOT_KEY_MAP[name];
      if (spotKey) keysSet.add(spotKey);
    });
    const next = Array.from(keysSet).sort();
    const prev = wsInstrumentKeysRef.current;
    // Return the same array reference if content hasn't changed
    if (next.length === prev.length && next.every((k, i) => k === prev[i])) {
      return prev;
    }
    wsInstrumentKeysRef.current = next;
    return next;
  }, [allMtmPositions, pendingExternal]);

  // Spot instrument keys (just the index keys) for MTMAnalyzer
  const spotInstrumentKeys = useMemo(() => {
    const instrumentNames = new Set(allMtmPositions.map(p => p.instrument?.toUpperCase()).filter(Boolean));
    return Array.from(instrumentNames)
      .map(name => SPOT_KEY_MAP[name])
      .filter(Boolean) as string[];
  }, [allMtmPositions]);

  // WebSocket connection — enabled as soon as token exists, keys added as positions arrive
  const { isConnected } = useOptionChainWebSocket({
    token: upstoxToken,
    instrumentKeys: wsInstrumentKeys,
    enabled: upstoxToken !== '',
  });

  const bgColor = theme === 'light' ? '#f8f9fa' : '#0a0a0a';
  const cardBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)';
  const subtleTextColor = theme === 'light' ? '#6b7280' : '#9ca3af';

  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      height: '100vh',
      background: bgColor,
      paddingTop: '50px',
    }}>
      {/* Token Modal */}
      {showTokenModal && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9000,
          background: 'rgba(0,0,0,0.75)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <div style={{
            background: theme === 'dark' ? '#18181b' : '#ffffff',
            border: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.12)'}`,
            borderRadius: '14px',
            padding: '32px',
            width: '460px',
            maxWidth: '94vw',
            boxShadow: '0 24px 64px rgba(0,0,0,0.6)',
          }}>
            <div style={{ marginBottom: '24px' }}>
              <div style={{ fontSize: '18px', fontWeight: '700', color: theme === 'dark' ? '#f1f5f9' : '#111827', marginBottom: '6px' }}>
                Connect to AlphaHedge Server
              </div>
              <div style={{ fontSize: '13px', color: theme === 'dark' ? '#6b7280' : '#9ca3af', lineHeight: '1.5' }}>
                Enter your AlphaHedge Server access token to enable live market data.
              </div>
            </div>
            <div style={{ marginBottom: '8px' }}>
              <label style={{ fontSize: '12px', fontWeight: '600', color: subtleTextColor, display: 'block', marginBottom: '6px', letterSpacing: '0.4px', textTransform: 'uppercase' }}>
                Access Token
              </label>
              <textarea
                rows={3}
                placeholder="Paste your AlphaHedge Server access token here..."
                value={tokenInput}
                onChange={e => setTokenInput(e.target.value)}
                style={{
                  width: '100%', boxSizing: 'border-box',
                  background: theme === 'dark' ? '#0f0f12' : '#f9fafb',
                  border: `1.5px solid ${tokenInput.length > 10 ? 'rgba(59,130,246,0.5)' : (theme === 'dark' ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.15)')}`,
                  borderRadius: '8px',
                  padding: '10px 12px',
                  fontSize: '12px',
                  fontFamily: 'monospace',
                  color: theme === 'dark' ? '#e2e8f0' : '#111827',
                  resize: 'none',
                  outline: 'none',
                }}
                autoFocus
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.shiftKey && tokenInput.trim().length > 10) {
                    e.preventDefault();
                    const token = tokenInput.trim();
                    sessionStorage.setItem(SESSION_TOKEN_KEY, token);
                    setUpstoxToken(token);
                    setShowTokenModal(false);
                    setTokenInput('');
                  }
                }}
              />
            </div>
            <div style={{ display: 'flex', gap: '10px', marginTop: '20px' }}>
              <button
                onClick={() => {
                  const token = tokenInput.trim();
                  if (token.length < 10) return;
                  sessionStorage.setItem(SESSION_TOKEN_KEY, token);
                  setUpstoxToken(token);
                  setShowTokenModal(false);
                  setTokenInput('');
                }}
                disabled={tokenInput.trim().length < 10}
                style={{
                  flex: 1, padding: '11px',
                  background: tokenInput.trim().length >= 10 ? '#2563eb' : 'rgba(37,99,235,0.3)',
                  border: 'none', borderRadius: '8px',
                  color: '#fff', fontSize: '14px', fontWeight: '700',
                  cursor: tokenInput.trim().length >= 10 ? 'pointer' : 'not-allowed',
                }}
              >
                Connect
              </button>
              <button
                onClick={() => setShowTokenModal(false)}
                style={{
                  padding: '11px 20px',
                  background: 'transparent',
                  border: `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.12)'}`,
                  borderRadius: '8px',
                  color: subtleTextColor,
                  fontSize: '13px', fontWeight: '600',
                  cursor: 'pointer',
                }}
              >
                Skip
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Status bar */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '0 1rem',
        height: '36px',
        borderBottom: `1px solid ${cardBorder}`,
        background: theme === 'dark' ? '#111111' : '#ffffff',
        flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '12px', fontWeight: '700', color: subtleTextColor, textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            MTM Analyzer
          </span>
          <div style={{ width: '1px', height: '18px', background: cardBorder }} />
          {/* Connection indicator */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <div style={{
              width: '6px', height: '6px', borderRadius: '50%',
              background: isConnected ? '#34c759' : '#ff3b30',
              boxShadow: isConnected ? '0 0 6px rgba(52,199,89,0.6)' : '0 0 6px rgba(255,59,48,0.6)',
            }} />
            <span style={{ fontSize: '11px', color: isConnected ? '#34c759' : '#ff3b30', fontWeight: '500' }}>
              {isConnected ? 'Live' : 'Offline'}
            </span>
          </div>
          <div style={{ width: '1px', height: '18px', background: cardBorder }} />
          <span style={{ fontSize: '11px', color: subtleTextColor }}>
            {wsInstrumentKeys.length} keys subscribed
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {/* Token button */}
          <button
            onClick={() => { setTokenInput(upstoxToken); setShowTokenModal(true); }}
            title={upstoxToken ? 'Token active' : 'Set token'}
            style={{
              display: 'flex', alignItems: 'center', gap: '5px',
              padding: '4px 8px',
              background: 'transparent',
              border: `1px solid ${upstoxToken ? 'rgba(59,130,246,0.35)' : 'rgba(239,68,68,0.4)'}`,
              borderRadius: '5px',
              color: upstoxToken ? '#3b82f6' : '#ef4444',
              fontSize: '11px', fontWeight: '600',
              cursor: 'pointer',
            }}
          >
            {upstoxToken ? 'Token' : 'Set Token'}
          </button>
          {/* Chart toggle */}
          <button
            onClick={() => setShowChart(!showChart)}
            style={{
              padding: '4px 10px',
              background: showChart ? 'rgba(59,130,246,0.15)' : 'transparent',
              border: `1px solid ${showChart ? 'rgba(59,130,246,0.4)' : cardBorder}`,
              borderRadius: '5px',
              color: showChart ? '#3b82f6' : subtleTextColor,
              fontSize: '11px', fontWeight: '600',
              cursor: 'pointer',
            }}
          >
            {showChart ? 'Hide Chart' : 'Show Chart'}
          </button>
        </div>
      </div>

      {/* Main content: MTMAnalyzer left, MTMChart right */}
      <div style={{ flex: 1, overflow: 'hidden' }}>
        <Group orientation="horizontal">
          {/* Left: MTMAnalyzer — gets 60% by default */}
          <Panel defaultSize={showChart ? 60 : 100} minSize={30}>
            <div style={{ height: '100%', overflow: 'auto' }}>
              <MTMAnalyzer
                theme={theme}
                isOpen={true}
                onClose={() => {}}
                embedded={true}
                onOpenChart={() => setShowChart(true)}
                onPositionsChange={setMtmPositions}
                onAllPositionsChange={setAllMtmPositions}
                onAllStrategiesChange={setAllStrategies}
                externalPositions={pendingExternal}
                onExternalPositionsConsumed={() => setPendingExternal(null)}
                onStrategyCountChange={setStrategyCount}
                onStrategyNameChange={setStrategyName}
                spotInstrumentKeys={spotInstrumentKeys}
                onExitEvent={(e) => setExitEvents(prev => {
                  const next = [...prev];
                  if (e) {
                    next[e.tabIdx] = { timestamp: e.timestamp, kind: e.kind, ...(e.slAmount ? { slAmount: e.slAmount } : {}) };
                  } else {
                    next.fill(null);
                  }
                  return next;
                })}
                onActiveStrategyChange={setActiveStrategy}
              />
            </div>
          </Panel>

          {/* Conditional: Chart panel — right 40% */}
          {showChart && (
            <>
              <Separator style={{
                width: '8px',
                background: theme === 'light' ? '#e5e7eb' : '#374151',
                cursor: 'col-resize',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transition: 'background 0.2s ease',
              }}>
                <div style={{
                  width: '4px',
                  height: '40px',
                  background: theme === 'light' ? '#9ca3af' : '#6b7280',
                  borderRadius: '2px',
                }} />
              </Separator>

              <Panel defaultSize={40} minSize={20}>
                <div style={{ height: '100%', overflow: 'hidden', position: 'relative' }}>
                  <AnalyzerPnL
                    strategyId={activeStrategy}
                    positions={mtmPositions}
                    allStrategies={allStrategies.filter((_, i) => i === activeStrategy)}
                    theme={theme}
                    strategyName={strategyName}
                    exitEvent={exitEvents[activeStrategy] ?? null}
                  />
                </div>
              </Panel>
            </>
          )}
        </Group>
      </div>
    </div>
  );
}
