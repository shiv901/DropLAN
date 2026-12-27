import { startServer } from './server.js';
import { logger } from './logger.js';

/**
 * Main entry point for the Express server
 */
async function main(): Promise<void> {
  try {
    const { port, httpsPort } = await startServer();
    logger.info(`✓ Server started successfully on HTTP port ${port}, HTTPS port ${httpsPort}`);

    // Graceful shutdown
    process.on('SIGINT', () => {
      logger.info('Shutting down gracefully...');
      process.exit(0);
    });

    process.on('SIGTERM', () => {
      logger.info('Shutting down gracefully...');
      process.exit(0);
    });
  } catch (error) {
    logger.error('Failed to start server:', error);
    process.exit(1);
  }
}

main();
