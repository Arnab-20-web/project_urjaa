const readline = require('readline');
const fs = require('fs');
const path = require('path');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

const envPath = path.join(__dirname, 'backend-go', '.env');
const envExamplePath = path.join(__dirname, 'backend-go', '.env.example');

function question(query) {
  return new Promise(resolve => rl.question(query, resolve));
}

async function setupEnv() {
  console.log('\n=================================================');
  console.log('  ALPHAHEDGE BACKEND ENVIRONMENT CONFIGURATION');
  console.log('=================================================\n');

  // Check if .env already exists
  if (fs.existsSync(envPath)) {
    const overwrite = await question('.env file already exists. Do you want to reconfigure? (y/n): ');
    if (overwrite.toLowerCase() !== 'y') {
      console.log('\nUsing existing .env configuration.\n');
      rl.close();
      return;
    }
  }

  console.log('Please provide the following configuration values:\n');

  // AlphaHedge / Upstox Configuration
  console.log('--- ALPHAHEDGE API CONFIGURATION ---');
  const upstoxToken = await question('ALPHAHEDGE_ACCESS_TOKEN (your AlphaHedge access token): ');
  const instrumentKey = await question('INSTRUMENT_KEY (e.g., NSE_INDEX|Nifty 50) [default: NSE_INDEX|Nifty 50]: ') || 'NSE_INDEX|Nifty 50';
  const expiryDates = await question('EXPIRY_DATES (comma-separated, e.g., 2026-01-20,2026-01-27) [default: 2026-01-20,2026-01-27]: ') || '2026-01-20,2026-01-27';

  // DHAN Configuration
  console.log('\n--- DHAN API CONFIGURATION ---');
  const dhanToken = await question('DHAN_ACCESS_TOKEN (your dhan access token): ');
  const dhanClientId = await question('DHAN_CLIENT_ID (your dhan client id): ');
  const dhanUnderlying = await question('DHAN_UNDERLYING_SCRIP (e.g., 13 for Nifty 50) [default: 13]: ') || '13';
  const dhanSeg = await question('DHAN_UNDERLYING_SEG (e.g., IDX_I) [default: IDX_I]: ') || 'IDX_I';
  const dhanExpiry = await question('DHAN_EXPIRY (e.g., 2026-01-20) [default: 2026-01-20]: ') || '2026-01-20';

  // Server Configuration
  console.log('\n--- SERVER CONFIGURATION ---');
  const port = await question('PORT (backend server port) [default: 8080]: ') || '8080';

  // Create .env content
  const envContent = `# ============================================
# ALPHAHEDGE API CONFIGURATION
# ============================================
ALPHAHEDGE_ACCESS_TOKEN=${upstoxToken}
INSTRUMENT_KEY=${instrumentKey}
EXPIRY_DATES=${expiryDates}


# ============================================
# DHAN API CONFIGURATION
# ============================================
DHAN_ACCESS_TOKEN=${dhanToken}
DHAN_CLIENT_ID=${dhanClientId}
DHAN_UNDERLYING_SCRIP=${dhanUnderlying}
DHAN_UNDERLYING_SEG=${dhanSeg}
DHAN_EXPIRY=${dhanExpiry}


# ============================================
# SERVER CONFIGURATION
# ============================================
PORT=${port}

# API polling interval in seconds (default: 60)
# POLL_INTERVAL=60

# Enable debug logging (true/false)
# DEBUG=false
`;

  // Write .env file
  fs.writeFileSync(envPath, envContent);
  console.log('\n=================================================');
  console.log('  ✓ AlphaHedge .env file created successfully!');
  console.log(`  Location: ${envPath}`);
  console.log('=================================================\n');

  rl.close();
}

setupEnv().catch(err => {
  console.error('Error setting up environment:', err);
  rl.close();
  process.exit(1);
});
