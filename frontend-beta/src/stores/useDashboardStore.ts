import { create } from 'zustand';

// Types from Dashboard component
interface OIData {
  success: boolean;
  data: {
    oi_data: Array<any>;
    total_call_oi: number;
    total_put_oi: number;
    total_call_oi_chg: number;
    total_put_oi_chg: number;
    total_call_volume: number;
    total_put_volume: number;
  };
  error?: string;
}

interface ExposureData {
  success: boolean;
  data: {
    exposure_data: Array<any>;
    total_call_delta_oi: number;
    total_put_delta_oi: number;
    total_call_delta_oi_chg?: number;
    total_put_delta_oi_chg?: number;
  };
  error?: string;
}

// Store structure - consolidates 14 useState hooks
interface DashboardStore {
  // Data state
  oiData: OIData | null;
  exposureData: ExposureData | null;

  // UI state
  selectedExpiry: string;
  expiries: string[];
  selectedStrikes: number | 'all';
  loading: boolean;
  error: string | null;

  // WebSocket state
  upstoxToken: string;
  instrumentKeys: string[];
  instrumentMap: Map<string, any>;
  spotLTP: number;

  // Real-time Delta state
  realtimeCallDeltaOI: number;
  realtimePutDeltaOI: number;

  // Actions - grouped by concern
  setOiData: (data: OIData | null) => void;
  setExposureData: (data: ExposureData | null) => void;

  setSelectedExpiry: (expiry: string) => void;
  setExpiries: (expiries: string[]) => void;
  setSelectedStrikes: (strikes: number | 'all') => void;

  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;

  setUpstoxToken: (token: string) => void;
  setInstrumentKeys: (keys: string[]) => void;
  setInstrumentMap: (map: Map<string, any>) => void;
  setSpotLTP: (ltp: number) => void;

  setRealtimeCallDeltaOI: (oi: number) => void;
  setRealtimePutDeltaOI: (oi: number) => void;

  // Batch updates for performance
  updateWebSocketState: (state: {
    upstoxToken?: string;
    instrumentKeys?: string[];
    instrumentMap?: Map<string, any>;
    spotLTP?: number;
  }) => void;

  updateRealtimeDeltaOI: (callDeltaOI: number, putDeltaOI: number) => void;

  // Reset function
  resetDashboard: () => void;
}

const initialState = {
  oiData: null,
  exposureData: null,
  selectedExpiry: '',
  expiries: [],
  selectedStrikes: 'all' as number | 'all',
  loading: true,
  error: null,
  upstoxToken: '',
  instrumentKeys: [],
  instrumentMap: new Map(),
  spotLTP: 0,
  realtimeCallDeltaOI: 0,
  realtimePutDeltaOI: 0,
};

export const useDashboardStore = create<DashboardStore>((set) => ({
  // Initial state
  ...initialState,

  // Individual setters
  setOiData: (data) => set({ oiData: data }),
  setExposureData: (data) => set({ exposureData: data }),

  setSelectedExpiry: (expiry) => set({ selectedExpiry: expiry }),
  setExpiries: (expiries) => set({ expiries }),
  setSelectedStrikes: (strikes) => set({ selectedStrikes: strikes }),

  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),

  setUpstoxToken: (token) => set({ upstoxToken: token }),
  setInstrumentKeys: (keys) => set({ instrumentKeys: keys }),
  setInstrumentMap: (map) => set({ instrumentMap: map }),
  setSpotLTP: (ltp) => set({ spotLTP: ltp }),

  setRealtimeCallDeltaOI: (oi) => set({ realtimeCallDeltaOI: oi }),
  setRealtimePutDeltaOI: (oi) => set({ realtimePutDeltaOI: oi }),

  // Batch updates for better performance
  updateWebSocketState: (state) => set((prev) => ({
    upstoxToken: state.upstoxToken ?? prev.upstoxToken,
    instrumentKeys: state.instrumentKeys ?? prev.instrumentKeys,
    instrumentMap: state.instrumentMap ?? prev.instrumentMap,
    spotLTP: state.spotLTP ?? prev.spotLTP,
  })),

  updateRealtimeDeltaOI: (callDeltaOI, putDeltaOI) => set({
    realtimeCallDeltaOI: callDeltaOI,
    realtimePutDeltaOI: putDeltaOI,
  }),

  // Reset to initial state
  resetDashboard: () => set(initialState),
}));
