import { useState, useCallback } from 'react';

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
  status: 'PENDING' | 'EXECUTING' | 'DONE' | 'FAILED';
  errorMsg?: string;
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
//  BasketOrderPanel — Zerodha-style table layout
// ══════════════════════════════════════════════════════════════════════════════
interface BasketOrderPanelProps {
  items: BasketOrderItem[];
  isDark: boolean;
  onClose: () => void;
  onRemove: (id: string) => void;
  onExecuteAll: () => void;
  onClearAll: () => void;
  isExecuting: boolean;
}

export function BasketOrderPanel({ items, isDark, onClose, onRemove, onExecuteAll, onClearAll, isExecuting }: BasketOrderPanelProps) {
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
    del:        44,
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
        @keyframes basket-slide-in {
          from { transform: translateX(100%); }
          to   { transform: translateX(0); }
        }
      `}</style>

      {/* Backdrop */}
      <div
        style={{
          position: 'fixed', inset: 0,
          background: 'rgba(0,0,0,0.45)',
          zIndex: 2499,
        }}
        onClick={onClose}
      />

      {/* Drawer */}
      <div style={{
        position: 'fixed',
        top: 0, right: 0, bottom: 0,
        width: '580px',
        background: bg,
        borderLeft: `1px solid ${border}`,
        boxShadow: '-12px 0 48px rgba(0,0,0,0.5)',
        zIndex: 2500,
        display: 'flex',
        flexDirection: 'column',
        fontFamily: 'Inter, -apple-system, sans-serif',
        animation: 'basket-slide-in 0.22s cubic-bezier(0.4,0,0.2,1)',
      }}>

        {/* ── Header ── */}
        <div style={{
          padding: '18px 24px 16px',
          borderBottom: `1px solid ${border}`,
          background: headBg,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexShrink: 0,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <span style={{ fontSize: '18px' }}>🧺</span>
            <span style={{ fontSize: '17px', fontWeight: '700', color: text }}>Basket Orders</span>
            {items.length > 0 && (
              <span style={{
                fontSize: '12px', fontWeight: '700',
                background: 'rgba(59,130,246,0.15)',
                color: '#3b82f6',
                borderRadius: '12px',
                padding: '3px 10px',
              }}>{items.length}</span>
            )}
          </div>
          <button
            onClick={onClose}
            style={{ background: 'transparent', border: 'none', color: subtle, cursor: 'pointer', fontSize: '22px', lineHeight: 1, padding: '4px 6px', borderRadius: '6px' }}
            onMouseEnter={e => (e.currentTarget.style.color = text)}
            onMouseLeave={e => (e.currentTarget.style.color = subtle)}
          >×</button>
        </div>

        {/* ── Table ── */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {items.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '80px 24px', color: subtle, fontSize: '14px' }}>
              <div style={{ fontSize: '40px', marginBottom: '12px', opacity: 0.3 }}>🧺</div>
              No orders in basket yet.
              <div style={{ fontSize: '12px', marginTop: '6px' }}>Click any option cell to add an order.</div>
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
              <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
                <tr style={{ background: headBg, height: '38px' }}>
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

        {/* ── Footer ── */}
        <div style={{
          padding: '16px 24px',
          borderTop: `1px solid ${border}`,
          background: headBg,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexShrink: 0,
          gap: '12px',
        }}>
          <span style={{ fontSize: '12px', color: subtle }}>
            {pendingCount} pending · {items.filter(i => i.status === 'DONE').length} done
            {items.filter(i => i.status === 'FAILED').length > 0 && (
              <span style={{ color: '#ef4444' }}> · {items.filter(i => i.status === 'FAILED').length} failed</span>
            )}
          </span>
          <div style={{ display: 'flex', gap: '10px' }}>
            <button
              onClick={onClearAll}
              disabled={isExecuting}
              style={{
                padding: '9px 20px',
                borderRadius: '8px',
                fontWeight: '600',
                fontSize: '13px',
                cursor: isExecuting ? 'not-allowed' : 'pointer',
                background: 'transparent',
                color: subtle,
                border: `1px solid ${border}`,
                opacity: isExecuting ? 0.5 : 1,
                transition: 'all 0.15s',
              }}
              onMouseEnter={e => { if (!isExecuting) e.currentTarget.style.color = '#ef4444'; }}
              onMouseLeave={e => { e.currentTarget.style.color = subtle; }}
            >
              Clear all
            </button>
            <button
              onClick={onExecuteAll}
              disabled={isExecuting || pendingCount === 0}
              style={{
                padding: '9px 28px',
                borderRadius: '8px',
                fontWeight: '700',
                fontSize: '14px',
                cursor: isExecuting || pendingCount === 0 ? 'not-allowed' : 'pointer',
                background: isExecuting || pendingCount === 0 ? 'rgba(34,197,94,0.35)' : '#22c55e',
                color: '#fff',
                border: 'none',
                opacity: isExecuting || pendingCount === 0 ? 0.65 : 1,
                transition: 'all 0.15s',
                boxShadow: pendingCount > 0 && !isExecuting ? '0 4px 14px rgba(34,197,94,0.35)' : 'none',
              }}
            >
              {isExecuting ? 'Executing…' : `Execute (${pendingCount})`}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

// ── Individual table row ──────────────────────────────────────────────────────
interface RowProps {
  item: BasketOrderItem;
  isDark: boolean;
  onRemove: (id: string) => void;
  isEven: boolean;
  rowHover: string;
  border: string;
  text: string;
  subtle: string;
  COL: Record<string, number>;
}

function BasketTableRow({ item, isDark, onRemove, isEven, border, text, subtle, COL }: RowProps) {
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
  };
  const statusLabel: Record<BasketOrderItem['status'], string> = {
    PENDING:   'Pending',
    EXECUTING: 'Executing',
    DONE:      'Done',
    FAILED:    'Failed',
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

      {/* Delete */}
      <td style={{ ...tdStyle(COL.del, 'center') }}>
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
        {item.status === 'FAILED' && item.errorMsg && (
          <span title={item.errorMsg} style={{ fontSize: '13px', cursor: 'help' }}>⚠️</span>
        )}
      </td>
    </tr>
  );
}

// ══════════════════════════════════════════════════════════════════════════════
//  useBasketOrder — hook that manages basket state + execution logic
// ══════════════════════════════════════════════════════════════════════════════
const BACKEND_URL = 'http://localhost:8080';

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

export function useBasketOrder(onOrdersExecuted?: (items: BasketOrderItem[]) => void) {
  const [basketItems, setBasketItems] = useState<BasketOrderItem[]>([]);
  const [showBasket, setShowBasket] = useState(false);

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

  // Execute all — mark DONE and send to MTMAnalyzer (no API call)
  const executeAll = useCallback(() => {
    const pending = basketItems.filter(i => i.status === 'PENDING');
    if (pending.length === 0) return;

    const done: BasketOrderItem[] = pending.map(item => ({ ...item, status: 'DONE' as const }));

    setBasketItems(prev => prev.map(i => {
      const match = done.find(d => d.id === i.id);
      return match ?? i;
    }));

    if (onOrdersExecuted && done.length > 0) {
      onOrdersExecuted(done);
    }
  }, [basketItems, onOrdersExecuted]);

  return {
    basketItems,
    isExecuting: false,
    showBasket,
    setShowBasket,
    addToBasket,
    removeFromBasket,
    clearBasket,
    placeDirectOrder,
    executeAll,
  };
}
