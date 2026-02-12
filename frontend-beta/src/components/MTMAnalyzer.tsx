import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import DataEditor, { GridCellKind, GridColumn, Item } from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import { useMarketDataStore } from '../stores/useMarketDataStore';
import MTMChart from './MTMChart';

// Helper function to get display name from instrument key
const getDisplayName = (instrumentKey: string): string => {
  if (instrumentKey === 'NSE_INDEX|Nifty 50') return 'NIFTY';
  if (instrumentKey === 'NSE_INDEX|Nifty Bank') return 'BANKNIFTY';
  if (instrumentKey === 'NSE_INDEX|NIFTY FIN SERVICE') return 'FINNIFTY';
  if (instrumentKey === 'NSE_INDEX|NIFTY MID SELECT') return 'MIDCPNIFTY';
  if (instrumentKey === 'BSE_INDEX|SENSEX' || instrumentKey === 'BSE_INDEX|Sensex' || instrumentKey === 'BSE_INDEX|SENSEX 50') return 'SENSEX';

  const parts = instrumentKey.split('|');
  if (parts.length > 1) {
    return parts[1].trim();
  }

  return instrumentKey;
};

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
}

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
  onPositionsChange?: (positions: Position[]) => void; // Callback to sync positions to parent
  onOrderProcessed?: () => void; // Callback when orderData has been processed
  externalPositions?: Position[]; // Positions to add from outside (e.g. basket execute)
  onExternalPositionsConsumed?: () => void; // Called after externalPositions have been merged
}

