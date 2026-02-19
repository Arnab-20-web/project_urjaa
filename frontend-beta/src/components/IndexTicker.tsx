/**
 * IndexTicker — fixed strip below the navbar showing live index prices.
 * Sits at top:50px, height:30px. Always visible on every page.
 *
 * Subscribes to 5 spot indices via wsManager and shows:
 *   NAME   LTP   +/-pts  (+/-%)
 * Green if positive, red if negative.
 */

import { useEffect, useState } from 'react';
import { wsManager } from '../lib/WebSocketManager';
import type { InstrumentMarketData } from '../lib/WebSocketManager';

const INDICES = [
  { key: 'NSE_INDEX|Nifty 50',   label: 'NIFTY 50'   },
  { key: 'NSE_INDEX|Nifty Bank', label: 'BANKNIFTY'  },
  { key: 'BSE_INDEX|SENSEX',     label: 'SENSEX'     },
  { key: 'NSE_INDEX|India VIX',  label: 'INDIA VIX'  },
];

const INDEX_KEYS = INDICES.map(i => i.key);

interface TickEntry {
  ltp: number;
  chg: number;   // absolute change
  chgPct: number; // % change
}

function fmt(n: number, decimals = 2): string {
  return n.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

interface IndexTickerProps {
  theme: 'light' | 'dark';
}

export default function IndexTicker({ theme }: IndexTickerProps) {
  const [ticks, setTicks] = useState<Map<string, TickEntry>>(() => {
    const m = new Map<string, TickEntry>();
    for (const { key } of INDICES) {
      const d = wsManager.get(key);
      if (d && d.ltp && d.cp) {
        const chg = d.ltp - d.cp;
        m.set(key, { ltp: d.ltp, chg, chgPct: (chg / d.cp) * 100 });
      }
    }
    return m;
  });

  // Request keys subscription so WS actually sends us these instruments
  useEffect(() => {
    return wsManager.requestKeys(INDEX_KEYS);
  }, []);

  // Subscribe to each index key
  useEffect(() => {
    const unsubs = INDICES.map(({ key }) =>
      wsManager.subscribe(key, (d: InstrumentMarketData) => {
        if (!d.ltp) return;
        const cp = d.cp ?? 0;
        const chg = cp ? d.ltp - cp : 0;
        const chgPct = cp ? (chg / cp) * 100 : 0;
        setTicks(prev => {
          const next = new Map(prev);
          next.set(key, { ltp: d.ltp!, chg, chgPct });
          return next;
        });
      })
    );
    return () => unsubs.forEach(u => u());
  }, []);

  const isDark = theme === 'dark';
  const bg = isDark ? '#111111' : '#f0f0f0';
  const borderColor = isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.1)';
  const labelColor = isDark ? '#9ca3af' : '#6b7280';
  const ltpColor = isDark ? '#e5e7eb' : '#111827';

  return (
    <div style={{
      position: 'fixed',
      top: '50px',
      left: 0,
      right: 0,
      height: '30px',
      zIndex: 999,
      background: bg,
      borderBottom: `1px solid ${borderColor}`,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '0',
      overflow: 'hidden',
    }}>
      {INDICES.map(({ key, label }, idx) => {
        const tick = ticks.get(key);
        const ltp = tick?.ltp;
        const chg = tick?.chg ?? 0;
        const chgPct = tick?.chgPct ?? 0;
        const isPos = chg >= 0;
        const changeColor = ltp == null ? labelColor : isPos ? '#22c55e' : '#ef4444';
        const arrow = isPos ? '▲' : '▼';

        return (
          <div key={key} style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '0 16px',
            height: '100%',
            borderRight: idx < INDICES.length - 1 ? `1px solid ${borderColor}` : 'none',
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}>
            {/* Index label */}
            <span style={{
              fontSize: '13px',
              fontWeight: '600',
              color: labelColor,
              letterSpacing: '0.3px',
            }}>
              {label}
            </span>

            {/* LTP */}
            <span style={{
              fontSize: '14px',
              fontWeight: '700',
              color: ltpColor,
              fontVariantNumeric: 'tabular-nums',
            }}>
              {ltp != null ? fmt(ltp) : '—'}
            </span>

            {/* Change */}
            {ltp != null && (
              <span style={{
                fontSize: '13px',
                fontWeight: '500',
                color: changeColor,
                fontVariantNumeric: 'tabular-nums',
                display: 'flex',
                alignItems: 'center',
                gap: '2px',
              }}>
                <span style={{ fontSize: '9px' }}>{arrow}</span>
                {chg >= 0 ? '+' : ''}{fmt(chg)} ({chg >= 0 ? '+' : ''}{fmt(chgPct)}%)
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
