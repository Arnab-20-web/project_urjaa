const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const CONFIG_PORT = 3456;
const envPath = path.join(__dirname, 'backend-go', '.env');

// HTML configuration page
const configHTML = `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>AlphaHedge Configuration</title>
    <style>
        * {
            margin: 0;
            padding: 0;
            box-sizing: border-box;
        }

        body {
            font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            min-height: 100vh;
            display: flex;
            justify-content: center;
            align-items: center;
            padding: 20px;
        }

        .container {
            background: white;
            border-radius: 20px;
            box-shadow: 0 20px 60px rgba(0, 0, 0, 0.3);
            max-width: 800px;
            width: 100%;
            padding: 40px;
        }

        h1 {
            color: #333;
            text-align: center;
            margin-bottom: 10px;
            font-size: 2em;
        }

        .subtitle {
            text-align: center;
            color: #666;
            margin-bottom: 30px;
        }

        .section {
            margin-bottom: 30px;
            padding: 20px;
            background: #f8f9fa;
            border-radius: 10px;
            border-left: 4px solid #667eea;
        }

        .section h2 {
            color: #667eea;
            margin-bottom: 15px;
            font-size: 1.3em;
        }

        .form-group {
            margin-bottom: 15px;
        }

        label {
            display: block;
            color: #555;
            font-weight: 500;
            margin-bottom: 5px;
            font-size: 0.9em;
        }

        input {
            width: 100%;
            padding: 12px;
            border: 2px solid #e0e0e0;
            border-radius: 8px;
            font-size: 14px;
            transition: border-color 0.3s;
        }

        input:focus {
            outline: none;
            border-color: #667eea;
        }

        .small-text {
            font-size: 0.8em;
            color: #888;
            margin-top: 3px;
        }

        .btn-container {
            margin-top: 30px;
            display: flex;
            gap: 15px;
        }

        button {
            flex: 1;
            padding: 15px;
            font-size: 16px;
            font-weight: 600;
            border: none;
            border-radius: 10px;
            cursor: pointer;
            transition: all 0.3s;
        }

        .btn-primary {
            background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
            color: white;
        }

        .btn-primary:hover {
            transform: translateY(-2px);
            box-shadow: 0 10px 20px rgba(102, 126, 234, 0.4);
        }

        .btn-secondary {
            background: #e0e0e0;
            color: #333;
        }

        .btn-secondary:hover {
            background: #d0d0d0;
        }

        .status {
            margin-top: 20px;
            padding: 15px;
            border-radius: 8px;
            text-align: center;
            display: none;
        }

        .status.success {
            background: #d4edda;
            color: #155724;
            border: 1px solid #c3e6cb;
        }

        .status.error {
            background: #f8d7da;
            color: #721c24;
            border: 1px solid #f5c6cb;
        }

        .status.info {
            background: #d1ecf1;
            color: #0c5460;
            border: 1px solid #bee5eb;
        }

        .loader {
            border: 3px solid #f3f3f3;
            border-top: 3px solid #667eea;
            border-radius: 50%;
            width: 20px;
            height: 20px;
            animation: spin 1s linear infinite;
            display: inline-block;
            margin-right: 10px;
        }

        @keyframes spin {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
        }

        .existing-config {
            background: #fff3cd;
            border: 1px solid #ffeaa7;
            padding: 15px;
            border-radius: 8px;
            margin-bottom: 20px;
        }

        .existing-config h3 {
            color: #856404;
            margin-bottom: 10px;
        }

        .instrument-config-item {
            background: white;
            border: 2px solid #e0e0e0;
            border-radius: 8px;
            padding: 15px;
            margin-bottom: 15px;
            position: relative;
        }

        .instrument-config-item h4 {
            color: #667eea;
            margin-bottom: 10px;
            font-size: 0.95em;
        }

        .remove-instrument-btn {
            position: absolute;
            top: 10px;
            right: 10px;
            background: #f44336;
            color: white;
            border: none;
            border-radius: 50%;
            width: 30px;
            height: 30px;
            cursor: pointer;
            font-size: 18px;
            line-height: 1;
        }

        .remove-instrument-btn:hover {
            background: #d32f2f;
        }
    </style>
</head>
<body>
    <div class="container">
        <h1>🚀 AlphaHedge Configuration</h1>
        <p class="subtitle">Configure your API credentials to get started</p>

        <div id="existingConfig" class="existing-config" style="display: none;">
            <h3>📋 Existing Configuration Detected</h3>
            <p>Your configuration has been loaded. Modify as needed or click "Start Application" to launch.</p>
        </div>

        <form id="configForm">
            <!-- AlphaHedge Section -->
            <div class="section">
                <h2>📈 AlphaHedge API Configuration</h2>

                <div class="form-group">
                    <label for="upstoxToken">Access Token *</label>
                    <input type="text" id="upstoxToken" name="upstoxToken" required>
                    <div class="small-text">Your AlphaHedge API access token</div>
                </div>

                <div class="form-group">
                    <label>Instrument Configurations</label>
                    <div id="instrumentConfigs"></div>
                    <button type="button" class="btn-secondary" onclick="addInstrumentConfig()" style="margin-top: 10px; padding: 10px 20px;">+ Add Instrument</button>
                    <div class="small-text">Configure multiple instruments with their expiry dates</div>
                </div>
            </div>

            <!-- AlphaHedge MCX Section -->
            <div class="section">
                <h2>📊 AlphaHedge MCX Configuration</h2>

                <div class="form-group">
                    <label for="dhanToken">Access Token</label>
                    <input type="text" id="dhanToken" name="dhanToken">
                    <div class="small-text">Your AlphaHedge MCX access token (optional)</div>
                </div>

                <div class="form-group">
                    <label for="dhanClientId">Client ID</label>
                    <input type="text" id="dhanClientId" name="dhanClientId">
                    <div class="small-text">Your Dhan client ID (optional)</div>
                </div>

                <div class="form-group">
                    <label for="dhanUnderlying">Underlying Scrip</label>
                    <input type="text" id="dhanUnderlying" name="dhanUnderlying" value="13">
                    <div class="small-text">Example: 13 for Nifty 50</div>
                </div>

                <div class="form-group">
                    <label for="dhanSeg">Underlying Segment</label>
                    <input type="text" id="dhanSeg" name="dhanSeg" value="IDX_I">
                    <div class="small-text">Example: IDX_I</div>
                </div>

                <div class="form-group">
                    <label for="dhanExpiry">Expiry Date</label>
                    <input type="text" id="dhanExpiry" name="dhanExpiry" value="2026-01-20">
                    <div class="small-text">Format: YYYY-MM-DD</div>
                </div>
            </div>

            <!-- Server Section -->
            <div class="section">
                <h2>⚙️ Server Configuration</h2>

                <div class="form-group">
                    <label for="port">Backend Port</label>
                    <input type="text" id="port" name="port" value="8080">
                    <div class="small-text">Port for the backend server</div>
                </div>
            </div>

            <div class="btn-container">
                <button type="button" class="btn-secondary" onclick="loadExisting()">Load Existing Config</button>
                <button type="submit" class="btn-primary">💾 Save & Start Application</button>
            </div>
        </form>

        <div id="status" class="status"></div>
    </div>

    <script>
        let instrumentConfigIndex = 0;

        // Load existing configuration on page load
        window.addEventListener('DOMContentLoaded', () => {
            loadExisting();
            // Add default instrument config if none exists
            if (document.getElementById('instrumentConfigs').children.length === 0) {
                addInstrumentConfig('NSE_INDEX|Nifty 50', '2026-02-10,2026-02-17,2026-02-24,2026-03-02');
            }
        });

        function addInstrumentConfig(instrumentKey, expiryDates) {
            instrumentKey = instrumentKey || '';
            expiryDates = expiryDates || '';
            const index = instrumentConfigIndex++;
            const container = document.getElementById('instrumentConfigs');

            const configDiv = document.createElement('div');
            configDiv.className = 'instrument-config-item';
            configDiv.id = 'instrument-config-' + index;

            const html = '<button type="button" class="remove-instrument-btn" onclick="removeInstrumentConfig(' + index + ')">×</button>' +
                '<h4>Instrument #' + (index + 1) + '</h4>' +
                '<div class="form-group" style="margin-bottom: 10px;">' +
                    '<label>Instrument Key</label>' +
                    '<input type="text" class="instrument-key" data-index="' + index + '" value="' + instrumentKey + '" placeholder="NSE_INDEX|Nifty 50" style="width: 100%; padding: 10px; border: 1px solid #e0e0e0; border-radius: 5px;">' +
                    '<div class="small-text">Example: NSE_INDEX|Nifty 50, NSE_INDEX|Nifty Bank</div>' +
                '</div>' +
                '<div class="form-group" style="margin-bottom: 0;">' +
                    '<label>Expiry Dates</label>' +
                    '<input type="text" class="expiry-dates" data-index="' + index + '" value="' + expiryDates + '" placeholder="2026-02-10,2026-02-17,2026-02-24" style="width: 100%; padding: 10px; border: 1px solid #e0e0e0; border-radius: 5px;">' +
                    '<div class="small-text">Comma-separated dates (YYYY-MM-DD)</div>' +
                '</div>';

            configDiv.innerHTML = html;
            container.appendChild(configDiv);
        }

        function removeInstrumentConfig(index) {
            const configDiv = document.getElementById('instrument-config-' + index);
            if (configDiv) {
                configDiv.remove();
            }
        }

        function loadExisting() {
            fetch('/api/load-config')
                .then(response => response.json())
                .then(data => {
                    if (data.success && data.config) {
                        document.getElementById('existingConfig').style.display = 'block';

                        // Populate form with existing values
                        if (data.config.ALPHAHEDGE_ACCESS_TOKEN) document.getElementById('upstoxToken').value = data.config.ALPHAHEDGE_ACCESS_TOKEN;

                        // Load instrument configurations
                        if (data.config.INSTRUMENT_CONFIGS) {
                            try {
                                const configs = JSON.parse(data.config.INSTRUMENT_CONFIGS);
                                configs.forEach(config => {
                                    addInstrumentConfig(config.instrument_key, config.expiry_dates.join(','));
                                });
                            } catch (e) {
                                // Fallback to old format
                                if (data.config.INSTRUMENT_KEY && data.config.EXPIRY_DATES) {
                                    addInstrumentConfig(data.config.INSTRUMENT_KEY, data.config.EXPIRY_DATES);
                                }
                            }
                        } else if (data.config.INSTRUMENT_KEY && data.config.EXPIRY_DATES) {
                            // Old format fallback
                            addInstrumentConfig(data.config.INSTRUMENT_KEY, data.config.EXPIRY_DATES);
                        }

                        if (data.config.DHAN_ACCESS_TOKEN) document.getElementById('dhanToken').value = data.config.DHAN_ACCESS_TOKEN;
                        if (data.config.DHAN_CLIENT_ID) document.getElementById('dhanClientId').value = data.config.DHAN_CLIENT_ID;
                        if (data.config.DHAN_UNDERLYING_SCRIP) document.getElementById('dhanUnderlying').value = data.config.DHAN_UNDERLYING_SCRIP;
                        if (data.config.DHAN_UNDERLYING_SEG) document.getElementById('dhanSeg').value = data.config.DHAN_UNDERLYING_SEG;
                        if (data.config.DHAN_EXPIRY) document.getElementById('dhanExpiry').value = data.config.DHAN_EXPIRY;
                        if (data.config.PORT) document.getElementById('port').value = data.config.PORT;
                    }
                })
                .catch(err => console.log('No existing config found'));
        }

        document.getElementById('configForm').addEventListener('submit', function(e) {
            e.preventDefault();

            const formData = new FormData(e.target);
            const config = {};
            formData.forEach((value, key) => {
                config[key] = value;
            });

            // Collect instrument configurations
            const instrumentConfigs = [];
            const instrumentKeys = document.querySelectorAll('.instrument-key');
            const expiryDates = document.querySelectorAll('.expiry-dates');

            instrumentKeys.forEach((keyInput, index) => {
                const key = keyInput.value.trim();
                const dates = expiryDates[index].value.trim();

                if (key && dates) {
                    instrumentConfigs.push({
                        instrument_key: key,
                        expiry_dates: dates.split(',').map(d => d.trim())
                    });
                }
            });

            config.instrumentConfigs = instrumentConfigs;

            showStatus('info', 'Saving configuration and starting application...');

            fetch('/api/save-config', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(config)
            })
            .then(response => response.json())
            .then(data => {
                if (data.success) {
                    showStatus('success', '✅ Configuration saved! Starting backend and frontend...<br>🌐 Frontend will open in your browser automatically!');
                    setTimeout(() => {
                        window.close();
                    }, 3000);
                } else {
                    showStatus('error', '❌ Error: ' + (data.message || 'Failed to save configuration'));
                }
            })
            .catch(error => {
                showStatus('error', '❌ Error: ' + error.message);
            });
        });

        function showStatus(type, message) {
            const statusDiv = document.getElementById('status');
            statusDiv.className = 'status ' + type;
            statusDiv.innerHTML = type === 'info' ? '<div class="loader"></div>' + message : message;
            statusDiv.style.display = 'block';
        }
    </script>
</body>
</html>
`;

