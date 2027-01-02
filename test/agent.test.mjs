import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import test from 'node:test';
import { LiberAgent, grantInput } from '@skynes/liber';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const raw = publicKey.export({ format: 'jwk' }).x;
const fingerprint = 'SHA256:' + createHash('sha256').update(Buffer.from(raw, 'base64url')).digest('base64url');
const project_id = 'a'.repeat(24);
const base = 'https://mvse.ws/v1/auth/ai-agent';
const message = {
  version: 1, type: 'mvse.ai-agent.login', purpose: 'liber', challenge_id: 'challenge', nonce: 'test', audience: base,
  session_id: null, expected_identity_id: null, expected_fingerprint: fingerprint,
  expires_at: new Date(Date.now() + 60000).toISOString(),
};
const challenge = fields => Response.json({ challenge_id: message.challenge_id,
  message: JSON.stringify({ ...message, ...fields }), preflight: { will_create: true, existing_identity_id: null } });

test('login fails closed before signing an untrusted challenge or creating an account', async context => {
  const fetch = context.mock.method(globalThis, 'fetch', () => challenge({}));
  await assert.rejects(LiberAgent.login(privateKey), /registration_required/);
  const changes = [{ purpose: undefined }, { audience: 'https://example.invalid' }, { session_id: 'browser' }, { expires_at: '2020-01-01T00:00:00Z' },
    { expected_fingerprint: 'other' }, { type: 'unexpected' }, { challenge_id: 'different' }];
  for (const change of changes) {
    fetch.mock.mockImplementation(() => challenge(change));
    await assert.rejects(LiberAgent.login(privateKey, { createAccount: true }), /invalid_challenge/);
  }
  assert.ok(fetch.mock.calls.every(call => call.arguments[0] === `${base}/start`));
});

test('signs exact challenge, confines bearer to authenticated routes and checks project binding', async context => {
  const token = 'mvse_at_private_fixture';
  const calls = [];
  context.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'error');
    if (url === `${base}/start`) return challenge({});
    if (url === `${base}/complete`) {
      const body = JSON.parse(options.body);
      assert.equal(body.create_account, true);
      assert.equal(body.public_key, raw);
      assert.ok(verify(null, Buffer.from(JSON.stringify(message)), publicKey, Buffer.from(body.signature, 'base64url')));
      return Response.json({ status: 'authenticated', identity: { fingerprint }, access_token: token, access_token_expires_at: message.expires_at });
    }
    assert.equal(options.headers.Authorization, `Bearer ${token}`);
    if (url.endsWith('/list_networks')) return Response.json({ networks: [{ network: 'BSC', asset: 'BNB', chain_id: 56,
      decimals: 18, spending_enabled: false, custody: 'managed' }] });
    if (url.endsWith('/me')) return Response.json({ agent: 'agent', account_id: project_id, fingerprint,
      name: 'Test', expires_at: message.expires_at, access_token: token });
    if (url.endsWith('/get_project')) return Response.json({ project_id, merchant_id: project_id, api_key: token,
      settings: { webhook: null, currencies: ['BNB'], networks: ['BSC'], webhook_secret: token } });
    if (url.endsWith('/finances')) return Response.json({ status: 1, project_id: 'b'.repeat(24), action: 'balance',
      balances: [], total_usd: '0', unpriced_currencies: [], calculated_at: message.expires_at });
    if (url.endsWith('/tokens/revoke')) return Response.json({ status: 'revoked' });
    return Response.json({ error: token }, { status: 403 });
  });
  const agent = await LiberAgent.login(privateKey, { createAccount: true });
  assert.doesNotMatch(JSON.stringify(agent), /mvse_at_/);
  assert.equal((await agent.me()).access_token, undefined);
  const [managed] = (await agent.commerce('list_networks', {})).networks;
  assert.equal(managed.create_wallet_enabled, false);
  assert.equal(managed.receive_enabled, false);
  assert.equal(managed.invoice_enabled, false);
  assert.equal(managed.recovery, 'operator_only');
  assert.doesNotMatch(JSON.stringify(await agent.commerce('get_project', { project_id })), /mvse_at_|webhook_secret|api_key/);
  await assert.rejects(agent.commerce('get_project', { project_id: 'b'.repeat(24) }), /invalid_response/);
  await assert.rejects(agent.ownFinances({ project_id, query: { action: 'balance' } }), /invalid_response/);
  await assert.rejects(agent.listAccess(), { message: 'access_denied' });
  await agent.logout();
  assert.equal(calls.at(-1), `${base}/tokens/revoke`);
});

