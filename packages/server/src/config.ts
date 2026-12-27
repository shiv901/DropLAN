/**
 * Configuration management for the application
 * Priority order: Environment variables > config.json > defaults
 */

import { homedir } from 'os';
import { join } from 'path';

interface ServerConfig {
  port: number;
  httpsPort: number;
  host: string;
  maxFileSize: number; // in bytes
  chunkSize: number; // in bytes
}

interface Config {
  server: ServerConfig;
  env: 'development' | 'production' | 'test';
}

// Default configuration values
const defaultConfig: Config = {
  server: {
    port: 3000,
    httpsPort: 3443,
    host: '0.0.0.0',
    maxFileSize: 500 * 1024 * 1024 * 1024, // 500GB
    chunkSize: 8 * 1024 * 1024, // 8MB
  },
  env: (process.env['NODE_ENV'] as 'development' | 'production' | 'test') || 'development',
};

/**
 * Load configuration from environment variables
 */
function loadConfig(): Config {
  const config: Config = {
    server: { ...defaultConfig.server },
    env: defaultConfig.env,
  };

  if (process.env['PORT'] !== undefined && process.env['PORT'] !== '') {
    config.server.port = parseInt(process.env['PORT'], 10);
  }

  if (process.env['HTTPS_PORT'] !== undefined && process.env['HTTPS_PORT'] !== '') {
    config.server.httpsPort = parseInt(process.env['HTTPS_PORT'], 10);
  }

  if (process.env['MAX_FILE_SIZE']) {
    config.server.maxFileSize = parseInt(process.env['MAX_FILE_SIZE'], 10);
  }

  if (process.env['CHUNK_SIZE']) {
    config.server.chunkSize = parseInt(process.env['CHUNK_SIZE'], 10);
  }

  return config;
}

/** Resolve persistent state directory for TLS keypair/cert & trusted Android devices. */
export function resolveDropLanDataDir(): string {
  const raw = process.env['DROPLAN_DATA_DIR']?.trim();
  if (raw) return raw;
  return join(homedir(), '.droplan');
}

export const config = loadConfig();
