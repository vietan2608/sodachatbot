import fs from 'node:fs';
import path from 'node:path';
import 'dotenv/config';
import {
  getGohostPropertyMeta,
  syncGohostBookingsWindow,
  syncGohostRoomBlocksWindow,
  listGohostWebhooks,
  registerGohostWebhook,
  pingGohostWebhook,
  probeGohostBookingsWritePermission,
} from '../src/services/gohost.js';

const DEFAULT_WEBHOOK_URL =
  'https://sodachatbot-271606202662.asia-southeast1.run.app/gohost-webhook';

function parseArgs(argv) {
  const args = {
    apply: false,
    linkManual: false,
    syncBlocks: false,
    blocksOnly: false,
    doctor: false,
    daysBack: 2,
    daysForward: 90,
    registerWebhook: false,
    webhookUrl: DEFAULT_WEBHOOK_URL,
    listWebhooks: false,
    ping: false,
    pingCode: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') args.apply = true;
    else if (a === '--dry-run') args.apply = false;
    else if (a === '--link-manual') args.linkManual = true;
    else if (a === '--sync-blocks') args.syncBlocks = true;
    else if (a === '--blocks-only') {
      args.syncBlocks = true;
      args.blocksOnly = true;
    } else if (a === '--doctor') args.doctor = true;
    else if (a.startsWith('--days-back=')) args.daysBack = Number(a.split('=')[1]) || 2;
    else if (a.startsWith('--days-forward=')) args.daysForward = Number(a.split('=')[1]) || 90;
    else if (a === '--list-webhooks') args.listWebhooks = true;
    else if (a === '--register-webhook') {
      args.registerWebhook = true;
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args.webhookUrl = next;
        i += 1;
      }
    } else if (a === '--ping') {
      args.ping = true;
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        args.pingCode = next;
        i += 1;
      }
    }
  }
  return args;
}

