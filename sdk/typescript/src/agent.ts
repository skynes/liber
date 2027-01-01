import { createHash, createPublicKey, sign, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import { financeInput, financeOutput } from './schemas.js';

export class LiberError extends Error {}

const mvse = 'https://mvse.ws/v1/auth/ai-agent';
const liber = 'https://liber.ws/v1/liber/agent';
const objectId = z.string().regex(/^[a-f0-9]{24}$/);
const address = z.string().regex(/^[a-zA-Z0-9:_-]{3,128}$/);
const symbol = z.string().regex(/^[A-Z0-9_-]{1,24}$/);
const scope = z.enum(['finance:read', 'invoice:create', 'settings:update', 'project:create', 'spend']);
const spending = {
  wallet: address.optional(), network: symbol.optional(), asset: symbol.optional(),
  recipients: z.array(address).min(1).max(10).optional(),
  budget_units: z.string().regex(/^[1-9][0-9]{0,29}$/).optional(),
};
export const grantInput = z.strictObject({
  scope, project_id: objectId, duration_minutes: z.int().min(1).max(43200), ...spending,
}).refine(input => Object.keys(spending).every(key => (input[key as keyof typeof spending] !== undefined) === (input.scope === 'spend')),
  'Only spend requires wallet, network, asset, recipients and budget_units');
export const grantId = z.strictObject({ grant_id: z.uuidv4() });
export const ownInput = z.strictObject({ project_id: objectId, query: financeInput });
export const delegatedInput = ownInput.extend(grantId.shape);
const controlMode = z.enum(['auto', 'manual', 'full']);
const grant = z.object({ ...grantInput.shape, ...grantId.shape, agent: z.string(), fingerprint: z.string(),
  mode: controlMode.default('manual'), parent: z.uuidv4().optional(),
  name: z.string(), status: z.enum(['pending', 'active', 'denied', 'expired', 'revoked', 'consumed', 'executing']),
  expires_at: z.iso.datetime(), remaining_units: z.string().optional() });
const profile = z.object({ agent: z.string(), account_id: objectId, fingerprint: z.string(), name: z.string(),
  expires_at: z.iso.datetime() });

async function request<Schema extends z.ZodType>(schema: Schema, url: string, method: string,
  body?: object, token?: string): Promise<z.output<Schema>> {
  try {
    const response = await fetch(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
    });
    if (!response.ok) {
      if (response.status === 401) throw new LiberError('invalid_agent_session');
      if (response.status === 403) throw new LiberError('access_denied');
      throw new LiberError(response.status === 429 ? 'rate_limited' : `http_${response.status}`);
    }
    const result = schema.safeParse(await response.json());
    if (!result.success) throw new LiberError('invalid_response');
    return result.data;
  } catch (error) {
    if (error instanceof LiberError) throw error;
    throw new LiberError('agent_request_failed');
  }
}

const project = { project_id: objectId, grant_id: z.uuidv4().optional() };
const operation = { operation_id: z.uuidv4() };
const bsc = z.string().regex(/^0x[a-f0-9]{40}$/);
export const commerceTools = {
  list_networks: z.strictObject({}),
  list_merchants: z.strictObject({}),
  list_projects: z.strictObject({ merchant_id: objectId.optional() }),
  get_project: z.strictObject(project),
  create_project: z.strictObject({ ...operation, name: z.string().trim().min(1).max(80), project_id: objectId.optional(),
    grant_id: z.uuidv4().optional() }).refine(value => Boolean(value.project_id) === Boolean(value.grant_id)),
  update_project_settings: z.strictObject({ ...project, currencies: z.array(z.enum(['USD', 'EUR', 'USDT', 'BNB'])).optional(),
    networks: z.array(z.literal('BSC')).max(1).optional(), webhook: z.url().nullable().optional(),
    confirm: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
  create_wallet: z.strictObject({ ...project, ...operation, network: z.literal('BSC'), asset: z.literal('BNB') }),
  list_wallets: z.strictObject(project),
  get_wallet: z.strictObject({ ...project, wallet: bsc }),
  create_invoice: z.strictObject({ ...project, ...operation, order_id: z.string().regex(/^[\w-]{1,80}$/),
    amount: z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,6})?$/), currency: z.enum(['USD', 'EUR', 'USDT', 'BNB']),
    description: z.string().max(180).optional() }),
  get_invoice: z.strictObject({ ...project, invoice_id: objectId }),
  prepare_payment: z.strictObject({ ...project, ...operation, kind: z.enum(['transfer', 'withdrawal']), wallet: bsc,
    recipient: z.string().regex(/^0x[a-fA-F0-9]{40}$/), amount_units: z.string().regex(/^[1-9]\d{0,28}$/) }),
  execute_payment: z.strictObject({ ...operation, confirm: z.string().regex(/^[a-f0-9]{48}$/) }),
  get_payment: z.strictObject(operation),
};
export type CommerceAction = keyof typeof commerceTools;

