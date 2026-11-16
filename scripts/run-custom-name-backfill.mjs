import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { backfill } from './backfill-custom-name-search.ts';

const local = process.argv.includes('--local');
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;

async function remoteQuery(sql, params) {
  if (!account || !token) throw new Error('CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required');
  // Keep the database ID in one place, including when the production binding changes.
  const config = JSON.parse((await readFile('wrangler.production.jsonc', 'utf8')).replace(/,\s*([}\]])/g, '$1'));
  const database = config.d1_databases.find(item => item.binding === 'DB')?.database_id;
  if (!database) throw new Error('Production DB binding not found');
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/d1/database/${encodeURIComponent(database)}/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, params }),
  });
  const body = await response.json();
  if (!response.ok || !body.success || !Array.isArray(body.result) || body.result.some(result => !result.success)) {
    throw new Error(`D1 backfill query failed: ${JSON.stringify(body.errors ?? body)}`);
  }
  return body.result[0].results;
}

function localQuery(sql, params) {
  // Hex literals safely represent arbitrary UTF-8 without shell or SQL quoting.
  const command = sql.replace(/\?/g, () => {
    const value = params.shift();
    return typeof value === 'number' ? String(value) : `CAST(X'${Buffer.from(value, 'utf8').toString('hex')}' AS TEXT)`;
  });
  const result = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'DB', '--local', '--json', '--command', command], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Local D1 query failed: ${result.stderr || result.stdout}`);
  const output = JSON.parse(result.stdout);
  if (!output[0]?.success) throw new Error(`Local D1 query failed: ${result.stdout}`);
  return output[0].results;
}

const count = await backfill(local ? localQuery : remoteQuery);
console.log(`Custom name search backfill completed (${count} rows processed).`);
