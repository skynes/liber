import assert from 'node:assert/strict';
import test from 'node:test';
import { offlineClient } from '../examples/client.mjs';

test('stdio exposes five read-only tools and filters provider results', async context => {
  const client = await offlineClient();
  context.after(() => client.close());
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'check_invoice', 'convert_currency', 'get_project_finances', 'get_rates', 'swap_quote',
  ]);
  for (const tool of tools) {
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.doesNotMatch(JSON.stringify(tool.inputSchema), /api_key|project_id|base_url/i);
  }
  async function call(name, args) {
    const response = await client.callTool({ name, arguments: args });
    assert.ok(!response.isError, response.content[0].text);
    assert.doesNotMatch(JSON.stringify(response), /demo-only|do-not-export|transactionRequest/);
    return response.structuredContent;
  }
  const finance = args => call('get_project_finances', args);
  assert.equal((await finance({ action: 'balance' })).balances[0].available, '20.01');
  assert.equal((await finance({ action: 'fees' })).withdrawal.crypto.percent, '0');
  assert.equal((await finance({ action: 'withdrawals', status: 'pending' })).items[0].amount, '5');
  assert.equal((await finance({ action: 'invoices' })).items[0].credited, '10');
  const first = await finance({ action: 'transactions', limit: 1 });
  assert.equal(first.partial, true);
  const last = await finance({ action: 'transactions', limit: 1, offset: first.next_offset });
  assert.equal(last.next_offset, null);
  assert.equal(last.items[0].amount, '15.01');
  assert.equal((await call('check_invoice', { invoice_id: 'a'.repeat(24) })).paid, false);
  const pair = { from: 'USD', to: 'EUR' };
  assert.equal((await call('get_rates', pair)).result, '2');
  assert.equal((await call('convert_currency', { ...pair, amount: '2.5' })).result, '5');
  const quote = await call('swap_quote', { fromChain: '56', toChain: '56', fromToken: 'USDT',
    toToken: 'USDC', fromAddress: 'demo', fromAmount: '1000' });
  assert.equal(quote.estimate.toAmountMin, '980');
});
