import { useEffect, useState } from 'react';
import { api } from '../api/index';

interface DebugProps {
  isMcxEnabled: boolean;
}

export default function OptionChainDebug({ isMcxEnabled }: DebugProps) {
  const [chainData, setChainData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fetchData = async () => {
      setLoading(true);
      try {
        const expiry = isMcxEnabled ? '2026-02-17' : '2026-01-20';
        console.log('🔍 Fetching complete option chain for debugging...');

        const result = await api.getCompleteOptionChain(expiry, isMcxEnabled);

        if (result.success) {
          setChainData(result.data);
          setError(null);
          console.log('✅ Complete option chain loaded:', result.data);
        } else {
          setError(result.error || 'Failed to load');
        }
      } catch (err: any) {
        setError(err.message);
        console.error('❌ Error:', err);
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [isMcxEnabled]);

  if (loading) {
    return (
      <div className="min-h-screen bg-black text-white p-6 flex items-center justify-center">
        <div className="text-xl">Loading option chain data...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-black text-white p-6">
        <div className="bg-red-900/20 border border-red-500 rounded p-4">
          <h2 className="text-xl font-bold mb-2">Error</h2>
          <p>{error}</p>
        </div>
      </div>
    );
  }

  if (!chainData) return null;

  const strikes = chainData.strikes || [];
  const sampleSize = Math.min(5, strikes.length);

  return (
    <div className="min-h-screen bg-black text-white p-6" style={{ paddingTop: '70px' }}>
      <h1 className="text-3xl font-bold mb-6">🔍 Option Chain Data Debug View</h1>

      {/* Summary Stats */}
      <div className="bg-gray-900 rounded-lg p-6 mb-6">
        <h2 className="text-xl font-semibold mb-4">📊 Summary</h2>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div>
            <div className="text-gray-400 text-sm">Total Strikes</div>
            <div className="text-2xl font-bold">{strikes.length}</div>
          </div>
          <div>
            <div className="text-gray-400 text-sm">Call OI</div>
            <div className="text-2xl font-bold text-purple-400">
              {(chainData.totals.call_oi / 10000000).toFixed(2)} Cr
            </div>
          </div>
          <div>
            <div className="text-gray-400 text-sm">Put OI</div>
            <div className="text-2xl font-bold text-pink-400">
              {(chainData.totals.put_oi / 10000000).toFixed(2)} Cr
            </div>
          </div>
          <div>
            <div className="text-gray-400 text-sm">PCR</div>
            <div className="text-2xl font-bold text-green-400">
              {(chainData.totals.put_oi / chainData.totals.call_oi).toFixed(2)}
            </div>
          </div>
        </div>
      </div>

      {/* Data Types Section */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
        {/* 1. Price/LTP Data */}
        <div className="bg-gray-900 rounded-lg p-6">
          <h2 className="text-xl font-semibold mb-4">💰 Price/LTP Data (Float32Array)</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-700">
                  <th className="text-left p-2">Strike</th>
                  <th className="text-right p-2">Call LTP</th>
                  <th className="text-right p-2">Put LTP</th>
                </tr>
              </thead>
              <tbody>
                {strikes.slice(0, sampleSize).map((strike: number, i: number) => (
                  <tr key={i} className="border-b border-gray-800">
                    <td className="p-2 font-mono">{strike}</td>
                    <td className="p-2 text-right text-purple-400 font-mono">
                      {chainData.call_ltp[i]?.toFixed(2) || 'N/A'}
                    </td>
                    <td className="p-2 text-right text-pink-400 font-mono">
                      {chainData.put_ltp[i]?.toFixed(2) || 'N/A'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 text-xs text-gray-500">
            Showing {sampleSize} of {strikes.length} strikes
          </div>
        </div>

        {/* 2. Greeks Data */}
        <div className="bg-gray-900 rounded-lg p-6">
          <h2 className="text-xl font-semibold mb-4">📐 Greeks Data (Float32Array)</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-700">
                  <th className="text-left p-2">Strike</th>
                  <th className="text-right p-2">Call Δ</th>
                  <th className="text-right p-2">Put Δ</th>
                  <th className="text-right p-2">Call IV</th>
                </tr>
              </thead>
              <tbody>
                {strikes.slice(0, sampleSize).map((strike: number, i: number) => (
                  <tr key={i} className="border-b border-gray-800">
                    <td className="p-2 font-mono">{strike}</td>
                    <td className="p-2 text-right text-purple-400 font-mono">
                      {chainData.call_delta[i]?.toFixed(3) || 'N/A'}
                    </td>
                    <td className="p-2 text-right text-pink-400 font-mono">
                      {chainData.put_delta[i]?.toFixed(3) || 'N/A'}
                    </td>
                    <td className="p-2 text-right text-blue-400 font-mono">
                      {chainData.call_iv[i]?.toFixed(2) || 'N/A'}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 text-xs text-gray-500">
            Delta, Gamma, Theta, Vega, IV available
          </div>
        </div>

        {/* 3. Volume & OI Data */}
        <div className="bg-gray-900 rounded-lg p-6">
          <h2 className="text-xl font-semibold mb-4">📊 Volume & OI (Float32Array)</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-700">
                  <th className="text-left p-2">Strike</th>
                  <th className="text-right p-2">Call OI</th>
                  <th className="text-right p-2">Put OI</th>
                  <th className="text-right p-2">Call Vol</th>
                </tr>
              </thead>
              <tbody>
                {strikes.slice(0, sampleSize).map((strike: number, i: number) => (
                  <tr key={i} className="border-b border-gray-800">
                    <td className="p-2 font-mono">{strike}</td>
                    <td className="p-2 text-right text-purple-400 font-mono">
                      {chainData.call_oi[i]?.toLocaleString() || 'N/A'}
                    </td>
                    <td className="p-2 text-right text-pink-400 font-mono">
                      {chainData.put_oi[i]?.toLocaleString() || 'N/A'}
                    </td>
                    <td className="p-2 text-right text-blue-400 font-mono">
                      {chainData.call_volume[i]?.toLocaleString() || 'N/A'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 text-xs text-gray-500">
            OI, OI Change, Volume tracked
          </div>
        </div>

        {/* 4. Exposure/Delta OI Data */}
        <div className="bg-gray-900 rounded-lg p-6">
          <h2 className="text-xl font-semibold mb-4">⚡ Exposure (Delta OI) (Float32Array)</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-700">
                  <th className="text-left p-2">Strike</th>
                  <th className="text-right p-2">Call Δ OI</th>
                  <th className="text-right p-2">Put Δ OI</th>
                  <th className="text-right p-2">Δ OI Chg</th>
                </tr>
              </thead>
              <tbody>
                {strikes.slice(0, sampleSize).map((strike: number, i: number) => (
                  <tr key={i} className="border-b border-gray-800">
                    <td className="p-2 font-mono">{strike}</td>
                    <td className="p-2 text-right text-purple-400 font-mono">
                      {chainData.call_delta_oi[i]?.toLocaleString() || 'N/A'}
                    </td>
                    <td className="p-2 text-right text-pink-400 font-mono">
                      {chainData.put_delta_oi[i]?.toLocaleString() || 'N/A'}
                    </td>
                    <td className="p-2 text-right text-green-400 font-mono">
                      {chainData.call_delta_oi_chg[i]?.toLocaleString() || 'N/A'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2 text-xs text-gray-500">
            Delta-adjusted OI for exposure analysis
          </div>
        </div>
      </div>

      {/* Technical Details */}
      <div className="bg-gray-900 rounded-lg p-6">
        <h2 className="text-xl font-semibold mb-4">🔧 Technical Details</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
          <div>
            <div className="text-gray-400">Storage Format</div>
            <div className="font-mono text-green-400">Float32Array (Binary)</div>
          </div>
          <div>
            <div className="text-gray-400">API Calls</div>
            <div className="font-mono text-green-400">1 (ONE single call)</div>
          </div>
          <div>
            <div className="text-gray-400">Data Categories</div>
            <div className="font-mono text-blue-400">4 (Price, Greeks, Volume/OI, Exposure)</div>
          </div>
          <div>
            <div className="text-gray-400">Memory Efficiency</div>
            <div className="font-mono text-purple-400">~50% vs JSON objects</div>
          </div>
        </div>

        <div className="mt-6 p-4 bg-gray-800 rounded">
          <h3 className="font-semibold mb-2">✅ What We Did:</h3>
          <ul className="list-disc list-inside space-y-1 text-sm text-gray-300">
            <li>ONE API call fetches entire option chain</li>
            <li>Backend returns data as JSON arrays</li>
            <li>Frontend converts to Float32Array for efficient storage</li>
            <li>Data split into 4 categories: Price, Greeks, Volume/OI, Exposure</li>
            <li>No multiple API calls = No rate limiting issues</li>
            <li>60s polling for Dhan (vs 30s before) = Even safer</li>
          </ul>
        </div>
      </div>

      {/* Raw JSON Preview */}
      <div className="bg-gray-900 rounded-lg p-6 mt-6">
        <h2 className="text-xl font-semibold mb-4">📄 Raw Data Structure</h2>
        <pre className="bg-black p-4 rounded overflow-x-auto text-xs">
          {JSON.stringify({
            strikes: strikes.slice(0, 3),
            call_ltp: Array.from(chainData.call_ltp.slice(0, 3)),
            put_ltp: Array.from(chainData.put_ltp.slice(0, 3)),
            call_delta: Array.from(chainData.call_delta.slice(0, 3)),
            call_oi: Array.from(chainData.call_oi.slice(0, 3)),
            totals: chainData.totals,
            '...': 'more data...'
          }, null, 2)}
        </pre>
      </div>
    </div>
  );
}
