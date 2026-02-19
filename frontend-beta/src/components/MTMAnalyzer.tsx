import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import DataEditor, { GridCellKind, GridColumn, Item } from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { wsManager } from '../lib/WebSocketManager';
import AnalyzerPnL from './AnalyzerPnL';
import { fetchMargin, MarginResult } from './BasketOrder';


export const INITIAL_STRATEGY_COUNT = 5;

export interface Position {
  id: string;
  instrument: string;
  instrumentKey: string;
  strike: number;
  lotSize: number;    // lot count (e.g. 2) — used for greeks multiplier
  totalQty: number;   // lotSize * contractSize (e.g. 2 * 75 = 150) — used for P&L
  expiry: string;
  optionType: 'CE' | 'PE'; // Call or Put
  transactionType: 'BUY' | 'SELL';
  entryLTP: number;
  currentLTP: number;
  pnl: number;
  entryDateTime: number; // Timestamp in milliseconds when the position was entered
  entrySpotPrice?: number; // Spot index price at entry time
  // Entry Greeks (raw values from market data at position creation time)
  entryDelta?: number;
  entryGamma?: number;
  entryTheta?: number;
  entryVega?: number;
  entryIV?: number;
}

// Map instrument display name -> spot index key (for live spot lookup)
const SPOT_KEY_MAP: Record<string, string> = {
  'NIFTY': 'NSE_INDEX|Nifty 50',
  'BANKNIFTY': 'NSE_INDEX|Nifty Bank',
  'FINNIFTY': 'NSE_INDEX|NIFTY FIN SERVICE',
  'MIDCPNIFTY': 'NSE_INDEX|NIFTY MID SELECT',
  'SENSEX': 'BSE_INDEX|SENSEX',
};

interface MTMAnalyzerProps {
  theme?: 'light' | 'dark';
  isOpen: boolean;
  onClose: () => void;
  orderData?: {
    instrument: string;
    instrumentKey: string;
    strike: number;
    optionType: string;
    expiry: string;
    ltp: number;
    defaultLotSize?: number;   // lot count (for greeks)
    defaultTotalQty?: number;  // lotCount * contractSize (for P&L)
  } | null;
  embedded?: boolean; // New prop to control embedded vs modal rendering
  onOpenChart?: () => void; // Callback to open chart in parent
  onPositionsChange?: (positions: Position[]) => void; // Callback to sync active tab positions to parent
  onAllPositionsChange?: (positions: Position[]) => void; // Callback to sync ALL tabs' positions (for WS subscription)
  onAllStrategiesChange?: (strategies: { name: string; positions: Position[] }[]) => void; // Per-strategy grouped data for chart
  onOrderProcessed?: () => void; // Callback when orderData has been processed
  // strategyIndex: -1 = active tab, 0+ = specific strategy slot (auto-creates new tab if needed)
  externalPositions?: { positions: Position[]; strategyIndex: number } | null;
  onExternalPositionsConsumed?: () => void; // Called after externalPositions have been merged
  onStrategyCountChange?: (count: number) => void; // Reports current number of strategy tabs
  onStrategyNameChange?: (name: string) => void; // Reports active strategy name
  spotInstrumentKeys?: string[]; // Spot index keys already subscribed by parent (e.g. ['NSE_INDEX|Nifty 50'])
  onExitEvent?: (event: { tabIdx: number; timestamp: number; kind: 'target' | 'sl'; slAmount?: number } | null) => void; // Reports TP/SL exit event to parent for embedded chart marker
  onActiveStrategyChange?: (idx: number) => void; // Reports active tab index to parent
}