export default function MTMAnalyzer({
  theme = 'dark',
  isOpen,
  onClose,
  orderData,
  embedded = false,
  onOpenChart,
  onPositionsChange,
  onOrderProcessed,
  externalPositions,
  onExternalPositionsConsumed,
}: MTMAnalyzerProps) {
  // Theme colors
  const bgColor = theme === 'light' ? '#ffffff' : '#1a1a1a';
  const cardBg = theme === 'light' ? 'rgba(0, 0, 0, 0.03)' : 'rgba(255, 255, 255, 0.03)';
  const cardBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)';
  const textColor = theme === 'light' ? '#000000' : '#ffffff';
  const subtleTextColor = theme === 'light' ? '#6b7280' : '#9ca3af';
  const inputBg = theme === 'light' ? '#ffffff' : '#1a1a1a';
  const inputBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.1)';

  // State
  const [positions, setPositions] = useState<Position[]>([]);
  const [showGreeks, setShowGreeks] = useState(false);
  const [showOrderDialog, setShowOrderDialog] = useState(false);
  const [orderDialogData, setOrderDialogData] = useState<typeof orderData>(null);
  const [lotSize, setLotSize] = useState<number>(1);
  const [totalQty, setTotalQty] = useState<number>(1); // lotSize * contractSize, used for P&L
  const [entryPrice, setEntryPrice] = useState<number>(0);
  const [entryDate, setEntryDate] = useState<string>('');
  const [entryTime, setEntryTime] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [position, setPosition] = useState({ x: 100, y: 100 });
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [size, setSize] = useState({ width: 1100, height: 650 });
  const [isResizing, setIsResizing] = useState<string | null>(null);
  const [resizeStart, setResizeStart] = useState({ x: 0, y: 0, width: 0, height: 0 });

  // Global TP / SL
  // Draft values are what the user is currently typing — only committed on Enter/blur
  const [globalTPDraft, setGlobalTPDraft] = useState<string>('');
  const [globalSLDraft, setGlobalSLDraft] = useState<string>('');
  // Active values are the confirmed numbers used for monitoring
  const [activeTP, setActiveTP] = useState<number>(0);
  const [activeSL, setActiveSL] = useState<number>(0);
  const [tpslTriggered, setTpslTriggered] = useState<'TP' | 'SL' | null>(null);
  const tpslTriggeredRef = useRef<'TP' | 'SL' | null>(null);
  const positionsFrozenRef = useRef<boolean>(false); // when true, skip all market data updates

  // Zustand store for market data
  const { marketData } = useMarketDataStore();

  // Load positions from localStorage on mount
  useEffect(() => {
    const savedPositions = localStorage.getItem('mtm-analyzer-positions');
    if (savedPositions) {
      try {
        const parsedPositions = JSON.parse(savedPositions);
        if (Array.isArray(parsedPositions) && parsedPositions.length > 0) {
          setPositions(parsedPositions);
        }
      } catch (error) {
        console.error('Failed to parse saved positions:', error);
      }
    }
  }, []); // Only run on mount

  // Sync positions to localStorage so the standalone tab can pick them up
  useEffect(() => {
    if (positions.length > 0) {
      localStorage.setItem('mtm-analyzer-positions', JSON.stringify(positions));
    } else {
      // Clear localStorage when all positions are deleted
      localStorage.removeItem('mtm-analyzer-positions');
    }
    // Also sync to parent component if callback is provided
    if (onPositionsChange) {
      onPositionsChange(positions);
    }
  }, [positions, onPositionsChange]);

  // Show order dialog when orderData prop changes
  useEffect(() => {
    if (orderData && isOpen) {
      setOrderDialogData(orderData);
      setShowOrderDialog(true);
      setEntryPrice(orderData.ltp);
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
  // Use a ref to track the last consumed array reference and prevent double-append
  const lastConsumedExternalRef = useRef<Position[] | null>(null);
  useEffect(() => {
    if (!externalPositions || externalPositions.length === 0) return;
    if (externalPositions === lastConsumedExternalRef.current) return;
    lastConsumedExternalRef.current = externalPositions;
    onExternalPositionsConsumed?.();
    setPositions(prev => [...prev, ...externalPositions]);
  }, [externalPositions]);

  // Define columns for the grid - optimized widths to fit without scrolling
  const columns: GridColumn[] = useMemo(() => [
    { id: 'instrument', title: 'Inst', width: 75 },
    { id: 'strike', title: 'Strike', width: 70 },
    { id: 'lotSize', title: 'Lot', width: 50 },
    { id: 'expiry', title: 'Expiry', width: 90 },
    { id: 'optionType', title: 'Type', width: 50 },
    { id: 'transactionType', title: 'B/S', width: 50 },
    { id: 'entryPrice', title: 'Entry ₹', width: 85 },
    { id: 'entryDate', title: 'Entry Date', width: 95 },
    { id: 'entryTime', title: 'Time', width: 80 },
    { id: 'currentLTP', title: 'Current ₹', width: 85 },
    { id: 'pnl', title: 'P&L', width: 100 },
    { id: 'delete', title: '', width: 45 }, // Delete button column
  ], []);

  // Greeks columns
  const greeksColumns: GridColumn[] = useMemo(() => [
    { id: 'instrument', title: 'Inst', width: 65 },
    { id: 'strike', title: 'Strike', width: 70 },
    { id: 'lotSize', title: 'Lot', width: 45 },
    { id: 'expiry', title: 'Expiry', width: 85 },
    { id: 'optionType', title: 'Type', width: 45 },
    { id: 'transactionType', title: 'B/S', width: 45 },
    { id: 'entryPrice', title: 'Entry ₹', width: 80 },
    { id: 'currentLTP', title: 'LTP ₹', width: 75 },
    { id: 'pnl', title: 'MTM', width: 80 },
    { id: 'delta', title: 'Delta', width: 70 },
    { id: 'theta', title: 'Theta', width: 70 },
    { id: 'vega', title: 'Vega', width: 70 },
    { id: 'iv', title: 'IV %', width: 70 },
    { id: 'gamma', title: 'Gamma', width: 75 },
  ], []);

  // Update current LTP and P&L in real-time using exact instrumentKey from WebSocket
  useEffect(() => {
    if (positionsFrozenRef.current) return; // TP/SL triggered — keep positions frozen
    if (positions.length === 0 || marketData.size === 0) return;

    setPositions(prevPositions => {
      let hasChanges = false;

      const updatedPositions = prevPositions.map((position) => {
        let currentLTP = position.currentLTP;

        console.log(`MTMAnalyzer - Looking for instrumentKey: ${position.instrumentKey}`);
        console.log(`MTMAnalyzer - Strike: ${position.strike}, Type: ${position.optionType}, Expiry: ${position.expiry}`);

        // First, try to get data using the exact instrumentKey
        const exactData = marketData.get(position.instrumentKey);

        if (exactData && exactData.ltp && exactData.ltp > 0) {
          currentLTP = exactData.ltp;
          console.log(`MTMAnalyzer - ✅ Found LTP using exact key ${position.instrumentKey}: ${exactData.ltp}`);
        } else {
          console.log(`MTMAnalyzer - ❌ Exact key not found. Searching through ${marketData.size} keys...`);
          // Fallback: search through market data to find matching option contract
          let foundMatch = false;
          const strikeStr = position.strike.toString();
          const optionType = position.optionType; // CE or PE
          const instrumentName = position.instrument.toUpperCase(); // NIFTY, BANKNIFTY, etc.

          marketData.forEach((data, key) => {
            // Skip if already found a match
            if (foundMatch) return;

            // Skip index keys (they don't have strikes)
            if (key.includes('NSE_INDEX') || key.includes('BSE_INDEX')) return;

            // Match criteria:
            // 1. Key must contain the strike price
            // 2. Key must contain the option type (CE or PE)
            // 3. Key must be for the correct underlying instrument

            const keyUpper = key.toUpperCase();

            // Check if key contains strike and option type
            if (key.includes(strikeStr) && key.includes(` ${optionType} `)) {
              // Check if it's for the right instrument
              if (keyUpper.includes(instrumentName)) {
                if (data.ltp && data.ltp > 0) {
                  currentLTP = data.ltp;
                  foundMatch = true;
                  console.log(`MTMAnalyzer - ✅ Found LTP via fallback search for ${instrumentName} ${strikeStr} ${optionType}: ${data.ltp} (key: ${key})`);
                }
              }
            }
          });
        }

        // Calculate P&L using totalQty (lotCount * contractSize, e.g. 2 * 75 = 150)
        const qty = position.totalQty || position.lotSize; // fallback for old saved positions
        let pnl = 0;
        if (position.transactionType === 'BUY') {
          pnl = (currentLTP - position.entryLTP) * qty;
        } else {
          pnl = (position.entryLTP - currentLTP) * qty;
        }

        // Check if values changed
        if (currentLTP !== position.currentLTP || pnl !== position.pnl) {
          hasChanges = true;
          return {
            ...position,
            currentLTP,
            pnl
          };
        }

        return position;
      });

      // Only trigger re-render if something actually changed
      return hasChanges ? updatedPositions : prevPositions;
    });
  }, [marketData, positions.length]);

  // Monitor total P&L against Global TP / SL and close all positions when triggered
  // Only fires against activeTP / activeSL — confirmed values, not mid-typing drafts
  useEffect(() => {
    if (tpslTriggeredRef.current) return; // already triggered once — don't re-fire
    if (positions.length === 0) return;
    if (activeTP <= 0 && activeSL <= 0) return; // nothing set yet

    const currentPnL = positions.reduce((sum, pos) => sum + pos.pnl, 0);

    if (activeTP > 0 && currentPnL >= activeTP) {
      tpslTriggeredRef.current = 'TP';
      positionsFrozenRef.current = true;
      setTpslTriggered('TP');
    } else if (activeSL > 0 && currentPnL <= -activeSL) {
      tpslTriggeredRef.current = 'SL';
      positionsFrozenRef.current = true;
      setTpslTriggered('SL');
    }
  }, [positions, activeTP, activeSL]);

  // Handle Buy Order
  const handleBuyOrder = useCallback(() => {
    if (!orderDialogData || lotSize <= 0 || entryPrice <= 0) return;

    // Convert entry date and time to timestamp
    const entryDateTime = new Date(`${entryDate}T${entryTime}`).getTime();

    console.log('MTMAnalyzer - Creating BUY position with instrumentKey:', orderDialogData.instrumentKey);
    console.log('MTMAnalyzer - Order data:', orderDialogData);
    console.log('MTMAnalyzer - Entry DateTime:', new Date(entryDateTime).toLocaleString());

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
      currentLTP: entryPrice,
      pnl: 0,
      entryDateTime: entryDateTime,
    };

    console.log('MTMAnalyzer - New position created:', newPosition);

    setPositions(prev => [...prev, newPosition]);
    setShowOrderDialog(false);
    setOrderDialogData(null);
    setLotSize(1);
    setTotalQty(1);
    setEntryPrice(0);
  }, [orderDialogData, lotSize, totalQty, entryPrice, entryDate, entryTime]);

  // Handle Sell Order
  const handleSellOrder = useCallback(() => {
    if (!orderDialogData || lotSize <= 0 || entryPrice <= 0) return;

    // Convert entry date and time to timestamp
    const entryDateTime = new Date(`${entryDate}T${entryTime}`).getTime();

    console.log('MTMAnalyzer - Creating SELL position with instrumentKey:', orderDialogData.instrumentKey);
    console.log('MTMAnalyzer - Order data:', orderDialogData);
    console.log('MTMAnalyzer - Entry DateTime:', new Date(entryDateTime).toLocaleString());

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
      currentLTP: entryPrice,
      pnl: 0,
      entryDateTime: entryDateTime,
    };

    console.log('MTMAnalyzer - New position created:', newPosition);

    setPositions(prev => [...prev, newPosition]);
    setShowOrderDialog(false);
    setOrderDialogData(null);
    setLotSize(1);
    setTotalQty(1);
    setEntryPrice(0);
  }, [orderDialogData, lotSize, totalQty, entryPrice, entryDate, entryTime]);

  // Handle Delete Position
  const handleDeletePosition = useCallback((positionId: string) => {
    setPositions(prev => prev.filter(pos => pos.id !== positionId));
    console.log('MTMAnalyzer - Deleted position:', positionId);
  }, []);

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
    const result: { [instrument: string]: { delta: number; theta: number; vega: number; gamma: number; iv: number; ivCount: number } } = {};

    Object.entries(groupedPositions).forEach(([instrument, groupPositions]) => {
      let totalDelta = 0;
      let totalTheta = 0;
      let totalVega = 0;
      let totalGamma = 0;
      let totalIV = 0;
      let ivCount = 0;

      groupPositions.forEach(pos => {
        const liveData = marketData.get(pos.instrumentKey);
        if (!liveData) return;
        const isSell = pos.transactionType === 'SELL';
        const qty = pos.lotSize;

        const rawDelta = liveData.delta || 0;
        totalDelta += (isSell ? -1 : 1) * rawDelta * qty;

        const rawTheta = liveData.theta || 0;
        totalTheta += (isSell ? Math.abs(rawTheta) : -Math.abs(rawTheta)) * qty;

        const rawVega = liveData.vega || 0;
        totalVega += (isSell ? -Math.abs(rawVega) : Math.abs(rawVega)) * qty;

        const rawGamma = liveData.gamma || 0;
        totalGamma += (isSell ? -Math.abs(rawGamma) : Math.abs(rawGamma)) * qty;

        const iv = liveData.iv || 0;
        if (iv > 0) {
          totalIV += iv;
          ivCount++;
        }
      });

      result[instrument] = { delta: totalDelta, theta: totalTheta, vega: totalVega, gamma: totalGamma, iv: ivCount > 0 ? totalIV / ivCount : 0, ivCount };
    });

    return result;
  }, [groupedPositions, marketData]);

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
    Object.values(groupPositionalGreeks).forEach(pg => {
      delta += pg.delta;
      theta += pg.theta;
      vega += pg.vega;
      gamma += pg.gamma;
      if (pg.ivCount > 0) { ivSum += pg.iv * pg.ivCount; ivCount += pg.ivCount; }
    });
    return { delta, theta, vega, gamma, iv: ivCount > 0 ? ivSum / ivCount : 0 };
  }, [groupPositionalGreeks]);

  // Calculate total P&L
  const totalPnL = useMemo(() => {
    return positions.reduce((sum, pos) => sum + pos.pnl, 0);
  }, [positions]);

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

  if (!isOpen) return null;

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
        {/* Header */}
        <div
          className="dialog-header"
          style={{
            padding: '0.5rem 1.5rem 0.65rem 1.5rem',
            borderBottom: `1px solid ${cardBorder}`,
            display: 'flex',
            flexDirection: 'column',
            cursor: 'grab',
            background: cardBg,
            borderRadius: '12px 12px 0 0',
            gap: '0.1rem',
          }}
        >
          {/* Top row with title and close button */}
          <div style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}>
            <h3 style={{
              margin: 0,
              fontSize: '16px',
              fontWeight: '600',
              color: textColor
            }}>
              MTM Analyzer
            </h3>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              {/* Greeks Toggle Button */}
              <button
                onClick={() => setShowGreeks(prev => !prev)}
                title="Toggle Greeks view"
                style={{
                  background: showGreeks ? 'rgba(139, 92, 246, 0.15)' : 'transparent',
                  border: showGreeks ? '1px solid rgba(139, 92, 246, 0.5)' : '1px solid transparent',
                  color: showGreeks ? '#8b5cf6' : subtleTextColor,
                  cursor: 'pointer',
                  padding: '0 10px',
                  height: '28px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: '6px',
                  fontSize: '12px',
                  fontWeight: '600',
                  letterSpacing: '0.3px',
                  transition: 'all 0.2s',
                }}
                onMouseEnter={(e) => {
                  if (!showGreeks) {
                    e.currentTarget.style.background = 'rgba(139, 92, 246, 0.1)';
                    e.currentTarget.style.color = '#8b5cf6';
                  }
                }}
                onMouseLeave={(e) => {
                  if (!showGreeks) {
                    e.currentTarget.style.background = 'transparent';
                    e.currentTarget.style.color = subtleTextColor;
                  }
                }}
              >
                Greeks
              </button>
              {/* Chart button - Opens chart in right panel if embedded, otherwise opens in new tab */}
              <button
                onClick={() => {
                  if (embedded && onOpenChart) {
                    // In embedded mode, open chart in the right panel
                    onOpenChart();
                  } else {
                    // Save positions to localStorage for the new tab to read
                    localStorage.setItem('mtm-analyzer-positions', JSON.stringify(positions));
                    // Open standalone MTM Analyzer in a new tab
                    const url = `${window.location.origin}${window.location.pathname}?view=mtm-analyzer`;
                    window.open(url, '_blank');
                  }
                }}
                title={embedded ? "Open chart" : "Open in new tab"}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: subtleTextColor,
                  cursor: 'pointer',
                  padding: '0',
                  width: '32px',
                  height: '32px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: '6px',
                  transition: 'all 0.2s',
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
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M4 4V19C4 19.5523 4.44772 20 5 20H20M8 16L10.5 10.5L13.5 13.5L17.2727 7L20 9.66667" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </button>
              {/* Close button */}
              <button
                onClick={onClose}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: subtleTextColor,
                  fontSize: '24px',
                  cursor: 'pointer',
                  padding: '0',
                  width: '32px',
                  height: '32px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: '6px',
                  transition: 'all 0.2s',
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
                ×
              </button>
            </div>
          </div>

          {/* P&L Summary - Total and Group-wise */}
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '2rem',
          }}>
            {/* Total P&L */}
            <div style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '0.1rem',
            }}>
              <div style={{
                fontSize: '11px',
                color: subtleTextColor,
                fontWeight: '500',
                letterSpacing: '0.5px',
              }}>
                TOTAL P&L
              </div>
              <div style={{
                fontSize: '26px',
                fontWeight: '700',
                color: totalPnL >= 0 ? '#10b981' : '#ef4444',
                textShadow: totalPnL >= 0
                  ? '0 2px 8px rgba(16, 185, 129, 0.3)'
                  : '0 2px 8px rgba(239, 68, 68, 0.3)',
              }}>
                {totalPnL >= 0 ? '+' : ''}₹{totalPnL.toFixed(2)}
              </div>
            </div>

            {/* Group-wise P&L */}
            {Object.keys(groupedPositions).length > 0 && (
              <div style={{
                display: 'flex',
                gap: '1.5rem',
                alignItems: 'center',
              }}>
                {Object.entries(groupPnLs).map(([instrument, pnl]) => (
                  <div key={instrument} style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: '0.2rem',
                  }}>
                    <div style={{
                      fontSize: '11px',
                      color: subtleTextColor,
                      fontWeight: '600',
                      letterSpacing: '0.5px',
                    }}>
                      {instrument}
                    </div>
                    <div style={{
                      fontSize: '18px',
                      fontWeight: '700',
                      color: pnl >= 0 ? '#10b981' : '#ef4444',
                    }}>
                      {pnl >= 0 ? '+' : ''}₹{pnl.toFixed(2)}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Global TP / SL inputs */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginLeft: 'auto' }}>
              {/* Take Profit pill */}
              <div style={{
                display: 'flex',
                alignItems: 'center',
                height: '32px',
                borderRadius: '7px',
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
                  <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                    <circle cx="6" cy="6" r="5" stroke="#10b981" strokeWidth="1.5"/>
                    <circle cx="6" cy="6" r="2.5" fill="#10b981"/>
                  </svg>
                  <span style={{ fontSize: '11px', fontWeight: '700', color: '#10b981', letterSpacing: '0.4px' }}>TARGET</span>
                  {activeTP > 0 && (
                    <span style={{ fontSize: '11px', fontWeight: '700', color: '#10b981' }}>₹{activeTP}</span>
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
                    setActiveTP(!isNaN(v) && v > 0 ? v : 0);
                    tpslTriggeredRef.current = null;
                    positionsFrozenRef.current = false;
                    setTpslTriggered(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const v = parseFloat(globalTPDraft);
                      setActiveTP(!isNaN(v) && v > 0 ? v : 0);
                      tpslTriggeredRef.current = null;
                      setTpslTriggered(null);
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
                height: '30px',
                borderRadius: '7px',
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
                  <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                    <path d="M6 1L10.5 3V6.5C10.5 8.8 8.5 10.5 6 11C3.5 10.5 1.5 8.8 1.5 6.5V3L6 1Z" stroke="#ef4444" strokeWidth="1.4" strokeLinejoin="round"/>
                    <path d="M4 6l1.5 1.5L8 4.5" stroke="#ef4444" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                  <span style={{ fontSize: '11px', fontWeight: '700', color: '#ef4444', letterSpacing: '0.4px' }}>SL</span>
                  {activeSL > 0 && (
                    <span style={{ fontSize: '11px', fontWeight: '700', color: '#ef4444' }}>₹{activeSL}</span>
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
                    setActiveSL(!isNaN(v) && v > 0 ? v : 0);
                    tpslTriggeredRef.current = null;
                    positionsFrozenRef.current = false;
                    setTpslTriggered(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      const v = parseFloat(globalSLDraft);
                      setActiveSL(!isNaN(v) && v > 0 ? v : 0);
                      tpslTriggeredRef.current = null;
                      setTpslTriggered(null);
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
        <div style={{ flex: 1, position: 'relative', overflowY: 'auto', padding: '0.5rem' }}>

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
                    All positions have been closed.
                  </div>
                </div>
              </div>
              <button
                onClick={() => {
                  setTpslTriggered(null);
                  tpslTriggeredRef.current = null;
                  positionsFrozenRef.current = false;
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

          {positions.length > 0 ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {Object.entries(groupedPositions).map(([instrument, groupPositions]) => {
                const groupPnL = groupPnLs[instrument];
                const rowHeight = 36;
                const headerHeight = 40;
                const gridHeight = headerHeight + (groupPositions.length * rowHeight);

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
                        {instrument}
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
                          const position = groupPositions[row];
                          const activeColumns = showGreeks ? greeksColumns : columns;
                          const column = activeColumns[col];

                          if (!position || !column || !column.id) {
                            return {
                              kind: GridCellKind.Text,
                              data: '',
                              displayData: '',
                              allowOverlay: false,
                            };
                          }

                          const columnId = column.id;

                          if (columnId === 'instrument') {
                            return {
                              kind: GridCellKind.Text,
                              data: position.instrument,
                              displayData: position.instrument,
                              allowOverlay: false,
                            };
                          }

                          if (columnId === 'strike') {
                            return {
                              kind: GridCellKind.Number,
                              data: position.strike,
                              displayData: position.strike.toString(),
                              allowOverlay: false,
                            };
                          }

                          if (columnId === 'lotSize') {
                            return {
                              kind: GridCellKind.Number,
                              data: position.lotSize,
                              displayData: position.lotSize.toString(),
                              allowOverlay: false,
                            };
                          }

                          if (columnId === 'expiry') {
                            return {
                              kind: GridCellKind.Text,
                              data: position.expiry,
                              displayData: position.expiry,
                              allowOverlay: false,
                            };
                          }

                          if (columnId === 'optionType') {
                            return {
                              kind: GridCellKind.Text,
                              data: position.optionType,
                              displayData: position.optionType,
                              allowOverlay: false,
                              themeOverride: {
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
                              themeOverride: {
                                textDark: '#3b82f6',
                              },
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
                              themeOverride: {
                                textDark: '#8b5cf6',
                              },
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
                              themeOverride: {
                                textDark: '#8b5cf6',
                              },
                            };
                          }

                          if (columnId === 'currentLTP') {
                            return {
                              kind: GridCellKind.Number,
                              data: position.currentLTP,
                              displayData: `₹${position.currentLTP.toFixed(2)}`,
                              allowOverlay: false,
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
                              themeOverride: {
                                textDark: pnlColor,
                              },
                            };
                          }

                          if (columnId === 'delete') {
                            return {
                              kind: GridCellKind.Text,
                              data: '×',
                              displayData: '×',
                              allowOverlay: false,
                              themeOverride: {
                                textDark: '#ef4444',
                              },
                              cursor: 'pointer',
                            };
                          }

                          // Greeks columns - pull live data from marketData store
                          if (columnId === 'delta' || columnId === 'theta' || columnId === 'vega' || columnId === 'iv' || columnId === 'gamma') {
                            const liveData = marketData.get(position.instrumentKey);
                            const isSell = position.transactionType === 'SELL';
                            const qty = position.lotSize; // multiply greeks by lot size qty
                            let value = 0;
                            let displayValue = '—';
                            let color = subtleTextColor;

                            if (liveData) {
                              if (columnId === 'delta') {
                                // PE delta is naturally negative, CE is naturally positive.
                                // Selling flips the sign: sell PE → positive delta, sell CE → negative delta.
                                const raw = liveData.delta || 0;
                                value = (isSell ? -1 : 1) * raw * qty;
                                displayValue = raw !== 0 ? value.toFixed(2) : '—';
                                color = value >= 0 ? '#10b981' : '#ef4444';
                              } else if (columnId === 'theta') {
                                const raw = liveData.theta || 0;
                                value = (isSell ? Math.abs(raw) : -Math.abs(raw)) * qty;
                                displayValue = raw !== 0 ? value.toFixed(2) : '—';
                                color = value >= 0 ? '#10b981' : '#ef4444';
                              } else if (columnId === 'vega') {
                                const raw = liveData.vega || 0;
                                value = (isSell ? -Math.abs(raw) : Math.abs(raw)) * qty;
                                displayValue = raw !== 0 ? value.toFixed(2) : '—';
                                color = value >= 0 ? '#3b82f6' : '#ef4444';
                              } else if (columnId === 'iv') {
                                // IV is not multiplied by qty — it's a % value per contract
                                value = liveData.iv || 0;
                                displayValue = value !== 0 ? `${value.toFixed(2)}%` : '—';
                                color = '#8b5cf6';
                              } else if (columnId === 'gamma') {
                                const raw = liveData.gamma || 0;
                                value = (isSell ? -Math.abs(raw) : Math.abs(raw)) * qty;
                                displayValue = raw !== 0 ? value.toFixed(4) : '—';
                                color = value >= 0 ? '#06b6d4' : '#ef4444';
                              }
                            }

                            return {
                              kind: GridCellKind.Text,
                              data: displayValue,
                              displayData: displayValue,
                              allowOverlay: false,
                              themeOverride: {
                                textDark: color,
                              },
                            };
                          }

                          return {
                            kind: GridCellKind.Text,
                            data: '',
                            displayData: '',
                            allowOverlay: false,
                          };
                        }}
                        columns={showGreeks ? greeksColumns : columns}
                        rows={groupPositions.length}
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

                    {/* Positional Greeks Summary Row */}
                    {showGreeks && (() => {
                      const pg = groupPositionalGreeks[instrument];
                      if (!pg) return null;
                      // greeksColumns: inst(65) strike(70) lot(45) expiry(85) type(45) b/s(45) entry(80) ltp(75) mtm(80) delta(70) theta(70) vega(70) iv(70) gamma(75)
                      // Label spans first 9 cols = 65+70+45+85+45+45+80+75+80 = 590px, then delta/theta/vega/iv/gamma
                      const cells: { label: string; color: string; width: number }[] = [
                        { label: 'Positional Greeks', color: '#f59e0b', width: 590 },
                        { label: pg.delta !== 0 ? pg.delta.toFixed(2) : '—', color: pg.delta >= 0 ? '#10b981' : '#ef4444', width: 70 },
                        { label: pg.theta !== 0 ? pg.theta.toFixed(2) : '—', color: pg.theta >= 0 ? '#10b981' : '#ef4444', width: 70 },
                        { label: pg.vega !== 0 ? pg.vega.toFixed(2) : '—', color: pg.vega >= 0 ? '#3b82f6' : '#ef4444', width: 70 },
                        { label: pg.iv > 0 ? `${pg.iv.toFixed(2)}%` : '—', color: '#8b5cf6', width: 70 },
                        { label: pg.gamma !== 0 ? pg.gamma.toFixed(4) : '—', color: pg.gamma >= 0 ? '#06b6d4' : '#ef4444', width: 75 },
                      ];
                      return (
                        <div style={{
                          display: 'flex',
                          alignItems: 'center',
                          borderTop: `1px solid ${cardBorder}`,
                          background: theme === 'light' ? 'rgba(245, 158, 11, 0.06)' : 'rgba(245, 158, 11, 0.08)',
                          height: '34px',
                          overflow: 'hidden',
                        }}>
                          {cells.map((cell, i) => (
                            <div key={i} style={{
                              width: `${cell.width}px`,
                              minWidth: `${cell.width}px`,
                              padding: '0 8px',
                              fontSize: '12px',
                              fontWeight: '600',
                              color: cell.color,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              borderRight: i < cells.length - 1 ? `1px solid ${cardBorder}` : 'none',
                              height: '100%',
                              display: 'flex',
                              alignItems: 'center',
                            }}>
                              {cell.label}
                            </div>
                          ))}
                        </div>
                      );
                    })()}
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

                  {/* Greeks values row */}
                  <div style={{
                    display: 'flex',
                    alignItems: 'stretch',
                    height: '52px',
                  }}>
                    {[
                      { label: 'Delta', value: portfolioGreeks.delta !== 0 ? portfolioGreeks.delta.toFixed(2) : '—', color: portfolioGreeks.delta >= 0 ? '#10b981' : '#ef4444' },
                      { label: 'Theta', value: portfolioGreeks.theta !== 0 ? portfolioGreeks.theta.toFixed(2) : '—', color: portfolioGreeks.theta >= 0 ? '#10b981' : '#ef4444' },
                      { label: 'Vega', value: portfolioGreeks.vega !== 0 ? portfolioGreeks.vega.toFixed(2) : '—', color: portfolioGreeks.vega >= 0 ? '#3b82f6' : '#ef4444' },
                      { label: 'IV %', value: portfolioGreeks.iv > 0 ? `${portfolioGreeks.iv.toFixed(2)}%` : '—', color: '#8b5cf6' },
                      { label: 'Gamma', value: portfolioGreeks.gamma !== 0 ? portfolioGreeks.gamma.toFixed(4) : '—', color: portfolioGreeks.gamma >= 0 ? '#06b6d4' : '#ef4444' },
                      { label: 'Net P&L', value: `${totalPnL >= 0 ? '+' : ''}₹${totalPnL.toFixed(2)}`, color: totalPnL >= 0 ? '#10b981' : '#ef4444' },
                    ].map((item, i, arr) => (
                      <div key={item.label} style={{
                        flex: 1,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '3px',
                        borderRight: i < arr.length - 1 ? `1px solid ${cardBorder}` : 'none',
                        padding: '0 8px',
                      }}>
                        <div style={{ fontSize: '10px', color: subtleTextColor, fontWeight: '600', letterSpacing: '0.4px', textTransform: 'uppercase' }}>
                          {item.label}
                        </div>
                        <div style={{ fontSize: '15px', fontWeight: '700', color: item.color }}>
                          {item.value}
                        </div>
                      </div>
                    ))}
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

        {/* MTM Chart - Position chart buttons */}
        {positions.length > 0 && (
          <div style={{
            borderTop: `1px solid ${cardBorder}`,
            background: cardBg,
            borderRadius: '0 0 12px 12px',
          }}>
            <MTMChart positions={positions} theme={theme} />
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
    </>
  );
}