// Parse .env file
function parseEnv(content) {
    const config = {};
    const lines = content.split('\n');
    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
            const [key, ...valueParts] = trimmed.split('=');
            if (key && valueParts.length > 0) {
                config[key.trim()] = valueParts.join('=').trim();
            }
        }
    }
    return config;
}

// Create .env content
function createEnvContent(config) {
    // Handle instrument configurations
    let instrumentConfigsJSON = '';
    if (config.instrumentConfigs && config.instrumentConfigs.length > 0) {
        instrumentConfigsJSON = JSON.stringify(config.instrumentConfigs);
    }

    return `# ============================================
# ALPHAHEDGE API CONFIGURATION
# ============================================
ALPHAHEDGE_ACCESS_TOKEN=${config.upstoxToken || ''}
INSTRUMENT_CONFIGS=${instrumentConfigsJSON}


# ============================================
# ALPHAHEDGE MCX CONFIGURATION
# ============================================
DHAN_ACCESS_TOKEN=${config.dhanToken || ''}
DHAN_CLIENT_ID=${config.dhanClientId || ''}
DHAN_UNDERLYING_SCRIP=${config.dhanUnderlying || '13'}
DHAN_UNDERLYING_SEG=${config.dhanSeg || 'IDX_I'}
DHAN_EXPIRY=${config.dhanExpiry || '2026-01-20'}


# ============================================
# SERVER CONFIGURATION
# ============================================
PORT=${config.port || '8080'}

# API polling interval in seconds (default: 60)
# POLL_INTERVAL=60

# Enable debug logging (true/false)
# DEBUG=false
`;
}

