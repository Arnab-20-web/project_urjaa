interface Instrument {
  id: number;
  instrument_key: string;
  symbol: string;
  strike_price: number;
  option_type: string;
  expiry: string;
  expiry_sequence: number;
}

interface StrikePriceData {
  strike_price: number;
  call_ltp: number;
  put_ltp: number;
  straddle: number;
  call_close: number;
  put_close: number;
  closing_straddle: number;
  straddle_chg: number;
  straddle_chg_percent: number;
  call_oi: number;
  call_oi_chg: number;
  put_oi: number;
  put_oi_chg: number;
  call_delta_oi: number;
  put_delta_oi: number;
  straddle_pcr: number;
  delta_oi_pcr: number;
  straddle_oi: number;
  straddle_volume: number;
  call_gamma_exposure: number;
  put_gamma_exposure: number;
  net_gamma_exposure: number;
  call_delta: number;
  put_delta: number;
  net_delta: number;
  call_gamma: number;
  put_gamma: number;
  net_gamma: number;
  call_theta: number;
  put_theta: number;
  net_theta: number;
  call_vega: number;
  put_vega: number;
  net_vega: number;
  call_iv: number;
  put_iv: number;
}

interface ExposureItem {
  strike_price: number;
  call_delta_oi: number;
  put_delta_oi: number;
}

interface GammaExposureItem {
  strike_price: number;
  call_gamma_exp: number;
  put_gamma_exp: number;
}

interface WorkerInput {
  ltpData: [number, number][];
  pricesData: [number, number][];
  oiData: [number, number, number, number][]; // [id, oi, prev_oi, volume]
  exposureData: ExposureItem[];
  gammaExposureData: GammaExposureItem[];
  greeksData: [number, number, number, number, number, number, number][]; // [id, delta, gamma, theta, vega, iv, pop]
  instrumentsByUnderlying: Record<string, Instrument[]>;
  selectedExpiry: string;
  selectedInstrument?: string; // For filtering by instrument (e.g., "NSE_FO|BANKNIFTY25FEB")
  type?: string;
  strikePrice?: number;
  expiry?: string;
}

interface WorkerOutput {
  data: StrikePriceData[];
  expiries: string[];
}

// Store instruments map globally so we can access it for instrument key lookups
let globalIdToInstrument: Map<number, Instrument> = new Map();
let globalInstrumentsByUnderlying: Record<string, Instrument[]> = {};

