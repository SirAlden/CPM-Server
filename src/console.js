import crypto from 'node:crypto';
import readline from 'node:readline';

/**
 * Interactive stdin console for Pelican Panel's Console tab.
 * Supports: help, stats, list, delete <id>, gen-token, stop
 */
export function attachConsole({ store, config, onStop, logger = console }) {
  if (!process.stdin || process.stdin.isTTY === undefined) {
    // Still attach readline if stdin is piped (Pelican Wings attaches a pipe/PTY to stdin)
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  });

  rl.on('line', async (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;

    const [cmd, ...args] = line.split(/\s+/);
    const command = cmd.toLowerCase();

    try {
      switch (command) {
        case 'help':
        case '?': {
          logger.log(
            [
              'Available console commands:',
              '  help                        - Show this help message',
              '  stats                       - Display storage, mirror, deleted, and session statistics',
              '  list                        - List all active pastes and static raw files',
              '  deleted                     - List archived deleted pastes in data/deleted/',
              '  chown <id> <uuid> [name]    - Assign owner UUID & username to a paste (e.g. mirrored paste)',
              '  delete <id>                 - Archive an active paste into data/deleted/',
              '  gen-token                   - Generate a random secure ADMIN_TOKEN suggestion',
              '  stop                        - Gracefully shut down the server',
            ].join('\n')
          );
          break;
        }

        case 'stats': {
          const stats = await store.getStats();
          logger.log(
            [
              `[STATS] Auth mode: ${config.authMode}`,
              `[STATS] Uploaded pastes: ${stats.pasteCount} (${stats.mirroredCount} auto-mirrored, ${(stats.pasteBytes / 1024).toFixed(1)} KB across ${stats.uniqueOwners} owner(s))`,
              `[STATS] Deleted archive: ${stats.deletedCount} record(s) preserved in data/deleted/`,
              `[STATS] Static raw files: ${stats.staticCount} (${(stats.staticBytes / 1024).toFixed(1)} KB in data/static/)`,
              `[STATS] Sessions: ${stats.activeSessions} active, ${stats.pendingSessions} pending`,
            ].join('\n')
          );
          break;
        }

        case 'list': {
          const pastes = store.listAllPastes();
          const staticFiles = await store.listStaticFiles();
          logger.log(`[LIST] Uploaded pastes (${pastes.length}):`);
          for (const p of pastes) {
            logger.log(`  - ${p.id} | ${p.name} | owner=${p.ownerName} (${p.ownerUuid}) | ${p.size} bytes`);
          }
          logger.log(`[LIST] Static raw files (${staticFiles.length}):`);
          for (const sf of staticFiles) {
            logger.log(`  - /static/${sf.id} | ${sf.size} bytes`);
          }
          break;
        }

        case 'deleted': {
          const archived = await store.listDeletedPastes();
          logger.log(`[DELETED] Archived pastes (${archived.length}) in data/deleted/:`);
          for (const d of archived) {
            logger.log(
              `  - ${d.archiveId} | id=${d.id} | owner=${d.ownerName} (${d.ownerUuid}) | deletedBy=${d.deletedByName} (${d.deleteReason}) | ${d.deletedAtIso}`
            );
          }
          break;
        }

        case 'chown': {
          const [id, ownerUuid, ownerName] = args;
          if (!id || !ownerUuid) {
            logger.log('[CONSOLE] Usage: chown <paste_id> <owner_uuid> [owner_name]');
            break;
          }
          const updated = await store.setPasteOwner(id, { ownerUuid, ownerName });
          if (updated) {
            logger.log(
              `[CONSOLE] Updated owner of "${id}" to ${updated.ownerName} (${updated.ownerUuid}).`
            );
          } else {
            logger.log(`[CONSOLE] Paste "${id}" not found.`);
          }
          break;
        }

        case 'delete': {
          const id = args[0];
          if (!id) {
            logger.log('[CONSOLE] Usage: delete <paste_id>');
            break;
          }
          const archived = await store.deletePaste(id, {
            deletedByUuid: 'console',
            deletedByName: 'console',
            reason: 'console_delete',
          });
          logger.log(
            archived
              ? `[CONSOLE] Archived paste "${id}" to data/deleted/${archived.archiveId}.dat`
              : `[CONSOLE] Paste "${id}" not found.`
          );
          break;
        }

        case 'gen-token': {
          const token = crypto.randomBytes(24).toString('base64url');
          logger.log(`[CONSOLE] Suggested ADMIN_TOKEN: ${token}`);
          logger.log('[CONSOLE] Set this in Pelican Panel -> Startup -> Admin Token and restart.');
          break;
        }

        case 'stop':
        case 'exit':
        case 'quit': {
          logger.log('[CONSOLE] Shutdown requested...');
          onStop();
          break;
        }

        default: {
          logger.log(`[CONSOLE] Unknown command "${command}". Type "help" for available commands.`);
        }
      }
    } catch (err) {
      logger.error(`[CONSOLE] Command "${command}" failed: ${err.message}`);
    }
  });

  return rl;
}
