import assert from 'node:assert/strict';
import test from 'node:test';
import { LiberClient } from '@skynes/liber';

const client = new LiberClient({ readApiKey: 'fake-key' });
const invoice_id = 'a'.repeat(24);

test('reject invalid inputs and missing credentials before fetch', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', () => assert.fail());
  for (const input of [
    { action: 'balance', project_id: 'other' }, { action: 'balance', key: 'other' },
    { action: 'withdrawals', status: 'paid' }, { action: 'transactions', limit: 501 },
    { action: 'transactions', from: '2026-10-01T00:00:00Z', to: '2026-09-01T00:00:00Z' },
    { action: 'sendTransaction' },
  ]) await assert.rejects(client.getProjectFinances(input));
  await assert.rejects(new LiberClient().getProjectFinances({ action: 'balance' }), /missing_read_api_key/);
  await assert.rejects(client.checkInvoice({ invoice_id: '../Project' }));
  await assert.rejects(client.convertCurrency({ from: 'USD', to: 'EUR', amount: '-1' }));
  assert.equal(fetch.mock.callCount(), 0);
});

test('sanitize HTTP errors and reject malformed responses', async context => {
  const finance = () => client.getProjectFinances({ action: 'balance' });
  const fetch = context.mock.method(globalThis, 'fetch');
  for (const [code, message] of [[401, 'access_denied'], [429, 'rate_limited'], [500, 'http_500'], [200, 'invalid_response']]) {
    fetch.mock.mockImplementation(() => Response.json({ error: 'secret' }, { status: code }));
    await assert.rejects(finance(), { message });
  }
  fetch.mock.mockImplementation(() => { throw new Error('secret'); });
  await assert.rejects(finance(), { message: 'network_error' });
});

test('invoice polling distinguishes pending, expired and paid without a signature', async context => {
  const fetch = context.mock.method(globalThis, 'fetch');
  for (const [code, status, status_code] of [[202, 'pending', 2], [410, 'expired', -1], [200, 'paid', 100]]) {
    fetch.mock.mockImplementation(() => Response.json({ id: invoice_id, status, status_code,
      currency: 'USD', amount: 3 }, { status: code }));
    assert.equal((await client.checkInvoice({ invoice_id })).paid, code === 200);
  }
  fetch.mock.mockImplementation(() => Response.json({ id: invoice_id, status: 'paid', status_code: 100,
    currency: 'USD', amount: 3 }, { status: 402 }));
  await assert.rejects(client.checkInvoice({ invoice_id }), /invalid_response/);
});

test('HTTP 402 may describe a settled invoice only with the explicit disabled x402 fallback', async context => {
  const body = { id: invoice_id, currency: 'USD', amount: '3', status: 'paid', status_code: 100,
    error: 'x402_unavailable', payment_options: { x402: { enabled: false } } };
  context.mock.method(globalThis, 'fetch', () => Response.json(body, { status: 402 }));
  const result = await client.checkInvoice({ invoice_id });
  assert.equal(result.paid, true);
  assert.equal('payment_options' in result, false);
  body.payment_options.x402.enabled = true;
  await assert.rejects(client.checkInvoice({ invoice_id }), /invalid_response/);
  body.payment_options.x402.enabled = false;
  body.status_code = 2;
  await assert.rejects(client.checkInvoice({ invoice_id }), /invalid_response/);
  body.status = 'pending';
  assert.equal((await client.checkInvoice({ invoice_id })).paid, false);
  body.id = 'b'.repeat(24);
  await assert.rejects(client.checkInvoice({ invoice_id }), /invalid_response/);
});
