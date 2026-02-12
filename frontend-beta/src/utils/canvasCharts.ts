// High-performance Canvas Chart Utilities
// Zero DOM objects - pure GPU rendering

export interface PieChartData {
  value1: number;
  value2: number;
  label1: string;
  label2: string;
  color1: string;
  color2: string;
  centerText?: string;
  centerValue?: string;
  centerColor?: string;
  title?: string;
}

export interface BarChartData {
  labels: string[];
  series1: number[];
  series2: number[];
  series1Label: string;
  series2Label: string;
  color1: string;
  color2: string;
  title?: string;
  showZeroLine?: boolean;
}

/**
 * Draw a high-performance Pie Chart using Canvas
 * No DOM objects created - direct GPU rendering
 */
export function drawPieChart(
  canvas: HTMLCanvasElement,
  data: PieChartData
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();

  // Set canvas resolution for sharp rendering
  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);

  const width = rect.width;
  const height = rect.height;

  // Clear canvas
  ctx.clearRect(0, 0, width, height);

  // Calculate dimensions
  const centerX = width / 2;
  const centerY = height / 2 + 20; // Offset for title
  const radius = Math.min(width, height - 80) / 2.5;
  const innerRadius = radius * 0.65; // Donut chart

  const total = data.value1 + data.value2;
  const angle1 = (data.value1 / total) * Math.PI * 2;

  // Draw title
  if (data.title) {
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 14px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(data.title, centerX, 20);
  }

  // Draw pie slices with smooth edges
  ctx.shadowBlur = 0;
  ctx.shadowColor = 'transparent';

  // Slice 1
  ctx.fillStyle = data.color1;
  ctx.globalAlpha = 0.8;
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, -Math.PI / 2, -Math.PI / 2 + angle1);
  ctx.arc(centerX, centerY, innerRadius, -Math.PI / 2 + angle1, -Math.PI / 2, true);
  ctx.closePath();
  ctx.fill();

  // Slice 2
  ctx.fillStyle = data.color2;
  ctx.beginPath();
  ctx.arc(centerX, centerY, radius, -Math.PI / 2 + angle1, -Math.PI / 2 + Math.PI * 2);
  ctx.arc(centerX, centerY, innerRadius, -Math.PI / 2 + Math.PI * 2, -Math.PI / 2 + angle1, true);
  ctx.closePath();
  ctx.fill();

  ctx.globalAlpha = 1.0;

  // Draw center text
  if (data.centerText && data.centerValue) {
    ctx.fillStyle = data.centerColor || '#ffffff';
    ctx.font = '700 24px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(data.centerText, centerX, centerY - 12);

    ctx.font = '700 24px system-ui, -apple-system, sans-serif';
    ctx.fillText(data.centerValue, centerX, centerY + 12);
  }

  // Draw labels with values outside
  ctx.fillStyle = '#ffffff';
  ctx.font = '13px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'center';

  // Label 1 position (left side)
  const label1Angle = -Math.PI / 2 + angle1 / 2;
  const label1X = centerX + Math.cos(label1Angle) * (radius + 30);
  const label1Y = centerY + Math.sin(label1Angle) * (radius + 30);

  // Label 2 position (right side)
  const label2Angle = -Math.PI / 2 + angle1 + (Math.PI * 2 - angle1) / 2;
  const label2X = centerX + Math.cos(label2Angle) * (radius + 30);
  const label2Y = centerY + Math.sin(label2Angle) * (radius + 30);

  // Draw connecting lines
  ctx.strokeStyle = '#666666';
  ctx.lineWidth = 1;

  ctx.beginPath();
  ctx.moveTo(centerX + Math.cos(label1Angle) * (radius + 5), centerY + Math.sin(label1Angle) * (radius + 5));
  ctx.lineTo(label1X, label1Y);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(centerX + Math.cos(label2Angle) * (radius + 5), centerY + Math.sin(label2Angle) * (radius + 5));
  ctx.lineTo(label2X, label2Y);
  ctx.stroke();

  // Draw labels
  ctx.fillStyle = '#ffffff';
  ctx.fillText(data.label1, label1X, label1Y - 10);
  ctx.fillText(formatValue(data.value1), label1X, label1Y + 5);

  ctx.fillText(data.label2, label2X, label2Y - 10);
  ctx.fillText(formatValue(data.value2), label2X, label2Y + 5);
}

/**
 * Draw a high-performance Bar Chart using Canvas
 * No DOM objects created - direct GPU rendering
 */
