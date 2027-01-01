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
    { recipients: [] }, { duration_minutes: 43201 }, { wallet: undefined }, { owner: 'other' }]) {
    assert.equal(grantInput.safeParse({ ...input, ...change }).success, false);
  }
});