const card = z.object({ project_id: objectId, merchant_id: objectId, name: z.string().optional() });
const network = { network: z.literal('BSC'), asset: z.literal('BNB') };
const managed = { ...network, owner: objectId, address: bsc };
const units = z.string().regex(/^\d+$/);
const terms = z.object({ ...operation, ...network, project_id: objectId, kind: z.enum(['transfer', 'withdrawal']),
  wallet: bsc, recipient: z.string().regex(/^0x[a-fA-F0-9]{40}$/), amount_units: units, fee_units: units, total_units: units });
const state = { state: z.enum(['prepared', 'reserving', 'review', 'unknown', 'submitted', 'completed', 'failed', 'denied', 'revoked', 'expired']),
  hash: z.string().regex(/^0x[a-f0-9]{64}$/).optional() };
const payment = terms.extend({ ...state, confirm: z.string().regex(/^[a-f0-9]{48}$/), expires_at: z.iso.datetime(),
  mode: controlMode.optional(), approval_id: z.uuidv4().optional(), authorization_url: z.url().optional() }).refine(value => {
  if (BigInt(value.amount_units) + BigInt(value.fee_units) !== BigInt(value.total_units)) return false;
  if (value.kind === 'transfer') return !value.authorization_url && !value.approval_id;
  if (!value.authorization_url && !value.approval_id) return value.mode === 'auto' || value.mode === 'full';
  return value.approval_id && value.authorization_url === `https://mvse.ws/wc?liber_access=${value.approval_id}&methods=email%2Cgoogle%2Capple`;
});
const settings = z.object({ currencies: z.array(symbol), networks: z.array(symbol), webhook: z.literal('configured').nullable() });
const changes = z.object({ 'settings.agentCurrencies': z.array(symbol).optional(), 'settings.agentNetworks': z.array(symbol).optional(),
  'settings.webhook': z.url().nullable().optional() });
const approval = z.strictObject({ approval_required: z.literal(true), approval_id: z.uuidv4(),
  authorization_url: z.url(), expires_at: z.iso.datetime() }).refine(value =>
  value.authorization_url === `https://mvse.ws/wc?liber_access=${value.approval_id}&methods=email%2Cgoogle%2Capple`);
const commerceOutput = {
  list_networks: z.object({ networks: z.array(z.object({ ...network, chain_id: z.literal(56), decimals: z.literal(18),
    create_wallet_enabled: z.boolean().default(false), receive_enabled: z.boolean().default(false),
    invoice_enabled: z.boolean().default(false), spending_enabled: z.boolean(), custody: z.literal('managed'),
    recovery: z.literal('operator_only').default('operator_only') })) }),
  list_merchants: z.object({ merchants: z.array(objectId), partial: z.boolean() }),
  list_projects: z.object({ projects: z.array(card), partial: z.boolean() }),
  get_project: card.extend({ settings }), create_project: z.union([approval, card]),
  update_project_settings: z.union([approval, z.object({ applied: z.literal(true), changes }), z.object({ before: settings, changes, confirm: z.string() })]),
  create_wallet: z.union([approval, z.object({ ...managed, project_id: objectId })]),
  list_wallets: z.object({ owner: objectId, wallets: z.array(z.object({ address: z.string(), asset: z.string(),
    network: z.string(), cached_balance: z.string() })) }),
  get_wallet: z.object({ ...managed, balance_units: units, history: z.array(z.object({ terms, ...state })) }),
  create_invoice: z.union([approval, z.object({ ...network, invoice_id: objectId, address: bsc, amount_units: units, order_id: z.string(),
    expires_at: z.iso.datetime(), url: z.url() }).refine(value => value.url === `https://liber.ws/${value.invoice_id}`)]),
  get_invoice: z.object({ project_id: objectId, id: objectId, status: z.string(), status_code: z.int(), amount: z.string().nullable(),
    currency: z.string(), external_tag: z.string().nullable(), paid_amount: z.string().nullable(), paid_currency: z.string().nullable(),
    credited: z.string().nullable(), fee: z.string().nullable(), tx_hash: z.string().nullable(), webhook: z.string().nullable(),
    expired: z.boolean(), observation: z.string().nullable() }),
  prepare_payment: payment, execute_payment: payment, get_payment: payment,
} satisfies Record<CommerceAction, z.ZodType>;

export class LiberAgent {
  readonly #token: string;

  private constructor(token: string, readonly expiresAt: number) {
    this.#token = token;
  }

