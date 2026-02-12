import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import DataEditor, { GridCellKind, GridColumn, Item } from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';
import MTMChartInline from './MTMChartInline';
import { useOptionChainWebSocket } from '../hooks/useOptionChainWebSocket';

interface Position {
  id: string;
  instrument: string;
  instrumentKey: string;
  strike: number;
  lotSize: number;
  expiry: string;
  optionType: 'CE' | 'PE';
  transactionType: 'BUY' | 'SELL';
  entryLTP: number;
  currentLTP: number;
  pnl: number;
  entryDateTime: number;
}

type LayoutMode = 'side-by-side' | 'top-bottom';

export default function MTMAnalyzerPage() {
  const [positions, setPositions] = useState<Position[]>([]);
  const [layout, setLayout] = useState<LayoutMode>('side-by-side');
  const theme = 'dark';

  // Resizer state - splitPercent is the % of space given to the first panel (grid)
  const [splitPercent, setSplitPercent] = useState(50);
  const [isResizing, setIsResizing] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const gridPanelRef = useRef<HTMLDivElement>(null);
  const [gridPanelWidth, setGridPanelWidth] = useState(0);

  // Extract instrument keys from positions for WebSocket subscription
  const instrumentKeys = useMemo(() => {
    return [...new Set(positions.map(p => p.instrumentKey))];
  }, [positions]);

  // Get token from localStorage (assuming it's stored there)
  const [token, setToken] = useState<string>('');
  useEffect(() => {
    const storedToken = localStorage.getItem('access_token');
    if (storedToken) {
      setToken(storedToken);
    }
  }, []);

  // Subscribe to WebSocket for live market data
  const { isConnected } = useOptionChainWebSocket({
    token,
    instrumentKeys,
    enabled: token !== '' && instrumentKeys.length > 0,
  });

  // Theme colors
  const bgColor = '#1a1a1a';
  const cardBg = 'rgba(255, 255, 255, 0.03)';
  const cardBorder = 'rgba(255, 255, 255, 0.08)';
  const textColor = '#ffffff';
  const subtleTextColor = '#9ca3af';

  // Resizer drag handlers
  const handleResizeMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setIsResizing(true);
  }, []);

  useEffect(() => {
    if (!isResizing) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();

      let percent: number;
      if (layout === 'side-by-side') {
        percent = ((e.clientX - rect.left) / rect.width) * 100;
      } else {
        percent = ((e.clientY - rect.top) / rect.height) * 100;
      }

      // Clamp between 15% and 85%
      setSplitPercent(Math.min(85, Math.max(15, percent)));
    };

    const handleMouseUp = () => {
      setIsResizing(false);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [isResizing, layout]);

  // Track grid panel width via ResizeObserver so columns can adapt
  useEffect(() => {
    if (!gridPanelRef.current) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setGridPanelWidth(entry.contentRect.width);
      }
    });
    observer.observe(gridPanelRef.current);
    return () => observer.disconnect();
  }, []);

  // Load positions from localStorage on mount
  useEffect(() => {
    const stored = localStorage.getItem('mtm-analyzer-positions');
    if (stored) {
      try {
        setPositions(JSON.parse(stored));
      } catch (e) {
        console.error('Failed to parse positions from localStorage', e);
      }
    }

    // Listen for storage changes from the parent window
    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'mtm-analyzer-positions' && e.newValue) {
        try {
          setPositions(JSON.parse(e.newValue));
        } catch (err) {
          console.error('Failed to parse updated positions', err);
        }
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Define columns for the grid - scale proportionally to available width
  const columns: GridColumn[] = useMemo(() => {
    // Base widths (total = 920)
    const baseColumns = [
      { id: 'instrument', title: 'Inst', baseWidth: 85 },
      { id: 'strike', title: 'Strike', baseWidth: 80 },
      { id: 'lotSize', title: 'Lot', baseWidth: 55 },
      { id: 'expiry', title: 'Expiry', baseWidth: 100 },
      { id: 'optionType', title: 'Type', baseWidth: 55 },
      { id: 'transactionType', title: 'B/S', baseWidth: 55 },
      { id: 'entryPrice', title: 'Entry ₹', baseWidth: 95 },
      { id: 'entryDate', title: 'Entry Date', baseWidth: 105 },
      { id: 'entryTime', title: 'Time', baseWidth: 85 },
      { id: 'currentLTP', title: 'Current ₹', baseWidth: 95 },
      { id: 'pnl', title: 'P&L', baseWidth: 110 },
    ];
    const baseTotal = baseColumns.reduce((sum, c) => sum + c.baseWidth, 0);
    // Use available width minus some padding (scrollbar + cell borders)
    const availableWidth = gridPanelWidth > 0 ? gridPanelWidth - 20 : baseTotal;
    const scale = availableWidth / baseTotal;

    return baseColumns.map(c => ({
      id: c.id,
      title: c.title,
      width: Math.max(30, Math.floor(c.baseWidth * scale)),
    }));
  }, [gridPanelWidth]);

  // Group positions by instrument
  const groupedPositions = useMemo(() => {
    const groups: { [key: string]: Position[] } = {};
    positions.forEach(position => {
      const instrumentName = position.instrument;
      if (!groups[instrumentName]) groups[instrumentName] = [];
      groups[instrumentName].push(position);
    });
    return groups;
  }, [positions]);

  // Calculate P&L for each group
  const groupPnLs = useMemo(() => {
    const pnls: { [key: string]: number } = {};
    Object.entries(groupedPositions).forEach(([instrument, positions]) => {
      pnls[instrument] = positions.reduce((sum, pos) => sum + pos.pnl, 0);
    });
    return pnls;
  }, [groupedPositions]);

  // Calculate total P&L
  const totalPnL = useMemo(() => {
    return positions.reduce((sum, pos) => sum + pos.pnl, 0);
  }, [positions]);

  const getCellContent = useCallback((groupPositions: Position[]) => {
    return ([col, row]: Item): any => {
      const position = groupPositions[row];
      const column = columns[col];

      if (!position || !column || !column.id) {
        return { kind: GridCellKind.Text, data: '', displayData: '', allowOverlay: false };
      }

      const columnId = column.id;

      if (columnId === 'instrument') {
        return { kind: GridCellKind.Text, data: position.instrument, displayData: position.instrument, allowOverlay: false };
      }
      if (columnId === 'strike') {
        return { kind: GridCellKind.Number, data: position.strike, displayData: position.strike.toString(), allowOverlay: false };
      }
      if (columnId === 'lotSize') {
        return { kind: GridCellKind.Number, data: position.lotSize, displayData: position.lotSize.toString(), allowOverlay: false };
      }
      if (columnId === 'expiry') {
        return { kind: GridCellKind.Text, data: position.expiry, displayData: position.expiry, allowOverlay: false };
      }
      if (columnId === 'optionType') {
        return {
          kind: GridCellKind.Text, data: position.optionType, displayData: position.optionType, allowOverlay: false,
          themeOverride: { textDark: position.optionType === 'CE' ? '#3b82f6' : '#ef4444' },
        };
      }
      if (columnId === 'transactionType') {
        return {
          kind: GridCellKind.Text, data: position.transactionType, displayData: position.transactionType, allowOverlay: false,
          themeOverride: { textDark: position.transactionType === 'BUY' ? '#10b981' : '#ef4444' },
        };
      }
      if (columnId === 'entryPrice') {
        return {
          kind: GridCellKind.Number, data: position.entryLTP, displayData: `₹${position.entryLTP.toFixed(2)}`, allowOverlay: false,
          themeOverride: { textDark: '#3b82f6' },
        };
      }
      if (columnId === 'entryDate') {
        const entryDate = new Date(position.entryDateTime);
        const dateStr = entryDate.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
        return { kind: GridCellKind.Text, data: dateStr, displayData: dateStr, allowOverlay: false, themeOverride: { textDark: '#8b5cf6' } };
      }
      if (columnId === 'entryTime') {
        const entryDate = new Date(position.entryDateTime);
        const timeStr = entryDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
        return { kind: GridCellKind.Text, data: timeStr, displayData: timeStr, allowOverlay: false, themeOverride: { textDark: '#8b5cf6' } };
      }
      if (columnId === 'currentLTP') {
        return { kind: GridCellKind.Number, data: position.currentLTP, displayData: `₹${position.currentLTP.toFixed(2)}`, allowOverlay: false };
      }
      if (columnId === 'pnl') {
        const pnlColor = position.pnl >= 0 ? '#10b981' : '#ef4444';
        const pnlSign = position.pnl >= 0 ? '+' : '';
        return {
          kind: GridCellKind.Text, data: position.pnl.toFixed(2), displayData: `${pnlSign}₹${position.pnl.toFixed(2)}`, allowOverlay: false,
          themeOverride: { textDark: pnlColor },
        };
      }

      return { kind: GridCellKind.Text, data: '', displayData: '', allowOverlay: false };
    };
  }, [columns]);

  // MTM Grid section
  const renderMTMGrid = () => (
    <div
      ref={gridPanelRef}
      style={{
        flex: 'none',
        width: layout === 'side-by-side' ? `${splitPercent}%` : '100%',
        height: layout === 'top-bottom' ? `${splitPercent}%` : '100%',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {/* P&L Summary Header */}
      <div style={{
        padding: '0.75rem 1.5rem',
        borderBottom: `1px solid ${cardBorder}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '2rem',
        background: cardBg,
      }}>
        {/* Total P&L */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.1rem' }}>
          <div style={{ fontSize: '11px', color: subtleTextColor, fontWeight: '500', letterSpacing: '0.5px' }}>TOTAL P&L</div>
          <div style={{
            fontSize: '28px', fontWeight: '700',
            color: totalPnL >= 0 ? '#10b981' : '#ef4444',
            textShadow: totalPnL >= 0 ? '0 2px 8px rgba(16, 185, 129, 0.3)' : '0 2px 8px rgba(239, 68, 68, 0.3)',
          }}>
            {totalPnL >= 0 ? '+' : ''}₹{totalPnL.toFixed(2)}
          </div>
        </div>

        {/* Group-wise P&L */}
        {Object.keys(groupedPositions).length > 0 && (
          <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center' }}>
            {Object.entries(groupPnLs).map(([instrument, pnl]) => (
              <div key={instrument} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.2rem' }}>
                <div style={{ fontSize: '11px', color: subtleTextColor, fontWeight: '600', letterSpacing: '0.5px' }}>{instrument}</div>
                <div style={{ fontSize: '18px', fontWeight: '700', color: pnl >= 0 ? '#10b981' : '#ef4444' }}>
                  {pnl >= 0 ? '+' : ''}₹{pnl.toFixed(2)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Data Grid */}
      <div style={{ flex: 1, overflowY: 'auto', padding: '0.5rem' }}>
        {positions.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {Object.entries(groupedPositions).map(([instrument, groupPositions]) => {
              const groupPnL = groupPnLs[instrument];
              const rowHeight = 36;
              const headerHeight = 40;
              const gridHeight = headerHeight + (groupPositions.length * rowHeight);

              return (
                <div key={instrument} style={{
                  background: cardBg, borderRadius: '8px', border: `1px solid ${cardBorder}`, overflow: 'hidden'
                }}>
                  <div style={{
                    padding: '0.6rem 1rem',
                    background: 'rgba(255, 255, 255, 0.04)',
                    borderBottom: `1px solid ${cardBorder}`,
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                  }}>
                    <div style={{ fontSize: '13px', fontWeight: '600', color: textColor, letterSpacing: '0.3px' }}>{instrument}</div>
                    <div style={{ fontSize: '14px', fontWeight: '600', color: groupPnL >= 0 ? '#10b981' : '#ef4444' }}>
                      {groupPnL >= 0 ? '+' : ''}₹{groupPnL.toFixed(2)}
                    </div>
                  </div>
                  <div style={{ height: `${gridHeight}px` }}>
                    <DataEditor
                      getCellContent={getCellContent(groupPositions)}
                      columns={columns}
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
                        bgCell: '#0a0a0a',
                        bgCellMedium: '#111111',
                        bgHeader: '#1a1a1a',
                        bgHeaderHasFocus: '#1e1e1e',
                        bgHeaderHovered: '#1e1e1e',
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
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%',
            color: subtleTextColor, fontSize: '14px', flexDirection: 'column', gap: '0.5rem'
          }}>
            <div style={{ fontSize: '48px' }}>📊</div>
            <div>No positions yet</div>
            <div style={{ fontSize: '12px' }}>Add positions from the main window</div>
          </div>
        )}
      </div>
    </div>
  );

  // Draggable resizer handle
  const renderResizer = () => (
    <div
      onMouseDown={handleResizeMouseDown}
      style={{
        flex: 'none',
        background: isResizing ? 'rgba(59, 130, 246, 0.5)' : 'rgba(255, 255, 255, 0.08)',
        cursor: layout === 'side-by-side' ? 'col-resize' : 'row-resize',
        transition: isResizing ? 'none' : 'background 0.2s',
        ...(layout === 'side-by-side'
          ? { width: '5px', height: '100%' }
          : { height: '5px', width: '100%' }),
        position: 'relative',
        zIndex: 5,
      }}
      onMouseEnter={(e) => {
        if (!isResizing) e.currentTarget.style.background = 'rgba(59, 130, 246, 0.4)';
      }}
      onMouseLeave={(e) => {
        if (!isResizing) e.currentTarget.style.background = 'rgba(255, 255, 255, 0.08)';
      }}
    />
  );

  // MTM Chart section
  const renderMTMChart = () => (
    <div style={{
      flex: 1,
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
      minWidth: 0,
      minHeight: 0,
    }}>
      {positions.length > 0 ? (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
          <MTMChartInline positions={positions} theme={theme} />
        </div>
      ) : (
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%',
          color: subtleTextColor, fontSize: '14px', flexDirection: 'column', gap: '0.5rem'
        }}>
          <div style={{ fontSize: '48px' }}>📈</div>
          <div>Chart will appear here</div>
          <div style={{ fontSize: '12px' }}>Add positions from the main window to see charts</div>
        </div>
      )}
    </div>
  );

  return (
    <div style={{
      width: '100vw',
      height: '100vh',
      background: '#0a0a0a',
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
    }}>
      {/* Top Bar */}
      <div style={{
        padding: '0.5rem 1.5rem',
        borderBottom: `1px solid ${cardBorder}`,
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        background: bgColor,
        flexShrink: 0,
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <h2 style={{ margin: 0, fontSize: '18px', fontWeight: '600', color: textColor }}>
            MTM Analyzer
          </h2>
          {/* WebSocket Connection Status */}
          {positions.length > 0 && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.4rem',
              padding: '4px 10px',
              background: isConnected ? 'rgba(16, 185, 129, 0.1)' : 'rgba(239, 68, 68, 0.1)',
              border: `1px solid ${isConnected ? 'rgba(16, 185, 129, 0.3)' : 'rgba(239, 68, 68, 0.3)'}`,
              borderRadius: '6px',
            }}>
              <div style={{
                width: '8px',
                height: '8px',
                borderRadius: '50%',
                background: isConnected ? '#10b981' : '#ef4444',
                boxShadow: isConnected ? '0 0 8px rgba(16, 185, 129, 0.6)' : '0 0 8px rgba(239, 68, 68, 0.6)',
              }} />
              <span style={{ fontSize: '11px', color: isConnected ? '#10b981' : '#ef4444', fontWeight: '600' }}>
                {isConnected ? 'LIVE' : 'DISCONNECTED'}
              </span>
            </div>
          )}
        </div>

        {/* Layout Toggle */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span style={{ fontSize: '12px', color: subtleTextColor }}>Layout:</span>
          <button
            onClick={() => setLayout('side-by-side')}
            style={{
              padding: '4px 10px',
              background: layout === 'side-by-side' ? 'rgba(59, 130, 246, 0.2)' : 'transparent',
              border: `1px solid ${layout === 'side-by-side' ? 'rgba(59, 130, 246, 0.4)' : cardBorder}`,
              borderRadius: '4px',
              color: layout === 'side-by-side' ? '#3b82f6' : subtleTextColor,
              fontSize: '12px',
              fontWeight: '500',
              cursor: 'pointer',
              transition: 'all 0.2s',
            }}
          >
            Side by Side
          </button>
          <button
            onClick={() => setLayout('top-bottom')}
            style={{
              padding: '4px 10px',
              background: layout === 'top-bottom' ? 'rgba(59, 130, 246, 0.2)' : 'transparent',
              border: `1px solid ${layout === 'top-bottom' ? 'rgba(59, 130, 246, 0.4)' : cardBorder}`,
              borderRadius: '4px',
              color: layout === 'top-bottom' ? '#3b82f6' : subtleTextColor,
              fontSize: '12px',
              fontWeight: '500',
              cursor: 'pointer',
              transition: 'all 0.2s',
            }}
          >
            Top / Bottom
          </button>
        </div>
      </div>

      {/* Content Area */}
      <div
        ref={containerRef}
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: layout === 'side-by-side' ? 'row' : 'column',
          overflow: 'hidden',
          userSelect: isResizing ? 'none' : 'auto',
        }}
      >
        {renderMTMGrid()}
        {renderResizer()}
        {renderMTMChart()}
      </div>
    </div>
  );
}