export default function MTMAnalyzer({
  theme = 'dark',
  isOpen,
  onClose,
  orderData,
  embedded = false,
  onOpenChart,
  onPositionsChange,
  onAllPositionsChange,
  onAllStrategiesChange,
  onOrderProcessed,
  externalPositions,
  onExternalPositionsConsumed,
  onStrategyCountChange,
  onStrategyNameChange,
  spotInstrumentKeys = [],
  onExitEvent,
  onActiveStrategyChange,
}: MTMAnalyzerProps) {
  // Theme colors
  const bgColor = theme === 'light' ? '#ffffff' : '#1a1a1a';
  const cardBg = theme === 'light' ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.03)';
  const cardBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)';
  const textColor = theme === 'light' ? '#000000' : '#ffffff';
  const subtleTextColor = theme === 'light' ? '#6b7280' : '#9ca3af';
  const inputBg = theme === 'light' ? '#ffffff' : '#1a1a1a';
  const inputBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.1)';

  // Strategy tab state — dynamic array of position arrays
  const [strategyPositions, setStrategyPositions] = useState<Position[][]>(
    Array.from({ length: INITIAL_STRATEGY_COUNT }, () => [])
  );
  const [strategyNames, setStrategyNames] = useState<string[]>(
    Array.from({ length: INITIAL_STRATEGY_COUNT }, (_, i) => `Strategy ${i + 1}`)
  );
  const [activeStrategy, setActiveStrategy] = useState<number>(0);
  const [editingTabIndex, setEditingTabIndex] = useState<number | null>(null);
  const [editingTabName, setEditingTabName] = useState<string>('');

  // Current strategy's positions (derived)
  const positions = strategyPositions[activeStrategy] ?? [];
  // Use useCallback so this function is stable — reads activeStrategyRef.current at call time
  // to always target the currently active tab, even inside stale useCallback closures.
  const setPositions = useCallback((updater: Position[] | ((prev: Position[]) => Position[])) => {
    setStrategyPositions(prev => {
      const idx = activeStrategyRef.current;
      const next = [...prev];
      next[idx] = typeof updater === 'function' ? updater(next[idx] ?? []) : updater;
      return next;
    });
  }, []);

  const [showGreeks, setShowGreeks] = useState(false);
  const [showOrderDialog, setShowOrderDialog] = useState(false);
  const [orderDialogData, setOrderDialogData] = useState<typeof orderData>(null);
  const [lotSize, setLotSize] = useState<number>(1);
  const [totalQty, setTotalQty] = useState<number>(1); // lotSize * contractSize, used for P&L
  const [entryPrice, setEntryPrice] = useState<number>(0);
  const [dialogSpotPrice, setDialogSpotPrice] = useState<number>(0); // Spot index price shown/entered in order dialog
  const [entryDate, setEntryDate] = useState<string>('');
  const [entryTime, setEntryTime] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [position, setPosition] = useState({ x: 100, y: 100 });
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [size, setSize] = useState({ width: 1100, height: 650 });
  const [isResizing, setIsResizing] = useState<string | null>(null);
  const [resizeStart, setResizeStart] = useState({ x: 0, y: 0, width: 0, height: 0 });

  // Global TP / SL — per-tab arrays so all tabs run independently in background
  const [globalTPDraft, setGlobalTPDraft] = useState<string>('');
  const [globalSLDraft, setGlobalSLDraft] = useState<string>('');
  // Per-tab TP / SL confirmed values
  const [tabTP, setTabTP] = useState<number[]>(
    Array.from({ length: INITIAL_STRATEGY_COUNT }, () => 0)
  );
  const [tabSL, setTabSL] = useState<number[]>(
    Array.from({ length: INITIAL_STRATEGY_COUNT }, () => 0)
  );
  // Per-tab triggered state (for in-tab banner on active tab)
  const [tabTpslTriggered, setTabTpslTriggered] = useState<('TP' | 'SL' | null)[]>(
    Array.from({ length: INITIAL_STRATEGY_COUNT }, () => null)
  );
  // Per-tab timestamp of when TP/SL fired (milliseconds) — for chart markers
  const [tabTpslTriggeredAt, setTabTpslTriggeredAt] = useState<(number | null)[]>(
    Array.from({ length: INITIAL_STRATEGY_COUNT }, () => null)
  );
  // Per-tab spot price at exit (when TP/SL fires)
  const [tabExitSpotPrice, setTabExitSpotPrice] = useState<(number | null)[]>(
    Array.from({ length: INITIAL_STRATEGY_COUNT }, () => null)
  );
  // Per-tab frozen flag and triggered guard — stored in refs so LTP effect can read without re-running
  const tabFrozenRef = useRef<boolean[]>(Array.from({ length: INITIAL_STRATEGY_COUNT }, () => false));
  const tabTpslTriggeredRef = useRef<('TP' | 'SL' | null)[]>(Array.from({ length: INITIAL_STRATEGY_COUNT }, () => null));

  // Notification queue for background tab alerts
  const [bgNotifications, setBgNotifications] = useState<{ id: number; tabIdx: number; tabName: string; kind: 'TP' | 'SL'; pnl: number }[]>([]);
  const bgNotifIdRef = useRef(0);

  // ── Toast notification system ─────────────────────────────────────────────
  type ToastKind = 'buy' | 'sell' | 'delete' | 'target_set' | 'target_clear' | 'sl_set' | 'sl_clear' | 'info' | 'tp_hit' | 'sl_hit';
  interface Toast { id: number; kind: ToastKind; title: string; sub: string; exiting: boolean; pnl?: number; tabName?: string; }
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastIdRef = useRef(0);

  const pushToast = useCallback((kind: ToastKind, title: string, sub: string, extra?: { pnl?: number; tabName?: string }) => {
    const id = ++toastIdRef.current;
    const duration = (kind === 'tp_hit' || kind === 'sl_hit') ? 5800 : 2800;
    const removeDuration = duration + 400;
    setToasts(prev => [...prev, { id, kind, title, sub, exiting: false, ...extra }]);
    setTimeout(() => setToasts(prev => prev.map(t => t.id === id ? { ...t, exiting: true } : t)), duration);
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), removeDuration);
  }, []);

  // Convenience accessors for the active tab
  const activeTP = tabTP[activeStrategy] ?? 0;
  const activeSL = tabSL[activeStrategy] ?? 0;
  const tpslTriggered = tabTpslTriggered[activeStrategy] ?? null;

  const setActiveTP = (v: number) => setTabTP(prev => { const next = [...prev]; next[activeStrategy] = v; return next; });
  const setActiveSL = (v: number) => setTabSL(prev => { const next = [...prev]; next[activeStrategy] = v; return next; });
  const setTpslTriggered = (v: 'TP' | 'SL' | null) => {
    setTabTpslTriggered(prev => { const next = [...prev]; next[activeStrategy] = v; return next; });
    if (v === null) {
      setTabTpslTriggeredAt(prev => { const next = [...prev]; next[activeStrategy] = null; return next; });
      setTabExitSpotPrice(prev => { const next = [...prev]; next[activeStrategy] = null; return next; });
      onExitEvent?.(null);
    }
  };
  const activeTpslTriggeredAt = tabTpslTriggeredAt[activeStrategy] ?? null;
  const activeExitSpotPrice = tabExitSpotPrice[activeStrategy] ?? null;

  // Keep a ref to activeStrategy so effects that shouldn't re-run on tab changes
  // can still read the latest value (avoids stale closure)
  const activeStrategyRef = useRef<number>(activeStrategy);
  useEffect(() => { activeStrategyRef.current = activeStrategy; }, [activeStrategy]);

  // Sync TP/SL draft inputs when switching tabs
  const prevActiveStrategyRef = useRef<number>(activeStrategy);
  useEffect(() => {
    if (prevActiveStrategyRef.current !== activeStrategy) {
      prevActiveStrategyRef.current = activeStrategy;
      // Reload draft fields from the new tab's stored values (don't reset to blank)
      setGlobalTPDraft(tabTP[activeStrategy] > 0 ? String(tabTP[activeStrategy]) : '');
      setGlobalSLDraft(tabSL[activeStrategy] > 0 ? String(tabSL[activeStrategy]) : '');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStrategy]);

  // Grow per-tab arrays when tabs are added
  useEffect(() => {
    const n = strategyNames.length;
    setTabTP(prev => { if (prev.length >= n) return prev; return [...prev, ...Array(n - prev.length).fill(0)]; });
    setTabSL(prev => { if (prev.length >= n) return prev; return [...prev, ...Array(n - prev.length).fill(0)]; });
    setTabTpslTriggered(prev => { if (prev.length >= n) return prev; return [...prev, ...Array(n - prev.length).fill(null)]; });
    setTabTpslTriggeredAt(prev => { if (prev.length >= n) return prev; return [...prev, ...Array(n - prev.length).fill(null)]; });
    setTabExitSpotPrice(prev => { if (prev.length >= n) return prev; return [...prev, ...Array(n - prev.length).fill(null)]; });
    if (tabFrozenRef.current.length < n) tabFrozenRef.current = [...tabFrozenRef.current, ...Array(n - tabFrozenRef.current.length).fill(false)];
    if (tabTpslTriggeredRef.current.length < n) tabTpslTriggeredRef.current = [...tabTpslTriggeredRef.current, ...Array(n - tabTpslTriggeredRef.current.length).fill(null)];
  }, [strategyNames.length]);

  // Report strategy count to parent whenever tabs are added/removed
  useEffect(() => {
    onStrategyCountChange?.(strategyNames.length);
  }, [strategyNames.length, onStrategyCountChange]);

  // Tick counter — incremented by wsManager subscription to trigger P&L re-renders.
  // Using a counter avoids pulling the full Map into React state.
  const [tickCount, setTickCount] = useState(0);

  // Load strategy positions + names from localStorage on mount
  useEffect(() => {
    const savedData = localStorage.getItem('mtm-analyzer-strategy-data');
    if (savedData) {
      try {
        const parsed = JSON.parse(savedData);
        if (parsed.positions && Array.isArray(parsed.positions)) {
          setStrategyPositions(parsed.positions);
        }
        if (parsed.names && Array.isArray(parsed.names)) {
          setStrategyNames(parsed.names);
        }
        if (parsed.tabTP && Array.isArray(parsed.tabTP)) {
          setTabTP(parsed.tabTP);
          setGlobalTPDraft(parsed.tabTP[0] > 0 ? String(parsed.tabTP[0]) : '');
        }
        if (parsed.tabSL && Array.isArray(parsed.tabSL)) {
          setTabSL(parsed.tabSL);
          setGlobalSLDraft(parsed.tabSL[0] > 0 ? String(parsed.tabSL[0]) : '');
        }
        if (parsed.tabTpslTriggered && Array.isArray(parsed.tabTpslTriggered)) {
          setTabTpslTriggered(parsed.tabTpslTriggered);
          tabTpslTriggeredRef.current = [...parsed.tabTpslTriggered];
        }
        if (parsed.tabTpslTriggeredAt && Array.isArray(parsed.tabTpslTriggeredAt)) {
          setTabTpslTriggeredAt(parsed.tabTpslTriggeredAt);
        }
        if (parsed.tabFrozen && Array.isArray(parsed.tabFrozen)) {
          tabFrozenRef.current = [...parsed.tabFrozen];
        }
      } catch {
        // fallback: try legacy single-strategy format
        const legacy = localStorage.getItem('mtm-analyzer-positions');
        if (legacy) {
          try {
            const legacyPositions = JSON.parse(legacy);
            if (Array.isArray(legacyPositions) && legacyPositions.length > 0) {
              setStrategyPositions(prev => {
                const next = [...prev];
                next[0] = legacyPositions;
                return next;
              });
            }
          } catch { /* ignore */ }
        }
      }
    }
  }, []);

  // After mount, re-notify parent of any persisted exit events so embedded chart restores markers.
  // Read directly from localStorage because useState setters from the restore effect above
  // are batched and won't be reflected until the next render — reading state here would
  // still see the initial (empty) values.
  useEffect(() => {
    try {
      const savedData = localStorage.getItem('mtm-analyzer-strategy-data');
      if (!savedData) return;
      const parsed = JSON.parse(savedData);
      const triggered: (string | null)[] = parsed.tabTpslTriggered ?? [];
      const triggeredAt: (number | null)[] = parsed.tabTpslTriggeredAt ?? [];
      const slValues: (number | null)[] = parsed.tabSL ?? [];
      triggered.forEach((kind, tabIdx) => {
        const ts = triggeredAt[tabIdx];
        if (kind && ts) {
          const slAmt = slValues[tabIdx] ?? 0;
          onExitEvent?.({ tabIdx, timestamp: ts, kind: kind === 'TP' ? 'target' : 'sl', ...(kind === 'SL' && slAmt > 0 ? { slAmount: slAmt } : {}) });
        }
      });
    } catch { /* ignore */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // run once on mount only

  // Sync all strategy positions + TP/SL + exit state to localStorage
  useEffect(() => {
    const hasAny = strategyPositions.some(sp => sp.length > 0);
    if (hasAny) {
      localStorage.setItem('mtm-analyzer-strategy-data', JSON.stringify({
        positions: strategyPositions,
        names: strategyNames,
        tabTP,
        tabSL,
        tabTpslTriggered,
        tabTpslTriggeredAt,
        tabFrozen: tabFrozenRef.current,
      }));
    } else {
      localStorage.removeItem('mtm-analyzer-strategy-data');
    }
    if (onPositionsChange) {
      onPositionsChange(positions);
    }
    onAllPositionsChange?.(strategyPositions.flat());
    onAllStrategiesChange?.(
      strategyPositions
        .map((pos, i) => ({ name: strategyNames[i] ?? `Strategy ${i + 1}`, positions: pos }))
        .filter(s => s.positions.length > 0)
    );
    if (onStrategyNameChange) {
      onStrategyNameChange(strategyNames[activeStrategy] ?? '');
    }
    onActiveStrategyChange?.(activeStrategy);
  }, [strategyPositions, strategyNames, tabTP, tabSL, tabTpslTriggered, tabTpslTriggeredAt, activeStrategy, onPositionsChange, onAllPositionsChange, onAllStrategiesChange, onStrategyNameChange, onActiveStrategyChange]);

  // Show order dialog when orderData prop changes
  useEffect(() => {
    if (orderData && isOpen) {
      setOrderDialogData(orderData);
      setShowOrderDialog(true);
      setEntryPrice(orderData.ltp);
      // Pre-fill spot price using keys already subscribed by parent RatioSpreadAnalyzer
      const spotFromParent = spotInstrumentKeys
        .map(k => wsManager.get(k)?.ltp ?? 0)
        .find(v => v > 0) ?? 0;
      // Fallback to SPOT_KEY_MAP if parent keys not provided
      const fallbackKey = SPOT_KEY_MAP[orderData.instrument.toUpperCase()];
      const spotLtp = spotFromParent > 0 ? spotFromParent : (fallbackKey ? (wsManager.get(fallbackKey)?.ltp ?? 0) : 0);
      setDialogSpotPrice(spotLtp);
      if (orderData.defaultLotSize && orderData.defaultLotSize > 0) {
        setLotSize(orderData.defaultLotSize);
      }
      if (orderData.defaultTotalQty && orderData.defaultTotalQty > 0) {
        setTotalQty(orderData.defaultTotalQty);
      } else if (orderData.defaultLotSize && orderData.defaultLotSize > 0) {
        setTotalQty(orderData.defaultLotSize); // fallback: use lotSize if no totalQty provided
      }

      // Set default date and time to now
      const now = new Date();
      const dateStr = now.toISOString().split('T')[0]; // YYYY-MM-DD
      const timeStr = now.toTimeString().slice(0, 5); // HH:MM
      setEntryDate(dateStr);
      setEntryTime(timeStr);

      // Notify parent that orderData has been processed
      if (onOrderProcessed) {
        onOrderProcessed();
      }
    }
  }, [orderData, isOpen, onOrderProcessed]);

  // Append positions pushed in from outside (e.g. basket execute)
  const lastConsumedExternalRef = useRef<typeof externalPositions>(null);
  const tabsScrollRef = useRef<HTMLDivElement>(null);

  // 60fps smooth scroll for the main grid container
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    let targetY = el.scrollTop;
    let currentY = el.scrollTop;
    let rafId: number | null = null;

    const animate = () => {
      const diff = targetY - currentY;
      if (Math.abs(diff) < 0.5) {
        currentY = targetY;
        el.scrollTop = currentY;
        rafId = null;
        return;
      }
      currentY += diff * 0.12; // easing factor — lower = smoother/slower
      el.scrollTop = currentY;
      rafId = requestAnimationFrame(animate);
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      targetY = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, targetY + e.deltaY));
      if (rafId === null) {
        rafId = requestAnimationFrame(animate);
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);
  useEffect(() => {
    if (!externalPositions || externalPositions.positions.length === 0) return;
    if (externalPositions === lastConsumedExternalRef.current) return;
    lastConsumedExternalRef.current = externalPositions;
    onExternalPositionsConsumed?.();

    const { positions: incoming, strategyIndex } = externalPositions;
    // -1 means "current active tab" — use ref to avoid stale closure
    const targetIdx = strategyIndex === -1 ? activeStrategyRef.current : strategyIndex;

    setStrategyPositions(prev => {
      const next = [...prev];
      // Auto-create new tabs if strategyIndex exceeds current count
      while (next.length <= targetIdx) {
        next.push([]);
      }
      next[targetIdx] = [...(next[targetIdx] ?? []), ...incoming];
      return next;
    });

    // Auto-create names if needed
    setStrategyNames(prev => {
      if (targetIdx < prev.length) return prev;
      const next = [...prev];
      while (next.length <= targetIdx) {
        next.push(`Strategy ${next.length + 1}`);
      }
      return next;
    });

    // Always switch to the target tab so the user sees where positions landed
    setActiveStrategy(targetIdx);

    // Fire a toast for each position added from outside
    incoming.forEach(pos => {
      const kind = pos.transactionType === 'BUY' ? 'buy' : 'sell';
      const title = `${pos.transactionType} Order Added`;
      const sub = `${pos.instrument} ${pos.strike}${pos.optionType}  ·  ${pos.lotSize} lot${pos.lotSize !== 1 ? 's' : ''}  @  ₹${pos.entryLTP}`;
      pushToast(kind, title, sub);
    });
  }, [externalPositions, pushToast]);

  // Estimate pixel width for a text string at 13px Inter (avg ~7.5px/char) + 16px padding
  const measureText = useCallback((text: string, minWidth: number): number => {
    return Math.max(minWidth, Math.ceil(text.length * 7.5) + 16);
  }, []);

  // Compute auto-widths for normal columns based on actual position data
  const columns: GridColumn[] = useMemo(() => {
    const pw = (id: string, title: string, minW: number): number => {
      let maxW = measureText(title, minW);
      positions.forEach(pos => {
        let val = '';
        if (id === 'instrument') val = pos.instrument;
        else if (id === 'strike') val = pos.strike.toString();
        else if (id === 'lotSize') val = pos.lotSize.toString();
        else if (id === 'expiry') val = pos.expiry;
        else if (id === 'optionType') val = pos.optionType;
        else if (id === 'transactionType') val = pos.transactionType;
        else if (id === 'entryPrice') val = pos.entryLTP.toFixed(2);
        else if (id === 'entrySpot') val = pos.entrySpotPrice ? pos.entrySpotPrice.toFixed(2) : '';
        else if (id === 'entryDate') val = new Date(pos.entryDateTime).toLocaleDateString('en-IN');
        else if (id === 'entryTime') val = new Date(pos.entryDateTime).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
        else if (id === 'currentLTP') val = pos.currentLTP.toFixed(2);
        else if (id === 'pnl') val = (pos.pnl >= 0 ? '+₹' : '-₹') + Math.abs(pos.pnl).toFixed(2);
        maxW = Math.max(maxW, measureText(val, minW));
      });
      return maxW;
    };
    return [
      { id: 'instrument', title: 'Inst', width: pw('instrument', 'Inst', 70) },
      { id: 'strike', title: 'Strike', width: pw('strike', 'Strike', 65) },
      { id: 'lotSize', title: 'Lot', width: pw('lotSize', 'Lot', 45) },
      { id: 'expiry', title: 'Expiry', width: pw('expiry', 'Expiry', 85) },
      { id: 'optionType', title: 'Type', width: pw('optionType', 'Type', 45) },
      { id: 'transactionType', title: 'B/S', width: pw('transactionType', 'B/S', 45) },
      { id: 'entryPrice', title: 'Entry ₹', width: pw('entryPrice', 'Entry ₹', 75) },
      { id: 'entrySpot', title: 'Spot @Entry', width: pw('entrySpot', 'Spot @Entry', 88) },
      { id: 'entryDate', title: 'Entry Date', width: pw('entryDate', 'Entry Date', 90) },
      { id: 'entryTime', title: 'Time', width: pw('entryTime', 'Time', 70) },
      { id: 'currentLTP', title: 'Current ₹', width: pw('currentLTP', 'Current ₹', 80) },
      { id: 'pnl', title: 'P&L', width: pw('pnl', 'P&L', 90) },
      { id: 'delete', title: '', width: 45 },
    ];
  }, [positions, measureText]);

  // Compute auto-widths for Greeks columns based on position data only (not live ticks to avoid flickering)
  const greeksColumns: GridColumn[] = useMemo(() => {
    const pw = (id: string, title: string, minW: number, group?: string): GridColumn => {
      let maxW = measureText(title, minW);
      positions.forEach(pos => {
        let val = '';
        if (id === 'instrument') val = pos.instrument;
        else if (id === 'strike') val = pos.strike.toString();
        else if (id === 'lotSize') val = pos.lotSize.toString();
        else if (id === 'optionType') val = pos.optionType;
        else if (id === 'transactionType') val = pos.transactionType;
        else if (id === 'entryPrice') val = pos.entryLTP.toFixed(2);
        else if (id === 'currentLTP') val = pos.currentLTP.toFixed(2);
        else if (id === 'pnl') val = (pos.pnl >= 0 ? '+' : '') + pos.pnl.toFixed(2);
        else if (id === 'deltaEntry') val = pos.entryDelta !== undefined ? pos.entryDelta.toFixed(3) : '';
        else if (id === 'thetaEntry') val = pos.entryTheta !== undefined ? pos.entryTheta.toFixed(2) : '';
        else if (id === 'vegaEntry') val = pos.entryVega !== undefined ? pos.entryVega.toFixed(2) : '';
        else if (id === 'ivEntry') val = pos.entryIV !== undefined ? pos.entryIV.toFixed(2) + '%' : '';
        else if (id === 'gammaEntry') val = pos.entryGamma !== undefined ? pos.entryGamma.toFixed(4) : '';
        const w = measureText(val, minW);
        if (w > maxW) maxW = w;
      });
      return group ? { id, title, width: maxW, group } : { id, title, width: maxW };
    };
    return [
      pw('instrument', 'Inst', 55),
      pw('strike', 'Strike', 62),
      pw('lotSize', 'Lot', 38),
      pw('optionType', 'Type', 38),
      pw('transactionType', 'B/S', 38),
      pw('entryPrice', 'Entry ₹', 70),
      pw('currentLTP', 'LTP ₹', 65),
      pw('pnl', 'MTM', 70),
      pw('deltaEntry',   'Δ Entry',   62, 'Delta'),
      pw('deltaCurrent', 'Δ Current', 68, 'Delta'),
      pw('deltaDiff',    'Δ Chg',     60, 'Delta'),
      pw('thetaEntry',   'Θ Entry',   62, 'Theta'),
      pw('thetaCurrent', 'Θ Current', 68, 'Theta'),
      pw('thetaDiff',    'Θ Chg',     60, 'Theta'),
      pw('vegaEntry',    'V Entry',   62, 'Vega'),
      pw('vegaCurrent',  'V Current', 68, 'Vega'),
      pw('vegaDiff',     'V Chg',     60, 'Vega'),
      pw('ivEntry',      'IV Entry',  62, 'IV'),
      pw('ivCurrent',    'IV Current',68, 'IV'),
      pw('ivDiff',       'IV Chg',    60, 'IV'),
      pw('gammaEntry',   'Γ Entry',   66, 'Gamma'),
      pw('gammaCurrent', 'Γ Current', 72, 'Gamma'),
      pw('gammaDiff',    'Γ Chg',     62, 'Gamma'),
    ];
  }, [positions, measureText]);

  // Helper: resolve LTP for a single position directly from wsManager (no React state dependency)
  const resolveLTP = useCallback((position: Position): number => {
    const exactData = wsManager.get(position.instrumentKey);
    if (exactData && exactData.ltp && exactData.ltp > 0) return exactData.ltp;
    // Fallback fuzzy search through all cached keys
    let found = position.currentLTP;
    const strikeStr = position.strike.toString();
    const optionType = position.optionType;
    const instrumentName = position.instrument.toUpperCase();
    wsManager.snapshot().forEach((data, key) => {
      if (found !== position.currentLTP) return;
      if (key.includes('NSE_INDEX') || key.includes('BSE_INDEX')) return;
      if (key.includes(strikeStr) && key.includes(` ${optionType} `) && key.toUpperCase().includes(instrumentName)) {
        if (data.ltp && data.ltp > 0) found = data.ltp;
      }
    });
    return found;
  }, []); // stable — reads from wsManager singleton directly

  // Subscribe to wsManager ticks for all position keys — increment tickCount to trigger P&L update.
  // Effect re-registers whenever positions change (new keys added/removed).
  const allPositionKeysStr = useMemo(() => {
    const keys = new Set<string>();
    strategyPositions.forEach(tab => tab.forEach(p => keys.add(p.instrumentKey)));
    return [...keys].sort().join(',');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strategyPositions]);

  useEffect(() => {
    if (!allPositionKeysStr) return;
    const keys = allPositionKeysStr.split(',').filter(Boolean);
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubs = keys.map(key =>
      wsManager.subscribe(key, () => {
        if (!debounceTimer) {
          debounceTimer = setTimeout(() => {
            debounceTimer = null;
            setTickCount(c => c + 1);
          }, 50);
        }
      })
    );
    return () => {
      unsubs.forEach(u => u());
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [allPositionKeysStr]);

  // Update LTP + P&L for ALL strategy tabs every tick
  useEffect(() => {
    if (wsManager.snapshot().size === 0) return;
    setStrategyPositions(prev => {
      let anyTabChanged = false;
      const nextAll = prev.map((tabPositions, tabIdx) => {
        if (tabPositions.length === 0) return tabPositions;
        if (tabFrozenRef.current[tabIdx]) return tabPositions; // frozen by TP/SL
        let tabChanged = false;
        const updated = tabPositions.map(position => {
          const currentLTP = resolveLTP(position);
          const qty = position.totalQty || position.lotSize;
          const pnl = position.transactionType === 'BUY'
            ? (currentLTP - position.entryLTP) * qty
            : (position.entryLTP - currentLTP) * qty;
          if (currentLTP !== position.currentLTP || pnl !== position.pnl) {
            tabChanged = true;
            return { ...position, currentLTP, pnl };
          }
          return position;
        });
        if (tabChanged) anyTabChanged = true;
        return tabChanged ? updated : tabPositions;
      });
      return anyTabChanged ? nextAll : prev;
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickCount, resolveLTP]);

  // Monitor ALL tabs for TP/SL hits — runs even when a tab is in the background
  useEffect(() => {
    strategyPositions.forEach((tabPositions, tabIdx) => {
      if (tabTpslTriggeredRef.current[tabIdx]) return; // already fired for this tab
      if (tabPositions.length === 0) return;
      const tp = tabTP[tabIdx] ?? 0;
      const sl = tabSL[tabIdx] ?? 0;
      if (tp <= 0 && sl <= 0) return;

      const currentPnL = tabPositions.reduce((sum, p) => sum + p.pnl, 0);
      let kind: 'TP' | 'SL' | null = null;
      if (tp > 0 && currentPnL >= tp) kind = 'TP';
      else if (sl > 0 && currentPnL <= -sl) kind = 'SL';
      if (!kind) return;

      // Mark this tab as triggered + frozen
      tabTpslTriggeredRef.current[tabIdx] = kind;
      tabFrozenRef.current[tabIdx] = true;
      const firedAt = Date.now();
      setTabTpslTriggered(prev => { const next = [...prev]; next[tabIdx] = kind; return next; });
      setTabTpslTriggeredAt(prev => { const next = [...prev]; next[tabIdx] = firedAt; return next; });
      onExitEvent?.({ tabIdx, timestamp: firedAt, kind: kind === 'TP' ? 'target' : 'sl', ...(kind === 'SL' && sl > 0 ? { slAmount: sl } : {}) });
      // Capture spot price at exit moment — prefer keys already subscribed by parent
      const exitSpotFromParent = spotInstrumentKeys.map(k => wsManager.get(k)?.ltp ?? 0).find(v => v > 0) ?? 0;
      const exitInstrument = tabPositions[0]?.instrument?.toUpperCase();
      const exitFallbackKey = exitInstrument ? SPOT_KEY_MAP[exitInstrument] : undefined;
      const exitSpot = exitSpotFromParent > 0 ? exitSpotFromParent : (exitFallbackKey ? (wsManager.get(exitFallbackKey)?.ltp ?? null) : null);
      if (exitSpot) setTabExitSpotPrice(prev => { const next = [...prev]; next[tabIdx] = exitSpot; return next; });

      // Fire a top alert toast for every tab hit (active or background)
      const hitTabName = strategyNames[tabIdx] ?? `Strategy ${tabIdx + 1}`;
      if (kind === 'TP') {
        pushToast('tp_hit', 'Target Hit!', hitTabName, { pnl: currentPnL, tabName: hitTabName });
      } else {
        pushToast('sl_hit', 'Stop Loss Triggered', hitTabName, { pnl: currentPnL, tabName: hitTabName });
      }
      // If it's a background tab, also push inline notification so user can switch
      if (tabIdx !== activeStrategyRef.current) {
        setBgNotifications(prev => [...prev, {
          id: ++bgNotifIdRef.current,
          tabIdx,
          tabName: hitTabName,
          kind,
          pnl: currentPnL,
        }]);
      }
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strategyPositions, tabTP, tabSL]);

  // Handle Buy Order
  const handleBuyOrder = useCallback(() => {
    if (!orderDialogData || lotSize <= 0 || entryPrice <= 0) return;

    // Convert entry date and time to timestamp
    const entryDateTime = new Date(`${entryDate}T${entryTime}`).getTime();

    console.log('MTMAnalyzer - Creating BUY position with instrumentKey:', orderDialogData.instrumentKey);
    console.log('MTMAnalyzer - Order data:', orderDialogData);
    console.log('MTMAnalyzer - Entry DateTime:', new Date(entryDateTime).toLocaleString());

    const md = wsManager.get(orderDialogData.instrumentKey);
    const liveLTPBuy = md?.ltp ?? entryPrice;
    const newPosition: Position = {
      id: `${Date.now()}-${Math.random()}`,
      instrument: orderDialogData.instrument,
      instrumentKey: orderDialogData.instrumentKey,
      strike: orderDialogData.strike,
      lotSize: lotSize,
      totalQty: totalQty,
      expiry: orderDialogData.expiry,
      optionType: orderDialogData.optionType as 'CE' | 'PE',
      transactionType: 'BUY',
      entryLTP: entryPrice,
      currentLTP: liveLTPBuy,
      pnl: (liveLTPBuy - entryPrice) * totalQty,
      entryDateTime: entryDateTime,
      entrySpotPrice: dialogSpotPrice > 0 ? dialogSpotPrice : undefined,
      entryDelta: md?.delta || undefined,
      entryGamma: md?.gamma || undefined,
      entryTheta: md?.theta || undefined,
      entryVega: md?.vega || undefined,
      entryIV: md?.iv || undefined,
    };

    console.log('MTMAnalyzer - New position created:', newPosition);

    setPositions(prev => [...prev, newPosition]);
    setShowOrderDialog(false);
    setOrderDialogData(null);
    setLotSize(1);
    setTotalQty(1);
    setEntryPrice(0);
    setDialogSpotPrice(0);
    pushToast('buy', 'BUY Order Placed',
      `${orderDialogData.instrument} ${orderDialogData.strike}${orderDialogData.optionType}  ·  ${lotSize} lot${lotSize !== 1 ? 's' : ''}  @  ₹${entryPrice}`
    );
  }, [orderDialogData, lotSize, totalQty, entryPrice, dialogSpotPrice, entryDate, entryTime, pushToast]);

  // Handle Sell Order
  const handleSellOrder = useCallback(() => {
    if (!orderDialogData || lotSize <= 0 || entryPrice <= 0) return;

    // Convert entry date and time to timestamp
    const entryDateTime = new Date(`${entryDate}T${entryTime}`).getTime();

    console.log('MTMAnalyzer - Creating SELL position with instrumentKey:', orderDialogData.instrumentKey);
    console.log('MTMAnalyzer - Order data:', orderDialogData);
    console.log('MTMAnalyzer - Entry DateTime:', new Date(entryDateTime).toLocaleString());

    const md = wsManager.get(orderDialogData.instrumentKey);
    const liveLTPSell = md?.ltp ?? entryPrice;
    const newPosition: Position = {
      id: `${Date.now()}-${Math.random()}`,
      instrument: orderDialogData.instrument,
      instrumentKey: orderDialogData.instrumentKey,
      strike: orderDialogData.strike,
      lotSize: lotSize,
      totalQty: totalQty,
      expiry: orderDialogData.expiry,
      optionType: orderDialogData.optionType as 'CE' | 'PE',
      transactionType: 'SELL',
      entryLTP: entryPrice,
      currentLTP: liveLTPSell,
      pnl: (entryPrice - liveLTPSell) * totalQty,
      entryDateTime: entryDateTime,
      entrySpotPrice: dialogSpotPrice > 0 ? dialogSpotPrice : undefined,
      entryDelta: md?.delta || undefined,
      entryGamma: md?.gamma || undefined,
      entryTheta: md?.theta || undefined,
      entryVega: md?.vega || undefined,
      entryIV: md?.iv || undefined,
    };

    console.log('MTMAnalyzer - New position created:', newPosition);

    setPositions(prev => [...prev, newPosition]);
    setShowOrderDialog(false);
    setOrderDialogData(null);
    setLotSize(1);
    setTotalQty(1);
    setEntryPrice(0);
    setDialogSpotPrice(0);
    pushToast('sell', 'SELL Order Placed',
      `${orderDialogData.instrument} ${orderDialogData.strike}${orderDialogData.optionType}  ·  ${lotSize} lot${lotSize !== 1 ? 's' : ''}  @  ₹${entryPrice}`
    );
  }, [orderDialogData, lotSize, totalQty, entryPrice, dialogSpotPrice, entryDate, entryTime, pushToast]);

  // Handle Delete Position
  const handleDeletePosition = useCallback((positionId: string) => {
    setPositions(prev => {
      const pos = prev.find(p => p.id === positionId);
      if (pos) pushToast('delete', 'Position Removed',
        `${pos.instrument} ${pos.strike}${pos.optionType}  ·  ${pos.transactionType}`
      );
      return prev.filter(p => p.id !== positionId);
    });
  }, [pushToast]);

  // Group positions by instrument and calculate P&L per group
  const groupedPositions = useMemo(() => {
    const groups: { [key: string]: Position[] } = {};

    positions.forEach(position => {
      const instrumentName = position.instrument;
      if (!groups[instrumentName]) {
        groups[instrumentName] = [];
      }
      groups[instrumentName].push(position);
    });

    return groups;
  }, [positions]);

  // Calculate positional greeks totals per instrument group
  const groupPositionalGreeks = useMemo(() => {
    const result: { [instrument: string]: {
      delta: number; theta: number; vega: number; gamma: number; iv: number; ivCount: number;
      entryDelta: number; entryTheta: number; entryVega: number; entryGamma: number; entryIV: number; entryIvCount: number;
    } } = {};

    Object.entries(groupedPositions).forEach(([instrument, groupPositions]) => {
      let totalDelta = 0, totalTheta = 0, totalVega = 0, totalGamma = 0, totalIV = 0, ivCount = 0;
      let totalEntryDelta = 0, totalEntryTheta = 0, totalEntryVega = 0, totalEntryGamma = 0, totalEntryIV = 0, entryIvCount = 0;

      groupPositions.forEach(pos => {
        const isSell = pos.transactionType === 'SELL';
        const qty = pos.lotSize;

        // Current greeks from live market data
        const liveData = wsManager.get(pos.instrumentKey);
        if (liveData) {
          const rawDelta = liveData.delta || 0;
          totalDelta += (isSell ? -1 : 1) * rawDelta * qty;
          const rawTheta = liveData.theta || 0;
          totalTheta += (isSell ? Math.abs(rawTheta) : -Math.abs(rawTheta)) * qty;
          const rawVega = liveData.vega || 0;
          totalVega += (isSell ? -Math.abs(rawVega) : Math.abs(rawVega)) * qty;
          const rawGamma = liveData.gamma || 0;
          totalGamma += (isSell ? -Math.abs(rawGamma) : Math.abs(rawGamma)) * qty;
          const iv = liveData.iv || 0;
          if (iv > 0) { totalIV += iv; ivCount++; }
        }

        // Entry greeks from stored position data
        if (pos.entryDelta !== undefined) totalEntryDelta += (isSell ? -1 : 1) * pos.entryDelta * qty;
        if (pos.entryTheta !== undefined) totalEntryTheta += (isSell ? Math.abs(pos.entryTheta) : -Math.abs(pos.entryTheta)) * qty;
        if (pos.entryVega !== undefined) totalEntryVega += (isSell ? -Math.abs(pos.entryVega) : Math.abs(pos.entryVega)) * qty;
        if (pos.entryGamma !== undefined) totalEntryGamma += (isSell ? -Math.abs(pos.entryGamma) : Math.abs(pos.entryGamma)) * qty;
        if (pos.entryIV !== undefined && pos.entryIV > 0) { totalEntryIV += pos.entryIV; entryIvCount++; }
      });

      result[instrument] = {
        delta: totalDelta, theta: totalTheta, vega: totalVega, gamma: totalGamma,
        iv: ivCount > 0 ? totalIV / ivCount : 0, ivCount,
        entryDelta: totalEntryDelta, entryTheta: totalEntryTheta, entryVega: totalEntryVega, entryGamma: totalEntryGamma,
        entryIV: entryIvCount > 0 ? totalEntryIV / entryIvCount : 0, entryIvCount,
      };
    });

    return result;
  }, [groupedPositions, tickCount]);

  // Calculate P&L for each group
  const groupPnLs = useMemo(() => {
    const pnls: { [key: string]: number } = {};

    Object.entries(groupedPositions).forEach(([instrument, positions]) => {
      pnls[instrument] = positions.reduce((sum, pos) => sum + pos.pnl, 0);
    });

    return pnls;
  }, [groupedPositions]);

  // Calculate portfolio greeks (sum of all positional greeks across all instruments)
  const portfolioGreeks = useMemo(() => {
    let delta = 0, theta = 0, vega = 0, gamma = 0, ivSum = 0, ivCount = 0;
    let entryDelta = 0, entryTheta = 0, entryVega = 0, entryGamma = 0, entryIvSum = 0, entryIvCount = 0;
    Object.values(groupPositionalGreeks).forEach(pg => {
      delta += pg.delta;
      theta += pg.theta;
      vega += pg.vega;
      gamma += pg.gamma;
      if (pg.ivCount > 0) { ivSum += pg.iv * pg.ivCount; ivCount += pg.ivCount; }
      entryDelta += pg.entryDelta;
      entryTheta += pg.entryTheta;
      entryVega += pg.entryVega;
      entryGamma += pg.entryGamma;
      if (pg.entryIvCount > 0) { entryIvSum += pg.entryIV * pg.entryIvCount; entryIvCount += pg.entryIvCount; }
    });
    return {
      delta, theta, vega, gamma, iv: ivCount > 0 ? ivSum / ivCount : 0,
      entryDelta, entryTheta, entryVega, entryGamma, entryIV: entryIvCount > 0 ? entryIvSum / entryIvCount : 0,
    };
  }, [groupPositionalGreeks]);

  // Calculate total P&L
  const totalPnL = useMemo(() => {
    return positions.reduce((sum, pos) => sum + pos.pnl, 0);
  }, [positions]);

  // Margin state for active strategy positions — manual refresh only
  const [posMargin, setPosMargin] = useState<MarginResult | null>(null);
  const [posMarginLoading, setPosMarginLoading] = useState(false);

  const refreshMargin = useCallback(async () => {
    if (positions.length === 0) return;
    setPosMarginLoading(true);
    const asItems = positions.map(p => ({
      id: p.id,
      instrument: p.instrument,
      instrumentKey: p.instrumentKey,
      strike: p.strike,
      optionType: p.optionType,
      expiry: p.expiry,
      transactionType: p.transactionType,
      lotSize: Math.round(p.totalQty / (p.lotSize || 1)),
      lots: p.lotSize,
      price: p.currentLTP,
      orderType: 'MARKET' as const,
      status: 'PENDING' as const,
    }));
    const result = await fetchMargin(asItems);
    setPosMargin(result);
    setPosMarginLoading(false);
  }, [positions]);

  // Download: P&L CSV + chart PNG in a named folder (via sequential <a> clicks)
  const handleDownload = useCallback(() => {
    const strategyName = strategyNames[activeStrategy] || `Strategy_${activeStrategy + 1}`;
    const safeName = strategyName.replace(/[^a-z0-9_\-]/gi, '_');
    const timestamp = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })
      .replace(/[/,: ]/g, '-').replace(/-+/g, '-');

    // --- Build P&L CSV ---
    const pnlHeaders = ['Instrument', 'Strike', 'Lot', 'Expiry', 'Type', 'B/S', 'Entry ₹', 'Spot @Entry', 'Entry Date', 'Entry Time', 'Current ₹', 'P&L'];
    const greeksHeaders = ['Instrument', 'Strike', 'Lot', 'Type', 'B/S', 'Entry ₹', 'LTP ₹', 'MTM', 'E.Δ', 'Δ', 'dΔ', 'E.Θ', 'Θ', 'dΘ', 'E.V', 'V', 'dV', 'E.IV', 'IV%', 'dIV', 'E.Γ', 'Γ', 'dΓ'];

    const pnlRows = positions.map(pos => {
      const entryDate = new Date(pos.entryDateTime).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
      const entryTime = new Date(pos.entryDateTime).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
      return [
        pos.instrument, pos.strike, pos.lotSize, pos.expiry, pos.optionType, pos.transactionType,
        pos.entryLTP.toFixed(2), pos.entrySpotPrice ?? '', entryDate, entryTime,
        pos.currentLTP.toFixed(2), pos.pnl.toFixed(2),
      ];
    });

    const greeksRows = positions.map(pos => {
      const liveData = wsManager.get(pos.instrumentKey);
      const curDelta = liveData?.delta ?? 0;
      const curTheta = liveData?.theta ?? 0;
      const curVega = liveData?.vega ?? 0;
      const curGamma = liveData?.gamma ?? 0;
      const curIV = liveData?.iv ?? 0;
      const eDelta = pos.entryDelta ?? 0;
      const eTheta = pos.entryTheta ?? 0;
      const eVega = pos.entryVega ?? 0;
      const eGamma = pos.entryGamma ?? 0;
      const eIV = pos.entryIV ?? 0;
      return [
        pos.instrument, pos.strike, pos.lotSize, pos.optionType, pos.transactionType,
        pos.entryLTP.toFixed(2), pos.currentLTP.toFixed(2), pos.pnl.toFixed(2),
        eDelta.toFixed(4), curDelta.toFixed(4), (curDelta - eDelta).toFixed(4),
        eTheta.toFixed(4), curTheta.toFixed(4), (curTheta - eTheta).toFixed(4),
        eVega.toFixed(4), curVega.toFixed(4), (curVega - eVega).toFixed(4),
        eIV.toFixed(2), curIV.toFixed(2), (curIV - eIV).toFixed(2),
        eGamma.toFixed(6), curGamma.toFixed(6), (curGamma - eGamma).toFixed(6),
      ];
    });

    const escapeCSV = (v: any) => {
      const s = String(v);
      return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const toCSV = (headers: string[], rows: any[][]) =>
      [headers, ...rows].map(r => r.map(escapeCSV).join(',')).join('\n');

    const csvContent = [
      `Strategy: ${strategyName}`,
      `Downloaded: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}`,
      `Total P&L: ${totalPnL.toFixed(2)}`,
      '',
      '=== P&L Table ===',
      toCSV(pnlHeaders, pnlRows),
      '',
      '=== Greeks Table ===',
      toCSV(greeksHeaders, greeksRows),
    ].join('\n');

    const csvBlob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const csvUrl = URL.createObjectURL(csvBlob);
    const csvLink = document.createElement('a');
    csvLink.href = csvUrl;
    csvLink.download = `${safeName}/${safeName}_pnl_${timestamp}.csv`;
    csvLink.click();
    setTimeout(() => URL.revokeObjectURL(csvUrl), 10000);

  }, [positions, strategyNames, activeStrategy, totalPnL, tickCount]);

  // Dragging handlers
  const handleMouseDown = (e: React.MouseEvent) => {
    // Don't start dragging if we're resizing
    if (isResizing) return;

    if ((e.target as HTMLElement).closest('.dialog-header')) {
      setIsDragging(true);
      setDragStart({
        x: e.clientX - position.x,
        y: e.clientY - position.y
      });
    }
  };

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (isDragging && !isResizing) {
      setPosition({
        x: e.clientX - dragStart.x,
        y: e.clientY - dragStart.y
      });
    }
  }, [isDragging, isResizing, dragStart]);

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
  }, []);

  useEffect(() => {
    if (isDragging) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };
    }
  }, [isDragging, handleMouseMove, handleMouseUp]);

  // Resize handlers
  const handleResizeStart = (e: React.MouseEvent, direction: string) => {
    e.preventDefault();
    e.stopPropagation();
    setIsResizing(direction);
    setResizeStart({
      x: e.clientX,
      y: e.clientY,
      width: size.width,
      height: size.height
    });
    // Store the initial position at the start of resizing
    setDragStart({
      x: position.x,
      y: position.y
    });
  };

  const handleResizeMove = useCallback((e: MouseEvent) => {
    if (isResizing) {
      const deltaX = e.clientX - resizeStart.x;
      const deltaY = e.clientY - resizeStart.y;

      let newWidth = resizeStart.width;
      let newHeight = resizeStart.height;
      let newX = dragStart.x;
      let newY = dragStart.y;

      if (isResizing.includes('right')) {
        newWidth = Math.max(800, resizeStart.width + deltaX);
      }
      if (isResizing.includes('left')) {
        const widthChange = Math.min(deltaX, resizeStart.width - 800);
        newWidth = Math.max(800, resizeStart.width - deltaX);
        newX = dragStart.x + widthChange;
      }
      if (isResizing.includes('bottom')) {
        newHeight = Math.max(400, resizeStart.height + deltaY);
      }
      if (isResizing.includes('top')) {
        const heightChange = Math.min(deltaY, resizeStart.height - 400);
        newHeight = Math.max(400, resizeStart.height - deltaY);
        newY = dragStart.y + heightChange;
      }

      setSize({ width: newWidth, height: newHeight });
      setPosition({ x: newX, y: newY });
    }
  }, [isResizing, resizeStart, dragStart]);

  const handleResizeEnd = useCallback(() => {
    setIsResizing(null);
  }, []);

  useEffect(() => {
    if (isResizing) {
      window.addEventListener('mousemove', handleResizeMove);
      window.addEventListener('mouseup', handleResizeEnd);
      return () => {
        window.removeEventListener('mousemove', handleResizeMove);
        window.removeEventListener('mouseup', handleResizeEnd);
      };
    }
  }, [isResizing, handleResizeMove, handleResizeEnd]);

  // Toast portal always rendered regardless of isOpen — so notifications show even when panel is closed
  const toastPortal = (
    <>
      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to   { transform: rotate(360deg); }
        }
        @keyframes mtm-toast-in {
          from { opacity: 0; transform: translateX(110%); }
          to   { opacity: 1; transform: translateX(0); }
        }
        @keyframes mtm-toast-out {
          from { opacity: 1; transform: translateX(0); }
          to   { opacity: 0; transform: translateX(110%); }
        }
        @keyframes mtm-toast-progress {
          from { width: 100%; }
          to   { width: 0%; }
        }
        @keyframes mtm-alert-in {
          from { opacity: 0; transform: translateX(-50%) translateY(-120%); }
          to   { opacity: 1; transform: translateX(-50%) translateY(0); }
        }
        @keyframes mtm-alert-out {
          from { opacity: 1; transform: translateX(-50%) translateY(0); }
          to   { opacity: 0; transform: translateX(-50%) translateY(-120%); }
        }
        @keyframes mtm-alert-progress {
          from { width: 100%; }
          to   { width: 0%; }
        }
        @keyframes mtm-alert-pulse {
          0%,100% { box-shadow: 0 0 0 0 var(--alert-glow); }
          50%      { box-shadow: 0 0 24px 6px var(--alert-glow); }
        }
      `}</style>

      {/* ── Top-center broker-style alerts for TP/SL hits ── */}
      <div style={{
        position: 'fixed', top: '24px', left: '50%', transform: 'translateX(-50%)',
        zIndex: 999999, display: 'flex', flexDirection: 'column', gap: '12px',
        alignItems: 'center', pointerEvents: 'none',
      }}>
        {toasts.filter(t => t.kind === 'tp_hit' || t.kind === 'sl_hit').map(toast => {
          const isTP = toast.kind === 'tp_hit';
          const mainColor  = isTP ? '#f97316' : '#eab308';
          const bgGlass    = isTP ? 'rgba(249,115,22,0.10)' : 'rgba(234,179,8,0.10)';
          const borderCol  = isTP ? 'rgba(249,115,22,0.55)' : 'rgba(234,179,8,0.55)';
          const glowColor  = isTP ? 'rgba(249,115,22,0.4)' : 'rgba(234,179,8,0.4)';
          const pnlColor   = toast.pnl !== undefined ? (toast.pnl >= 0 ? '#10b981' : '#ef4444') : mainColor;
          const pnlSign    = toast.pnl !== undefined ? (toast.pnl >= 0 ? '+' : '') : '';
          const pnlDisplay = toast.pnl !== undefined
            ? (Math.abs(toast.pnl) >= 1000 ? `${pnlSign}₹${(toast.pnl / 1000).toFixed(2)}k` : `${pnlSign}₹${toast.pnl.toFixed(2)}`)
            : '';
          return (
            <div key={toast.id} style={{
              pointerEvents: 'all',
              position: 'relative',
              display: 'flex', alignItems: 'center', gap: '14px',
              minWidth: '340px', maxWidth: '440px',
              padding: '14px 18px 14px 14px',
              borderRadius: '14px',
              background: theme === 'dark' ? 'rgba(12,12,16,0.97)' : 'rgba(255,255,255,0.98)',
              border: `1.5px solid ${borderCol}`,
              backdropFilter: 'blur(20px)',
              ['--alert-glow' as any]: glowColor,
              animation: toast.exiting
                ? `mtm-alert-out 0.4s cubic-bezier(.4,0,.6,1) forwards`
                : `mtm-alert-in 0.4s cubic-bezier(.2,.8,.4,1) forwards, mtm-alert-pulse 1.8s ease-in-out 0.4s 2`,
            }}>
              {/* Left accent bar */}
              <div style={{
                position: 'absolute', left: 0, top: 0, bottom: 0, width: '4px',
                borderRadius: '14px 0 0 14px', background: mainColor,
              }} />
              {/* Icon */}
              <div style={{
                width: '44px', height: '44px', borderRadius: '12px', flexShrink: 0,
                background: bgGlass, border: `1.5px solid ${borderCol}`,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: '22px', lineHeight: 1, marginLeft: '6px',
              }}>
                {isTP ? '🎯' : '🛑'}
              </div>
              {/* Text */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '15px', fontWeight: '800', color: mainColor, letterSpacing: '0.3px' }}>
                    {isTP ? 'TARGET HIT' : 'STOP LOSS HIT'}
                  </span>
                  <span style={{ fontSize: '11px', fontWeight: '600', color: theme === 'dark' ? 'rgba(255,255,255,0.45)' : 'rgba(0,0,0,0.4)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                    {toast.tabName}
                  </span>
                </div>
                {pnlDisplay && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '3px' }}>
                    <span style={{ fontSize: '11px', color: theme === 'dark' ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.4)' }}>P&amp;L</span>
                    <span style={{ fontSize: '16px', fontWeight: '800', color: pnlColor, fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.3px' }}>
                      {pnlDisplay}
                    </span>
                    <span style={{ fontSize: '10px', color: theme === 'dark' ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.3)' }}>All positions frozen</span>
                  </div>
                )}
              </div>
              {/* Close */}
              <button
                onClick={() => setToasts(prev => prev.filter(t => t.id !== toast.id))}
                style={{ background: 'transparent', border: 'none', color: theme === 'dark' ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.35)', cursor: 'pointer', fontSize: '18px', lineHeight: 1, padding: '0 2px', flexShrink: 0 }}
              >×</button>
              {/* Progress bar */}
              <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '3px', borderRadius: '0 0 14px 14px', overflow: 'hidden' }}>
                <div style={{
                  height: '100%', background: mainColor,
                  animation: toast.exiting ? 'none' : 'mtm-alert-progress 6s linear forwards',
                  width: toast.exiting ? '0%' : undefined,
                }} />
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Bottom-right order/action toasts ── */}
      <div style={{
        position: 'fixed', bottom: '24px', right: '24px', zIndex: 99999,
        display: 'flex', flexDirection: 'column', gap: '10px', pointerEvents: 'none',
      }}>
        {toasts.filter(t => t.kind !== 'tp_hit' && t.kind !== 'sl_hit').map(toast => {
          const cfg: Record<string, { color: string; bg: string; border: string; icon: string }> = {
            buy:          { color: '#10b981', bg: 'rgba(16,185,129,0.12)',  border: 'rgba(16,185,129,0.4)',  icon: '↑' },
            sell:         { color: '#ef4444', bg: 'rgba(239,68,68,0.12)',   border: 'rgba(239,68,68,0.4)',   icon: '↓' },
            delete:       { color: '#f59e0b', bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.4)',  icon: '✕' },
            target_set:   { color: '#10b981', bg: 'rgba(16,185,129,0.10)', border: 'rgba(16,185,129,0.35)', icon: '◎' },
            target_clear: { color: '#9ca3af', bg: 'rgba(156,163,175,0.10)',border: 'rgba(156,163,175,0.3)', icon: '○' },
            sl_set:       { color: '#ef4444', bg: 'rgba(239,68,68,0.10)',   border: 'rgba(239,68,68,0.35)',  icon: '⬡' },
            sl_clear:     { color: '#9ca3af', bg: 'rgba(156,163,175,0.10)',border: 'rgba(156,163,175,0.3)', icon: '○' },
            info:         { color: '#3b82f6', bg: 'rgba(59,130,246,0.10)', border: 'rgba(59,130,246,0.35)', icon: 'ℹ' },
          };
          const c = cfg[toast.kind] ?? cfg.info;
          return (
            <div key={toast.id} style={{
              pointerEvents: 'all', position: 'relative',
              display: 'flex', alignItems: 'center', gap: '12px',
              minWidth: '280px', maxWidth: '360px', padding: '11px 14px',
              borderRadius: '10px',
              background: theme === 'dark' ? 'rgba(18,18,22,0.96)' : 'rgba(255,255,255,0.97)',
              border: `1px solid ${c.border}`,
              boxShadow: `0 4px 24px rgba(0,0,0,0.35), 0 0 0 1px ${c.border}`,
              backdropFilter: 'blur(12px)',
              animation: toast.exiting
                ? 'mtm-toast-out 0.35s cubic-bezier(.4,0,.6,1) forwards'
                : 'mtm-toast-in 0.35s cubic-bezier(.2,.8,.4,1) forwards',
            }}>
              <div style={{
                width: '34px', height: '34px', borderRadius: '8px', flexShrink: 0,
                background: c.bg, border: `1px solid ${c.border}`,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: '16px', fontWeight: '800', color: c.color, lineHeight: 1,
              }}>{c.icon}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: '13px', fontWeight: '700', color: c.color, letterSpacing: '0.2px', marginBottom: '2px' }}>
                  {toast.title}
                </div>
                <div style={{ fontSize: '11.5px', color: theme === 'dark' ? 'rgba(255,255,255,0.55)' : 'rgba(0,0,0,0.5)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {toast.sub}
                </div>
              </div>
              <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, height: '2px', borderRadius: '0 0 10px 10px', overflow: 'hidden' }}>
                <div style={{
                  height: '100%', background: c.color,
                  animation: toast.exiting ? 'none' : 'mtm-toast-progress 3s linear forwards',
                  width: toast.exiting ? '0%' : undefined,
                }} />
              </div>
            </div>
          );
        })}
      </div>
    </>
  );

  if (!isOpen) return toastPortal;

  // Container style based on embedded mode
  const containerStyle = embedded ? {
    width: '100%',
    height: '100%',
    background: bgColor,
    display: 'flex',
    flexDirection: 'column' as const,
    overflow: 'hidden',
  } : {
    position: 'fixed' as const,
    left: `${position.x}px`,
    top: `${position.y}px`,
    width: `${size.width}px`,
    height: `${size.height}px`,
    background: bgColor,
    borderRadius: '12px',
    boxShadow: '0 20px 60px rgba(0, 0, 0, 0.5)',
    border: `1px solid ${cardBorder}`,
    zIndex: 1000,
    display: 'flex',
    flexDirection: 'column' as const,
    cursor: isDragging ? 'grabbing' : 'default',
  };

  return (
    <>
      {/* Main MTM Dialog */}
      <div
        style={containerStyle}
        onMouseDown={embedded ? undefined : handleMouseDown}
      >
        {/* Resize Handles - Only show in modal mode */}
        {!embedded && (
          <>
        {/* Top */}
        <div
          onMouseDown={(e) => handleResizeStart(e, 'top')}
          style={{
            position: 'absolute',
            top: 0,
            left: '10px',
            right: '10px',
            height: '8px',
            cursor: 'ns-resize',
            zIndex: 10,
          }}
        />
        {/* Bottom */}
        <div
          onMouseDown={(e) => handleResizeStart(e, 'bottom')}
          style={{
            position: 'absolute',
            bottom: 0,
            left: '10px',
            right: '10px',
            height: '8px',
            cursor: 'ns-resize',
            zIndex: 10,
          }}
        />
        {/* Left */}
        <div
          onMouseDown={(e) => handleResizeStart(e, 'left')}
          style={{
            position: 'absolute',
            left: 0,
            top: '10px',
            bottom: '10px',
            width: '8px',
            cursor: 'ew-resize',
            zIndex: 10,
          }}
        />
        {/* Right */}
        <div
          onMouseDown={(e) => handleResizeStart(e, 'right')}
          style={{
            position: 'absolute',
            right: 0,
            top: '10px',
            bottom: '10px',
            width: '8px',
            cursor: 'ew-resize',
            zIndex: 10,
          }}
        />
        {/* Top-Left Corner */}
        <div
          onMouseDown={(e) => handleResizeStart(e, 'top-left')}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '15px',
            height: '15px',
            cursor: 'nwse-resize',
            zIndex: 11,
          }}
        />
        {/* Top-Right Corner */}
        <div
          onMouseDown={(e) => handleResizeStart(e, 'top-right')}
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            width: '15px',
            height: '15px',
            cursor: 'nesw-resize',
            zIndex: 11,
          }}
        />
        {/* Bottom-Left Corner */}
        <div
          onMouseDown={(e) => handleResizeStart(e, 'bottom-left')}
          style={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            width: '15px',
            height: '15px',
            cursor: 'nesw-resize',
            zIndex: 11,
          }}
        />
        {/* Bottom-Right Corner */}
        <div
          onMouseDown={(e) => handleResizeStart(e, 'bottom-right')}
          style={{
            position: 'absolute',
            bottom: 0,
            right: 0,
            width: '15px',
            height: '15px',
            cursor: 'nwse-resize',
            zIndex: 11,
          }}
        />
          </>
        )}
        {/* Header — compact broker-style */}
        <div
          className="dialog-header"
          style={{
            borderBottom: `1px solid ${cardBorder}`,
            display: 'flex',
            flexDirection: 'column',
            cursor: 'grab',
            background: theme === 'dark' ? '#111' : '#f0f2f5',
            borderRadius: '12px 12px 0 0',
          }}
        >
          {/* Row 1: Title bar */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '0 10px 0 14px',
            height: '46px',
            borderBottom: `1px solid ${cardBorder}`,
          }}>
            {/* Left: title + P&L inline */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', minWidth: 0, overflow: 'hidden' }}>
              <span style={{ fontSize: '15px', fontWeight: '700', color: subtleTextColor, letterSpacing: '1px', textTransform: 'uppercase' }}>MTM</span>
              <div style={{ width: '1px', height: '18px', background: cardBorder }} />
              <span style={{
                fontSize: '22px',
                fontWeight: '700',
                color: totalPnL >= 0 ? '#10b981' : '#ef4444',
                fontVariantNumeric: 'tabular-nums',
                letterSpacing: '-0.3px',
              }}>
                {totalPnL >= 0 ? '+' : ''}₹{totalPnL.toFixed(2)}
              </span>
              {Object.entries(groupPnLs).map(([instrument, pnl]) => (
                <div key={instrument} style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <div style={{ width: '1px', height: '18px', background: cardBorder }} />
                  <span style={{ fontSize: '13px', color: subtleTextColor, fontWeight: '500' }}>{strategyNames[activeStrategy]}</span>
                  <span style={{ fontSize: '13px', color: theme === 'dark' ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.2)' }}>·</span>
                  <span style={{ fontSize: '13px', fontWeight: '600', color: subtleTextColor }}>{instrument}</span>
                  <span style={{ fontSize: '14px', fontWeight: '700', color: pnl >= 0 ? '#10b981' : '#ef4444', fontVariantNumeric: 'tabular-nums' }}>
                    {pnl >= 0 ? '+' : ''}₹{pnl.toFixed(2)}
                  </span>
                </div>
              ))}
            </div>
            {/* Right: action buttons */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
              <button
                onClick={handleDownload}
                title="Download P&L table + chart snapshot"
                style={{
                  background: 'transparent',
                  border: '1px solid transparent',
                  color: subtleTextColor,
                  cursor: 'pointer', padding: '0', width: '30px', height: '30px',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  borderRadius: '5px', transition: 'all 0.15s',
                }}
                onMouseEnter={e => { e.currentTarget.style.background = cardBorder; e.currentTarget.style.color = textColor; }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = subtleTextColor; }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M12 3v13M7 11l5 5 5-5M4 20h16" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
              </button>
              <button
                onClick={() => setShowGreeks(prev => !prev)}
                title="Toggle Greeks view"
                style={{
                  background: showGreeks ? 'rgba(139,92,246,0.18)' : 'transparent',
                  border: showGreeks ? '1px solid rgba(139,92,246,0.45)' : '1px solid transparent',
                  color: showGreeks ? '#8b5cf6' : subtleTextColor,
                  cursor: 'pointer', padding: '0 10px', height: '26px',
                  display: 'flex', alignItems: 'center',
                  borderRadius: '5px', fontSize: '12px', fontWeight: '700',
                  letterSpacing: '0.4px', transition: 'all 0.15s',
                }}
                onMouseEnter={e => { if (!showGreeks) { e.currentTarget.style.background = 'rgba(139,92,246,0.1)'; e.currentTarget.style.color = '#8b5cf6'; } }}
                onMouseLeave={e => { if (!showGreeks) { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = subtleTextColor; } }}
              >Δ Greeks</button>
              <button
                onClick={() => { if (embedded && onOpenChart) { onOpenChart(); } else { localStorage.setItem('mtm-analyzer-positions', JSON.stringify(positions)); window.open(`${window.location.origin}${window.location.pathname}?view=mtm-analyzer`, '_blank'); } }}
                title={embedded ? 'Open chart' : 'Open in new tab'}
                style={{ background: 'transparent', border: '1px solid transparent', color: subtleTextColor, cursor: 'pointer', padding: '0', width: '30px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '5px', transition: 'all 0.15s' }}
                onMouseEnter={e => { e.currentTarget.style.background = cardBorder; e.currentTarget.style.color = textColor; }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = subtleTextColor; }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none"><path d="M4 4V19C4 19.5523 4.44772 20 5 20H20M8 16L10.5 10.5L13.5 13.5L17.2727 7L20 9.66667" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/></svg>
              </button>
              <button
                onClick={onClose}
                style={{ background: 'transparent', border: '1px solid transparent', color: subtleTextColor, fontSize: '20px', cursor: 'pointer', padding: '0', width: '30px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '5px', transition: 'all 0.15s', lineHeight: 1 }}
                onMouseEnter={e => { e.currentTarget.style.background = 'rgba(239,68,68,0.12)'; e.currentTarget.style.color = '#ef4444'; }}
                onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = subtleTextColor; }}
              >×</button>
            </div>
          </div>

          {/* Row 2: Strategy tabs + TP/SL */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            padding: '0 10px',
            height: '36px',
            gap: '6px',
          }}>
            {/* Left scroll arrow */}
            <button
              onClick={() => { tabsScrollRef.current?.scrollBy({ left: -120, behavior: 'smooth' }); }}
              style={{ background: 'transparent', border: 'none', color: subtleTextColor, cursor: 'pointer', padding: '0', width: '16px', height: '26px', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: '12px', lineHeight: 1 }}
              title="Scroll tabs left"
            >‹</button>
            {/* Tabs — scrollable, never pushes into TP/SL */}
            <div ref={tabsScrollRef} style={{ display: 'flex', alignItems: 'center', gap: '2px', flex: 1, minWidth: 0, overflowX: 'auto', scrollbarWidth: 'none' }}>
            {strategyNames.map((name, idx) => {
              const tabPnL = (strategyPositions[idx] ?? []).reduce((s, p) => s + p.pnl, 0);
              const hasPositions = (strategyPositions[idx] ?? []).length > 0;
              const isActive = idx === activeStrategy;

              return (
                <div
                  key={idx}
                  onClick={() => setActiveStrategy(idx)}
                  className="mtm-tab-item"
                  style={{
                    display: 'flex', alignItems: 'center', gap: '5px',
                    padding: '0 6px 0 10px', height: '30px',
                    borderRadius: '6px', cursor: 'pointer',
                    background: isActive ? (theme === 'dark' ? 'rgba(59,130,246,0.2)' : 'rgba(59,130,246,0.14)') : 'transparent',
                    border: isActive ? '1px solid rgba(59,130,246,0.45)' : `1px solid ${theme === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'}`,
                    transition: 'all 0.12s', whiteSpace: 'nowrap', flexShrink: 0, position: 'relative',
                  }}
                  onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = theme === 'dark' ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.05)'; (e.currentTarget.querySelector('.mtm-tab-close') as HTMLElement | null)?.style && ((e.currentTarget.querySelector('.mtm-tab-close') as HTMLElement).style.opacity = '1'); }}
                  onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = 'transparent'; (e.currentTarget.querySelector('.mtm-tab-close') as HTMLElement | null)?.style && ((e.currentTarget.querySelector('.mtm-tab-close') as HTMLElement).style.opacity = isActive ? '0.5' : '0'); }}
                >
                  {/* Docker-style container icon */}
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" style={{ flexShrink: 0 }}>
                    <rect x="1" y="5" width="4" height="3" rx="0.6" fill={isActive ? '#3b82f6' : (theme === 'dark' ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)')}/>
                    <rect x="6" y="5" width="4" height="3" rx="0.6" fill={isActive ? '#3b82f6' : (theme === 'dark' ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)')}/>
                    <rect x="11" y="5" width="4" height="3" rx="0.6" fill={isActive ? '#3b82f6' : (theme === 'dark' ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.25)')}/>
                    <rect x="6" y="1" width="4" height="3" rx="0.6" fill={isActive ? 'rgba(59,130,246,0.6)' : (theme === 'dark' ? 'rgba(255,255,255,0.18)' : 'rgba(0,0,0,0.15)')}/>
                    <path d="M1 9.5 C1 9.5 2 13 8 13 C14 13 15 9.5 15 9.5" stroke={isActive ? '#3b82f6' : (theme === 'dark' ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.18)')} strokeWidth="1.2" strokeLinecap="round" fill="none"/>
                  </svg>
                  {editingTabIndex === idx ? (
                    <input
                      autoFocus
                      value={editingTabName}
                      onChange={e => setEditingTabName(e.target.value)}
                      onBlur={() => {
                        const trimmed = editingTabName.trim();
                        setStrategyNames(prev => { const next = [...prev]; next[idx] = trimmed || `Strategy ${idx + 1}`; return next; });
                        setEditingTabIndex(null);
                      }}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          const trimmed = editingTabName.trim();
                          setStrategyNames(prev => { const next = [...prev]; next[idx] = trimmed || `Strategy ${idx + 1}`; return next; });
                          setEditingTabIndex(null);
                        }
                        if (e.key === 'Escape') setEditingTabIndex(null);
                        e.stopPropagation();
                      }}
                      onClick={e => e.stopPropagation()}
                      style={{ background: 'transparent', border: `1px solid rgba(59,130,246,0.5)`, borderRadius: '3px', color: textColor, fontSize: '13px', fontWeight: '600', outline: 'none', width: `${Math.max(70, name.length * 8)}px`, padding: '0 4px', height: '22px' }}
                    />
                  ) : (
                    <span
                      onDoubleClick={e => { e.stopPropagation(); setEditingTabIndex(idx); setEditingTabName(name); }}
                      style={{ fontSize: '13px', fontWeight: isActive ? '700' : '500', color: isActive ? '#3b82f6' : subtleTextColor }}
                    >{name}</span>
                  )}
                  {hasPositions && (
                    <span style={{ fontSize: '11px', fontWeight: '700', color: tabPnL >= 0 ? '#10b981' : '#ef4444', background: tabPnL >= 0 ? 'rgba(16,185,129,0.14)' : 'rgba(239,68,68,0.14)', borderRadius: '3px', padding: '0 5px', height: '17px', display: 'flex', alignItems: 'center' }}>
                      {tabPnL >= 0 ? '+' : ''}₹{Math.abs(tabPnL) >= 1000 ? `${(tabPnL / 1000).toFixed(1)}k` : tabPnL.toFixed(0)}
                    </span>
                  )}
                  {/* Close (delete) tab button */}
                  <button
                    className="mtm-tab-close"
                    onClick={e => {
                      e.stopPropagation();
                      if (strategyNames.length === 1) {
                        // Only one tab — just clear its positions and reset name
                        setStrategyPositions([[]]);
                        setStrategyNames([`Strategy 1`]);
                        setActiveStrategy(0);
                        return;
                      }
                      // Remove this tab
                      setStrategyPositions(prev => prev.filter((_, i) => i !== idx));
                      setStrategyNames(prev => prev.filter((_, i) => i !== idx));
                      // Adjust active strategy index
                      setActiveStrategy(prev => {
                        if (prev > idx) return prev - 1;
                        if (prev === idx) return Math.max(0, idx - 1);
                        return prev;
                      });
                    }}
                    title={strategyNames.length === 1 ? 'Clear tab' : 'Close tab'}
                    style={{
                      background: 'transparent', border: 'none', cursor: 'pointer',
                      color: theme === 'dark' ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.4)',
                      width: '16px', height: '16px', display: 'flex', alignItems: 'center',
                      justifyContent: 'center', borderRadius: '3px', padding: '0', flexShrink: 0,
                      fontSize: '14px', lineHeight: 1, marginLeft: '2px',
                      opacity: isActive ? '0.5' : '0', transition: 'opacity 0.15s, background 0.15s',
                    }}
                    onMouseEnter={e => { e.currentTarget.style.background = 'rgba(239,68,68,0.18)'; e.currentTarget.style.color = '#ef4444'; e.currentTarget.style.opacity = '1'; }}
                    onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; e.currentTarget.style.color = theme === 'dark' ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.4)'; e.currentTarget.style.opacity = isActive ? '0.5' : '0'; }}
                  >×</button>
                </div>
              );
            })}
            <button
              onClick={() => { const newIdx = strategyNames.length; setStrategyNames(prev => [...prev, `Strategy ${newIdx + 1}`]); setStrategyPositions(prev => [...prev, []]); setActiveStrategy(newIdx); }}
              title="Add strategy"
              style={{ background: 'transparent', border: `1px dashed ${cardBorder}`, borderRadius: '6px', color: subtleTextColor, cursor: 'pointer', fontSize: '16px', width: '30px', height: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, marginLeft: '2px' }}
            >+</button>
            </div>
            {/* Right scroll arrow */}
            <button
              onClick={() => { tabsScrollRef.current?.scrollBy({ left: 120, behavior: 'smooth' }); }}
              style={{ background: 'transparent', border: 'none', color: subtleTextColor, cursor: 'pointer', padding: '0', width: '16px', height: '26px', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, fontSize: '12px', lineHeight: 1 }}
              title="Scroll tabs right"
            >›</button>

            {/* TP / SL inline */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0, marginLeft: '4px' }}>
              {/* Take Profit pill */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                height: '28px',
                borderRadius: '6px',
                overflow: 'hidden',
                border: activeTP > 0 ? '1px solid rgba(16, 185, 129, 0.55)' : `1px solid ${inputBorder}`,
                background: activeTP > 0 ? 'rgba(16, 185, 129, 0.08)' : (theme === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'),
                transition: 'border-color 0.2s, background 0.2s',
              }}>
                {/* Label tab */}
                <div style={{
                  padding: '0 8px',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  background: activeTP > 0 ? 'rgba(16, 185, 129, 0.15)' : (theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)'),
                  borderRight: activeTP > 0 ? '1px solid rgba(16, 185, 129, 0.3)' : `1px solid ${inputBorder}`,
                  whiteSpace: 'nowrap',
                }}>
                  {/* Target icon */}
                  <svg width="13" height="13" viewBox="0 0 12 12" fill="none">
                    <circle cx="6" cy="6" r="5" stroke="#10b981" strokeWidth="1.5"/>
                    <circle cx="6" cy="6" r="2.5" fill="#10b981"/>
                  </svg>
                  <span style={{ fontSize: '13px', fontWeight: '700', color: '#10b981', letterSpacing: '0.3px' }}>TARGET</span>
                  {activeTP > 0 && (
                    <span style={{ fontSize: '13px', fontWeight: '700', color: '#10b981' }}>₹{activeTP}</span>
                  )}
                </div>
                <input
                  type="number"
                  min="0"
                  placeholder="Set target"
                  value={globalTPDraft}
                  onChange={(e) => setGlobalTPDraft(e.target.value)}
                  onBlur={() => {
                    const v = parseFloat(globalTPDraft);
                    const newTP = !isNaN(v) && v > 0 ? v : 0;
                    setActiveTP(newTP);
                    tabTpslTriggeredRef.current[activeStrategy] = null;
                    tabFrozenRef.current[activeStrategy] = false;
                    setTpslTriggered(null);
                    const tabLabel = strategyNames[activeStrategy] ?? `Strategy ${activeStrategy + 1}`;
                    if (newTP > 0) pushToast('target_set', 'Target Set', `₹${newTP} profit target on ${tabLabel}`);
                    else if (activeTP > 0) pushToast('target_clear', 'Target Cleared', `Removed profit target on ${tabLabel}`);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const v = parseFloat(globalTPDraft);
                      const newTP = !isNaN(v) && v > 0 ? v : 0;
                      setActiveTP(newTP);
                      tabTpslTriggeredRef.current[activeStrategy] = null;
                      setTpslTriggered(null);
                      const tabLabel = strategyNames[activeStrategy] ?? `Strategy ${activeStrategy + 1}`;
                      if (newTP > 0) pushToast('target_set', 'Target Set', `₹${newTP} profit target on ${tabLabel}`);
                      else if (activeTP > 0) pushToast('target_clear', 'Target Cleared', `Removed profit target on ${tabLabel}`);
                      (e.target as HTMLInputElement).blur();
                    }
                    if (e.key === 'Escape') {
                      setGlobalTPDraft(activeTP > 0 ? String(activeTP) : '');
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                  style={{
                    width: '80px',
                    height: '100%',
                    padding: '0 8px',
                    background: 'transparent',
                    border: 'none',
                    color: '#10b981',
                    fontSize: '13px',
                    fontWeight: '600',
                    textAlign: 'center',
                    outline: 'none',
                  }}
                />
              </div>

              {/* Divider */}
              <div style={{ width: '1px', height: '20px', background: inputBorder }} />

              {/* Stop Loss pill */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                height: '28px',
                borderRadius: '6px',
                overflow: 'hidden',
                border: activeSL > 0 ? '1px solid rgba(239, 68, 68, 0.55)' : `1px solid ${inputBorder}`,
                background: activeSL > 0 ? 'rgba(239, 68, 68, 0.08)' : (theme === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)'),
                transition: 'border-color 0.2s, background 0.2s',
              }}>
                {/* Label tab */}
                <div style={{
                  padding: '0 8px',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '4px',
                  background: activeSL > 0 ? 'rgba(239, 68, 68, 0.15)' : (theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)'),
                  borderRight: activeSL > 0 ? '1px solid rgba(239, 68, 68, 0.3)' : `1px solid ${inputBorder}`,
                  whiteSpace: 'nowrap',
                }}>
                  {/* Shield / SL icon */}
                  <svg width="13" height="13" viewBox="0 0 12 12" fill="none">
                    <path d="M6 1L10.5 3V6.5C10.5 8.8 8.5 10.5 6 11C3.5 10.5 1.5 8.8 1.5 6.5V3L6 1Z" stroke="#ef4444" strokeWidth="1.4" strokeLinejoin="round"/>
                    <path d="M4 6l1.5 1.5L8 4.5" stroke="#ef4444" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                  <span style={{ fontSize: '13px', fontWeight: '700', color: '#ef4444', letterSpacing: '0.3px' }}>SL</span>
                  {activeSL > 0 && (
                    <span style={{ fontSize: '13px', fontWeight: '700', color: '#ef4444' }}>₹{activeSL}</span>
                  )}
                </div>
                <input
                  type="number"
                  min="0"
                  placeholder="Set stop loss"
                  value={globalSLDraft}
                  onChange={(e) => setGlobalSLDraft(e.target.value)}
                  onBlur={() => {
                    const v = parseFloat(globalSLDraft);
                    const newSL = !isNaN(v) && v > 0 ? v : 0;
                    setActiveSL(newSL);
                    tabTpslTriggeredRef.current[activeStrategy] = null;
                    tabFrozenRef.current[activeStrategy] = false;
                    setTpslTriggered(null);
                    const tabLabel = strategyNames[activeStrategy] ?? `Strategy ${activeStrategy + 1}`;
                    if (newSL > 0) pushToast('sl_set', 'Stop Loss Set', `₹${newSL} stop loss on ${tabLabel}`);
                    else if (activeSL > 0) pushToast('sl_clear', 'Stop Loss Cleared', `Removed stop loss on ${tabLabel}`);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const v = parseFloat(globalSLDraft);
                      const newSL = !isNaN(v) && v > 0 ? v : 0;
                      setActiveSL(newSL);
                      tabTpslTriggeredRef.current[activeStrategy] = null;
                      setTpslTriggered(null);
                      const tabLabel = strategyNames[activeStrategy] ?? `Strategy ${activeStrategy + 1}`;
                      if (newSL > 0) pushToast('sl_set', 'Stop Loss Set', `₹${newSL} stop loss on ${tabLabel}`);
                      else if (activeSL > 0) pushToast('sl_clear', 'Stop Loss Cleared', `Removed stop loss on ${tabLabel}`);
                      (e.target as HTMLInputElement).blur();
                    }
                    if (e.key === 'Escape') {
                      setGlobalSLDraft(activeSL > 0 ? String(activeSL) : '');
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                  style={{
                    width: '80px',
                    height: '100%',
                    padding: '0 8px',
                    background: 'transparent',
                    border: 'none',
                    color: '#ef4444',
                    fontSize: '13px',
                    fontWeight: '600',
                    textAlign: 'center',
                    outline: 'none',
                  }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Data Grid - Grouped by Instrument */}
        <div ref={scrollContainerRef} style={{ flex: 1, position: 'relative', overflowY: 'auto', padding: '0.5rem', scrollbarGutter: 'stable', willChange: 'scroll-position' }}>

          {/* TP / SL Triggered Banner */}
          {tpslTriggered && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '0.6rem 1rem',
              marginBottom: '0.5rem',
              borderRadius: '8px',
              background: tpslTriggered === 'TP' ? 'rgba(16, 185, 129, 0.12)' : 'rgba(239, 68, 68, 0.12)',
              border: `1px solid ${tpslTriggered === 'TP' ? 'rgba(16, 185, 129, 0.45)' : 'rgba(239, 68, 68, 0.45)'}`,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <span style={{ fontSize: '18px' }}>{tpslTriggered === 'TP' ? '✅' : '🛑'}</span>
                <div>
                  <div style={{
                    fontSize: '13px',
                    fontWeight: '700',
                    color: tpslTriggered === 'TP' ? '#10b981' : '#ef4444',
                  }}>
                    {tpslTriggered === 'TP' ? 'Target Profit Reached!' : 'Stop Loss Triggered!'}
                  </div>
                  <div style={{ fontSize: '11px', color: subtleTextColor }}>
                    All positions frozen.
                    {activeExitSpotPrice != null && (
                      <span style={{ marginLeft: '6px', color: '#facc15', fontWeight: '600' }}>
                        Spot @ exit: {activeExitSpotPrice.toFixed(2)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <button
                onClick={() => {
                  setTpslTriggered(null);
                  tabTpslTriggeredRef.current[activeStrategy] = null;
                  tabFrozenRef.current[activeStrategy] = false;
                }}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: subtleTextColor,
                  cursor: 'pointer',
                  fontSize: '18px',
                  lineHeight: 1,
                  padding: '0 4px',
                }}
              >×</button>
            </div>
          )}

          {/* Background-tab TP/SL notification toasts */}
          {bgNotifications.map(notif => (
            <div key={notif.id} style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '0.5rem 0.75rem', marginBottom: '4px', borderRadius: '8px',
              background: notif.kind === 'TP' ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)',
              border: `1px solid ${notif.kind === 'TP' ? 'rgba(16,185,129,0.45)' : 'rgba(239,68,68,0.45)'}`,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '16px' }}>{notif.kind === 'TP' ? '✅' : '🛑'}</span>
                <div>
                  <div style={{ fontSize: '12px', fontWeight: '700', color: notif.kind === 'TP' ? '#10b981' : '#ef4444' }}>
                    {notif.kind === 'TP' ? 'Target Reached' : 'Stop Loss Hit'} — <span style={{ fontWeight: '400', color: subtleTextColor }}>{notif.tabName}</span>
                  </div>
                  <div style={{ fontSize: '11px', color: subtleTextColor }}>
                    P&L: <span style={{ fontWeight: '700', color: notif.pnl >= 0 ? '#10b981' : '#ef4444' }}>{notif.pnl >= 0 ? '+' : ''}₹{Math.abs(notif.pnl) >= 1000 ? `${(notif.pnl / 1000).toFixed(1)}k` : notif.pnl.toFixed(0)}</span>
                  </div>
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <button
                  onClick={() => { setActiveStrategy(notif.tabIdx); setBgNotifications(prev => prev.filter(n => n.id !== notif.id)); }}
                  style={{ background: notif.kind === 'TP' ? 'rgba(16,185,129,0.2)' : 'rgba(239,68,68,0.2)', border: 'none', borderRadius: '4px', color: notif.kind === 'TP' ? '#10b981' : '#ef4444', cursor: 'pointer', fontSize: '11px', fontWeight: '700', padding: '3px 8px' }}
                >View Tab</button>
                <button
                  onClick={() => setBgNotifications(prev => prev.filter(n => n.id !== notif.id))}
                  style={{ background: 'transparent', border: 'none', color: subtleTextColor, cursor: 'pointer', fontSize: '16px', lineHeight: 1, padding: '0 2px' }}
                >×</button>
              </div>
            </div>
          ))}

          {positions.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {Object.entries(groupedPositions).map(([instrument, groupPositions]) => {
                const groupPnL = groupPnLs[instrument];
                const rowHeight = showGreeks ? 46 : 36;
                const headerHeight = 40;
                // In Greeks mode the DataGrid renders an extra group-header row (Delta/Theta/Vega/IV/Gamma labels)
                // on top of the column header row — both are `headerHeight` tall, so account for both.
                // In Greeks mode add 1 extra row for the Positional Greeks summary
                const pgRowCount = showGreeks ? 1 : 0;
                const gridHeight = headerHeight + (showGreeks ? headerHeight : 0) + ((groupPositions.length + pgRowCount) * rowHeight);

                return (
                  <div key={instrument} style={{
                    background: cardBg,
                    borderRadius: '8px',
                    border: `1px solid ${cardBorder}`,
                    overflow: 'hidden'
                  }}>
                    {/* Group Header */}
                    <div style={{
                      padding: '0.6rem 1rem',
                      background: theme === 'light' ? 'rgba(0, 0, 0, 0.04)' : 'rgba(255, 255, 255, 0.04)',
                      borderBottom: `1px solid ${cardBorder}`,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center'
                    }}>
                      <div style={{
                        fontSize: '13px',
                        fontWeight: '600',
                        color: textColor,
                        letterSpacing: '0.3px'
                      }}>
                        {strategyNames[activeStrategy]} — {instrument}
                      </div>
                      <div style={{
                        fontSize: '14px',
                        fontWeight: '600',
                        color: groupPnL >= 0 ? '#10b981' : '#ef4444',
                      }}>
                        {groupPnL >= 0 ? '+' : ''}₹{groupPnL.toFixed(2)}
                      </div>
                    </div>

                    {/* Positions in this group */}
                    <div style={{ height: `${gridHeight}px` }}>
                      <DataEditor
                        onCellClicked={(cell) => {
                          const [col, row] = cell;
                          const activeColumns = showGreeks ? greeksColumns : columns;
                          const column = activeColumns[col];
                          const position = groupPositions[row];

                          if (column?.id === 'delete' && position) {
                            // Confirm before deleting
                            if (window.confirm(`Delete ${position.transactionType} ${position.instrument} ${position.strike} ${position.optionType}?`)) {
                              handleDeletePosition(position.id);
                            }
                          }
                        }}
                        getCellContent={([col, row]: Item): any => {
                          const activeColumns = showGreeks ? greeksColumns : columns;
                          const column = activeColumns[col];

                          // Last row in Greeks mode = Positional Greeks summary
                          if (showGreeks && row === groupPositions.length) {
                            const mutedColor = 'rgba(156,163,175,0.7)';
                            const dc = (v: number) => v > 0 ? '#10b981' : v < 0 ? '#ef4444' : mutedColor;
                            const ds = (v: number) => v >= 0 ? '+' : '';
                            const colId = column?.id ?? '';
                            const pgBg = { bgCell: theme === 'light' ? '#fffbeb' : '#1a1500', bgCellMedium: theme === 'light' ? '#fef3c7' : '#211c00' };

                            if (colId === 'instrument') return { kind: GridCellKind.Text, data: 'Net Greeks', displayData: 'Net Greeks', allowOverlay: false, themeOverride: { textDark: '#f59e0b', ...pgBg } };
                            if (['strike','lotSize','optionType','transactionType','entryPrice','currentLTP','pnl'].includes(colId)) return { kind: GridCellKind.Text, data: '', displayData: '', allowOverlay: false, themeOverride: pgBg };

                            // Sum the raw displayed values per row — no sign flip, no lotSize multiplier —
                            // so Net Greeks exactly matches what you see by adding up the individual rows.
                            let sumEntryDelta = 0, sumCurDelta = 0;
                            let sumEntryTheta = 0, sumCurTheta = 0;
                            let sumEntryVega = 0,  sumCurVega = 0;
                            let sumEntryGamma = 0, sumCurGamma = 0;
                            let sumEntryIV = 0, sumCurIV = 0, entryIvN = 0, curIvN = 0;

                            groupPositions.forEach(pos => {
                              const live = wsManager.get(pos.instrumentKey);

                              if (pos.entryDelta != null) sumEntryDelta += pos.entryDelta;
                              if (pos.entryTheta != null) sumEntryTheta += pos.entryTheta;
                              if (pos.entryVega  != null) sumEntryVega  += pos.entryVega;
                              if (pos.entryGamma != null) sumEntryGamma += pos.entryGamma;
                              if (pos.entryIV != null && pos.entryIV > 0) { sumEntryIV += pos.entryIV; entryIvN++; }

                              if (live) {
                                if (live.delta != null) sumCurDelta += live.delta;
                                if (live.theta != null) sumCurTheta += live.theta;
                                if (live.vega  != null) sumCurVega  += live.vega;
                                if (live.gamma != null) sumCurGamma += live.gamma;
                                if (live.iv && live.iv > 0) { sumCurIV += live.iv; curIvN++; }
                              }
                            });

                            const avgEntryIV = entryIvN > 0 ? sumEntryIV / entryIvN : null;
                            const avgCurIV   = curIvN   > 0 ? sumCurIV   / curIvN   : null;

                            const cellMap: Record<string, { val: string; color: string }> = {
                              deltaEntry:   { val: sumEntryDelta.toFixed(2), color: mutedColor },
                              deltaCurrent: { val: sumCurDelta.toFixed(2),   color: sumCurDelta >= 0 ? '#10b981' : '#ef4444' },
                              deltaDiff:    { val: `${ds(sumCurDelta-sumEntryDelta)}${(sumCurDelta-sumEntryDelta).toFixed(2)}`, color: dc(sumCurDelta-sumEntryDelta) },
                              thetaEntry:   { val: sumEntryTheta.toFixed(2), color: mutedColor },
                              thetaCurrent: { val: sumCurTheta.toFixed(2),   color: sumCurTheta >= 0 ? '#10b981' : '#ef4444' },
                              thetaDiff:    { val: `${ds(sumCurTheta-sumEntryTheta)}${(sumCurTheta-sumEntryTheta).toFixed(2)}`, color: dc(sumCurTheta-sumEntryTheta) },
                              vegaEntry:    { val: sumEntryVega.toFixed(2),  color: mutedColor },
                              vegaCurrent:  { val: sumCurVega.toFixed(2),    color: sumCurVega >= 0 ? '#3b82f6' : '#ef4444' },
                              vegaDiff:     { val: `${ds(sumCurVega-sumEntryVega)}${(sumCurVega-sumEntryVega).toFixed(2)}`, color: dc(sumCurVega-sumEntryVega) },
                              gammaEntry:   { val: sumEntryGamma.toFixed(4), color: mutedColor },
                              gammaCurrent: { val: sumCurGamma.toFixed(4),   color: sumCurGamma >= 0 ? '#06b6d4' : '#ef4444' },
                              gammaDiff:    { val: `${ds(sumCurGamma-sumEntryGamma)}${(sumCurGamma-sumEntryGamma).toFixed(4)}`, color: dc(sumCurGamma-sumEntryGamma) },
                              ivEntry:      { val: avgEntryIV != null ? `${avgEntryIV.toFixed(2)}%` : '—', color: mutedColor },
                              ivCurrent:    { val: avgCurIV   != null ? `${avgCurIV.toFixed(2)}%`   : '—', color: '#8b5cf6' },
                              ivDiff:       { val: avgEntryIV != null && avgCurIV != null ? `${ds(avgCurIV-avgEntryIV)}${(avgCurIV-avgEntryIV).toFixed(2)}%` : '—', color: avgEntryIV != null && avgCurIV != null ? dc(avgCurIV-avgEntryIV) : mutedColor },
                            };
                            const cell = cellMap[colId];
                            if (cell) return { kind: GridCellKind.Text, data: cell.val, displayData: cell.val, allowOverlay: false, themeOverride: { ...pgBg, textDark: cell.color } };
                            return { kind: GridCellKind.Text, data: '', displayData: '', allowOverlay: false, themeOverride: pgBg };
                          }

                          const position = groupPositions[row];

                          if (!position || !column || !column.id) {
                            return {
                              kind: GridCellKind.Text,
                              data: '',
                              displayData: '',
                              allowOverlay: false,
                            };
                          }

                          const columnId = column.id;
                          // SELL rows get an amber/orange tinted background; BUY rows stay default
                          const isSellRow = position.transactionType === 'SELL';
                          const sellBg = isSellRow
                            ? { bgCell: theme === 'light' ? '#fffbeb' : '#2a1f00', bgCellMedium: theme === 'light' ? '#fef3c7' : '#33280a' }
                            : {};

                          if (columnId === 'instrument') {
                            return {
                              kind: GridCellKind.Text,
                              data: position.instrument,
                              displayData: position.instrument,
                              allowOverlay: false,
                              themeOverride: { ...sellBg },
                            };
                          }

                          if (columnId === 'strike') {
                            return {
                              kind: GridCellKind.Number,
                              data: position.strike,
                              displayData: position.strike.toString(),
                              allowOverlay: false,
                              themeOverride: { ...sellBg },
                            };
                          }

                          if (columnId === 'lotSize') {
                            return {
                              kind: GridCellKind.Number,
                              data: position.lotSize,
                              displayData: position.lotSize.toString(),
                              allowOverlay: false,
                              themeOverride: { ...sellBg },
                            };
                          }

                          if (columnId === 'expiry') {
                            return {
                              kind: GridCellKind.Text,
                              data: position.expiry,
                              displayData: position.expiry,
                              allowOverlay: false,
                              themeOverride: { ...sellBg },
                            };
                          }

                          if (columnId === 'optionType') {
                            return {
                              kind: GridCellKind.Text,
                              data: position.optionType,
                              displayData: position.optionType,
                              allowOverlay: false,
                              themeOverride: {
                                ...sellBg,
                                textDark: position.optionType === 'CE' ? '#3b82f6' : '#ef4444',
                              },
                            };
                          }

                          if (columnId === 'transactionType') {
                            return {
                              kind: GridCellKind.Text,
                              data: position.transactionType,
                              displayData: position.transactionType,
                              allowOverlay: false,
                              themeOverride: {
                                ...sellBg,
                                textDark: position.transactionType === 'BUY' ? '#10b981' : '#ef4444',
                              },
                            };
                          }

                          if (columnId === 'entryPrice') {
                            return {
                              kind: GridCellKind.Number,
                              data: position.entryLTP,
                              displayData: `₹${position.entryLTP.toFixed(2)}`,
                              allowOverlay: false,
                              themeOverride: { ...sellBg, textDark: '#3b82f6' },
                            };
                          }

                          if (columnId === 'entrySpot') {
                            const spot = position.entrySpotPrice;
                            return {
                              kind: GridCellKind.Text,
                              data: spot ? spot.toFixed(2) : '—',
                              displayData: spot ? spot.toFixed(2) : '—',
                              allowOverlay: false,
                              themeOverride: { ...sellBg, textDark: spot ? '#facc15' : '#4b5563' },
                            };
                          }

                          if (columnId === 'entryDate') {
                            const entryDate = new Date(position.entryDateTime);
                            const dateStr = entryDate.toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric'
                            });
                            return {
                              kind: GridCellKind.Text,
                              data: dateStr,
                              displayData: dateStr,
                              allowOverlay: false,
                              themeOverride: { ...sellBg, textDark: '#8b5cf6' },
                            };
                          }

                          if (columnId === 'entryTime') {
                            const entryDate = new Date(position.entryDateTime);
                            const timeStr = entryDate.toLocaleTimeString('en-IN', {
                              hour: '2-digit',
                              minute: '2-digit',
                              hour12: true
                            });
                            return {
                              kind: GridCellKind.Text,
                              data: timeStr,
                              displayData: timeStr,
                              allowOverlay: false,
                              themeOverride: { ...sellBg, textDark: '#8b5cf6' },
                            };
                          }

                          if (columnId === 'currentLTP') {
                            return {
                              kind: GridCellKind.Number,
                              data: position.currentLTP,
                              displayData: `₹${position.currentLTP.toFixed(2)}`,
                              allowOverlay: false,
                              themeOverride: { ...sellBg },
                            };
                          }

                          if (columnId === 'pnl') {
                            const pnlColor = position.pnl >= 0 ? '#10b981' : '#ef4444';
                            const pnlSign = position.pnl >= 0 ? '+' : '';
                            return {
                              kind: GridCellKind.Text,
                              data: position.pnl.toFixed(2),
                              displayData: `${pnlSign}₹${position.pnl.toFixed(2)}`,
                              allowOverlay: false,
                              themeOverride: { ...sellBg, textDark: pnlColor },
                            };
                          }

                          if (columnId === 'delete') {
                            return {
                              kind: GridCellKind.Text,
                              data: '×',
                              displayData: '×',
                              allowOverlay: false,
                              themeOverride: { ...sellBg, textDark: '#ef4444' },
                              cursor: 'pointer',
                            };
                          }

                          // Flat greek columns — one value per cell
                          if (columnId === 'deltaEntry' || columnId === 'deltaCurrent' || columnId === 'deltaDiff' ||
                              columnId === 'thetaEntry' || columnId === 'thetaCurrent' || columnId === 'thetaDiff' ||
                              columnId === 'vegaEntry'  || columnId === 'vegaCurrent'  || columnId === 'vegaDiff'  ||
                              columnId === 'ivEntry'    || columnId === 'ivCurrent'    || columnId === 'ivDiff'    ||
                              columnId === 'gammaEntry' || columnId === 'gammaCurrent' || columnId === 'gammaDiff') {
                            const liveData = wsManager.get(position.instrumentKey);
                            const isSell = position.transactionType === 'SELL';
                            const qty = position.lotSize;

                            const calc = (raw: number, key: string): number => {
                              if (key === 'delta') return (isSell ? -1 : 1) * raw * qty;
                              if (key === 'theta') return (isSell ? Math.abs(raw) : -Math.abs(raw)) * qty;
                              if (key === 'vega')  return (isSell ? -Math.abs(raw) : Math.abs(raw)) * qty;
                              if (key === 'iv')    return raw;
                              /* gamma */           return (isSell ? -Math.abs(raw) : Math.abs(raw)) * qty;
                            };

                            const greekKey = columnId.startsWith('delta') ? 'delta'
                              : columnId.startsWith('theta') ? 'theta'
                              : columnId.startsWith('vega')  ? 'vega'
                              : columnId.startsWith('iv')    ? 'iv'
                              : 'gamma';

                            const isGamma = greekKey === 'gamma';
                            const isIV    = greekKey === 'iv';
                            const fmt = (v: number) => isGamma ? v.toFixed(4) : isIV ? `${v.toFixed(2)}%` : v.toFixed(2);

                            const entryKeyMap: Record<string, string> = { delta: 'entryDelta', theta: 'entryTheta', vega: 'entryVega', iv: 'entryIV', gamma: 'entryGamma' };
                            const rawEntry   = (position as any)[entryKeyMap[greekKey]] as number | undefined;
                            const rawCurrent = liveData ? ((liveData as any)[greekKey] as number | undefined) : undefined;

                            const entryVal   = rawEntry   != null && rawEntry   !== 0 ? calc(rawEntry, greekKey)   : null;
                            const currentVal = rawCurrent != null && rawCurrent !== 0 ? calc(rawCurrent, greekKey) : null;
                            const diffVal    = entryVal != null && currentVal != null ? currentVal - entryVal : null;

                            const isEntry   = columnId.endsWith('Entry');
                            const isCurrent = columnId.endsWith('Current');
                            const isDiff    = columnId.endsWith('Diff');

                            let displayStr = '—';
                            let textColor = subtleTextColor;

                            if (isEntry && entryVal != null) {
                              displayStr = fmt(entryVal);
                              textColor = 'rgba(156,163,175,0.85)';
                            } else if (isCurrent && currentVal != null) {
                              displayStr = fmt(currentVal);
                              textColor = greekKey === 'delta' ? (currentVal >= 0 ? '#10b981' : '#ef4444')
                                : greekKey === 'theta'  ? (currentVal >= 0 ? '#10b981' : '#ef4444')
                                : greekKey === 'vega'   ? (currentVal >= 0 ? '#3b82f6' : '#ef4444')
                                : greekKey === 'iv'     ? '#8b5cf6'
                                : (currentVal >= 0 ? '#06b6d4' : '#ef4444');
                            } else if (isDiff && diffVal != null) {
                              let effectiveDiff: number;
                              if (isSell && (greekKey === 'delta' || greekKey === 'theta') && rawEntry != null && rawCurrent != null) {
                                // For SELL delta: abs increasing → moving away from zero → bad → negative/red
                                // For SELL theta: abs increasing (e.g. 85→100) → more decay cost → bad → negative/red
                                const absDiff = Math.abs(rawCurrent) - Math.abs(rawEntry);
                                effectiveDiff = -absDiff;
                              } else {
                                effectiveDiff = diffVal;
                              }
                              displayStr = `${effectiveDiff >= 0 ? '+' : ''}${fmt(effectiveDiff)}`;
                              textColor = effectiveDiff > 0 ? '#10b981' : effectiveDiff < 0 ? '#ef4444' : subtleTextColor;
                            }

                            return {
                              kind: GridCellKind.Text,
                              data: displayStr,
                              displayData: displayStr,
                              allowOverlay: false,
                              themeOverride: { ...sellBg, textDark: textColor },
                            };
                          }

                          return {
                            kind: GridCellKind.Text,
                            data: '',
                            displayData: '',
                            allowOverlay: false,
                            themeOverride: { ...sellBg },
                          };
                        }}
                        columns={showGreeks ? greeksColumns : columns}
                        freezeColumns={showGreeks ? 5 : 6}
                        rows={groupPositions.length + pgRowCount}
                        width="100%"
                        height="100%"
                        rowHeight={rowHeight}
                        headerHeight={headerHeight}
                        theme={{
                          accentColor: '#3b82f6',
                          accentLight: 'rgba(59, 130, 246, 0.1)',
                          textDark: textColor,
                          textMedium: subtleTextColor,
                          textLight: subtleTextColor,
                          textBubble: textColor,
                          bgIconHeader: subtleTextColor,
                          fgIconHeader: textColor,
                          textHeader: textColor,
                          textHeaderSelected: textColor,
                          textGroupHeader: '#ffffff',
                          bgCell: theme === 'light' ? '#ffffff' : '#0a0a0a',
                          bgCellMedium: theme === 'light' ? '#f8f9fa' : '#111111',
                          bgHeader: theme === 'light' ? '#f1f5f9' : '#1a1a1a',
                          bgHeaderHasFocus: theme === 'light' ? '#e2e8f0' : '#1e1e1e',
                          bgHeaderHovered: theme === 'light' ? '#e2e8f0' : '#1e1e1e',
                          borderColor: cardBorder,
                          horizontalBorderColor: cardBorder,
                          fontFamily: 'Inter, system-ui, sans-serif',
                          headerFontStyle: '600 13px',
                          baseFontStyle: '13px',
                          editorFontSize: '13px',
                        }}
                        smoothScrollX={true}
                        smoothScrollY={true}
                        rowMarkers="none"
                        getCellsForSelection={true}
                      />
                    </div>

                    {/* Positional Greeks Summary Row — flat columns matching greeksColumns layout */}
                  </div>
                );
              })}

              {/* Portfolio Greeks — sum across all instruments, shown when Greeks view is active and >1 instrument */}
              {showGreeks && Object.keys(groupedPositions).length > 1 && (
                <div style={{
                  background: cardBg,
                  borderRadius: '8px',
                  border: `1px solid rgba(99, 102, 241, 0.35)`,
                  overflow: 'hidden',
                }}>
                  {/* Header */}
                  <div style={{
                    padding: '0.6rem 1rem',
                    background: theme === 'light' ? 'rgba(99, 102, 241, 0.08)' : 'rgba(99, 102, 241, 0.12)',
                    borderBottom: `1px solid rgba(99, 102, 241, 0.25)`,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}>
                    <div style={{ fontSize: '13px', fontWeight: '700', color: '#6366f1', letterSpacing: '0.3px' }}>
                      Portfolio Greeks
                    </div>
                    <div style={{ fontSize: '11px', color: subtleTextColor }}>
                      {Object.keys(groupedPositions).join(' + ')}
                    </div>
                  </div>

                  {/* Greeks values row — flat Entry / Current / Change per greek */}
                  <div style={{ padding: '10px 12px' }}>
                    {(() => {
                      const pg = portfolioGreeks;
                      const dc = (v: number) => v > 0 ? '#10b981' : v < 0 ? '#ef4444' : subtleTextColor;
                      const ds = (v: number) => v >= 0 ? '+' : '';
                      const mutedColor = 'rgba(156, 163, 175, 0.8)';
                      const groups = [
                        {
                          label: 'Δ Delta',
                          entryVal: pg.entryDelta !== 0 ? pg.entryDelta.toFixed(2) : '—',
                          currentVal: pg.delta !== 0 ? pg.delta.toFixed(2) : '—',
                          diffVal: pg.entryDelta !== 0 && pg.delta !== 0 ? `${ds(pg.delta - pg.entryDelta)}${(pg.delta - pg.entryDelta).toFixed(2)}` : '—',
                          currentColor: pg.delta >= 0 ? '#10b981' : '#ef4444',
                          diffColor: dc(pg.delta - pg.entryDelta),
                        },
                        {
                          label: 'Θ Theta',
                          entryVal: pg.entryTheta !== 0 ? pg.entryTheta.toFixed(2) : '—',
                          currentVal: pg.theta !== 0 ? pg.theta.toFixed(2) : '—',
                          diffVal: pg.entryTheta !== 0 && pg.theta !== 0 ? `${ds(pg.theta - pg.entryTheta)}${(pg.theta - pg.entryTheta).toFixed(2)}` : '—',
                          currentColor: pg.theta >= 0 ? '#10b981' : '#ef4444',
                          diffColor: dc(pg.theta - pg.entryTheta),
                        },
                        {
                          label: 'V Vega',
                          entryVal: pg.entryVega !== 0 ? pg.entryVega.toFixed(2) : '—',
                          currentVal: pg.vega !== 0 ? pg.vega.toFixed(2) : '—',
                          diffVal: pg.entryVega !== 0 && pg.vega !== 0 ? `${ds(pg.vega - pg.entryVega)}${(pg.vega - pg.entryVega).toFixed(2)}` : '—',
                          currentColor: pg.vega >= 0 ? '#3b82f6' : '#ef4444',
                          diffColor: dc(pg.vega - pg.entryVega),
                        },
                        {
                          label: 'IV %',
                          entryVal: pg.entryIV > 0 ? `${pg.entryIV.toFixed(2)}%` : '—',
                          currentVal: pg.iv > 0 ? `${pg.iv.toFixed(2)}%` : '—',
                          diffVal: pg.entryIV > 0 && pg.iv > 0 ? `${ds(pg.iv - pg.entryIV)}${(pg.iv - pg.entryIV).toFixed(2)}%` : '—',
                          currentColor: '#8b5cf6',
                          diffColor: dc(pg.iv - pg.entryIV),
                        },
                        {
                          label: 'Γ Gamma',
                          entryVal: pg.entryGamma !== 0 ? pg.entryGamma.toFixed(4) : '—',
                          currentVal: pg.gamma !== 0 ? pg.gamma.toFixed(4) : '—',
                          diffVal: pg.entryGamma !== 0 && pg.gamma !== 0 ? `${ds(pg.gamma - pg.entryGamma)}${(pg.gamma - pg.entryGamma).toFixed(4)}` : '—',
                          currentColor: pg.gamma >= 0 ? '#06b6d4' : '#ef4444',
                          diffColor: dc(pg.gamma - pg.entryGamma),
                        },
                        {
                          label: 'Net P&L',
                          entryVal: '',
                          currentVal: `${totalPnL >= 0 ? '+' : ''}₹${totalPnL.toFixed(2)}`,
                          diffVal: '',
                          currentColor: totalPnL >= 0 ? '#10b981' : '#ef4444',
                          diffColor: subtleTextColor,
                        },
                      ];
                      return (
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                          {groups.map((g, i) => (
                            <div key={i} style={{
                              flex: '1 1 120px',
                              background: theme === 'dark' ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)',
                              border: `1px solid ${cardBorder}`,
                              borderRadius: '6px',
                              padding: '6px 10px',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: '4px',
                            }}>
                              <div style={{ fontSize: '10px', fontWeight: '600', color: subtleTextColor, letterSpacing: '0.4px', textTransform: 'uppercase' }}>
                                {g.label}
                              </div>
                              {g.entryVal ? (
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px', fontSize: '12px', fontWeight: '700' }}>
                                  <span style={{ color: mutedColor }}>{g.entryVal}</span>
                                  <span style={{ color: g.currentColor }}>{g.currentVal}</span>
                                  <span style={{ color: g.diffColor }}>{g.diffVal}</span>
                                </div>
                              ) : (
                                <div style={{ fontSize: '14px', fontWeight: '700', color: g.currentColor }}>{g.currentVal}</div>
                              )}
                            </div>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              height: '100%',
              color: subtleTextColor,
              fontSize: '14px',
              flexDirection: 'column',
              gap: '0.5rem'
            }}>
              <div style={{ fontSize: '48px' }}>📊</div>
              <div>No positions yet</div>
              <div style={{ fontSize: '12px' }}>Click on any option to add a position</div>
            </div>
          )}
        </div>

        {/* Margin strip — broker-terminal style, shown when positions exist */}
        {positions.length > 0 && (posMargin || posMarginLoading) && (
          <div style={{
            borderTop: `1px solid ${cardBorder}`,
            background: theme === 'dark' ? 'rgba(59,130,246,0.04)' : 'rgba(59,130,246,0.03)',
            display: 'flex',
            alignItems: 'center',
            padding: '0',
            flexShrink: 0,
            overflowX: 'auto',
            height: '46px',
          }}>
            {/* Margin label + refresh button */}
            <div style={{ padding: '0 10px 0 14px', borderRight: `1px solid ${cardBorder}`, height: '100%', display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
              <span style={{ fontSize: '10px', fontWeight: '700', color: subtleTextColor, letterSpacing: '0.8px', textTransform: 'uppercase' }}>Margin</span>
              <button
                onClick={refreshMargin}
                disabled={posMarginLoading || positions.length === 0}
                title="Refresh margin"
                style={{
                  background: 'transparent', border: 'none', cursor: posMarginLoading || positions.length === 0 ? 'not-allowed' : 'pointer',
                  padding: '2px', display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: posMarginLoading || positions.length === 0 ? 0.4 : 1,
                }}
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={subtleTextColor} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                  style={{ animation: posMarginLoading ? 'spin 1s linear infinite' : 'none' }}>
                  <polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
                </svg>
              </button>
            </div>
            {posMarginLoading ? (
              <span style={{ fontSize: '11px', color: subtleTextColor, fontStyle: 'italic', padding: '0 16px' }}>Fetching…</span>
            ) : posMargin ? (() => {
              const m = posMargin.margins?.[0];
              const fmt = (v: number) => v >= 1000 ? `₹${(v / 1000).toFixed(2)}K` : `₹${v.toFixed(2)}`;
              const cells: { label: string; value: string; accent?: boolean }[] = [
                { label: 'SPAN', value: fmt(m?.span_margin ?? 0) },
                { label: 'EXPOSURE', value: fmt(m?.exposure_margin ?? 0) },
                { label: 'EQUITY', value: fmt(m?.equity_margin ?? 0) },
                { label: 'PREMIUM', value: fmt(m?.net_buy_premium ?? 0) },
                { label: 'REQUIRED', value: fmt(posMargin.required_margin), accent: true },
                { label: 'TOTAL', value: fmt(posMargin.final_margin), accent: true },
              ];
              return cells.map((c, i) => (
                <div key={c.label} style={{
                  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                  padding: '0 16px', height: '100%', flexShrink: 0,
                  borderRight: i < cells.length - 1 ? `1px solid ${cardBorder}` : 'none',
                }}>
                  <span style={{ fontSize: '9px', fontWeight: '700', color: subtleTextColor, letterSpacing: '0.6px', textTransform: 'uppercase', marginBottom: '2px' }}>{c.label}</span>
                  <span style={{ fontSize: '13px', fontWeight: '700', color: c.accent ? '#3b82f6' : textColor, fontVariantNumeric: 'tabular-nums' }}>{c.value}</span>
                </div>
              ));
            })() : (
              <span style={{ fontSize: '11px', color: subtleTextColor, padding: '0 14px' }}>Click ↺ to fetch</span>
            )}
          </div>
        )}

        {/* MTM Chart — only shown in standalone (non-embedded) mode; embedded mode uses the right-panel AnalyzerPnL */}
        {!embedded && positions.length > 0 && (
          <div style={{
            borderTop: `1px solid ${cardBorder}`,
            background: cardBg,
            borderRadius: '0 0 12px 12px',
            height: '420px',
          }}>
            <AnalyzerPnL
              strategyId={activeStrategy}
              positions={positions}
              theme={theme}
              strategyName={strategyNames[activeStrategy]}
              exitEvent={tpslTriggered && activeTpslTriggeredAt
                ? { timestamp: activeTpslTriggeredAt, kind: tpslTriggered === 'TP' ? 'target' : 'sl', ...(tpslTriggered === 'SL' && activeSL > 0 ? { slAmount: activeSL } : {}) }
                : null}
            />
          </div>
        )}
      </div>

      {/* Order Dialog */}
      {showOrderDialog && orderDialogData && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(0, 0, 0, 0.7)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 2000,
        }}>
          <div style={{
            background: bgColor,
            borderRadius: '12px',
            padding: '2rem',
            minWidth: '400px',
            boxShadow: '0 20px 60px rgba(0, 0, 0, 0.5)',
            border: `1px solid ${cardBorder}`,
          }}>
            {/* Dialog Header */}
            <div style={{
              marginBottom: '1.5rem',
              textAlign: 'center'
            }}>
              <h3 style={{
                margin: '0 0 0.5rem 0',
                fontSize: '20px',
                fontWeight: '600',
                color: textColor
              }}>
                Add Position
              </h3>
              <div style={{
                fontSize: '13px',
                color: subtleTextColor
              }}>
                Select your action and lot size
              </div>
            </div>

            {/* Order Details */}
            <div style={{
              background: cardBg,
              borderRadius: '8px',
              padding: '1.25rem',
              marginBottom: '1.5rem',
              border: `1px solid ${cardBorder}`,
            }}>
              <div style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '0.75rem'
              }}>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}>
                  <span style={{ fontSize: '13px', color: subtleTextColor }}>Instrument:</span>
                  <span style={{ fontSize: '14px', fontWeight: '600', color: textColor }}>
                    {orderDialogData.instrument}
                  </span>
                </div>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}>
                  <span style={{ fontSize: '13px', color: subtleTextColor }}>Strike:</span>
                  <span style={{ fontSize: '14px', fontWeight: '600', color: textColor }}>
                    {orderDialogData.strike}
                  </span>
                </div>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}>
                  <span style={{ fontSize: '13px', color: subtleTextColor }}>Option Type:</span>
                  <span style={{
                    fontSize: '14px',
                    fontWeight: '600',
                    color: orderDialogData.optionType === 'CE' ? '#3b82f6' : '#ef4444'
                  }}>
                    {orderDialogData.optionType === 'CE' ? 'CALL' : 'PUT'}
                  </span>
                </div>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}>
                  <span style={{ fontSize: '13px', color: subtleTextColor }}>Expiry:</span>
                  <span style={{ fontSize: '14px', fontWeight: '600', color: textColor }}>
                    {orderDialogData.expiry}
                  </span>
                </div>
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingTop: '0.5rem',
                  borderTop: `1px solid ${cardBorder}`,
                }}>
                  <span style={{ fontSize: '13px', color: subtleTextColor }}>Current LTP:</span>
                  <span style={{
                    fontSize: '16px',
                    fontWeight: '600',
                    color: '#10b981'
                  }}>
                    ₹{orderDialogData.ltp.toFixed(2)}
                  </span>
                </div>

                {/* Entry Price Input */}
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingTop: '0.5rem',
                }}>
                  <label style={{ fontSize: '13px', color: subtleTextColor, fontWeight: '600' }}>Entry Price:</label>
                  <input
                    type="number"
                    min="0.05"
                    step="0.05"
                    value={entryPrice}
                    onChange={(e) => setEntryPrice(Math.max(0.05, parseFloat(e.target.value) || 0))}
                    style={{
                      padding: '8px 12px',
                      background: inputBg,
                      border: `2px solid #3b82f6`,
                      borderRadius: '6px',
                      color: textColor,
                      fontSize: '14px',
                      fontWeight: '600',
                      width: '120px',
                      textAlign: 'center',
                      outline: 'none',
                    }}
                  />
                </div>

                {/* Spot Price Input */}
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingTop: '0.5rem',
                }}>
                  <label style={{ fontSize: '13px', fontWeight: '600', color: '#facc15' }}>
                    Spot Price:
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.05"
                    value={dialogSpotPrice || ''}
                    placeholder="Auto"
                    onChange={(e) => setDialogSpotPrice(parseFloat(e.target.value) || 0)}
                    style={{
                      padding: '8px 12px',
                      background: inputBg,
                      border: `2px solid #facc15`,
                      borderRadius: '6px',
                      color: '#facc15',
                      fontSize: '14px',
                      fontWeight: '600',
                      width: '120px',
                      textAlign: 'center',
                      outline: 'none',
                    }}
                  />
                </div>

                {/* Entry Date Input */}
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingTop: '0.5rem',
                }}>
                  <label style={{ fontSize: '13px', color: subtleTextColor, fontWeight: '600' }}>Entry Date:</label>
                  <input
                    type="date"
                    value={entryDate}
                    onChange={(e) => setEntryDate(e.target.value)}
                    style={{
                      padding: '8px 12px',
                      background: inputBg,
                      border: `2px solid #3b82f6`,
                      borderRadius: '6px',
                      color: textColor,
                      fontSize: '14px',
                      fontWeight: '600',
                      width: '150px',
                      outline: 'none',
                    }}
                  />
                </div>

                {/* Entry Time Input */}
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingTop: '0.5rem',
                }}>
                  <label style={{ fontSize: '13px', color: subtleTextColor, fontWeight: '600' }}>Entry Time:</label>
                  <input
                    type="time"
                    value={entryTime}
                    onChange={(e) => setEntryTime(e.target.value)}
                    style={{
                      padding: '8px 12px',
                      background: inputBg,
                      border: `2px solid #3b82f6`,
                      borderRadius: '6px',
                      color: textColor,
                      fontSize: '14px',
                      fontWeight: '600',
                      width: '120px',
                      outline: 'none',
                    }}
                  />
                </div>

                {/* Lot Size Input */}
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  paddingTop: '0.5rem',
                }}>
                  <label style={{ fontSize: '13px', color: subtleTextColor }}>Lot Size:</label>
                  <input
                    type="number"
                    min="1"
                    value={lotSize}
                    onChange={(e) => setLotSize(Math.max(1, parseInt(e.target.value) || 1))}
                    style={{
                      padding: '8px 12px',
                      background: inputBg,
                      border: `1px solid ${inputBorder}`,
                      borderRadius: '6px',
                      color: textColor,
                      fontSize: '14px',
                      fontWeight: '600',
                      width: '100px',
                      textAlign: 'center',
                      outline: 'none',
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div style={{
              display: 'flex',
              gap: '1rem'
            }}>
              <button
                onClick={handleBuyOrder}
                style={{
                  flex: 1,
                  padding: '1rem',
                  background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                  border: 'none',
                  borderRadius: '8px',
                  color: '#ffffff',
                  fontSize: '15px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  boxShadow: '0 4px 12px rgba(16, 185, 129, 0.4)',
                  transition: 'all 0.2s ease',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.transform = 'translateY(-2px)';
                  e.currentTarget.style.boxShadow = '0 6px 16px rgba(16, 185, 129, 0.5)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.transform = 'translateY(0)';
                  e.currentTarget.style.boxShadow = '0 4px 12px rgba(16, 185, 129, 0.4)';
                }}
              >
                🟢 BUY
              </button>
              <button
                onClick={handleSellOrder}
                style={{
                  flex: 1,
                  padding: '1rem',
                  background: 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)',
                  border: 'none',
                  borderRadius: '8px',
                  color: '#ffffff',
                  fontSize: '15px',
                  fontWeight: '600',
                  cursor: 'pointer',
                  boxShadow: '0 4px 12px rgba(239, 68, 68, 0.4)',
                  transition: 'all 0.2s ease',
                }}
                onMouseEnter={(e) => {
                  e.currentTarget.style.transform = 'translateY(-2px)';
                  e.currentTarget.style.boxShadow = '0 6px 16px rgba(239, 68, 68, 0.5)';
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.transform = 'translateY(0)';
                  e.currentTarget.style.boxShadow = '0 4px 12px rgba(239, 68, 68, 0.4)';
                }}
              >
                🔴 SELL
              </button>
            </div>

            {/* Cancel Button */}
            <button
              onClick={() => {
                setShowOrderDialog(false);
                setOrderDialogData(null);
                setLotSize(1);
                setEntryPrice(0);
                setDialogSpotPrice(0);
              }}
              style={{
                width: '100%',
                marginTop: '1rem',
                padding: '0.75rem',
                background: 'transparent',
                border: `1px solid ${cardBorder}`,
                borderRadius: '8px',
                color: subtleTextColor,
                fontSize: '13px',
                fontWeight: '500',
                cursor: 'pointer',
                transition: 'all 0.2s ease',
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = cardBg;
                e.currentTarget.style.color = textColor;
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'transparent';
                e.currentTarget.style.color = subtleTextColor;
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {toastPortal}
    </>
  );
}
