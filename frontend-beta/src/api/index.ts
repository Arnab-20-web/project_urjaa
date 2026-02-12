import { invoke } from '@tauri-apps/api/core';

interface OIDataItem {
  strike: number;
  call_oi: number;
  put_oi: number;
  call_oi_chg?: number;
  put_oi_chg?: number;
}

interface OIResponse {
  success: boolean;
  data: {
    oi_data: OIDataItem[];
    total_call_oi: number;
    total_put_oi: number;
    total_call_oi_chg: number;
    total_put_oi_chg: number;
    total_call_volume: number;
    total_put_volume: number;
  };
  error?: string;
}

interface ExposureResponse {
  success: boolean;
  data: {
    exposure_data: Array<any>;
    total_call_delta_oi: number;
    total_put_delta_oi: number;
    total_call_delta_oi_chg?: number;
    total_put_delta_oi_chg?: number;
  };
}

// Complete Option Chain Response - ALL DATA IN ONE CALL
interface CompleteOptionChainResponse {
  success: boolean;
  data: {
    strikes: number[]; // Array of strike prices
    // Price/LTP Data
    call_ltp: Float32Array;
    put_ltp: Float32Array;

    // Greeks Data
    call_delta: Float32Array;
    put_delta: Float32Array;
    call_gamma: Float32Array;
    put_gamma: Float32Array;
    call_theta: Float32Array;
    put_theta: Float32Array;
    call_vega: Float32Array;
    put_vega: Float32Array;
    call_iv: Float32Array;
    put_iv: Float32Array;

    // Volume & OI Data
    call_volume: Float32Array;
    put_volume: Float32Array;
    call_oi: Float32Array;
    put_oi: Float32Array;
    call_oi_chg: Float32Array;
    put_oi_chg: Float32Array;

    // Exposure Data (Delta-adjusted OI)
    call_delta_oi: Float32Array;
    put_delta_oi: Float32Array;
    call_delta_oi_chg: Float32Array;
    put_delta_oi_chg: Float32Array;

    // Totals
    totals: {
      call_oi: number;
      put_oi: number;
      call_oi_chg: number;
      put_oi_chg: number;
      call_volume: number;
      put_volume: number;
      call_delta_oi: number;
      put_delta_oi: number;
    };
  };
  error?: string;
}

const API_BASE = 'http://localhost:8080';

// Check if running in Tauri
const isTauri = () => {
  return typeof window !== 'undefined' && '__TAURI__' in window;
};

export class API {
  async getOI(expiry?: string, isMcxEnabled?: boolean): Promise<OIResponse> {
    console.log('API.getOI called with expiry:', expiry, 'isMcxEnabled:', isMcxEnabled);
    if (isTauri()) {
      const data = await invoke<OIDataItem[]>('get_oi');

      // Transform Tauri data to match expected format
      let total_call_oi = 0;
      let total_put_oi = 0;
      let total_call_oi_chg = 0;
      let total_put_oi_chg = 0;

      data.forEach(item => {
        total_call_oi += item.call_oi;
        total_put_oi += item.put_oi;
        total_call_oi_chg += item.call_oi_chg || 0;
        total_put_oi_chg += item.put_oi_chg || 0;
      });

      return {
        success: true,
        data: {
          oi_data: data.map(item => ({
            strike: item.strike,
            strike_price: item.strike,
            call_oi: item.call_oi,
            put_oi: item.put_oi,
            call_oi_chg: item.call_oi_chg || 0,
            put_oi_chg: item.put_oi_chg || 0
          })),
          total_call_oi,
          total_put_oi,
          total_call_oi_chg,
          total_put_oi_chg,
          total_call_volume: 0, // Not implemented in Rust backend yet
          total_put_volume: 0
        }
      };
    } else {
      // Choose endpoint based on MCX mode
      if (isMcxEnabled) {
        // Dhan API - fetch config from backend env
        const params = new URLSearchParams();
        params.append('underlying_scrip', '467013'); // CRUDEOIL - TODO: get from config
        params.append('underlying_seg', 'MCX_COMM');
        if (expiry) params.append('expiry', expiry);

        const url = `${API_BASE}/api/dhan/oi?${params.toString()}`;
        console.log('Fetching Dhan OI from URL:', url);
        const res = await fetch(url);
        const text = await res.text();
        console.log('Raw response:', text);
        try {
          return JSON.parse(text);
        } catch (e) {
          console.error('Failed to parse JSON:', e);
          console.error('Response text:', text);
          throw e;
        }
      } else {
        // Upstox API
        const params = new URLSearchParams();
        if (expiry) params.append('expiry', expiry);

        const url = `${API_BASE}/api/oi${params.toString() ? '?' + params.toString() : ''}`;
        console.log('Fetching Upstox OI from URL:', url);
        const res = await fetch(url);
        return await res.json();
      }
    }
  }

