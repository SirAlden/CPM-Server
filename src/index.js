import { formatByteSize, loadConfig } from './config.js';
import { attachConsole } from './console.js';
import { createCpmServer } from './server.js';
import { PasteStore } from './store.js';

async function main() {
  const config = loadConfig();
  const store = new PasteStore(config);
  await store.init();

  const server = createCpmServer({ config, store });

  let shuttingDown = false;
  let consoleInterface = null;

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[INFO] Shutting down (${signal})...`);
    if (consoleInterface) consoleInterface.close();
    store.close();
    server.close(() => {
      console.log('[INFO] CPM Custom Backend stopped cleanly.');
      process.exit(0);
    });
    // Force exit if connections hang
    const forceTimer = setTimeout(() => {
      console.warn('[WARN] Forcing shutdown after timeout.');
      process.exit(0);
    }, 5_000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  server.listen(config.port, config.host, async () => {
    const stats = await store.getStats();
    const displayUrl = config.publicUrl || `http://${config.host}:${config.port}`;
    console.log('============================================================');
    console.log('  CPM Custom Backend (Customizable Player Models)');
    console.log('============================================================');
    console.log(`  Bind Address   : http://${config.host}:${config.port}`);
    console.log(`  Public URL     : ${displayUrl}`);
    console.log(`  Data Directory : ${config.dataDir}`);
    console.log(`  Auth Mode      : ${config.authMode}`);
    console.log(`  Max File Size  : ${formatByteSize(config.maxFileSize)} (Admin: ${formatByteSize(config.adminMaxFileSize)})`);
    console.log(`  Max Files/User : ${config.maxFilesPerUser}`);
    console.log(`  Admin API      : ${config.adminToken ? 'Enabled' : 'Disabled (set ADMIN_TOKEN)'}`);
    console.log(`  Web Dashboard  : ${config.enableWebUi ? 'Enabled' : 'Disabled'}`);
    console.log(
      `  Upstream Mirror: ${config.upstreamFallback ? (config.upstreamAutoSave ? 'Enabled (pull + auto-save)' : 'Enabled (proxy only)') : 'Disabled'}`
    );
    console.log(
      `  Stored Pastes  : ${stats.pasteCount} (${stats.mirroredCount} mirrored) | Static: ${stats.staticCount} | Deleted Archive: ${stats.deletedCount}`
    );
    console.log('============================================================');
    // Startup marker matched by Pelican Panel Egg config.startup.done
    console.log(`CPM Custom Backend ready on http://${config.host}:${config.port}`);

    consoleInterface = attachConsole({
      store,
      config,
      onStop: () => shutdown('console stop'),
    });
  });
}

main().catch((err) => {
  console.error(`[FATAL] Failed to start CPM Custom Backend: ${err.stack || err.message}`);
  process.exit(1);
});
