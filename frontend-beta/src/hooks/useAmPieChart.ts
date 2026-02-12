import { useRef, useEffect } from 'react';
import * as am5 from '@amcharts/amcharts5';
import * as am5percent from '@amcharts/amcharts5/percent';
import am5themes_Dark from '@amcharts/amcharts5/themes/Dark';

interface PieChartConfig {
  title: string;
  callLabel: string;
  putLabel: string;
  callValue: number;
  putValue: number;
  showPCR?: boolean;
  callColor?: number;
  putColor?: number;
  theme: 'light' | 'dark';
  formatValue?: (value: number) => string;
}

interface PieChartRefs {
  root: am5.Root | null;
  series: am5percent.PieSeries | null;
  centerLabel: am5.Label | null;
  titleLabel: am5.Label | null;
}

/**
 * Custom hook to manage AmCharts5 Pie Chart lifecycle
 * Reduces boilerplate and consolidates chart ref management
 */
export const useAmPieChart = (
  containerRef: React.RefObject<HTMLDivElement>,
  config: PieChartConfig
) => {
  const chartRefs = useRef<PieChartRefs>({
    root: null,
    series: null,
    centerLabel: null,
    titleLabel: null,
  });

  const {
    title,
    callLabel,
    putLabel,
    callValue,
    putValue,
    showPCR = false,
    callColor = 0x8b5cf6, // Violet
    putColor = 0xec4899, // Pink
    theme,
    formatValue = (val: number) => val.toLocaleString('en-IN'),
  } = config;

  // Initialize chart
  useEffect(() => {
    if (!containerRef.current) return;

    // Cleanup existing chart
    if (chartRefs.current.root) {
      chartRefs.current.root.dispose();
    }

    const root = am5.Root.new(containerRef.current);
    if (theme === 'dark') {
      root.setThemes([am5themes_Dark.new(root)]);
    }

    const chartTextColor = theme === 'light' ? 0x000000 : 0xffffff;

    const chart = root.container.children.push(
      am5percent.PieChart.new(root, {
        layout: root.verticalLayout,
        innerRadius: am5.percent(65),
      })
    );

    // Add title
    const titleLabel = am5.Label.new(root, {
      text: title,
      fontSize: 14,
      fontWeight: '600',
      fill: am5.color(chartTextColor),
      x: am5.percent(50),
      centerX: am5.percent(50),
      paddingTop: 0,
      paddingBottom: 8,
    });
    chart.children.unshift(titleLabel);

    // Create series
    const series = chart.series.push(
      am5percent.PieSeries.new(root, {
        valueField: 'value',
        categoryField: 'category',
        alignLabels: false,
      })
    );

    series.slices.template.setAll({
      cornerRadius: 8,
      strokeWidth: 0,
      fillOpacity: 0.8,
    });

    // Color adapter
    series.slices.template.adapters.add('fill', (fill, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const category = (dataItem.dataContext as any).category;
        if (category === callLabel) {
          return am5.color(callColor);
        } else {
          return am5.color(putColor);
        }
      }
      return fill;
    });

    // Configure labels
    series.labels.template.setAll({
      fontSize: 13,
      fill: am5.color(chartTextColor),
      text: '{category}\n{value}',
      textType: 'adjusted',
      radius: 15,
    });

    series.labels.template.adapters.add('text', (text, target) => {
      const dataItem = target.dataItem;
      if (dataItem) {
        const dataContext = dataItem.dataContext as any;
        const value = dataContext.value;
        const category = dataContext.category;
        return `${category}\n${formatValue(value)}`;
      }
      return text;
    });

    series.ticks.template.setAll({
      stroke: am5.color(0x666666),
      strokeWidth: 1,
    });

    series.appear(1000, 100);

    // Add center label if PCR mode
    let centerLabel: am5.Label | null = null;
    if (showPCR) {
      const pcr = putValue / callValue;
      const pcrColor = pcr > 1 ? 0xff453a : 0x30d158;

      centerLabel = root.container.children.push(
        am5.Label.new(root, {
          text: `PCR\n${pcr.toFixed(2)}`,
          fontSize: 24,
          fontWeight: '700',
          fill: am5.color(pcrColor),
          textAlign: 'center',
          centerX: am5.percent(50),
          centerY: am5.percent(50),
          x: am5.percent(50),
          y: am5.percent(50),
        })
      );
    }

    // Set initial data
    const data = [
      { category: callLabel, value: callValue },
      { category: putLabel, value: putValue },
    ];
    series.data.setAll(data);

    // Store refs
    chartRefs.current = {
      root,
      series,
      centerLabel,
      titleLabel,
    };

    // Cleanup on unmount
    return () => {
      root.dispose();
    };
  }, [theme]); // Only recreate on theme change

  // Update data when values change
  useEffect(() => {
    if (!chartRefs.current.series) return;

    const data = [
      { category: callLabel, value: callValue },
      { category: putLabel, value: putValue },
    ];

    chartRefs.current.series.data.setAll(data);

    // Update center label if PCR mode
    if (showPCR && chartRefs.current.centerLabel) {
      const pcr = putValue / callValue;
      const pcrColor = pcr > 1 ? 0xff453a : 0x30d158;

      chartRefs.current.centerLabel.setAll({
        text: `PCR\n${pcr.toFixed(2)}`,
        fill: am5.color(pcrColor),
      });
    }
  }, [callValue, putValue, callLabel, putLabel, showPCR, formatValue]);

  return chartRefs.current;
};
