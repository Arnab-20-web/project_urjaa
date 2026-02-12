interface StraddleInput {
  timestamp: number;
  strikePrice: number;
  callOI: number;
  putOI: number;
  callLTP: number;
  putLTP: number;
}

interface StraddleOutput {
  timestamp: number;
  strikePrice: number;
  straddleOI: number;
  straddleLTP: number;
}

self.onmessage = (e: MessageEvent<StraddleInput[]>) => {
  const inputData = e.data;

  // Calculate straddle OI (Call OI + Put OI) and straddle LTP (Call LTP + Put LTP) for each timestamp
  const straddleData: StraddleOutput[] = inputData.map((item) => ({
    timestamp: item.timestamp,
    strikePrice: item.strikePrice,
    straddleOI: item.callOI + item.putOI,
    straddleLTP: item.callLTP + item.putLTP,
  }));

  // Sort by timestamp
  straddleData.sort((a, b) => a.timestamp - b.timestamp);

  self.postMessage(straddleData);
};

// Export empty object to make this a module
export {};
