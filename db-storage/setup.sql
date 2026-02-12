-- Enable TimescaleDB extension
CREATE EXTENSION IF NOT EXISTS timescaledb;

-- Create the exposure_oi_data table
CREATE TABLE IF NOT EXISTS exposure_oi_data (
    timestamp TIMESTAMPTZ NOT NULL,
    instrument_name VARCHAR(100) NOT NULL,
    call_gamma_exposure DECIMAL(20,4),
    put_gamma_exposure DECIMAL(20,4),
    net_gamma_exposure DECIMAL(20,4),
    call_delta_oi DECIMAL(20,4),
    put_delta_oi DECIMAL(20,4),
    pcr DECIMAL(10,4),
    delta_oi_pcr DECIMAL(10,4)
);

-- Convert to hypertable (partitioned by timestamp)
SELECT create_hypertable('exposure_oi_data', 'timestamp', if_not_exists => TRUE);