  async getExposure(expiry?: string, isMcxEnabled?: boolean): Promise<ExposureResponse> {
    if (isTauri()) {
      const data = await invoke<Array<{strike: number, call_exposure: number, put_exposure: number}>>('get_exposure');

      let total_call_delta_oi = 0;
      let total_put_delta_oi = 0;

      const exposure_data: Array<[number, number]> = data.map((item, idx) => {
        total_call_delta_oi += item.call_exposure;
        total_put_delta_oi += item.put_exposure;
        return [idx, item.call_exposure + item.put_exposure];
      });

      return {
        success: true,
        data: {
          exposure_data,
          total_call_delta_oi: Math.abs(total_call_delta_oi),
          total_put_delta_oi: Math.abs(total_put_delta_oi)
        }
      };
    } else {
      // Choose endpoint based on MCX mode
      if (isMcxEnabled) {
        // Dhan API
        const params = new URLSearchParams();
        params.append('underlying_scrip', '467013'); // CRUDEOIL - TODO: get from config
        params.append('underlying_seg', 'MCX_COMM');
        if (expiry) params.append('expiry', expiry);

        const url = `${API_BASE}/api/dhan/exposure?${params.toString()}`;
        console.log('Fetching Dhan Exposure from URL:', url);
        const res = await fetch(url);
        const text = await res.text();
        console.log('Raw exposure response:', text);
        try {
          return JSON.parse(text);
        } catch (e) {
          console.error('Failed to parse exposure JSON:', e);
          console.error('Response text:', text);
          throw e;
        }
      } else {
        // Upstox API
        const params = new URLSearchParams();
        if (expiry) params.append('expiry', expiry);

        const url = `${API_BASE}/api/exposure${params.toString() ? '?' + params.toString() : ''}`;
        console.log('Fetching Upstox Exposure from URL:', url);
        const res = await fetch(url);
        return await res.json();
      }
    }
  }

  async getHealth() {
    if (isTauri()) {
      return await invoke('get_health');
    } else {
      const res = await fetch(`${API_BASE}/api/health`);
      return await res.json();
    }
  }

  async getInstruments() {
    const res = await fetch(`${API_BASE}/api/instruments`);
    return await res.json();
  }

