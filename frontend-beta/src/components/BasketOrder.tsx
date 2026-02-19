import { useState, useCallback, useRef } from 'react';

// ── Execute Destination Modal ──────────────────────────────────────────────────
interface ExecuteDestinationModalProps {
  isDark: boolean;
  strategyCount: number;
  onSelect: (strategyIndex: number) => void; // -1 = MTM active tab, 0+ = strategy slot
  onCancel: () => void;
}

export function ExecuteDestinationModal({ isDark, strategyCount, onSelect, onCancel }: ExecuteDestinationModalProps) {
  const bg     = isDark ? '#1a1a1e' : '#ffffff';
  const cardBg = isDark ? '#111111' : '#f5f5f7';
  const border = isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.12)';
  const text   = isDark ? '#e5e7eb' : '#111827';
  const subtle = isDark ? '#6b7280' : '#9ca3af';

  return (
    <div
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3500 }}
      onClick={onCancel}
    >
      <div
        style={{ background: bg, borderRadius: '14px', padding: '28px', minWidth: '340px', maxWidth: '420px', boxShadow: '0 24px 64px rgba(0,0,0,0.6)', border: `1px solid ${border}` }}
        onClick={e => e.stopPropagation()}
      >
        <div style={{ marginBottom: '20px' }}>
          <div style={{ fontSize: '17px', fontWeight: '700', color: text, marginBottom: '4px' }}>Send to Strategy Holder</div>
          <div style={{ fontSize: '12px', color: subtle }}>Choose which strategy to add these positions to</div>
        </div>

        {/* Strategy slots */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginBottom: '16px' }}>
          {Array.from({ length: strategyCount }, (_, i) => i).map(idx => (
            <button
              key={idx}
              onClick={() => onSelect(idx)}
              style={{
                padding: '10px 12px', borderRadius: '8px', border: `1px solid ${border}`,
                background: cardBg, color: text, fontSize: '12px', fontWeight: '600',
                cursor: 'pointer', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '6px',
              }}
              onMouseEnter={e => { e.currentTarget.style.borderColor = 'rgba(59,130,246,0.45)'; e.currentTarget.style.color = '#3b82f6'; }}
              onMouseLeave={e => { e.currentTarget.style.borderColor = border; e.currentTarget.style.color = text; }}
            >
              <span>📁</span> Strategy {idx + 1}
            </button>
          ))}
          {/* Auto-create next strategy */}
          <button
            onClick={() => onSelect(strategyCount)}
            style={{
              padding: '10px 12px', borderRadius: '8px', border: `1px dashed ${border}`,
              background: 'transparent', color: subtle, fontSize: '12px', fontWeight: '600',
              cursor: 'pointer', textAlign: 'left', display: 'flex', alignItems: 'center', gap: '6px',
            }}
            onMouseEnter={e => { e.currentTarget.style.borderColor = 'rgba(59,130,246,0.4)'; e.currentTarget.style.color = '#3b82f6'; }}
            onMouseLeave={e => { e.currentTarget.style.borderColor = border; e.currentTarget.style.color = subtle; }}
          >
            <span>➕</span> New Strategy {strategyCount + 1}
          </button>
        </div>

        <button
          onClick={onCancel}
          style={{ width: '100%', padding: '8px', background: 'transparent', border: `1px solid ${border}`, borderRadius: '6px', color: subtle, cursor: 'pointer', fontSize: '12px' }}
        >Cancel</button>
      </div>
    </div>
  );
}

// ── Types ─────────────────────────────────────────────────────────────────────
export interface BasketOrderItem {
  id: string;
  instrument: string;
  instrumentKey: string;
  strike: number;
  optionType: 'CE' | 'PE';
  expiry: string;
  transactionType: 'BUY' | 'SELL';
  lotSize: number;
  lots: number;
  price: number; // limit price (0 = market)
  orderType: 'MARKET' | 'LIMIT';
  status: 'PENDING' | 'EXECUTING' | 'DONE' | 'FAILED' | 'CLOSED';
  errorMsg?: string;
  // Optional overrides carried from historical entry dialog
  entryDateTime?: number;   // historical timestamp override (ms)
  entrySpotPrice?: number;  // historical spot price at entry time
}

export interface OrderDialogInfo {
  instrument: string;
  instrumentKey: string;
  strike: number;
  optionType: 'CE' | 'PE';
  expiry: string;
  ltp: number;
  lotSize: number;
}