  static async login(key: KeyObject, options: { createAccount?: boolean; name?: string } = {}) {
    if (key.type !== 'private' || key.asymmetricKeyType !== 'ed25519') throw new LiberError('ed25519_required');
    const public_key = createPublicKey(key).export({ format: 'jwk' }).x!;
    const fingerprint = 'SHA256:' + createHash('sha256').update(Buffer.from(public_key, 'base64url')).digest('base64url');
    const identity = { public_key, public_key_format: 'raw-base64url' };
    const challenge = await request(z.object({ challenge_id: z.string(), message: z.string(),
      preflight: z.object({ will_create: z.boolean(), existing_identity_id: z.string().nullable() }) }),
      `${mvse}/start`, 'POST', { ...identity, purpose: 'liber' });
    let payload: unknown;
    try { payload = JSON.parse(challenge.message); } catch { throw new LiberError('invalid_challenge'); }
    const parsed = z.object({ version: z.literal(1), type: z.literal('mvse.ai-agent.login'), purpose: z.literal('liber'),
      challenge_id: z.literal(challenge.challenge_id), nonce: z.string().min(1), audience: z.literal(mvse),
      session_id: z.null(), expected_fingerprint: z.literal(fingerprint),
      expected_identity_id: z.literal(challenge.preflight.existing_identity_id), expires_at: z.iso.datetime(),
    }).strict().safeParse(payload);
    if (!parsed.success || Date.parse(parsed.data.expires_at) <= Date.now()) throw new LiberError('invalid_challenge');
    if (challenge.preflight.will_create && !options.createAccount) throw new LiberError('registration_required');
    const response = await request(z.object({ status: z.literal('authenticated'), access_token_expires_at: z.iso.datetime(),
      identity: z.object({ fingerprint: z.literal(fingerprint) }), access_token: z.string().regex(/^mvse_at_[\w-]+$/) }),
      `${mvse}/complete`, 'POST', { ...identity, challenge_id: challenge.challenge_id,
        signature: sign(null, Buffer.from(challenge.message), key).toString('base64url'),
        ...(challenge.preflight.will_create ? { create_account: true, name: options.name || 'Liber agent' } : {}) });
    return new LiberAgent(response.access_token, Date.parse(response.access_token_expires_at));
  }

  me() {
    return request(profile, `${liber}/me`, 'GET', undefined, this.#token);
  }

  async commerce<Action extends CommerceAction>(action: Action, input: z.input<typeof commerceTools[Action]>) {
    if (!Object.hasOwn(commerceTools, action)) throw new LiberError('invalid_action');
    const data = commerceTools[action].parse(input);
    const result = await request(commerceOutput[action], `${liber}/${action}`, 'POST', data, this.#token);
    if (!result || typeof result !== 'object') throw new LiberError('invalid_response');
    for (const key of ['project_id', 'invoice_id', 'operation_id', 'order_id', 'recipient', 'amount_units', 'wallet', 'kind'] as const) {
      if (action === 'create_project' && key === 'project_id') continue;
      const field = key === 'invoice_id' ? 'id' : key === 'wallet' && action === 'get_wallet' ? 'address' : key;
      if (key in data && field in result && Reflect.get(data, key) !== Reflect.get(result, field)) throw new LiberError('invalid_response');
    }
    return result as z.output<typeof commerceOutput[Action]>;
  }

  async requestAccess(input: z.input<typeof grantInput>) {
    const result = await request(grant, `${liber}/grants`, 'POST', grantInput.parse(input), this.#token);
    const url = new URL('/wc', mvse);
    url.searchParams.set('liber_access', result.grant_id);
    url.searchParams.set('methods', 'email,google,apple');
    return { ...result, authorization_url: url.href };
  }

  listAccess() {
    return request(z.object({ grants: z.array(grant) }), `${liber}/grants`, 'GET', undefined, this.#token);
  }

  getAccess(input: z.input<typeof grantId>) {
    return request(grant, `${liber}/grants/${grantId.parse(input).grant_id}`, 'GET', undefined, this.#token);
  }

  revokeAccess(input: z.input<typeof grantId>) {
    return request(grant, `${liber}/grants/${grantId.parse(input).grant_id}`, 'DELETE', undefined, this.#token);
  }

  async finances(input: z.input<typeof delegatedInput>) {
    const { project_id, grant_id, query } = delegatedInput.parse(input);
    const result = await request(financeOutput, `${liber}/finances`, 'POST', { ...query, project_id, grant_id }, this.#token);
    if (result.project_id !== project_id) throw new LiberError('invalid_response');
    return financePage(query, result);
  }

  async ownFinances(input: z.input<typeof ownInput>) {
    const { project_id, query } = ownInput.parse(input);
    const result = await request(financeOutput, `${liber}/own/finances`, 'POST', { ...query, project_id }, this.#token);
    if (result.project_id !== project_id) throw new LiberError('invalid_response');
    return financePage(query, result);
  }

  async logout() {
    return request(z.object({ status: z.literal('revoked') }), `${mvse}/tokens/revoke`, 'POST', {}, this.#token);
  }
}

export function financePage(query: z.output<typeof financeInput>, result: z.output<typeof financeOutput>) {
  if (result.action !== query.action) throw new LiberError('invalid_response');
  if ('items' in result) {
    if (result.offset !== (query.offset ?? 0) || result.items.length > (query.limit ?? 100) ||
        (result.next_offset !== null && result.next_offset <= result.offset)) {
      throw new LiberError('invalid_response');
    }
    return { ...result, partial: result.offset > 0 || result.next_offset !== null };
  }
  return result;
}
