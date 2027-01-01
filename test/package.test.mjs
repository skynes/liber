import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

test('install both release archives outside the workspace and initialize stdio', async context => {
  const folder = mkdtempSync(join(tmpdir(), 'liber-pack-'));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const npm = process.env.npm_execpath;
  assert.ok(npm, 'Run via npm run check:packages');
  const run = (cwd, ...args) => execFileSync(process.execPath, [npm, ...args], { cwd, encoding: 'utf8' });
  const packs = JSON.parse(run(process.cwd(), 'pack', '--workspaces', '--ignore-scripts', '--pack-destination', folder, '--json'));
  assert.deepEqual(packs.map(pack => pack.name).sort(), ['@skynes/liber', '@skynes/liber-mcp']);
  const cacheMode = process.env.GITHUB_ACTIONS === 'true' ? '--prefer-offline' : '--offline';
  run(folder, 'install', '--ignore-scripts', cacheMode, '--no-audit', '--no-fund', '--no-package-lock', '--prefix', folder,
    ...packs.map(pack => join(folder, pack.filename)));
  for (const pack of packs) {
    const source = pack.name === '@skynes/liber' ? 'sdk/typescript' : 'mcp';
    for (const file of pack.files) {
      assert.match(file.path, /^(?:package\.json|dist\/[a-z-]+(?:\.d\.ts|\.js))$/);
      const installed = readFileSync(join(folder, 'node_modules', pack.name, file.path), 'utf8');
      assert.equal(installed, readFileSync(resolve(source, file.path), 'utf8'));
      assert.doesNotMatch(installed, /-----BEGIN [A-Z ]*PRIVATE KEY-----\s+[A-Za-z0-9+/]{16}|npm_[\w-]{30,}|mvse_at_[\w-]{20,}|\b0x[a-f0-9]{64}\b/i);
    }
  }
  const client = new Client({ name: 'release-smoke', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, cwd: folder,
      args: [join(folder, 'node_modules/@skynes/liber-mcp/dist/index.js')], env: {} }));
    const { tools } = await client.listTools();
    assert.equal(tools.length, 5);
    assert.ok(tools.every(tool => tool.annotations.readOnlyHint));
  } finally { await client.close(); }
  const directory = mkdtempSync(join(folder, 'wallet-'));
  const config = join(folder, 'wallet.json');
  writeFileSync(config, JSON.stringify({ directory, rpc: { BSC: 'https://rpc.invalid/' } }));
  const fixture = `globalThis.fetch = async (url, options) => {
    if (url !== 'https://rpc.invalid/' || JSON.parse(options.body).method !== 'eth_chainId') throw Error('unexpected_rpc');
    return Response.json({ id: 1, result: '0x38' });
  };`;
  const personal = new Client({ name: 'installed-wallet', version: '1' });
  try {
    await personal.connect(new StdioClientTransport({ command: process.execPath, cwd: folder,
      args: ['--import', 'data:text/javascript,' + encodeURIComponent(fixture), join(folder, 'node_modules/@skynes/liber-mcp/dist/index.js')],
      env: { LIBER_PERSONAL_CONFIG: config, LIBER_PERSONAL_PASSWORD: randomBytes(32).toString('hex') } }));
    const created = await personal.callTool({ name: 'create_wallet', arguments: { network: 'BSC', operation_id: randomUUID() } });
    assert.ok(!created.isError);
    assert.match(created.structuredContent.address, /^0x[a-f0-9]{40}$/);
    assert.equal(created.structuredContent.recovery_shown, false);
    assert.doesNotMatch(JSON.stringify(created), /privateKey|mnemonic|phrase|ciphertext/i);
  } finally { await personal.close(); }
});