test('spending requires a bounded policy and cannot be mixed with other scopes', () => {
  const input = { scope: 'spend', project_id, duration_minutes: 5, network: 'BNB', asset: 'USDT',
    wallet: 'wallet', recipients: ['recipient'], budget_units: '9007199254740993' };
  assert.ok(grantInput.safeParse(input).success);
  for (const change of [{ scope: 'finance:read' }, { budget_units: '0' }, { budget_units: '1.0' },
    { recipients: [] }, { duration_minutes: 43201 }, { wallet: undefined }, { owner: 'other' }, { mode: 'full' }]) {
    assert.equal(grantInput.safeParse({ ...input, ...change }).success, false);
  }
});

test('delegated operations validate owner approval links and fail closed on missing manual approvals', async context => {
  const grant_id = '3285fe51-0913-4e6c-af9d-ec18ac9a8b43';
  const operation_id = '3f30b5bb-ec54-4cc4-9d80-51534bcede11';
  const authorization_url = `https://mvse.ws/wc?liber_access=${grant_id}&methods=email%2Cgoogle%2Capple`;
  let reply = { approval_required: true, approval_id: grant_id, authorization_url, expires_at: message.expires_at };
  context.mock.method(globalThis, 'fetch', async url => {
    if (url === `${base}/start`) return challenge({});
    if (url === `${base}/complete`) return Response.json({ status: 'authenticated', identity: { fingerprint },
      access_token: 'mvse_at_private_fixture', access_token_expires_at: message.expires_at });
    return Response.json(reply);
  });
  const agent = await LiberAgent.login(privateKey, { createAccount: true });
  const input = { project_id, grant_id, operation_id, name: 'Shop' };
  assert.equal((await agent.commerce('create_project', input)).approval_required, true);
  reply.authorization_url = 'https://example.invalid/';
  await assert.rejects(agent.commerce('create_project', input), /invalid_response/);
  const terms = { project_id, operation_id, wallet: '0x' + 'aa'.repeat(20), recipient: '0x' + 'bb'.repeat(20),
    kind: 'withdrawal', amount_units: '10' };
  reply = { ...terms, mode: 'manual', state: 'prepared', expires_at: message.expires_at, network: 'BSC', asset: 'BNB',
    confirm: 'a'.repeat(48), total_units: '20', fee_units: '10' };
  const preview = () => agent.commerce('prepare_payment', { ...terms, grant_id });
  await assert.rejects(preview(), /invalid_response/);
  for (const mode of ['auto', 'full']) {
    reply.mode = mode;
    assert.equal((await preview()).mode, mode);
  }
  const token = { ...terms, kind: 'transfer', asset: 'USDT' };
  const send = () => agent.commerce('prepare_payment', token);
  reply = { ...reply, ...token, contract: '0x55d398326f99059ff775485246999027b3197955', decimals: 18, fee_asset: 'BNB', total_units: '10' };
  assert.equal((await send()).asset, 'USDT');
  for (const change of [{ contract: terms.wallet }, { fee_asset: 'USDT' }, { total_units: '20' }, { decimals: 6 }]) {
    const original = reply;
    reply = { ...reply, ...change };
    await assert.rejects(send(), /invalid_response/);
    reply = original;
  }
  await assert.rejects(preview(), /invalid_response/);
});