// Check if a port is ready
function waitForPort(port, maxAttempts = 30, interval = 1000) {
    return new Promise((resolve, reject) => {
        let attempts = 0;

        const checkPort = () => {
            attempts++;
            const http = require('http');

            const req = http.get(`http://localhost:${port}`, (res) => {
                console.log(`✅ Port ${port} is ready!`);
                resolve();
            });

            req.on('error', (err) => {
                if (attempts >= maxAttempts) {
                    reject(new Error(`Port ${port} not ready after ${maxAttempts} attempts`));
                } else {
                    console.log(`Waiting for port ${port}... (${attempts}/${maxAttempts})`);
                    setTimeout(checkPort, interval);
                }
            });

            req.end();
        };

        checkPort();
    });
}

// Check if a port is in use
function checkPortInUse(port) {
    return new Promise((resolve) => {
        const http = require('http');
        const req = http.get(`http://localhost:${port}`, (res) => {
            resolve(true); // Port is in use
        });

        req.on('error', () => {
            resolve(false); // Port is not in use
        });

        req.end();
    });
}

// Start backend and frontend
async function startApplication() {
    console.log('\n🚀 Checking Backend and Frontend Status...\n');

    // Check if backend and frontend are already running
    const backendRunning = await checkPortInUse(8080);
    const frontendRunning = await checkPortInUse(5173);

    if (backendRunning && frontendRunning) {
        console.log('✅ Backend already running on port 8080');
        console.log('✅ Frontend already running on port 5173');
        console.log('\n🌐 Opening frontend in browser...\n');

        // Just open the browser
        const { exec } = require('child_process');
        exec('rundll32 url.dll,FileProtocolHandler http://localhost:5173', (err) => {
            if (err) {
                console.log('Please manually open: http://localhost:5173');
            }
        });
        return;
    }

    console.log('\n🚀 Starting Backend and Frontend...\n');

    // Start the application using npm run dev
    const startProcess = spawn('npm', ['run', 'dev:skip-setup'], {
        cwd: __dirname,
        shell: true,
        stdio: 'inherit',
        detached: false
    });

    startProcess.on('error', (err) => {
        console.error('Failed to start application:', err);
    });

    // Wait for backend first
    console.log('\n⏳ Waiting for backend to start (port 8080)...\n');

    let backendReady = false;
    let frontendCheckStarted = false;

    const checkBackend = setInterval(async () => {
        const isBackendUp = await checkPortInUse(8080);

        if (isBackendUp && !backendReady) {
            backendReady = true;
            clearInterval(checkBackend);
            console.log('✅ Backend is ready on port 8080!\n');
            console.log('⏳ Waiting for frontend to start (port 5173)...\n');

            // Now wait for frontend
            let attempts = 0;
            const maxAttempts = 60;

            const checkFrontend = setInterval(async () => {
                attempts++;
                const isFrontendUp = await checkPortInUse(5173);

                if (isFrontendUp) {
                    clearInterval(checkFrontend);
                    console.log('✅ Frontend is ready on port 5173!\n');
                    console.log('🌐 Opening frontend in browser...\n');

                    // Open browser
                    const { exec } = require('child_process');
                    exec('rundll32 url.dll,FileProtocolHandler http://localhost:5173', (error) => {
                        if (error) {
                            console.error('Error opening browser:', error);
                            console.log('Please manually open: http://localhost:5173');
                        } else {
                            console.log('✅ Browser opened successfully!\n');
                            console.log('═══════════════════════════════════════════════');
                            console.log('  Application is running!');
                            console.log('  Backend:  http://localhost:8080');
                            console.log('  Frontend: http://localhost:5173');
                            console.log('═══════════════════════════════════════════════\n');
                        }
                    });
                } else if (attempts >= maxAttempts) {
                    clearInterval(checkFrontend);
                    console.log('\n⚠️ Frontend not ready after 60 seconds. Please open http://localhost:5173 manually.\n');
                }
            }, 1000);
        }
    }, 1000);
}

