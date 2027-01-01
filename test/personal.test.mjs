import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { openPersonal } from '../mcp/dist/personal.js';

const ethers = createRequire(import.meta.url)('ethers');
const runner = fileURLToPath(new URL('../mcp/dist/index.js', import.meta.url));
for (const [network, chainId, asset] of [['BSC', 56, 'BNB'], ['ETHEREUM', 1, 'ETH']]) {
  test(`personal ${network}: stdio creation, private recovery, inbound balance and signed transfer`, async context => {
    const directory = mkdtempSync(join(tmpdir(), 'liber-personal-'));
    const config = join(directory, 'config.json');
    const password = randomBytes(32).toString('hex');
    const previous = process.env.LIBER_PERSONAL_PASSWORD;
    process.env.LIBER_PERSONAL_PASSWORD = password;
    context.after(() => {
      if (previous === undefined) delete process.env.LIBER_PERSONAL_PASSWORD;
      else process.env.LIBER_PERSONAL_PASSWORD = previous;
      rmSync(directory, { recursive: true });
    });
    const rpc = { [network]: 'https://rpc.invalid/' };
    writeFileSync(config, JSON.stringify({ directory, rpc }));
    const fixture = `globalThis.fetch = async (url, options) => {
      if (url !== 'https://rpc.invalid/' || JSON.parse(options.body).method !== 'eth_chainId') throw Error('unexpected_rpc');
      return Response.json({id:1,result:'0x${chainId.toString(16)}'});
    };`;
    const client = new Client({ name: 'personal-test', version: '1' });
    const env = { LIBER_PERSONAL_CONFIG: config, LIBER_PERSONAL_PASSWORD: password };
    if (process.env.NODE_PATH) env.NODE_PATH = process.env.NODE_PATH;
    const create = { network, operation_id: randomUUID() };
    let wallet;
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, env,
        args: ['--import', 'data:text/javascript,' + encodeURIComponent(fixture), runner] }));
      const tools = (await client.listTools()).tools;
      assert.equal(tools.length, 8);
      assert.ok(!tools.some(tool => /seed|reveal|export|mnemonic/.test(tool.name)));
      const call = async (name, args) => {
        const result = await client.callTool({ name, arguments: args });
        assert.ok(!result.isError, result.content[0].text);
        assert.ok(!JSON.stringify(result).includes(password));
        assert.doesNotMatch(JSON.stringify(result), /mnemonic|privateKey|ciphertext|phrase/i);
        return result.structuredContent;
      };
      const caps = await call('list_networks', {});
      assert.deepEqual(caps.networks.map(row => [row.network, row.asset, row.spending_enabled]), [[network, asset, false]]);
      wallet = await call('create_wallet', create);
      assert.deepEqual(await call('create_wallet', create), wallet);
      assert.equal(wallet.recovery_shown, false);
      assert.equal((await client.callTool({ name: 'create_wallet', arguments: { ...create, operation_id: randomUUID() } })).isError, true);
    } finally { await client.close(); }
    let service = openPersonal(config);
    const input = { network, recipient: '0x' + 'ab'.repeat(20), amount_units: '100', operation_id: randomUUID() };
    await assert.rejects(service.run('prepare_payment', input), /owner_backup_required/);
    const phrase = await service.reveal(network);
    assert.ok(ethers.Wallet.fromPhrase(phrase).address.toLowerCase() === wallet.address);
    assert.ok(!readFileSync(join(directory, 'personal.sqlite')).includes(phrase));
    service.close();
    service = openPersonal(config);
    await assert.rejects(service.reveal(network), /recovery_not_available/);
    let chain = '0x0';
    let sends = 0;
    let transaction;
    let balance = '0x0';
    const blockHash = '0x' + 'aa'.repeat(32);
    const incoming = '0x' + 'cb'.repeat(32);
    context.mock.method(globalThis, 'fetch', async (url, options) => {
      assert.equal(url, rpc[network]);
      assert.equal(options.redirect, 'error');
      const { method, params } = JSON.parse(options.body);
      if (method === 'eth_sendRawTransaction') {
        sends++;
        transaction = ethers.Transaction.from(params[0]);
        throw Error('ambiguous transport failure');
      }
      if (method === 'eth_getTransactionReceipt' && params[0] === incoming) return Response.json({ id: 1, result: {
        status: '0x1', from: input.recipient, to: wallet.address, blockNumber: '0x5', blockHash, transactionHash: incoming } });
      const results = { eth_chainId: chain, eth_getBalance: balance, eth_getCode: '0x', eth_getTransactionCount: '0x1', eth_gasPrice: '0x1',
        eth_getTransactionByHash: { from: input.recipient, to: wallet.address, blockNumber: '0x5', blockHash, hash: incoming, value: balance, input: '0x' },
        eth_getTransactionReceipt: { status: '0x1', from: wallet.address, to: input.recipient, blockNumber: '0x5', blockHash, transactionHash: transaction?.hash },
        eth_getBlockByNumber: { number: '0x5', hash: blockHash, transactions: [incoming, ...(transaction ? [transaction.hash] : [])] } };
      return Response.json({ id: 1, result: results[method] });
    });
    await assert.rejects(service.run('get_wallet', { network }), /wrong_network/);
    chain = '0x' + chainId.toString(16);
    assert.equal((await service.run('get_wallet', { network })).balance_units, '0');
    balance = '0x10000';
    assert.equal((await service.run('get_wallet', { network })).balance_units, '65536');
    const check = amount_units => service.run('check_transfer', { network, hash: incoming, amount_units });
    assert.equal((await check('65536')).state, 'exact');
    assert.equal((await check('65535')).state, 'amount_mismatch');
    const preview = await service.run('prepare_payment', input);
    assert.equal(preview.total_units, '21100');
    const execute = { operation_id: input.operation_id, confirm: preview.confirm };
    await assert.rejects(service.run('execute_payment', execute), /spending_disabled/);
    service.close();
    writeFileSync(config, JSON.stringify({ directory, rpc, allow_broadcast: true }));
    service = openPersonal(config);
    try {
      await assert.rejects(service.run('execute_payment', execute), /owner_approval_required/);
      service.approve(input.operation_id, preview.confirm);
      assert.equal((await service.run('execute_payment', execute)).state, 'unknown');
      assert.equal((await service.run('execute_payment', execute)).state, 'unknown');
      assert.equal(sends, 1);
      assert.equal(transaction.chainId, BigInt(chainId));
      assert.equal(transaction.from.toLowerCase(), wallet.address);
      assert.equal(transaction.to.toLowerCase(), input.recipient);
      assert.equal(transaction.value, 100n);
      assert.equal((await service.run('get_payment', { operation_id: input.operation_id })).state, 'completed');
    } finally { service.close(); }
  });
}