  // NEW METHOD: Get COMPLETE option chain in ONE API call
  async getCompleteOptionChain(expiry?: string, isMcxEnabled?: boolean): Promise<CompleteOptionChainResponse> {
    console.log('🚀 Fetching COMPLETE option chain in ONE call - expiry:', expiry, 'MCX:', isMcxEnabled);

    try {
      // Choose endpoint based on MCX mode
      const endpoint = isMcxEnabled ? '/api/dhan/optionchain' : '/api/optionchain';
      const params = new URLSearchParams();

      if (isMcxEnabled) {
        params.append('underlying_scrip', '467013'); // CRUDEOIL
        params.append('underlying_seg', 'MCX_COMM');
      }
      if (expiry) params.append('expiry', expiry);

      const url = `${API_BASE}${endpoint}?${params.toString()}`;
      console.log('📡 Fetching from URL:', url);

      const res = await fetch(url);
      const rawData = await res.json();

      console.log('✅ Received raw option chain data:', rawData);

      // Transform JSON arrays to Float32Arrays for efficient storage
      if (rawData.success && rawData.data) {
        const data = rawData.data;

        return {
          success: true,
          data: {
            strikes: data.strikes || [],

            // Price/LTP - Convert to Float32Array
            call_ltp: new Float32Array(data.call_ltp || []),
            put_ltp: new Float32Array(data.put_ltp || []),

            // Greeks - Convert to Float32Array
            call_delta: new Float32Array(data.call_delta || []),
            put_delta: new Float32Array(data.put_delta || []),
            call_gamma: new Float32Array(data.call_gamma || []),
            put_gamma: new Float32Array(data.put_gamma || []),
            call_theta: new Float32Array(data.call_theta || []),
            put_theta: new Float32Array(data.put_theta || []),
            call_vega: new Float32Array(data.call_vega || []),
            put_vega: new Float32Array(data.put_vega || []),
            call_iv: new Float32Array(data.call_iv || []),
            put_iv: new Float32Array(data.put_iv || []),

            // Volume & OI - Convert to Float32Array
            call_volume: new Float32Array(data.call_volume || []),
            put_volume: new Float32Array(data.put_volume || []),
            call_oi: new Float32Array(data.call_oi || []),
            put_oi: new Float32Array(data.put_oi || []),
            call_oi_chg: new Float32Array(data.call_oi_chg || []),
            put_oi_chg: new Float32Array(data.put_oi_chg || []),

            // Exposure - Convert to Float32Array
            call_delta_oi: new Float32Array(data.call_delta_oi || []),
            put_delta_oi: new Float32Array(data.put_delta_oi || []),
            call_delta_oi_chg: new Float32Array(data.call_delta_oi_chg || []),
            put_delta_oi_chg: new Float32Array(data.put_delta_oi_chg || []),

            // Totals
            totals: data.totals || {
              call_oi: 0,
              put_oi: 0,
              call_oi_chg: 0,
              put_oi_chg: 0,
              call_volume: 0,
              put_volume: 0,
              call_delta_oi: 0,
              put_delta_oi: 0
            }
          }
        };
      }

      return rawData;
    } catch (err: any) {
      console.error('❌ Error fetching complete option chain:', err);
      return {
        success: false,
        data: {
          strikes: [],
          call_ltp: new Float32Array([]),
          put_ltp: new Float32Array([]),
          call_delta: new Float32Array([]),
          put_delta: new Float32Array([]),
          call_gamma: new Float32Array([]),
          put_gamma: new Float32Array([]),
          call_theta: new Float32Array([]),
          put_theta: new Float32Array([]),
          call_vega: new Float32Array([]),
          put_vega: new Float32Array([]),
          call_iv: new Float32Array([]),
          put_iv: new Float32Array([]),
          call_volume: new Float32Array([]),
          put_volume: new Float32Array([]),
          call_oi: new Float32Array([]),
          put_oi: new Float32Array([]),
          call_oi_chg: new Float32Array([]),
          put_oi_chg: new Float32Array([]),
          call_delta_oi: new Float32Array([]),
          put_delta_oi: new Float32Array([]),
          call_delta_oi_chg: new Float32Array([]),
          put_delta_oi_chg: new Float32Array([]),
          totals: {
            call_oi: 0,
            put_oi: 0,
            call_oi_chg: 0,
            put_oi_chg: 0,
            call_volume: 0,
            put_volume: 0,
            call_delta_oi: 0,
            put_delta_oi: 0
          }
        },
        error: err.message || String(err)
      };
    }
  }
  // Get historical exposure data from db-storage service
  async getHistoricalExposure(expiry?: string, limit?: number): Promise<{
    success: boolean;
    data: number[][];
    columns: string[];
    error?: string;
  }> {
    const DB_STORAGE_URL = 'http://localhost:8081';

    try {
      const params = new URLSearchParams();
      if (expiry) params.append('expiry', expiry);
      if (limit) params.append('limit', String(limit));

      const url = `${DB_STORAGE_URL}/api/historical-exposure${params.toString() ? '?' + params.toString() : ''}`;
      console.log('Fetching historical exposure from:', url);

      const res = await fetch(url);
      return await res.json();
    } catch (err: any) {
      console.error('Error fetching historical exposure:', err);
      return {
        success: false,
        data: [],
        columns: [],
        error: err.message || String(err)
      };
    }
  }

  // Get intraday candle data (1-minute candles for current trading day)
  async getIntradayCandles(instrumentKey: string, unit: string = 'minutes', interval: string = '1'): Promise<{
    success: boolean;
    data: any[][];
    error?: string;
  }> {
    try {
      const params = new URLSearchParams();
      params.append('instrument_key', instrumentKey);
      params.append('unit', unit);
      params.append('interval', interval);

      const url = `${API_BASE}/api/intraday-data?${params.toString()}`;
      console.log('Fetching intraday candles from:', url);

      const res = await fetch(url);
      return await res.json();
    } catch (err: any) {
      console.error('Error fetching intraday candles:', err);
      return {
        success: false,
        data: [],
        error: err.message || String(err)
      };
    }
  }
  // Get public candle data from Upstox public API (no auth required)
  // interval: I1, I5, I15, I30 for intraday; D1 for daily
  // from: timestamp in milliseconds
  // Returns: { success, data: { candles: [[timestamp, open, high, low, close, volume, oi], ...] } }
  async getPublicCandles(instrumentKey: string, interval: string, from: string, limit: string = '500'): Promise<{
    success: boolean;
    data: {
      meta: { prevTimestamp: number };
      candles: any[][];
    };
    error?: string;
  }> {
    try {
      const params = new URLSearchParams();
      params.append('instrument_key', instrumentKey);
      params.append('interval', interval);
      params.append('from', from);
      params.append('limit', limit);

      const url = `${API_BASE}/api/public-candles?${params.toString()}`;
      console.log('Fetching public candles from:', url);

      const res = await fetch(url);
      return await res.json();
    } catch (err: any) {
      console.error('Error fetching public candles:', err);
      return {
        success: false,
        data: { meta: { prevTimestamp: 0 }, candles: [] },
        error: err.message || String(err)
      };
    }
  }
}

export const api = new API();