// Create HTTP server
const server = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(configHTML);
    }
    else if (req.method === 'GET' && req.url === '/api/load-config') {
        if (fs.existsSync(envPath)) {
            try {
                const content = fs.readFileSync(envPath, 'utf8');
                const config = parseEnv(content);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: true, config }));
            } catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: err.message }));
            }
        } else {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: 'No config found' }));
        }
    }
    else if (req.method === 'POST' && req.url === '/api/save-config') {
        let body = '';
        req.on('data', chunk => {
            body += chunk.toString();
        });
        req.on('end', () => {
            try {
                const config = JSON.parse(body);
                const envContent = createEnvContent(config);

                // Save .env file
                fs.writeFileSync(envPath, envContent);

                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: true, message: 'Configuration saved successfully' }));

                // Start the application after a short delay
                setTimeout(() => {
                    startApplication();
                    // Close the config server
                    setTimeout(() => {
                        server.close();
                        process.exit(0);
                    }, 2000);
                }, 1000);

            } catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: false, message: err.message }));
            }
        });
    }
    else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
    }
});

server.listen(CONFIG_PORT, () => {
    console.log('\n╔════════════════════════════════════════════════╗');
    console.log('║   🚀 ALPHAHEDGE CONFIGURATION SERVER           ║');
    console.log('╚════════════════════════════════════════════════╝\n');
    console.log(`📱 Open your browser and navigate to:\n`);
    console.log(`   http://localhost:${CONFIG_PORT}\n`);
    console.log('⚙️  Configure your API credentials and the');
    console.log('   application will start automatically!\n');
    console.log('════════════════════════════════════════════════\n');

    // Auto-open browser
    const start = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    require('child_process').exec(`${start} http://localhost:${CONFIG_PORT}`);
});