self.onmessage = (e: MessageEvent<WorkerInput>) => {
  // Handle GET_INSTRUMENT_KEYS request
  if (e.data.type === 'GET_INSTRUMENT_KEYS') {
    const { strikePrice, expiry } = e.data;

    if (!strikePrice || !expiry) {
      return;
    }

    // Find instruments for this strike and expiry
    let callInstrumentKey = '';
    let putInstrumentKey = '';

    for (const underlying in globalInstrumentsByUnderlying) {
      const instruments = globalInstrumentsByUnderlying[underlying];
      const callInstrument = instruments.find(
        (inst) => inst.strike_price === strikePrice && inst.expiry === expiry && inst.option_type === 'CE'
      );
      const putInstrument = instruments.find(
        (inst) => inst.strike_price === strikePrice && inst.expiry === expiry && inst.option_type === 'PE'
      );

      if (callInstrument) callInstrumentKey = callInstrument.instrument_key;
      if (putInstrument) putInstrumentKey = putInstrument.instrument_key;

      if (callInstrumentKey && putInstrumentKey) break;
    }

    self.postMessage({
      type: 'INSTRUMENT_KEYS',
      callInstrumentKey,
      putInstrumentKey,
    });
    return;
  }

  // Handle normal data processing
  const { ltpData, pricesData, oiData, exposureData, gammaExposureData, greeksData, instrumentsByUnderlying, selectedExpiry, selectedInstrument } = e.data;

  try {
    // Store instruments globally for later lookups
    globalInstrumentsByUnderlying = instrumentsByUnderlying;

    // Extract underlying name from selected instrument for filtering
    // This should match the backend logic exactly
    const extractUnderlyingName = (instrumentKey: string): string => {
      // Handle Upstox common patterns
      if (instrumentKey === 'NSE_INDEX|Nifty 50') {
        return 'NIFTY';
      }
      if (instrumentKey === 'NSE_INDEX|Nifty Bank') {
        return 'BANKNIFTY';
      }
      if (instrumentKey === 'NSE_INDEX|NIFTY FIN SERVICE') {
        return 'FINNIFTY';
      }
      if (instrumentKey === 'NSE_INDEX|NIFTY MID SELECT') {
        return 'MIDCPNIFTY';
      }
      if (instrumentKey === 'BSE_INDEX|SENSEX' || instrumentKey === 'BSE_INDEX|Sensex' || instrumentKey === 'BSE_INDEX|SENSEX 50') {
        return 'SENSEX';
      }

      // Generic extraction for other patterns
      const parts = instrumentKey.split('|');
      if (parts.length > 1) {
        let symbolPart = parts[1].trim();
        // Remove trailing numbers like " 50"
        symbolPart = symbolPart.replace(/\s+\d+$/, '');
        // Remove date suffixes like "25FEB"
        symbolPart = symbolPart.replace(/\d+[A-Z]+$/, '');
        return symbolPart.toUpperCase().replace(/\s+/g, '');
      }

      return instrumentKey;
    };

    const targetUnderlying = selectedInstrument ? extractUnderlyingName(selectedInstrument) : '';
    console.log('Worker - Filtering data for underlying:', targetUnderlying);
    console.log('Worker - Selected instrument:', selectedInstrument);
    console.log('Worker - Selected expiry:', selectedExpiry);
    console.log('Worker - LTP data length:', ltpData?.length || 0);
    console.log('Worker - Prices data length:', pricesData?.length || 0);
    console.log('Worker - OI data length:', oiData?.length || 0);
    console.log('Worker - Available underlyings:', Object.keys(instrumentsByUnderlying));

    // Build a map of id -> instrument info and collect unique expiries
    const idToInstrument = new Map<number, Instrument>();
    const expirySet = new Set<string>();

    // Process instruments ONLY for the target underlying
    if (targetUnderlying && instrumentsByUnderlying[targetUnderlying]) {
      const instruments = instrumentsByUnderlying[targetUnderlying] as Instrument[];
      console.log('Worker - Found', instruments.length, 'instruments for underlying:', targetUnderlying);

      instruments.forEach((inst: Instrument) => {
        idToInstrument.set(inst.id, inst);
        expirySet.add(inst.expiry);
      });
    } else if (!targetUnderlying) {
      // If no instrument selected, process all
      for (const underlying in instrumentsByUnderlying) {
        const instruments = instrumentsByUnderlying[underlying] as Instrument[];
        instruments.forEach((inst: Instrument) => {
          idToInstrument.set(inst.id, inst);
          expirySet.add(inst.expiry);
        });
      }
    }

    // Store globally
    globalIdToInstrument = idToInstrument;
    console.log('Worker - Filtered to', idToInstrument.size, 'instruments for underlying:', targetUnderlying);
    console.log('Worker - Available expiries:', Array.from(expirySet));

    // Get sorted expiries
    const expiries = Array.from(expirySet).sort();

    // If no expiry selected, just return the expiries list with empty data
    if (!selectedExpiry) {
      const result: WorkerOutput = {
        data: [],
        expiries: expiries
      };
      self.postMessage(result);
      return;
    }

    // Helper function to initialize strike data
    const initStrikeData = () => ({
      call_ltp: 0,
      put_ltp: 0,
      call_close: 0,
      put_close: 0,
      call_oi: 0,
      call_prev_oi: 0,
      put_oi: 0,
      put_prev_oi: 0,
      call_volume: 0,
      put_volume: 0,
      call_delta_oi: 0,
      put_delta_oi: 0,
      call_gamma_exp: 0,
      put_gamma_exp: 0,
      call_delta: 0,
      put_delta: 0,
      call_gamma: 0,
      put_gamma: 0,
      call_theta: 0,
      put_theta: 0,
      call_vega: 0,
      put_vega: 0,
      call_iv: 0,
      put_iv: 0
    });

    // Process LTP, Prices, OI, and Exposure data to group by strike price
    const strikeMap = new Map<number, ReturnType<typeof initStrikeData>>();

    // Build a set of valid strike prices from the filtered instruments
    // This ensures we ONLY process strikes that belong to the selected underlying
    const validStrikes = new Set<number>();
    idToInstrument.forEach((instrument) => {
      if (instrument.expiry === selectedExpiry && instrument.strike_price > 0) {
        validStrikes.add(instrument.strike_price);
      }
    });
    console.log('Worker - Valid strikes for selected underlying:', validStrikes.size, 'strikes');

    // Process LTP data - filter by selected expiry
    let ltpMatched = 0;
    let ltpTotal = 0;
    let ltpNoInstrument = 0;
    let ltpExpiryMismatch = 0;
    ltpData.forEach((row) => {
      ltpTotal++;
      const id = row[0];
      const ltp = row[1];
      const instrument = idToInstrument.get(id);

      if (!instrument) {
        ltpNoInstrument++;
        if (ltpNoInstrument <= 3) {
          console.log('Worker - LTP: No instrument found for ID:', id);
        }
        return;
      }

      if (instrument.expiry !== selectedExpiry) {
        ltpExpiryMismatch++;
        if (ltpExpiryMismatch <= 3) {
          console.log('Worker - LTP expiry mismatch. ID:', id, 'Instrument expiry:', instrument.expiry, 'Selected expiry:', selectedExpiry);
        }
        return;
      }

      // Found a match!
      ltpMatched++;
      const strikePrice = instrument.strike_price;
      const optionType = instrument.option_type;

      if (!strikeMap.has(strikePrice)) {
        strikeMap.set(strikePrice, initStrikeData());
      }

      const strikeData = strikeMap.get(strikePrice)!;
      if (optionType === 'CE') {
        strikeData.call_ltp = ltp;
      } else if (optionType === 'PE') {
        strikeData.put_ltp = ltp;
      }
    });
    console.log('Worker - LTP matched:', ltpMatched, 'out of', ltpTotal, '| No instrument:', ltpNoInstrument, '| Expiry mismatch:', ltpExpiryMismatch);

    // Process Prices data (closing prices) - filter by selected expiry
    let pricesMatched = 0;
    pricesData.forEach((row) => {
      const id = row[0];
      const closePrice = row[1];
      const instrument = idToInstrument.get(id);

      if (instrument && instrument.expiry === selectedExpiry) {
        pricesMatched++;
        const strikePrice = instrument.strike_price;
        const optionType = instrument.option_type;

        if (!strikeMap.has(strikePrice)) {
          strikeMap.set(strikePrice, initStrikeData());
        }

        const strikeData = strikeMap.get(strikePrice)!;
        if (optionType === 'CE') {
          strikeData.call_close = closePrice;
        } else if (optionType === 'PE') {
          strikeData.put_close = closePrice;
        }
      }
    });
    console.log('Worker - Prices matched:', pricesMatched, 'out of', pricesData.length);

    // Process OI data - filter by selected expiry (only if available)
    if (oiData && Array.isArray(oiData)) {
      oiData.forEach((row) => {
        const id = row[0];
        const oi = row[1];
        const prevOI = row[2]; // Previous OI
        const volume = row[3]; // Volume
        const instrument = idToInstrument.get(id);

        if (instrument && instrument.expiry === selectedExpiry) {
          const strikePrice = instrument.strike_price;
          const optionType = instrument.option_type;

          if (!strikeMap.has(strikePrice)) {
            strikeMap.set(strikePrice, initStrikeData());
          }

          const strikeData = strikeMap.get(strikePrice)!;
          if (optionType === 'CE') {
            strikeData.call_oi = oi;
            strikeData.call_prev_oi = prevOI;
            strikeData.call_volume = volume;
          } else if (optionType === 'PE') {
            strikeData.put_oi = oi;
            strikeData.put_prev_oi = prevOI;
            strikeData.put_volume = volume;
          }
        }
      });
    }

    // Process Exposure (Delta OI) data - exposure_data is already aggregated by strike
    // ONLY update strikes that already exist in strikeMap (i.e., have LTP data for selected instrument)
    if (exposureData && Array.isArray(exposureData)) {
      exposureData.forEach((item) => {
        const strikePrice = item.strike_price;
        const callDeltaOI = item.call_delta_oi || 0;
        const putDeltaOI = item.put_delta_oi || 0;

        // Only update if this strike already exists (has LTP data from selected instrument)
        if (strikeMap.has(strikePrice)) {
          const strikeData = strikeMap.get(strikePrice)!;
          strikeData.call_delta_oi = callDeltaOI;
          strikeData.put_delta_oi = putDeltaOI;
        }
      });
    }

    // Process Gamma Exposure data - gamma_exposure_data is already aggregated by strike
    // ONLY update strikes that already exist in strikeMap (i.e., have LTP data for selected instrument)
    if (gammaExposureData && Array.isArray(gammaExposureData)) {
      gammaExposureData.forEach((item) => {
        const strikePrice = item.strike_price;
        const callGammaExp = item.call_gamma_exp || 0;
        const putGammaExp = item.put_gamma_exp || 0;

        // Only update if this strike already exists (has LTP data from selected instrument)
        if (strikeMap.has(strikePrice)) {
          const strikeData = strikeMap.get(strikePrice)!;
          strikeData.call_gamma_exp = callGammaExp;
          strikeData.put_gamma_exp = putGammaExp;
        }
      });
    }

    // Process Greeks data - greeksData is [id, delta, gamma, theta, vega, iv, pop]
    if (greeksData && Array.isArray(greeksData)) {
      greeksData.forEach((row) => {
        const id = row[0];
        const delta = row[1] || 0;
        const gamma = row[2] || 0;
        const theta = row[3] || 0;
        const vega = row[4] || 0;
        const iv = row[5] || 0;

        const instrument = idToInstrument.get(id);
        if (instrument && instrument.expiry === selectedExpiry) {
          const strikePrice = instrument.strike_price;
          const optionType = instrument.option_type;

          if (!strikeMap.has(strikePrice)) {
            strikeMap.set(strikePrice, initStrikeData());
          }

          const strikeData = strikeMap.get(strikePrice)!;
          if (optionType === 'CE') {
            strikeData.call_delta = delta;
            strikeData.call_gamma = gamma;
            strikeData.call_theta = theta;
            strikeData.call_vega = vega;
            strikeData.call_iv = iv;
          } else if (optionType === 'PE') {
            strikeData.put_delta = delta;
            strikeData.put_gamma = gamma;
            strikeData.put_theta = theta;
            strikeData.put_vega = vega;
            strikeData.put_iv = iv;
          }
        }
      });
    }

    // Convert to array format for the grid
    const tableData: StrikePriceData[] = [];
    strikeMap.forEach((strikeData, strike) => {
      // Skip strike prices that are 0 or invalid
      if (!strike || strike === 0) {
        return;
      }

      // CRITICAL: Only include strikes that are valid for the selected underlying
      // This prevents NIFTY strikes from appearing when SENSEX is selected (and vice versa)
      if (!validStrikes.has(strike)) {
        return;
      }

      // Skip strikes that don't have any LTP data (means they don't belong to selected instrument)
      // This filters out strikes from other underlyings (e.g., NIFTY strikes when SENSEX is selected)
      if (strikeData.call_ltp === 0 && strikeData.put_ltp === 0) {
        return;
      }

      const currentStraddle = strikeData.call_ltp + strikeData.put_ltp;
      const closingStraddle = strikeData.call_close + strikeData.put_close;
      const straddleChg = currentStraddle - closingStraddle;

      // Calculate percentage change (avoid division by zero)
      const straddleChgPercent = closingStraddle !== 0
        ? (straddleChg / closingStraddle) * 100
        : 0;

      // Calculate OI change
      const callOIChg = strikeData.call_oi - strikeData.call_prev_oi;
      const putOIChg = strikeData.put_oi - strikeData.put_prev_oi;

      // Calculate Straddle PCR: Put OI / Call OI
      const straddlePCR = strikeData.call_oi !== 0
        ? strikeData.put_oi / strikeData.call_oi
        : 0;

      // Calculate Delta OI PCR: Put Delta OI / Call Delta OI
      const deltaOIPCR = strikeData.call_delta_oi !== 0
        ? strikeData.put_delta_oi / strikeData.call_delta_oi
        : 0;

      // Calculate Straddle OI and Volume
      const straddleOI = strikeData.call_oi + strikeData.put_oi;
      const straddleVolume = strikeData.call_volume + strikeData.put_volume;

      // Calculate net gamma exposure
      const netGammaExp = strikeData.call_gamma_exp + strikeData.put_gamma_exp;

      // Calculate net Greeks
      const netDelta = strikeData.call_delta + strikeData.put_delta;
      const netGamma = strikeData.call_gamma + strikeData.put_gamma;
      const netTheta = strikeData.call_theta + strikeData.put_theta;
      const netVega = strikeData.call_vega + strikeData.put_vega;

      tableData.push({
        strike_price: strike,
        call_ltp: strikeData.call_ltp,
        put_ltp: strikeData.put_ltp,
        straddle: currentStraddle,
        call_close: strikeData.call_close,
        put_close: strikeData.put_close,
        closing_straddle: closingStraddle,
        straddle_chg: straddleChg,
        straddle_chg_percent: straddleChgPercent,
        call_oi: strikeData.call_oi,
        call_oi_chg: callOIChg,
        put_oi: strikeData.put_oi,
        put_oi_chg: putOIChg,
        call_delta_oi: strikeData.call_delta_oi,
        put_delta_oi: strikeData.put_delta_oi,
        straddle_pcr: straddlePCR,
        delta_oi_pcr: deltaOIPCR,
        straddle_oi: straddleOI,
        straddle_volume: straddleVolume,
        call_gamma_exposure: strikeData.call_gamma_exp,
        put_gamma_exposure: strikeData.put_gamma_exp,
        net_gamma_exposure: netGammaExp,
        call_delta: strikeData.call_delta,
        put_delta: strikeData.put_delta,
        net_delta: netDelta,
        call_gamma: strikeData.call_gamma,
        put_gamma: strikeData.put_gamma,
        net_gamma: netGamma,
        call_theta: strikeData.call_theta,
        put_theta: strikeData.put_theta,
        net_theta: netTheta,
        call_vega: strikeData.call_vega,
        put_vega: strikeData.put_vega,
        net_vega: netVega,
        call_iv: strikeData.call_iv,
        put_iv: strikeData.put_iv,
      });
    });

    // Sort by strike price
    tableData.sort((a, b) => a.strike_price - b.strike_price);

    console.log('Worker - Final table data rows:', tableData.length);
    if (tableData.length > 0) {
      console.log('Worker - Sample first row:', tableData[0]);
    }

    // Send result back to main thread
    const result: WorkerOutput = {
      data: tableData,
      expiries: expiries
    };

    self.postMessage(result);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};

// Export empty object to make this a module
export {};