export function drawBarChart(
  canvas: HTMLCanvasElement,
  data: BarChartData
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();

  canvas.width = rect.width * dpr;
  canvas.height = rect.height * dpr;
  ctx.scale(dpr, dpr);

  const width = rect.width;
  const height = rect.height;

  ctx.clearRect(0, 0, width, height);

  // Layout constants
  const padding = { top: 50, right: 40, bottom: 80, left: 60 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;

  // Draw title
  if (data.title) {
    ctx.fillStyle = '#ffffff';
    ctx.font = '600 18px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(data.title, width / 2, 25);
  }

  // Calculate scales
  const maxValue = Math.max(...data.series1, ...data.series2, 0);
  const minValue = Math.min(...data.series1, ...data.series2, 0);
  const valueRange = maxValue - minValue;
  const valueScale = chartHeight / (valueRange || 1);

  const barGroupWidth = chartWidth / data.labels.length;
  const barWidth = Math.min(barGroupWidth / 2.5, 40);
  const barGap = barWidth * 0.2;

  // Draw Y-axis
  ctx.strokeStyle = '#666666';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padding.left, padding.top);
  ctx.lineTo(padding.left, height - padding.bottom);
  ctx.stroke();

  // Draw X-axis
  ctx.beginPath();
  ctx.moveTo(padding.left, height - padding.bottom);
  ctx.lineTo(width - padding.right, height - padding.bottom);
  ctx.stroke();

  // Draw zero line if needed
  if (data.showZeroLine && minValue < 0 && maxValue > 0) {
    const zeroY = padding.top + (maxValue / valueRange) * chartHeight;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.moveTo(padding.left, zeroY);
    ctx.lineTo(width - padding.right, zeroY);
    ctx.stroke();
    ctx.globalAlpha = 1.0;
  }

  // Draw bars
  data.labels.forEach((label, i) => {
    const x = padding.left + i * barGroupWidth + barGroupWidth / 2;

    // Series 1 bar
    const value1 = data.series1[i];
    const barHeight1 = Math.abs(value1) * valueScale;
    const baseY = padding.top + (maxValue / valueRange) * chartHeight;
    const barY1 = value1 >= 0 ? baseY - barHeight1 : baseY;

    ctx.fillStyle = data.color1;
    ctx.globalAlpha = 0.8;
    roundRect(ctx, x - barWidth - barGap / 2, barY1, barWidth, barHeight1, 5);
    ctx.fill();

    // Series 2 bar
    const value2 = data.series2[i];
    const barHeight2 = Math.abs(value2) * valueScale;
    const barY2 = value2 >= 0 ? baseY - barHeight2 : baseY;

    ctx.fillStyle = data.color2;
    roundRect(ctx, x + barGap / 2, barY2, barWidth, barHeight2, 5);
    ctx.fill();

    ctx.globalAlpha = 1.0;

    // Draw X-axis label
    ctx.fillStyle = '#ffffff';
    ctx.font = '10px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.save();
    ctx.translate(x, height - padding.bottom + 10);
    ctx.rotate(-Math.PI / 4);
    ctx.fillText(label, 0, 0);
    ctx.restore();
  });

  // Draw Y-axis labels
  ctx.fillStyle = '#ffffff';
  ctx.font = '10px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';

  const numYLabels = 5;
  for (let i = 0; i <= numYLabels; i++) {
    const value = maxValue - (i / numYLabels) * valueRange;
    const y = padding.top + (i / numYLabels) * chartHeight;
    ctx.fillText(formatValue(value), padding.left - 10, y);

    // Draw grid line
    ctx.strokeStyle = '#333333';
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.3;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(width - padding.right, y);
    ctx.stroke();
    ctx.globalAlpha = 1.0;
  }

  // Draw legend
  const legendY = height - padding.bottom + 60;
  const legendX = width / 2;

  ctx.fillStyle = data.color1;
  ctx.globalAlpha = 0.8;
  ctx.fillRect(legendX - 80, legendY - 6, 12, 12);
  ctx.globalAlpha = 1.0;
  ctx.fillStyle = '#ffffff';
  ctx.font = '11px system-ui, -apple-system, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(data.series1Label, legendX - 65, legendY);

  ctx.fillStyle = data.color2;
  ctx.globalAlpha = 0.8;
  ctx.fillRect(legendX + 20, legendY - 6, 12, 12);
  ctx.globalAlpha = 1.0;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(data.series2Label, legendX + 35, legendY);
}

/**
 * Helper function to draw rounded rectangles
 */
function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  if (height < 0) {
    y += height;
    height = Math.abs(height);
  }

  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Format large numbers to Lakh/Cr
 */
function formatValue(num: number): string {
  if (Math.abs(num) >= 10000000) {
    return `${(num / 10000000).toFixed(2)} Cr`;
  } else if (Math.abs(num) >= 100000) {
    return `${(num / 100000).toFixed(2)} L`;
  }
  return num.toLocaleString('en-IN', { maximumFractionDigits: 0 });
}