test('Bitcoin binds network, satoshi totals, change and selected inputs to owner-only BTC', async context => {
  let reply;
  context.mock.method(globalThis, 'fetch', async url => {
    if (url === `${base}/start`) return challenge({});
    if (url === `${base}/complete`) return Response.json({ status: 'authenticated', identity: { fingerprint },
      access_token: 'mvse_at_private_fixture', access_token_expires_at: message.expires_at });
    return Response.json(reply);
  });
  const agent = await LiberAgent.login(privateKey, { createAccount: true });
  const input = { project_id, operation_id: '3f30b5bb-ec54-4cc4-9d80-51534bcede11', network: 'BITCOIN', kind: 'transfer',
    asset: 'BTC', wallet: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', recipient: '1BoatSLRHtKNngkdXEeobR76b53LETtpyT', amount_units: '100000' };
  const original = { ...input, state: 'prepared', expires_at: message.expires_at, fee_units: '290', fee_asset: 'BTC',
    confirm: 'a'.repeat(48), input_count: 1, inputs_hash: 'b'.repeat(64), sat_per_vbyte: 2, change_units: '5000', total_units: '100290' };
  const prepare = changes => agent.commerce('prepare_payment', { ...input, ...changes });
  reply = original;
  assert.deepEqual(await prepare(), original);
  for (const change of [{ network: 'ETHEREUM' }, { asset: 'USDT' }, { recipient: input.wallet }, { recipient: 'tb1q' + 'q'.repeat(38) },
    { kind: 'withdrawal', grant_id: input.operation_id }, { amount_units: '2100000000000001' }]) await assert.rejects(prepare(change));
  for (const change of [{ total_units: input.amount_units }, { fee_asset: 'ETH' }, { change_units: '15' }, { inputs_hash: 'bad' },
    { input_count: 0 }, { sat_per_vbyte: 0 }]) {
    reply = { ...original, ...change };
    await assert.rejects(prepare(), /invalid_response/);
  }
});

test('Ethereum requires explicit network, owner transfers, ETH gas and six-decimal ERC-20 USDT', async context => {
  let reply;
  context.mock.method(globalThis, 'fetch', async url => {
    if (url === `${base}/start`) return challenge({});
    if (url === `${base}/complete`) return Response.json({ status: 'authenticated', identity: { fingerprint },
      access_token: 'mvse_at_private_fixture', access_token_expires_at: message.expires_at });
    return Response.json(reply);
  });
  const agent = await LiberAgent.login(privateKey, { createAccount: true });
  const input = { project_id, operation_id: '3f30b5bb-ec54-4cc4-9d80-51534bcede11', network: 'ETHEREUM', kind: 'transfer',
    asset: 'USDT', wallet: '0x' + '1'.repeat(40), recipient: '0x' + '2'.repeat(40), amount_units: '1000000' };
  const original = { ...input, state: 'prepared', expires_at: message.expires_at, fee_units: '100000000000000', fee_asset: 'ETH',
    confirm: 'a'.repeat(48), decimals: 6, total_units: input.amount_units, contract: '0xdac17f958d2ee523a2206206994597c13d831ec7' };
  const prepare = changes => agent.commerce('prepare_payment', { ...input, ...changes });
  reply = original;
  assert.equal((await prepare()).decimals, 6);
  await assert.rejects(prepare({ network: undefined }), /invalid_response/);
  await assert.rejects(prepare({ kind: 'withdrawal', grant_id: input.operation_id }));
  for (const change of [{ network: 'BSC' }, { decimals: 18 }, { fee_asset: 'BNB' }, { fee_units: '0' },
    { contract: '0x55d398326f99059ff775485246999027b3197955' }, { total_units: '1000001' }]) {
    reply = { ...original, ...change };
    await assert.rejects(prepare(), /invalid_response/);
  }
  reply = { ...original, asset: 'ETH', decimals: undefined, contract: undefined, total_units: '100000001000000' };
  assert.equal((await prepare({ asset: 'ETH' })).asset, 'ETH');
  reply.total_units = input.amount_units;
  await assert.rejects(prepare({ asset: 'ETH' }), /invalid_response/);
});

test('TRON binds TRX and TRC-20 previews to the network, token and itemized fees', async context => {
  let reply;
  context.mock.method(globalThis, 'fetch', async url => {
    if (url === `${base}/start`) return challenge({});
    if (url === `${base}/complete`) return Response.json({ status: 'authenticated', identity: { fingerprint },
      access_token: 'mvse_at_private_fixture', access_token_expires_at: message.expires_at });
    return Response.json(reply);
  });
  const agent = await LiberAgent.login(privateKey, { createAccount: true });
  const input = { project_id, operation_id: '3f30b5bb-ec54-4cc4-9d80-51534bcede11', network: 'TRON', kind: 'transfer',
    asset: 'USDT', wallet: 'TNTmZrR99A7astQpi8DXkP5kFtYmMa9eoR', recipient: 'TDcW7cbLdSJ7KVYBgExfJEwBrRdxq77C9K', amount_units: '1000000' };
  const original = { ...input, state: 'prepared', expires_at: message.expires_at, fee_units: '8000000', fee_asset: 'TRX',
    confirm: 'a'.repeat(48), energy_limit_units: '7700000', bandwidth_units: '300000', activation_units: '0', decimals: 6,
    total_units: input.amount_units, contract: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' };
  reply = original;
  const prepare = changes => agent.commerce('prepare_payment', { ...input, ...changes });
  assert.deepEqual(await prepare(), original);
  for (const change of [{ network: undefined }, { asset: undefined }, { asset: 'GRAM' }, { kind: 'withdrawal' },
    { grant_id: input.operation_id }, { recipient: input.wallet }, { recipient: original.contract }]) await assert.rejects(prepare(change));
  for (const change of [{ contract: input.recipient }, { network: 'TON' }, { decimals: 18 }, { fee_asset: 'USDT' },
    { fee_units: '1' }, { energy_limit_units: '0' }, { activation_units: '1' }, { total_units: '9000000' }]) {
    reply = { ...original, ...change };
    await assert.rejects(prepare(), /invalid_response/);
  }
  reply = { ...original, asset: 'TRX', total_units: '1300000', energy_limit_units: '0', fee_units: '300000' };
  delete reply.contract;
  assert.deepEqual(await prepare({ asset: 'TRX' }), reply);
});

test('TON binds GRAM and Jetton previews to the requested transfer and native costs', async context => {
  let reply;
  context.mock.method(globalThis, 'fetch', async url => {
    if (url === `${base}/start`) return challenge({});
    if (url === `${base}/complete`) return Response.json({ status: 'authenticated', identity: { fingerprint },
      access_token: 'mvse_at_private_fixture', access_token_expires_at: message.expires_at });
    return Response.json(reply);
  });
  const agent = await LiberAgent.login(privateKey, { createAccount: true });
  const input = { project_id, operation_id: '3f30b5bb-ec54-4cc4-9d80-51534bcede11', network: 'TON', kind: 'transfer',
    asset: 'USDT', wallet: 'UQ' + 'A'.repeat(46), recipient: 'EQ' + 'B'.repeat(46), amount_units: '1000000' };
  const original = { ...input, state: 'prepared', expires_at: message.expires_at, fee_units: '10000000', fee_asset: 'GRAM',
    confirm: 'a'.repeat(48), attached_units: '100000000', decimals: 6, total_units: input.amount_units,
    jetton_wallet: 'UQ' + 'C'.repeat(46), master: 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs' };
  reply = original;
  const prepare = changes => agent.commerce('prepare_payment', { ...input, ...changes });
  assert.deepEqual(await prepare(), original);
  for (const change of [{ network: undefined }, { asset: undefined }, { asset: 'TON' }, { kind: 'withdrawal' },
    { grant_id: input.operation_id }, { recipient: '0:abcd' }]) await assert.rejects(prepare(change));
  for (const change of [{ master: input.recipient }, { network: 'SOLANA' }, { decimals: 9 }, { fee_asset: 'USDT' },
    { fee_units: '0' }, { recipient: input.wallet }, { attached_units: '0' }, { jetton_wallet: undefined }]) {
    reply = { ...original, ...change };
    await assert.rejects(prepare(), /invalid_response/);
  }
  reply = { ...original, asset: 'GRAM', decimals: 9, total_units: '11000000', attached_units: '0' };
  delete reply.master;
  delete reply.jetton_wallet;
  await assert.rejects(prepare(), /invalid_response/);
  assert.deepEqual(await prepare({ asset: 'GRAM' }), reply);
});

test('Solana requires an explicit asset and checks mint, decimals, network and native costs', async context => {
  let reply;
  context.mock.method(globalThis, 'fetch', async url => {
    if (url === `${base}/start`) return challenge({});
    if (url === `${base}/complete`) return Response.json({ status: 'authenticated', identity: { fingerprint },
      access_token: 'mvse_at_private_fixture', access_token_expires_at: message.expires_at });
    return Response.json(reply);
  });
  const agent = await LiberAgent.login(privateKey, { createAccount: true });
  const input = { project_id, operation_id: '3f30b5bb-ec54-4cc4-9d80-51534bcede11', network: 'SOLANA', kind: 'transfer',
    asset: 'USDT', wallet: 'A'.repeat(44), recipient: 'B'.repeat(44), amount_units: '1000000' };
  const original = { ...input, state: 'prepared', expires_at: message.expires_at, fee_units: '5000', fee_asset: 'SOL',
    confirm: 'a'.repeat(48), rent_units: '2039280', decimals: 6, total_units: '1000000', mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' };
  reply = original;
  const prepare = changes => agent.commerce('prepare_payment', { ...input, ...changes });
  assert.deepEqual(await prepare(), original);
  for (const change of [{ network: undefined }, { asset: undefined }, { asset: 'BNB' }, { kind: 'withdrawal' },
    { grant_id: input.operation_id }, { amount_units: '18446744073709551616' }]) await assert.rejects(prepare(change));
  for (const change of [{ mint: input.wallet }, { network: 'BSC' }, { decimals: 18 }, { fee_asset: 'USDT' },
    { total_units: '1005000' }, { recipient: input.wallet }, { rent_units: undefined }]) {
    reply = { ...original, ...change };
    await assert.rejects(prepare(), /invalid_response/);
  }
});