interface OrderDialogProps {
  data: OrderDialogInfo;
  isDark: boolean;
  onClose: () => void;
  onPlaceDirect: (item: Omit<BasketOrderItem, 'id' | 'status'>) => void;
  onAddToBasket: (item: Omit<BasketOrderItem, 'id' | 'status'>) => void;
}

// ── Small helper ─────────────────────────────────────────────────────────────
function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// ══════════════════════════════════════════════════════════════════════════════
//  OrderDialog — appears when user clicks a cell
// ══════════════════════════════════════════════════════════════════════════════
export function OrderDialog({ data, isDark, onClose, onPlaceDirect, onAddToBasket }: OrderDialogProps) {
  const [transactionType, setTransactionType] = useState<'BUY' | 'SELL'>('BUY');
  const [lots, setLots] = useState(1);
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [price, setPrice] = useState(data.ltp);

  const bg       = isDark ? '#1a1a1e' : '#ffffff';
  const cardBg   = isDark ? '#111111' : '#f5f5f7';
  const border   = isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.12)';
  const text     = isDark ? '#e5e7eb' : '#111827';
  const subtle   = isDark ? '#6b7280' : '#9ca3af';
  const inputBg  = isDark ? '#1c1c1e' : '#ffffff';

  const buildItem = (): Omit<BasketOrderItem, 'id' | 'status'> => ({
    instrument: data.instrument,
    instrumentKey: data.instrumentKey,
    strike: data.strike,
    optionType: data.optionType,
    expiry: data.expiry,
    transactionType,
    lotSize: data.lotSize,
    lots,
    price: orderType === 'MARKET' ? 0 : price,
    orderType,
  });

  const inputStyle: React.CSSProperties = {
    background: inputBg,
    border: `1px solid ${border}`,
    borderRadius: '6px',
    padding: '6px 10px',
    fontSize: '13px',
    color: text,
    outline: 'none',
    width: '100%',
    boxSizing: 'border-box',
  };

  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: 'rgba(0,0,0,0.72)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      zIndex: 3000,
    }} onClick={onClose}>
      <div style={{
        background: bg,
        borderRadius: '14px',
        padding: '28px',
        minWidth: '380px',
        maxWidth: '440px',
        width: '100%',
        boxShadow: '0 24px 64px rgba(0,0,0,0.6)',
        border: `1px solid ${border}`,
      }} onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
          <div>
            <div style={{ fontSize: '18px', fontWeight: '700', color: text }}>Place Order</div>
            <div style={{ fontSize: '12px', color: subtle, marginTop: '2px' }}>
              {data.instrument} · {data.strike} {data.optionType} · {data.expiry}
            </div>
          </div>
          <button onClick={onClose} style={{ background: 'transparent', border: 'none', color: subtle, cursor: 'pointer', fontSize: '20px', lineHeight: 1 }}>×</button>
        </div>

        {/* LTP */}
        <div style={{ background: cardBg, borderRadius: '8px', padding: '10px 14px', marginBottom: '16px', border: `1px solid ${border}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: '12px', color: subtle }}>LTP</span>
          <span style={{ fontSize: '18px', fontWeight: '700', color: '#10b981' }}>₹{data.ltp.toFixed(2)}</span>
        </div>

        {/* BUY / SELL toggle */}
        <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
          {(['BUY', 'SELL'] as const).map(t => (
            <button key={t} onClick={() => setTransactionType(t)} style={{
              flex: 1, padding: '10px', borderRadius: '8px', fontWeight: '700', fontSize: '14px', cursor: 'pointer',
              border: transactionType === t ? 'none' : `1px solid ${border}`,
              background: transactionType === t ? (t === 'BUY' ? '#22c55e' : '#ef4444') : cardBg,
              color: transactionType === t ? '#fff' : subtle,
              transition: 'all 0.15s',
            }}>{t}</button>
          ))}
        </div>

        {/* Order type */}
        <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
          {(['MARKET', 'LIMIT'] as const).map(ot => (
            <button key={ot} onClick={() => setOrderType(ot)} style={{
              flex: 1, padding: '7px', borderRadius: '6px', fontWeight: '600', fontSize: '12px', cursor: 'pointer',
              border: orderType === ot ? '1.5px solid #3b82f6' : `1px solid ${border}`,
              background: orderType === ot ? 'rgba(59,130,246,0.12)' : cardBg,
              color: orderType === ot ? '#3b82f6' : subtle,
              transition: 'all 0.15s',
            }}>{ot}</button>
          ))}
        </div>

        {/* Lots */}
        <div style={{ marginBottom: '12px' }}>
          <label style={{ fontSize: '12px', color: subtle, display: 'block', marginBottom: '4px' }}>
            Lots <span style={{ color: text }}>(1 lot = {data.lotSize} qty)</span>
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button onClick={() => setLots(l => Math.max(1, l - 1))} style={{ width: '32px', height: '32px', borderRadius: '6px', border: `1px solid ${border}`, background: cardBg, color: text, cursor: 'pointer', fontSize: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>−</button>
            <input type="number" min={1} value={lots} onChange={e => setLots(Math.max(1, Number(e.target.value)))} style={{ ...inputStyle, textAlign: 'center', width: '70px' }} />
            <button onClick={() => setLots(l => l + 1)} style={{ width: '32px', height: '32px', borderRadius: '6px', border: `1px solid ${border}`, background: cardBg, color: text, cursor: 'pointer', fontSize: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>+</button>
            <span style={{ fontSize: '12px', color: subtle }}>{lots * data.lotSize} qty</span>
          </div>
        </div>

        {/* Price (only for LIMIT) */}
        {orderType === 'LIMIT' && (
          <div style={{ marginBottom: '12px' }}>
            <label style={{ fontSize: '12px', color: subtle, display: 'block', marginBottom: '4px' }}>Limit Price (₹)</label>
            <input type="number" min={0} step={0.05} value={price} onChange={e => setPrice(Number(e.target.value))} style={inputStyle} />
          </div>
        )}

        {/* Action buttons */}
        <div style={{ display: 'flex', gap: '10px', marginTop: '20px' }}>
          {/* Place Order directly */}
          <button onClick={() => { onPlaceDirect(buildItem()); onClose(); }} style={{
            flex: 1, padding: '11px', borderRadius: '8px', fontWeight: '700', fontSize: '13px', cursor: 'pointer',
            background: transactionType === 'BUY' ? '#22c55e' : '#ef4444',
            color: '#fff', border: 'none',
          }}>
            Place {transactionType}
          </button>

          {/* Add to basket */}
          <button onClick={() => { onAddToBasket(buildItem()); onClose(); }} style={{
            flex: 1, padding: '11px', borderRadius: '8px', fontWeight: '700', fontSize: '13px', cursor: 'pointer',
            background: 'rgba(59,130,246,0.15)',
            color: '#3b82f6',
            border: '1.5px solid rgba(59,130,246,0.4)',
          }}>
            Add to Basket
          </button>
        </div>

        <button onClick={onClose} style={{ width: '100%', marginTop: '10px', padding: '8px', background: 'transparent', border: `1px solid ${border}`, borderRadius: '6px', color: subtle, cursor: 'pointer', fontSize: '12px' }}>
          Cancel
        </button>
      </div>
    </div>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
//  BasketOrderPanel — top dropdown tray (slides down from top, hides up)
// ══════════════════════════════════════════════════════════════════════════════
interface BasketOrderPanelProps {
  items: BasketOrderItem[];
  isDark: boolean;
  onClose: () => void;
  onRemove: (id: string) => void;
  onCloseOrder: (id: string) => void;
  onExecuteAll: () => void;
  onClearAll: () => void;
  isExecuting: boolean;
}

export function BasketOrderPanel({ items, isDark, onClose, onRemove, onCloseOrder, onExecuteAll, onClearAll, isExecuting }: BasketOrderPanelProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [margin, setMargin] = useState<MarginResult | null>(null);
  const [marginLoading, setMarginLoading] = useState(false);

  const refreshMargin = useCallback(async () => {
    const pending = items.filter(i => i.status === 'PENDING');
    if (pending.length === 0) return;
    setMarginLoading(true);
    const result = await fetchMargin(items);
    setMargin(result);
    setMarginLoading(false);
  }, [items]);

  const bg      = isDark ? '#111114' : '#ffffff';
  const border  = isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.09)';
  const text    = isDark ? '#e5e7eb' : '#111827';
  const subtle  = isDark ? '#6b7280' : '#9ca3af';
  const headBg  = isDark ? '#1a1a1e' : '#f5f5f7';
  const rowHover = isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.02)';

  const pendingCount = items.filter(i => i.status === 'PENDING').length;

  const COL = {
    instrument: 260,
    bs:         60,
    lots:       60,
    strike:     80,
    type:       100,
    status:     90,
    del:        70,
  };

  const thStyle = (w: number): React.CSSProperties => ({
    width: w, minWidth: w, maxWidth: w,
    padding: '0 14px',
    fontSize: '11px',
    fontWeight: '600',
    color: subtle,
    textAlign: 'left',
    letterSpacing: '0.5px',
    whiteSpace: 'nowrap',
    userSelect: 'none',
    textTransform: 'uppercase',
  });

  return (
    <>
      <style>{`
        @keyframes basket-slide-down {
          from { transform: translateX(-50%) translateY(-100%); opacity: 0; }
          to   { transform: translateX(-50%) translateY(0);     opacity: 1; }
        }
        @keyframes spin {
          from { transform: rotate(0deg); }
          to   { transform: rotate(360deg); }
        }
      `}</style>

      {/* Backdrop — click outside to collapse */}
      {!collapsed && (
        <div
          style={{ position: 'fixed', inset: 0, zIndex: 2499 }}
          onClick={() => setCollapsed(true)}
        />
      )}

      {/* Tray — slides down from top, centered horizontally */}
      <div style={{
        position: 'fixed',
        top: 0,
        left: '50%',
        transform: 'translateX(-50%)',
        width: '860px',
        maxWidth: '98vw',
        background: bg,
        borderBottom: `1px solid ${border}`,
        borderLeft: `1px solid ${border}`,
        borderRight: `1px solid ${border}`,
        borderRadius: '0 0 14px 14px',
        boxShadow: '0 12px 48px rgba(0,0,0,0.5)',
        zIndex: 2500,
        display: 'flex',
        flexDirection: 'column',
        fontFamily: 'Inter, -apple-system, sans-serif',
        animation: 'basket-slide-down 0.26s cubic-bezier(0.4,0,0.2,1) forwards',
        overflow: 'hidden',
      }}>

        {/* ── Header bar ── */}
        <div style={{
          padding: '13px 20px',
          background: headBg,
          borderBottom: collapsed ? 'none' : `1px solid ${border}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexShrink: 0,
        }}>
          {/* Left: title + count + stats */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '16px' }}>🧺</span>
            <span style={{ fontSize: '15px', fontWeight: '700', color: text }}>Basket Orders</span>
            {items.length > 0 && (
              <span style={{
                fontSize: '11px', fontWeight: '700',
                background: 'rgba(59,130,246,0.15)', color: '#3b82f6',
                borderRadius: '10px', padding: '2px 8px',
              }}>{items.length}</span>
            )}
            {!collapsed && (
              <span style={{ fontSize: '12px', color: subtle }}>
                {pendingCount} pending · {items.filter(i => i.status === 'DONE').length} done
                {items.filter(i => i.status === 'FAILED').length > 0 && (
                  <span style={{ color: '#ef4444' }}> · {items.filter(i => i.status === 'FAILED').length} failed</span>
                )}
              </span>
            )}
          </div>

          {/* Right: up/down arrow + close */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <button
              onClick={() => setCollapsed(c => !c)}
              title={collapsed ? 'Expand' : 'Collapse'}
              style={{
                background: 'transparent', border: 'none', color: subtle,
                cursor: 'pointer', padding: '4px 6px', borderRadius: '6px',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                transition: 'color 0.15s',
              }}
              onMouseEnter={e => (e.currentTarget.style.color = text)}
              onMouseLeave={e => (e.currentTarget.style.color = subtle)}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
                style={{ transition: 'transform 0.2s', transform: collapsed ? 'rotate(180deg)' : 'rotate(0deg)' }}>
                <path d="M3 10L8 5L13 10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>
            <button
              onClick={onClose}
              title="Close basket"
              style={{
                background: 'transparent', border: 'none', color: subtle,
                cursor: 'pointer', fontSize: '20px', lineHeight: 1,
                padding: '4px 6px', borderRadius: '6px', transition: 'color 0.15s',
              }}
              onMouseEnter={e => (e.currentTarget.style.color = '#ef4444')}
              onMouseLeave={e => (e.currentTarget.style.color = subtle)}
            >×</button>
          </div>
        </div>

        {/* ── Body (hidden when collapsed) ── */}
        {!collapsed && (
          <>
            {/* Table */}
            <div style={{ maxHeight: '340px', overflowY: 'auto' }}>
              {items.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '48px 24px', color: subtle, fontSize: '14px' }}>
                  <div style={{ fontSize: '36px', marginBottom: '10px', opacity: 0.3 }}>🧺</div>
                  No orders in basket yet.
                  <div style={{ fontSize: '12px', marginTop: '4px' }}>Click any option cell to add an order.</div>
                </div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                  <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
                    <tr style={{ background: headBg, height: '36px' }}>
                      <th style={thStyle(COL.instrument)}>Instrument</th>
                      <th style={{ ...thStyle(COL.bs), textAlign: 'center' }}>B/S</th>
                      <th style={{ ...thStyle(COL.lots), textAlign: 'center' }}>Lots</th>
                      <th style={{ ...thStyle(COL.strike), textAlign: 'right' }}>Strike</th>
                      <th style={{ ...thStyle(COL.type), textAlign: 'center' }}>Order Type</th>
                      <th style={{ ...thStyle(COL.status), textAlign: 'center' }}>Status</th>
                      <th style={{ ...thStyle(COL.del), textAlign: 'center' }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((item, idx) => (
                      <BasketTableRow
                        key={item.id}
                        item={item}
                        isDark={isDark}
                        onRemove={onRemove}
                        onCloseOrder={onCloseOrder}
                        isEven={idx % 2 === 0}
                        rowHover={rowHover}
                        border={border}
                        text={text}
                        subtle={subtle}
                        COL={COL}
                      />
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {/* Margin strip — manual refresh */}
            <div style={{
              borderTop: `1px solid ${border}`,
              background: isDark ? 'rgba(59,130,246,0.04)' : 'rgba(59,130,246,0.03)',
              display: 'flex',
              alignItems: 'center',
              flexShrink: 0,
              overflowX: 'auto',
              height: '40px',
            }}>
              {/* Margin label + refresh button */}
              <div style={{ padding: '0 10px 0 14px', borderRight: `1px solid ${border}`, height: '100%', display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                <span style={{ fontSize: '10px', fontWeight: '700', color: subtle, letterSpacing: '0.8px', textTransform: 'uppercase' }}>Margin</span>
                <button
                  onClick={refreshMargin}
                  disabled={marginLoading || items.filter(i => i.status === 'PENDING').length === 0}
                  title="Refresh margin"
                  style={{
                    background: 'transparent', border: 'none',
                    cursor: marginLoading || items.filter(i => i.status === 'PENDING').length === 0 ? 'not-allowed' : 'pointer',
                    padding: '2px', display: 'flex', alignItems: 'center',
                    opacity: marginLoading || items.filter(i => i.status === 'PENDING').length === 0 ? 0.4 : 1,
                  }}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke={subtle} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
                    style={{ animation: marginLoading ? 'spin 1s linear infinite' : 'none' }}>
                    <polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>
                  </svg>
                </button>
              </div>
              {marginLoading ? (
                <span style={{ fontSize: '11px', color: subtle, fontStyle: 'italic', padding: '0 14px' }}>Fetching…</span>
              ) : margin ? (() => {
                const fmt = (v: number) => v >= 1000 ? `₹${(v / 1000).toFixed(2)}K` : `₹${v.toFixed(2)}`;
                const cells: { label: string; value: string; highlight?: boolean }[] = [
                  { label: 'SPAN', value: fmt(margin.margins?.[0]?.span_margin ?? 0) },
                  { label: 'EXPOSURE', value: fmt(margin.margins?.[0]?.exposure_margin ?? 0) },
                  { label: 'EQUITY', value: fmt(margin.margins?.[0]?.equity_margin ?? 0) },
                  { label: 'PREMIUM', value: fmt(margin.margins?.[0]?.net_buy_premium ?? 0) },
                  { label: 'REQUIRED', value: fmt(margin.required_margin), highlight: true },
                  { label: 'TOTAL', value: fmt(margin.final_margin), highlight: true },
                ];
                return cells.map((c, i) => (
                  <div key={c.label} style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'center',
                    padding: '0 14px',
                    borderRight: i < cells.length - 1 ? `1px solid ${border}` : 'none',
                    flexShrink: 0,
                  }}>
                    <span style={{ fontSize: '9px', fontWeight: '700', color: subtle, letterSpacing: '0.6px', textTransform: 'uppercase', marginBottom: '1px' }}>{c.label}</span>
                    <span style={{ fontSize: '12px', fontWeight: '700', color: c.highlight ? '#3b82f6' : text, fontVariantNumeric: 'tabular-nums' }}>{c.value}</span>
                  </div>
                ));
              })() : (
                <span style={{ fontSize: '11px', color: subtle, padding: '0 14px' }}>Click ↺ to fetch</span>
              )}
            </div>

            {/* Footer */}
            <div style={{
              padding: '12px 20px',
              borderTop: `1px solid ${border}`,
              background: headBg,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              flexShrink: 0,
              gap: '10px',
            }}>
              <button
                onClick={onClearAll}
                disabled={isExecuting}
                style={{
                  padding: '8px 18px', borderRadius: '8px', fontWeight: '600', fontSize: '13px',
                  cursor: isExecuting ? 'not-allowed' : 'pointer',
                  background: 'transparent', color: subtle, border: `1px solid ${border}`,
                  opacity: isExecuting ? 0.5 : 1, transition: 'all 0.15s',
                }}
                onMouseEnter={e => { if (!isExecuting) e.currentTarget.style.color = '#ef4444'; }}
                onMouseLeave={e => { e.currentTarget.style.color = subtle; }}
              >Clear all</button>

              <button
                onClick={onExecuteAll}
                disabled={isExecuting || pendingCount === 0}
                style={{
                  padding: '8px 26px', borderRadius: '8px', fontWeight: '700', fontSize: '14px',
                  cursor: isExecuting || pendingCount === 0 ? 'not-allowed' : 'pointer',
                  background: isExecuting || pendingCount === 0 ? 'rgba(34,197,94,0.35)' : '#22c55e',
                  color: '#fff', border: 'none',
                  opacity: isExecuting || pendingCount === 0 ? 0.65 : 1,
                  transition: 'all 0.15s',
                  boxShadow: pendingCount > 0 && !isExecuting ? '0 4px 14px rgba(34,197,94,0.35)' : 'none',
                }}
              >
                {isExecuting ? 'Executing…' : `Execute (${pendingCount})`}
              </button>
            </div>
          </>
        )}
      </div>
    </>
  );
}

// ── Individual table row ──────────────────────────────────────────────────────
interface RowProps {
  item: BasketOrderItem;
  isDark: boolean;
  onRemove: (id: string) => void;
  onCloseOrder: (id: string) => void;
  isEven: boolean;
  rowHover: string;
  border: string;
  text: string;
  subtle: string;
  COL: Record<string, number>;
}

function BasketTableRow({ item, isDark, onRemove, onCloseOrder, isEven, border, text, subtle, COL }: RowProps) {
  const [hovered, setHovered] = useState(false);

  const rowBg = hovered
    ? (isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)')
    : isEven
      ? (isDark ? 'rgba(255,255,255,0.01)' : 'rgba(0,0,0,0.005)')
      : 'transparent';

  const statusColor: Record<BasketOrderItem['status'], string> = {
    PENDING:   '#f59e0b',
    EXECUTING: '#3b82f6',
    DONE:      '#22c55e',
    FAILED:    '#ef4444',
    CLOSED:    '#6b7280',
  };
  const statusLabel: Record<BasketOrderItem['status'], string> = {
    PENDING:   'Pending',
    EXECUTING: 'Executing',
    DONE:      'Done',
    FAILED:    'Failed',
    CLOSED:    'Closed',
  };

  const tdStyle = (w: number, align: React.CSSProperties['textAlign'] = 'left'): React.CSSProperties => ({
    width: w, maxWidth: w,
    padding: '0 14px',
    fontSize: '13px',
    color: text,
    textAlign: align,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    borderBottom: `1px solid ${border}`,
    height: '48px',
  });

  return (
    <tr
      style={{ background: rowBg, transition: 'background 0.1s' }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* Instrument */}
      <td style={tdStyle(COL.instrument)}>
        <div style={{ fontWeight: '600', fontSize: '12px', color: text }}>
          {item.instrument} {item.strike} {item.optionType}
        </div>
        <div style={{ fontSize: '10px', color: subtle, marginTop: '1px' }}>{item.expiry}</div>
      </td>

      {/* B/S badge */}
      <td style={{ ...tdStyle(COL.bs, 'center') }}>
        <span style={{
          display: 'inline-block',
          padding: '2px 8px',
          borderRadius: '4px',
          fontSize: '11px',
          fontWeight: '700',
          background: item.transactionType === 'BUY' ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)',
          color: item.transactionType === 'BUY' ? '#22c55e' : '#ef4444',
        }}>
          {item.transactionType}
        </span>
      </td>

      {/* Lots */}
      <td style={{ ...tdStyle(COL.lots, 'center'), fontWeight: '600' }}>
        {item.lots}
      </td>

      {/* Strike */}
      <td style={{ ...tdStyle(COL.strike, 'right'), fontWeight: '600' }}>
        {item.strike}
      </td>

      {/* Order type */}
      <td style={{ ...tdStyle(COL.type, 'center') }}>
        <span style={{
          display: 'inline-block',
          padding: '2px 8px',
          borderRadius: '4px',
          fontSize: '11px',
          fontWeight: '600',
          background: 'rgba(59,130,246,0.12)',
          color: '#3b82f6',
        }}>
          {item.orderType}
        </span>
      </td>

      {/* Status */}
      <td style={{ ...tdStyle(COL.status, 'center') }}>
        <span style={{
          display: 'inline-block',
          padding: '2px 8px',
          borderRadius: '4px',
          fontSize: '11px',
          fontWeight: '600',
          background: `${statusColor[item.status]}1a`,
          color: statusColor[item.status],
        }}>
          {statusLabel[item.status]}
        </span>
      </td>

      {/* Actions */}
      <td style={{ ...tdStyle(COL.del, 'center') }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '4px' }}>
          {item.status === 'PENDING' && (
            <button
              onClick={() => onRemove(item.id)}
              title="Remove"
              style={{
                background: 'transparent',
                border: 'none',
                color: subtle,
                cursor: 'pointer',
                fontSize: '15px',
                lineHeight: 1,
                padding: '2px 4px',
                borderRadius: '4px',
                transition: 'color 0.1s',
              }}
              onMouseEnter={e => (e.currentTarget.style.color = '#ef4444')}
              onMouseLeave={e => (e.currentTarget.style.color = subtle)}
            >×</button>
          )}
          {(item.status === 'DONE' || item.status === 'EXECUTING') && (
            <button
              onClick={() => onCloseOrder(item.id)}
              title="Close order"
              style={{
                background: 'rgba(239,68,68,0.1)',
                border: '1px solid rgba(239,68,68,0.3)',
                color: '#ef4444',
                cursor: 'pointer',
                fontSize: '10px',
                fontWeight: '700',
                lineHeight: 1,
                padding: '3px 6px',
                borderRadius: '4px',
                transition: 'all 0.1s',
                whiteSpace: 'nowrap',
              }}
              onMouseEnter={e => { e.currentTarget.style.background = 'rgba(239,68,68,0.2)'; }}
              onMouseLeave={e => { e.currentTarget.style.background = 'rgba(239,68,68,0.1)'; }}
            >CLOSE</button>
          )}
          {item.status === 'FAILED' && item.errorMsg && (
            <span title={item.errorMsg} style={{ fontSize: '13px', cursor: 'help' }}>⚠️</span>
          )}
        </div>
      </td>
    </tr>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
//  useBasketOrder — hook that manages basket state + execution logic
// ══════════════════════════════════════════════════════════════════════════════
const BACKEND_URL = 'http://localhost:8080';

// ── Margin types ──────────────────────────────────────────────────────────────
export interface MarginData {
  span_margin: number;
  exposure_margin: number;
  equity_margin: number;
  net_buy_premium: number;
  additional_margin: number;
  total_margin: number;
  tender_margin: number;
}

export interface MarginResult {
  margins: MarginData[];
  required_margin: number;
  final_margin: number;
}

// Fetch margin for a list of basket items from our backend proxy
export async function fetchMargin(items: BasketOrderItem[]): Promise<MarginResult | null> {
  const pending = items.filter(i => i.status === 'PENDING');
  if (pending.length === 0) return null;
  try {
    const instruments = pending.map(item => ({
      instrument_key: item.instrumentKey,
      quantity: item.lots * item.lotSize,
      transaction_type: item.transactionType,
      product: 'D', // Delivery/NRML for options
      price: item.price,
    }));
    const res = await fetch(`${BACKEND_URL}/api/margin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ instruments }),
    });
    if (!res.ok) return null;
    const json = await res.json();
    // Upstox response: { status: "success", data: { margins: [...], required_margin, final_margin } }
    if (json?.status === 'success' && json?.data) return json.data as MarginResult;
    return null;
  } catch {
    return null;
  }
}

async function submitOrder(item: BasketOrderItem): Promise<void> {
  const body = {
    instrument_key: item.instrumentKey,
    transaction_type: item.transactionType,
    quantity: item.lots * item.lotSize,
    order_type: item.orderType,
    price: item.price,
  };
  const res = await fetch(`${BACKEND_URL}/api/place-order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error || err?.message || `HTTP ${res.status}`);
  }
}

export function useBasketOrder(
  onOrdersExecuted?: (items: BasketOrderItem[], strategyIndex: number) => void,
  strategyCount: number = 5
) {
  const [basketItems, setBasketItems] = useState<BasketOrderItem[]>([]);
  const [showBasket, setShowBasket] = useState(false);
  const [showDestinationModal, setShowDestinationModal] = useState(false);
  const pendingExecuteItemsRef = useRef<BasketOrderItem[]>([]);

  const addToBasket = useCallback((item: Omit<BasketOrderItem, 'id' | 'status'>) => {
    setBasketItems(prev => [...prev, { ...item, id: uid(), status: 'PENDING' }]);
    setShowBasket(true);
  }, []);

  const removeFromBasket = useCallback((id: string) => {
    setBasketItems(prev => prev.filter(i => i.id !== id));
  }, []);

  const clearBasket = useCallback(() => {
    setBasketItems([]);
  }, []);

  const closeOrder = useCallback((id: string) => {
    setBasketItems(prev => prev.map(i => i.id === id ? { ...i, status: 'CLOSED' as const } : i));
  }, []);

  // Place a single order immediately (not queued)
  const placeDirectOrder = useCallback(async (item: Omit<BasketOrderItem, 'id' | 'status'>) => {
    const fullItem: BasketOrderItem = { ...item, id: uid(), status: 'EXECUTING' };
    setBasketItems(prev => [...prev, fullItem]);
    setShowBasket(true);
    try {
      await submitOrder(fullItem);
      setBasketItems(prev => prev.map(i => i.id === fullItem.id ? { ...i, status: 'DONE' } : i));
    } catch (e: any) {
      setBasketItems(prev => prev.map(i => i.id === fullItem.id ? { ...i, status: 'FAILED', errorMsg: e.message } : i));
    }
  }, []);

  // Execute all — show destination modal first, then fire callback with chosen strategyIndex
  const executeAll = useCallback(() => {
    const pending = basketItems.filter(i => i.status === 'PENDING');
    if (pending.length === 0) return;
    pendingExecuteItemsRef.current = pending;
    setShowDestinationModal(true);
  }, [basketItems]);

  // Called when user picks a destination from the modal
  const confirmExecute = useCallback((strategyIndex: number) => {
    setShowDestinationModal(false);
    const pending = pendingExecuteItemsRef.current;
    if (pending.length === 0) return;

    const done: BasketOrderItem[] = pending.map(item => ({ ...item, status: 'DONE' as const }));
    setBasketItems(prev => prev.map(i => {
      const match = done.find(d => d.id === i.id);
      return match ?? i;
    }));

    if (onOrdersExecuted && done.length > 0) {
      onOrdersExecuted(done, strategyIndex);
    }
    pendingExecuteItemsRef.current = [];
  }, [onOrdersExecuted]);

  const cancelExecute = useCallback(() => {
    setShowDestinationModal(false);
    pendingExecuteItemsRef.current = [];
  }, []);

  return {
    basketItems,
    isExecuting: false,
    showBasket,
    setShowBasket,
    showDestinationModal,
    strategyCount,
    confirmExecute,
    cancelExecute,
    addToBasket,
    removeFromBasket,
    clearBasket,
    closeOrder,
    placeDirectOrder,
    executeAll,
  };
}
