import assert from 'node:assert/strict';

const date = '2026-12-21T12:00:00.000Z';
const asset = { currency: 'USDT', net: 'BNB' };
const token = { chainId: 56, symbol: 'USDT', decimals: 18, address: 'demo' };

function finance(query) {
  const base = { status: 1, project_id: 'demo-shop', action: query.action };
  if (query.action === 'balance') return {
    ...base, calculated_at: date, total_usd: '25.01', unpriced_currencies: [],
    balances: [{ ...asset, available: '20.01', hold: '5', total: '25.01', usd: '25.01', source: 'ledger' }],
  };
  if (query.action === 'fees') return {
    ...base, receive: { fiat: null, crypto: null },
    withdrawal: { fiat_card: { percent: '0', fixed: '0' }, crypto: { percent: '0', fixed: null } },
  };
  const rows = {
    transactions: ['10', '15.01'].map((amount, index) => ({
      ...asset, id: `tx-${index}`, date, seq: index + 1, type: 'payment', amount,
      balance_after: index ? '25.01' : '10', invoice_id: `invoice-${index}`, withdrawal_id: null,
    })),
    withdrawals: [{ ...asset, id: 'withdrawal-demo', status: 'pending', amount: '5', created_at: date,
      executed_at: null, rejected_at: null, fee: null, fee_currency: null,
      fee_in_amount_currency: false, tx_hash: null, note: 'do-not-export' }],
    invoices: [{ ...asset, id: 'invoice-0', status: 'paid', amount: '10', created_at: date,
      paid_at: date, paid_currency: 'USDT', paid_amount: '10', fee: '0', credited: '10' }],
  }[query.action];
  const { offset = 0, limit = 100 } = query;
  const items = rows.slice(offset, offset + limit);
  return { ...base, items, limit, offset, total: rows.length,
    next_offset: offset + limit < rows.length ? offset + limit : null };
}

globalThis.fetch = async (url, options) => {
  const target = new URL(url);
  assert.equal(target.origin, 'https://liber.ws');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.get('X-Api-Key'), target.pathname === '/Project' ? 'demo-only' : null);
  assert.equal(options.headers.has('PAYMENT-SIGNATURE'), false);
  const body = options.body && JSON.parse(options.body);
  if (target.pathname === '/Project') return Response.json(finance(body));
  if (target.pathname === '/ConvertPrice') return Response.json({ status: 1, price: Number(body.amount) * 2 });
  if (target.pathname === '/api/lifi/quote') return Response.json({
    tool: 'demo', transactionRequest: { data: 'do-not-export' },
    action: { fromToken: token, toToken: { ...token, symbol: 'USDC' }, fromAmount: target.searchParams.get('fromAmount') },
    estimate: { toAmount: '990', toAmountMin: '980' },
  });
  assert.match(target.pathname, /^\/[a-f0-9]{24}$/);
  return Response.json({ id: target.pathname.slice(1), status: 'unpaid', status_code: 1,
    amount: '10', currency: 'USD', agent: 'do-not-export' }, { status: 402 });
};
