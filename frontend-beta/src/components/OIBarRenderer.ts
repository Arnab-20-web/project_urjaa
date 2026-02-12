import { CustomCell, CustomRenderer } from '@glideapps/glide-data-grid';

export interface OIBarCell extends CustomCell {
  kind: 'oi-bar-cell';
  value: number;
  maxValue: number; // Maximum value in this column across all rows
  displayText: string;
}

export const oiBarRenderer: CustomRenderer<OIBarCell> = {
  kind: 'oi-bar-cell',
  isMatch: (cell: CustomCell): cell is OIBarCell => (cell as any).kind === 'oi-bar-cell',
  draw: (args, cell) => {
    const { ctx, rect, theme } = args;
    const { value, maxValue, displayText } = cell;

    // Determine bar color based on value (positive/negative)
    const isPositive = value >= 0;
    const barColor = isPositive ? 'rgba(16, 185, 129, 0.6)' : 'rgba(239, 68, 68, 0.6)';
    const textColor = isPositive ? '#10b981' : '#ef4444';

    const padding = 4;
    const textWidth = 70; // Space reserved for text
    const availableWidth = rect.width - textWidth - (padding * 2);

    // Calculate bar width based on value relative to max value
    const ratio = maxValue > 0 ? Math.abs(value) / maxValue : 0;
    const barWidth = Math.max(0, ratio * availableWidth);

    // Draw background bar area
    ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.fillRect(
      rect.x + padding,
      rect.y + padding,
      availableWidth,
      rect.height - (padding * 2)
    );

    // Draw value bar
    if (barWidth > 0) {
      ctx.fillStyle = barColor;
      ctx.fillRect(
        rect.x + padding,
        rect.y + padding,
        barWidth,
        rect.height - (padding * 2)
      );
    }

    // Draw text on the right side
    ctx.fillStyle = textColor;
    ctx.font = theme.baseFontStyle;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      displayText,
      rect.x + rect.width - padding,
      rect.y + rect.height / 2
    );

    return true;
  },
  provideEditor: () => undefined,
};
