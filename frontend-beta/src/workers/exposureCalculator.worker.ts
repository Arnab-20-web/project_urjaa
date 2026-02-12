// Web Worker for calculating Gamma Exposure and Delta OI
// This runs in a separate thread to avoid blocking the main UI

export interface StrikeData {
  strike: number;
  call_delta: number;
  call_gamma: number;
  call_oi: number;
  put_delta: number;
  put_gamma: number;
  put_oi: number;
}

export interface CalculationInput {
  spotLTP: number;
  strikes: StrikeData[];
  lotSize: number; // Lot size for the instrument (NIFTY=65, BANKNIFTY=30, SENSEX=20)
}

export interface CalculationResult {
  strike: number;
  call_delta_oi: number;
  put_delta_oi: number;
  call_gamma_exposure: number;
  put_gamma_exposure: number;
}

export interface WorkerMessage {
  type: 'calculate';
  data: CalculationInput;
}

export interface WorkerResponse {
  type: 'result';
  data: CalculationResult[];
}

// Gamma Exposure Formula:
// GEX = Gamma * OI * Spot^2 * 0.01 * LotSize
// For calls: positive contribution
// For puts: negative contribution (typically)

// Delta OI Formula:
// Delta OI = Delta * OI

const calculateExposure = (input: CalculationInput): CalculationResult[] => {
  const { spotLTP, strikes, lotSize } = input;

  const hasValidSpot = spotLTP && spotLTP > 0;
  const spotSquared = hasValidSpot ? spotLTP * spotLTP : 0;
  const gammaMultiplier = 0.01; // Standard gamma exposure multiplier

  if (!hasValidSpot) {
    console.warn('Worker: Spot LTP not available. Calculating Delta OI only (Gamma Exposure skipped).');
  }

  return strikes.map((strike) => {
    // Delta OI = Delta * OI (doesn't require spot price)
    // OI is received as FULL VALUE from WebSocket (not in lakhs)
    const callDeltaOI = strike.call_delta * strike.call_oi;
    const putDeltaOI = strike.put_delta * strike.put_oi;

    // Gamma Exposure = Gamma * OI * Spot^2 * 0.01 * LotSize (requires spot price)
    // Call gamma exposure is positive, Put gamma exposure is negative
    // OI is FULL VALUE, no need for 100000 multiplier
    const callGammaExposure = hasValidSpot
      ? strike.call_gamma * strike.call_oi * spotSquared * gammaMultiplier * lotSize
      : 0;
    const putGammaExposure = hasValidSpot
      ? -1 * strike.put_gamma * strike.put_oi * spotSquared * gammaMultiplier * lotSize
      : 0;

    return {
      strike: strike.strike,
      call_delta_oi: Math.round(callDeltaOI),
      put_delta_oi: Math.round(putDeltaOI),
      call_gamma_exposure: Math.round(callGammaExposure),
      put_gamma_exposure: Math.round(putGammaExposure),
    };
  });
};

// Worker message handler
self.onmessage = (event: MessageEvent<WorkerMessage>) => {
  const { type, data } = event.data;

  if (type === 'calculate') {
    const results = calculateExposure(data);

    const response: WorkerResponse = {
      type: 'result',
      data: results,
    };

    self.postMessage(response);
  }
};

// Export for TypeScript module compatibility
export {};
