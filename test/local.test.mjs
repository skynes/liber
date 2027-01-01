import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { openLocal } from '../mcp/dist/local.js';

test('watch-only BSC: restart, backup, partial payments, signed replay and no cloud fallback', async context => {
  const folder = mkdtempSync(join(tmpdir(), 'liber-local-'));
  const database = join(folder, 'test.sqlite');
  const path = join(folder, 'config.json');
  const project_id = 'a'.repeat(24);
  const secret = 's'.repeat(32);
  const addresses = ['a', 'b', 'c', 'd'].map(value => '0x' + value.repeat(40));
  const webhook = 'https://shop.invalid/events';
  const rpc = 'https://node.invalid/';
  writeFileSync(path, JSON.stringify({ database, rpc, projects: [{ project_id, name: 'Test', secret, addresses, webhook }] }));
  let service = openLocal(path);
  context.after(() => { service.close(); rmSync(folder, { recursive: true }); });
  const client = new Client({ name: 'local', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath,
    args: [fileURLToPath(new URL('../mcp/dist/index.js', import.meta.url))], env: { LIBER_LOCAL_CONFIG: path } }));
  try {
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name).sort(), ['create_invoice', 'get_invoice', 'list_networks', 'list_projects']);
    const capabilities = await client.callTool({ name: 'list_networks', arguments: {} });
    assert.equal(capabilities.structuredContent.networks[0].spending_enabled, false);
    const result = await client.callTool({ name: 'list_projects', arguments: {} });
    assert.deepEqual(result.structuredContent.projects, [{ project_id, name: 'Test' }]);
  } finally { await client.close(); }
  const hex = value => '0x' + value.toString(16);
  const hash = value => '0x' + value.toString(16).padStart(64, '0');
  let height = 1;
  let clock = Date.now();
  let deliveries = 0;
  const orders = new Set();
  context.mock.method(Date, 'now', () => clock);
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url === webhook) {
      assert.equal(options.headers['X-Liber-Signature'], createHmac('sha256', secret).update(options.body).digest('hex'));
      const event = JSON.parse(options.body);
      if (event.state === 'paid') {
        orders.add(event.event_id);
        if (++deliveries === 1) throw Error('lost response');
      }
      return new Response('ok');
    }
    assert.equal(url, rpc);
    const { method, params } = JSON.parse(options.body);
    const result = value => Response.json({ id: 1, result: value });
    if (method === 'eth_chainId') return result('0x38');
    if (method === 'eth_getTransactionReceipt') return result({ transactionHash: params[0], blockHash: hash(height), status: '0x1' });
    const transactions = height === 2 ? [5, 12, 3].map((amount, index) => ({ hash: hash(100 + index), to: addresses[index], value: hex(amount) }))
      : height === 3 ? [{ hash: hash(105), to: addresses[0], value: hex(5) }] : [];
    return result({ number: hex(height), hash: hash(height), parentHash: hash(height - 1), timestamp: hex(Math.floor(clock / 1000)), transactions });
  });
  const create = order_id => service.run('create_invoice', { project_id, order_id, amount_units: '10', duration_minutes: 1 });
  const read = invoice => service.run('get_invoice', { project_id, invoice_id: invoice.invoice_id });
  const invoices = [];
  service.close();
  copyFileSync(database, database + '.empty');
  copyFileSync(database + '.allocations', database + '.stale');
  service = openLocal(path);
  for (const order of ['one', 'two', 'three', 'four']) invoices.push(await create(order));
  service.close();
  copyFileSync(database + '.empty', database);
  service = openLocal(path);
  assert.deepEqual(await create('one'), invoices[0]);
  assert.deepEqual(await read(invoices[3]), invoices[3]);
  await assert.rejects(create('five'), /fresh_address_required/);
  height++;
  await service.scan();
  assert.equal((await read(invoices[0])).state, 'underpaid');
  assert.equal((await read(invoices[1])).state, 'overpaid');
  service.close();
  copyFileSync(database, database + '.backup');
  service = openLocal(path);
  height++;
  await service.scan();
  await service.deliver();
  assert.equal((await read(invoices[0])).state, 'paid');
  service.close();
  copyFileSync(database + '.backup', database);
  service = openLocal(path);
  await service.scan();
  await service.deliver();
  await service.deliver();
  assert.equal(deliveries, 2);
  assert.equal(orders.size, 1);
  assert.equal((await read(invoices[0])).transfers.length, 2);
  clock += 61000;
  height++;
  await service.scan();
  assert.equal((await read(invoices[2])).state, 'expired');
  assert.equal((await read(invoices[3])).state, 'expired');
  service.close();
  renameSync(database + '.allocations', database + '.current');
  assert.throws(() => openLocal(path), /allocation_journal_missing/);
  copyFileSync(database + '.stale', database + '.allocations');
  assert.throws(() => openLocal(path), /allocation_journal_incomplete/);
  copyFileSync(database + '.current', database + '.allocations');
  service = openLocal(path);
  assert.equal((await read(invoices[0])).state, 'paid');
});

test('same-block overpayment never emits paid; replay cannot redirect the webhook', async context => {
  const folder = mkdtempSync(join(tmpdir(), 'liber-replay-'));
  const database = join(folder, 'test.sqlite');
  const path = join(folder, 'config.json');
  const project_id = 'c'.repeat(24);
  const address = '0x' + 'd'.repeat(40);
  const rpc = 'https://node.invalid/';
  const original = 'https://merchant.invalid/pay';
  const configure = webhook => writeFileSync(path, JSON.stringify({ database, rpc, projects: [
    { project_id, name: 'Shop', secret: 'z'.repeat(32), addresses: [address], webhook },
  ] }));
  configure(original);
  let service = openLocal(path);
  const clock = Date.now();
  const timer = context.mock.method(Date, 'now', () => clock);
  context.after(() => { service.close(); rmSync(folder, { recursive: true }); });
  const hash = digit => '0x' + digit.repeat(64);
  const states = [];
  let current = '1';
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url !== rpc) {
      states.push([url, JSON.parse(options.body).state]);
      return new Response('ok');
    }
    const { method, params } = JSON.parse(options.body);
    const response = result => Response.json({ id: 1, result });
    if (method === 'eth_chainId') return response('0x38');
    if (method === 'eth_getTransactionReceipt') return response({ blockHash: hash('2'), transactionHash: params[0], status: '0x1' });
    return response({ number: '0x' + current, hash: hash(current), parentHash: hash('1'), timestamp: '0x' + Math.floor(Date.now() / 1000).toString(16),
      transactions: [{ to: address, hash: hash('3'), value: '0xa' }, { to: address, hash: hash('4'), value: '0x1' }] });
  });
  const { invoice_id } = await service.run('create_invoice', { project_id, order_id: 'test', amount_units: '10', duration_minutes: 5 });
  service.close();
  configure('https://other.invalid/pay');
  service = openLocal(path);
  current = '2';
  await service.scan();
  await service.deliver();
  assert.deepEqual(states, []);
  const invoice = await service.run('get_invoice', { project_id, invoice_id });
  assert.equal(invoice.state, 'overpaid');
  assert.equal(invoice.received_units, '11');
  service.close();
  configure(original);
  service = openLocal(path);
  timer.mock.mockImplementation(() => clock + 61000);
  await service.deliver();
  assert.deepEqual(states, [[original, 'overpaid']]);
});
