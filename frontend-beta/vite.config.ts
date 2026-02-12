import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      buffer: 'buffer/',
    },
  },
  define: {
    'global': 'globalThis',
  },
  optimizeDeps: {
    include: ['buffer'],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          // Split AmCharts into separate chunks for better caching and parallel loading
          'amcharts-core': ['@amcharts/amcharts5'],
          'amcharts-charts': ['@amcharts/amcharts5/xy', '@amcharts/amcharts5/percent'],
          'amcharts-themes': ['@amcharts/amcharts5/themes/Dark'],
          // Separate React vendor chunk
          'react-vendor': ['react', 'react-dom'],
        },
      },
    },
    // Increase chunk size warning limit since AmCharts is large
    chunkSizeWarningLimit: 1000,
  },
})
