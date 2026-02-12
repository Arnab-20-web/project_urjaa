import { useMemo, useCallback } from 'react';
import DataEditor, { GridCellKind, GridColumn, Item } from '@glideapps/glide-data-grid';
import '@glideapps/glide-data-grid/dist/index.css';

interface ContractData {
  strike: number;
  ltp: number;
  oi: number;
  oi_chg: number;
  delta_oi: number;
  gamma_exposure: number;
  iv: number;
  volume: number;
}

interface TopContractsTableProps {
  title: string;
  data: ContractData[];
  type: 'call' | 'put';
  theme?: 'light' | 'dark';
}

// Helper function to format OI values in Lakhs/Crores
const formatOI = (value: number): string => {
  const absValue = Math.abs(value);
  const sign = value < 0 ? '-' : '';

  if (absValue >= 10000000) { // 1 Crore or more
    return sign + (absValue / 10000000).toFixed(2) + ' Cr';
  } else if (absValue >= 100000) { // 1 Lakh or more
    return sign + (absValue / 100000).toFixed(2) + ' L';
  } else {
    return value.toFixed(0);
  }
};

export default function TopContractsTable({ title, data, type, theme = 'dark' }: TopContractsTableProps) {
  // Theme colors
  const cardBg = theme === 'light' ? '#ffffff' : 'rgba(255, 255, 255, 0.03)';
  const cardBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.08)';
  const titleColor = theme === 'light' ? '#000000' : '#ffffff';
  const textColor = theme === 'light' ? '#000000' : '#ffffff';
  const subtleText = theme === 'light' ? '#6b7280' : '#9ca3af';
  const gridBgCell = theme === 'light' ? '#ffffff' : '#0a0a0a';
  const gridBgCellMed = theme === 'light' ? '#f5f5f7' : '#111111';
  const gridBgHeader = theme === 'light' ? '#e8e8ed' : '#1a1a1a';
  const gridBgHeaderFocus = theme === 'light' ? '#dcdce2' : '#1f1f1f';
  const gridBgHeaderHover = theme === 'light' ? '#d5d5db' : '#252525';
  const gridBorder = theme === 'light' ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)';
  const defaultText = theme === 'light' ? '#1a1a1a' : '#ffffff';

  // Define columns for the table
  const columns: GridColumn[] = [
    {
      id: 'strike',
      title: 'Strike',
      width: 80,
    },
    {
      id: 'ltp',
      title: 'LTP',
      width: 80,
    },
    {
      id: 'iv',
      title: 'IV',
      width: 70,
    },
    {
      id: 'oi',
      title: 'OI',
      width: 90,
    },
    {
      id: 'oi_chg',
      title: 'OI Chg',
      width: 90,
    },
    {
      id: 'volume',
      title: 'Volume',
      width: 90,
    },
    {
      id: 'delta_oi',
      title: 'Delta OI',
      width: 100,
    },
    {
      id: 'gamma_exposure',
      title: 'Gamma Exp',
      width: 110,
    },
  ];

  // Get unique top strikes by combining all metrics
  const topStrikes = useMemo(() => {
    const strikeSet = new Set<number>();
    const strikeScores = new Map<number, number>();

    // Sort by each metric and collect top 5 strikes
    const sortedByOI = [...data].sort((a, b) => Math.abs(b.oi) - Math.abs(a.oi)).slice(0, 5);
    const sortedByOIChg = [...data].sort((a, b) => Math.abs(b.oi_chg) - Math.abs(a.oi_chg)).slice(0, 5);
    const sortedByDeltaOI = [...data].sort((a, b) => Math.abs(b.delta_oi) - Math.abs(a.delta_oi)).slice(0, 5);
    const sortedByGammaExp = [...data].sort((a, b) => Math.abs(b.gamma_exposure) - Math.abs(a.gamma_exposure)).slice(0, 5);

    // Assign scores based on ranking (5 points for #1, 4 for #2, etc.)
    const addScores = (arr: ContractData[]) => {
      arr.forEach((item, index) => {
        strikeSet.add(item.strike);
        const currentScore = strikeScores.get(item.strike) || 0;
        strikeScores.set(item.strike, currentScore + (5 - index));
      });
    };

    addScores(sortedByOI);
    addScores(sortedByOIChg);
    addScores(sortedByDeltaOI);
    addScores(sortedByGammaExp);

    // Convert to array and sort by score, then by strike
    const uniqueStrikes = Array.from(strikeSet)
      .sort((a, b) => {
        const scoreA = strikeScores.get(a) || 0;
        const scoreB = strikeScores.get(b) || 0;
        if (scoreB !== scoreA) {
          return scoreB - scoreA; // Higher score first
        }
        return a - b; // Then by strike ascending
      })
      .slice(0, 5); // Take top 5

    // Return the full data for these strikes
    return uniqueStrikes
      .map(strike => data.find(d => d.strike === strike))
      .filter((d): d is ContractData => d !== undefined);
  }, [data]);

  // Get cell content callback
  const getCellContent = useCallback((cell: Item): any => {
    const [col, row] = cell;

    const rowData = topStrikes[row];
    if (!rowData) {
      return {
        kind: GridCellKind.Text,
        data: '',
        displayData: '',
        allowOverlay: false,
      };
    }

    const column = columns[col];
    if (!column) {
      return {
        kind: GridCellKind.Text,
        data: '',
        displayData: '',
        allowOverlay: false,
      };
    }

    let value: number;
    let displayData: string;
    let shouldColor = false;

    switch (column.id) {
      case 'strike':
        value = rowData.strike;
        displayData = value.toFixed(0);
        break;
      case 'ltp':
        value = rowData.ltp;
        displayData = value.toFixed(2);
        break;
      case 'iv':
        value = rowData.iv;
        displayData = value.toFixed(2);
        break;
      case 'oi':
        value = rowData.oi;
        displayData = formatOI(value);
        break;
      case 'oi_chg':
        value = rowData.oi_chg;
        displayData = formatOI(value);
        shouldColor = true;
        break;
      case 'volume':
        value = rowData.volume;
        displayData = value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
        break;
      case 'delta_oi':
        value = rowData.delta_oi;
        displayData = value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
        break;
      case 'gamma_exposure':
        value = rowData.gamma_exposure;
        displayData = value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
        shouldColor = true;
        break;
      default:
        value = 0;
        displayData = '-';
    }

    // Apply color if needed
    if (shouldColor) {
      return {
        kind: GridCellKind.Number,
        data: value,
        displayData: displayData,
        allowOverlay: false,
        themeOverride: {
          textDark: value > 0 ? '#10b981' : value < 0 ? '#ef4444' : defaultText,
        },
      };
    }

    return {
      kind: GridCellKind.Number,
      data: value,
      displayData: displayData,
      allowOverlay: false,
    };
  }, [topStrikes, columns]);

  return (
    <div style={{
      padding: '0',
      background: cardBg,
      borderRadius: '0',
      border: 'none',
      borderRight: type === 'call' ? `1px solid ${cardBorder}` : 'none',
      borderBottom: `1px solid ${cardBorder}`,
      display: 'flex',
      flexDirection: 'column',
      gap: '0',
      height: '100%',
      overflow: 'hidden'
    }}>
      <h3 style={{
        fontSize: '14px',
        fontWeight: '600',
        color: titleColor,
        margin: 0,
        textAlign: 'center',
        padding: '0.5rem',
        background: type === 'call' ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)',
        borderRadius: '0',
        border: 'none',
        borderBottom: type === 'call' ? '1px solid rgba(16, 185, 129, 0.3)' : '1px solid rgba(239, 68, 68, 0.3)',
      }}>
        {title}
      </h3>

      <div style={{ flex: 1, minHeight: 0 }}>
        <DataEditor
          getCellContent={getCellContent}
          columns={columns}
          rows={topStrikes.length}
          width="100%"
          height="100%"
          theme={{
            accentColor: '#3b82f6',
            accentLight: 'rgba(59, 130, 246, 0.1)',
            textDark: textColor,
            textMedium: subtleText,
            textLight: theme === 'light' ? '#9ca3af' : '#6b7280',
            textBubble: textColor,
            bgIconHeader: theme === 'light' ? '#d1d5db' : '#1f2937',
            fgIconHeader: subtleText,
            textHeader: textColor,
            textGroupHeader: textColor,
            bgCell: gridBgCell,
            bgCellMedium: gridBgCellMed,
            bgHeader: gridBgHeader,
            bgHeaderHasFocus: gridBgHeaderFocus,
            bgHeaderHovered: gridBgHeaderHover,
            bgBubble: theme === 'light' ? '#e5e7eb' : '#1f2937',
            bgBubbleSelected: theme === 'light' ? '#d1d5db' : '#374151',
            bgSearchResult: 'rgba(59, 130, 246, 0.2)',
            borderColor: gridBorder,
            drilldownBorder: theme === 'light' ? 'rgba(0, 0, 0, 0.1)' : 'rgba(255, 255, 255, 0.1)',
            linkColor: '#3b82f6',
            headerFontStyle: '600 12px',
            baseFontStyle: '12px',
            fontFamily: 'Inter, system-ui, sans-serif',
          }}
          smoothScrollX={true}
          smoothScrollY={true}
          rowMarkers="none"
          getCellsForSelection={true}
        />
      </div>
    </div>
  );
}