function upsertEnvKey(envPath, key, value) {
  let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, 'm');
  if (re.test(content)) {
    content = content.replace(re, line);
  } else {
    const sep = content && !content.endsWith('\n') ? '\n' : '';
    content = `${content}${sep}${line}\n`;
  }
  fs.writeFileSync(envPath, content, 'utf8');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.doctor) {
    const envFlags = {
      GOHOST_API_KEY: Boolean(String(process.env.GOHOST_API_KEY || '').trim()),
      GOHOST_API_SECRET: Boolean(String(process.env.GOHOST_API_SECRET || '').trim()),
      GOHOST_WEBHOOK_SECRET: Boolean(String(process.env.GOHOST_WEBHOOK_SECRET || '').trim()),
    };
    const meta = await getGohostPropertyMeta({ forceRefresh: true });
    const mappings = [...meta.byRoomTypeId.values()].map((m) => ({
      title: m.title,
      sheetRoomId: m.sheetRoomId || 'UNMAPPED',
      gohostQty: m.quantity,
      sheetTotalUnits: m.sheetTotalUnits ?? 0,
      qtyMatch: m.quantity === (m.sheetTotalUnits ?? 0),
    }));
    const list = await listGohostWebhooks();
    const hooks = Array.isArray(list?.data) ? list.data : [];
    const cloudRunHook = hooks.find((w) => String(w.url || '').trim() === DEFAULT_WEBHOOK_URL);
    const writeProbe = await probeGohostBookingsWritePermission();
    const drySync = await syncGohostBookingsWindow({
      daysBack: args.daysBack,
      daysForward: args.daysForward,
      linkExistingManual: false,
      dryRun: true,
    });

    const healthy =
      envFlags.GOHOST_API_KEY &&
      envFlags.GOHOST_API_SECRET &&
      envFlags.GOHOST_WEBHOOK_SECRET &&
      mappings.every((m) => m.sheetRoomId !== 'UNMAPPED' && m.qtyMatch) &&
      Boolean(cloudRunHook) &&
      writeProbe.hasWriteScope &&
      drySync.unmapped === 0;

    console.log(
      JSON.stringify(
        {
          ok: healthy,
          envFlags,
          property: { tenantId: meta.tenantId, title: meta.propertyTitle },
          roomMappings: mappings,
          webhook: cloudRunHook
            ? {
                registered: true,
                code: cloudRunHook.code || cloudRunHook.id,
                url: cloudRunHook.url,
                events: cloudRunHook.events,
                is_active: cloudRunHook.is_active ?? cloudRunHook.active ?? true,
              }
            : { registered: false },
          writeScopeProbe: writeProbe,
          sheetDriftCheck: {
            fetchedBookings: drySync.fetchedBookings,
            created: drySync.created,
            linked: drySync.linked,
            updated: drySync.updated,
            cancelled: drySync.cancelled,
            skipped: drySync.skipped,
            unmapped: drySync.unmapped,
          },
        },
        null,
        2
      )
    );
    if (!healthy) process.exitCode = 1;
    return;
  }

  if (args.listWebhooks) {
    const list = await listGohostWebhooks();
    const hooks = Array.isArray(list?.data) ? list.data : [];
    console.log(
      JSON.stringify(
        hooks.map((w) => ({
          code: w.code || w.id,
          url: w.url,
          events: w.events,
          is_active: w.is_active ?? w.active ?? true,
        })),
        null,
        2
      )
    );
    return;
  }

  if (args.registerWebhook) {
    const existing = await listGohostWebhooks();
    const hooks = Array.isArray(existing?.data) ? existing.data : [];
    const dup = hooks.find((w) => String(w.url || '').trim() === args.webhookUrl);
    if (dup) {
      console.log(
        JSON.stringify(
          {
            ok: true,
            already_registered: true,
            code: dup.code || dup.id,
            url: dup.url,
            events: dup.events,
          },
          null,
          2
        )
      );
      return;
    }

    const res = await registerGohostWebhook(args.webhookUrl);
    const data = res?.data || res || {};
    const secret = String(data.secret || data.signing_secret || '').trim();
    const envPath = path.resolve(process.cwd(), '.env');
    if (secret) {
      upsertEnvKey(envPath, 'GOHOST_WEBHOOK_SECRET', secret);
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          code: data.code || data.id || '',
          url: data.url || args.webhookUrl,
          events: data.events || [],
          secret_saved_to_env: Boolean(secret),
        },
        null,
        2
      )
    );
    return;
  }

  if (args.ping) {
    let code = args.pingCode;
    if (!code) {
      const existing = await listGohostWebhooks();
      const hooks = Array.isArray(existing?.data) ? existing.data : [];
      code = String(hooks[0]?.code || hooks[0]?.id || '').trim();
    }
    if (!code) {
      throw new Error('Không tìm thấy webhook nào trên GoHost để ping');
    }
    const res = await pingGohostWebhook(code);
    console.log(JSON.stringify({ ok: true, code, status: res?.success ?? true }, null, 2));
    return;
  }

  const meta = await getGohostPropertyMeta({ forceRefresh: true });
  console.log('=== GOHOST ROOM MAPPING ===');
  console.log(`Property: ${meta.propertyTitle} (tenant_id=${meta.tenantId})`);
  for (const mapping of meta.byRoomTypeId.values()) {
    console.log(
      `- ${mapping.title} (qty=${mapping.quantity}) -> Sheet room_id=${mapping.sheetRoomId || 'UNMAPPED'}`
    );
  }

  const dryRun = !args.apply;
  if (!args.blocksOnly) {
    const summary = await syncGohostBookingsWindow({
      daysBack: args.daysBack,
      daysForward: args.daysForward,
      linkExistingManual: args.linkManual,
      dryRun,
    });

    console.log(`\n=== GOHOST SYNC RESULT (${dryRun ? 'DRY RUN' : 'APPLIED'}) ===`);
    console.log(
      JSON.stringify(
        {
          windowsQueried: summary.windowsQueried,
          fetchedBookings: summary.fetchedBookings,
          created: summary.created,
          linked: summary.linked,
          updated: summary.updated,
          cancelled: summary.cancelled,
          skipped: summary.skipped,
          unmapped: summary.unmapped,
          actions: summary.actions,
        },
        null,
        2
      )
    );
  }

  if (args.syncBlocks) {
    const blocksSummary = await syncGohostRoomBlocksWindow({
      daysForward: args.daysForward,
      dryRun,
    });
    console.log(`\n=== GOHOST BLOCKS SYNC RESULT (${dryRun ? 'DRY RUN' : 'APPLIED'}) ===`);
    console.log(
      JSON.stringify(
        {
          startDate: blocksSummary.startDate,
          endDate: blocksSummary.endDate,
          apiCalls: blocksSummary.apiCalls,
          scannedNights: blocksSummary.scannedNights,
          failedNights: blocksSummary.failedNights,
          created: blocksSummary.created,
          updated: blocksSummary.updated,
          released: blocksSummary.released,
          skipped: blocksSummary.skipped,
          actions: blocksSummary.actions,
        },
        null,
        2
      )
    );
  }
}

main().catch((err) => {
  console.error('[sync-gohost] Error:', err.message);
  process.exit(1);
});
