import { invoke } from '@tauri-apps/api/core';

export interface OIData {
  strike: number;
  call_oi: number;
  put_oi: number;
  total_oi: number;
}

export interface ExposureData {
  strike: number;
  call_exposure: number;
  put_exposure: number;
  net_exposure: number;
}

export interface HealthStatus {
  status: string;
  instrument_count: number;
  last_update: string;
}

export class TauriAPI {
  async getLTP(): Promise<Array<[number, number]>> {
    return await invoke<Array<[number, number]>>('get_ltp');
  }

  async getPrices(): Promise<Record<string, number>> {
    return await invoke<Record<string, number>>('get_prices');
  }

  async getOI(): Promise<OIData[]> {
    return await invoke<OIData[]>('get_oi');
  }

  async getGreeks(): Promise<Array<[number, number, number, number, number, number, number]>> {
    return await invoke<Array<[number, number, number, number, number, number, number]>>('get_greeks');
  }

  async getExposure(): Promise<ExposureData[]> {
    return await invoke<ExposureData[]>('get_exposure');
  }

  async getInstruments(): Promise<Record<string, any[]>> {
    return await invoke<Record<string, any[]>>('get_instruments');
  }

  async getHistoricalExpiries(instrumentKey: string): Promise<string[]> {
    return await invoke<string[]>('get_historical_expiries', { instrumentKey });
  }

  async reloadData(): Promise<string> {
    return await invoke<string>('reload_data');
  }

  async getHealth(): Promise<HealthStatus> {
    return await invoke<HealthStatus>('get_health');
  }
}

export const tauriAPI = new TauriAPI();
