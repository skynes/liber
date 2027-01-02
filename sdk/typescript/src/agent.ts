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
        ...(url === `${liber}/list_networks` ? { 'X-Liber-Solana': '1', 'X-Liber-Ton': '1', 'X-Liber-Tron': '1', 'X-Liber-Ethereum': '1', 'X-Liber-Bitcoin': '1' } : {}),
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
const sol = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
const mint = z.literal('Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB');
const ton = z.string().regex(/^UQ[\w-]{46}$/);
const tonRecipient = z.string().regex(/^(?:EQ|UQ)[\w-]{46}$/);
const master = z.literal('EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs');
const tron = z.string().regex(/^T[1-9A-HJ-NP-Za-km-z]{33}$/);
const trc20 = z.literal('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
const btc = z.string().regex(/^bc1q[023456789acdefghjklmnpqrstuvwxyz]{38}$/);
const btcRecipient = z.string().regex(/^(?:[13][1-9A-HJ-NP-Za-km-z]{25,34}|bc1q[023456789acdefghjklmnpqrstuvwxyz]{38}|bc1[qp][023456789acdefghjklmnpqrstuvwxyz]{58})$/);
const chains = z.enum(['BSC', 'SOLANA', 'TON', 'TRON', 'ETHEREUM', 'BITCOIN']);
export const commerceTools = {
  list_networks: z.strictObject({}),
  list_merchants: z.strictObject({}),
  list_projects: z.strictObject({ merchant_id: objectId.optional() }),
  get_project: z.strictObject(project),
  create_project: z.strictObject({ ...operation, name: z.string().trim().min(1).max(80), project_id: objectId.optional(),
    grant_id: z.uuidv4().optional() }).refine(value => Boolean(value.project_id) === Boolean(value.grant_id)),
  update_project_settings: z.strictObject({ ...project, currencies: z.array(z.enum(['USD', 'EUR', 'USDT', 'BNB'])).optional(),
    networks: z.array(chains).max(6).optional(), webhook: z.url().nullable().optional(),
    confirm: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
  create_wallet: z.strictObject({ ...project, ...operation, network: chains, asset: z.enum(['BNB', 'SOL', 'GRAM', 'TRX', 'ETH', 'BTC']) })
    .refine(value => value.network === 'BSC' ? value.asset === 'BNB' : !value.grant_id &&
      value.asset === ({ BITCOIN: 'BTC', ETHEREUM: 'ETH', TON: 'GRAM', TRON: 'TRX', SOLANA: 'SOL' })[value.network]),
  list_wallets: z.strictObject(project),
  get_wallet: z.strictObject({ ...project, wallet: z.union([bsc, sol, ton, tron, btc]), include_usdt: z.boolean().optional() }),
  create_invoice: z.strictObject({ ...project, ...operation, order_id: z.string().regex(/^[\w-]{1,80}$/),
    amount: z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,6})?$/), currency: z.enum(['USD', 'EUR', 'USDT', 'BNB']),
    description: z.string().max(180).optional() }),
  get_invoice: z.strictObject({ ...project, invoice_id: objectId }),
  prepare_payment: z.strictObject({ ...project, ...operation, kind: z.enum(['transfer', 'withdrawal']), wallet: z.union([bsc, sol, ton, tron, btc]),
    network: chains.optional(), asset: z.enum(['BNB', 'USDT', 'SOL', 'GRAM', 'TRX', 'ETH', 'BTC']).optional(),
    recipient: z.union([z.string().regex(/^0x[a-fA-F0-9]{40}$/), sol, tonRecipient, tron, btcRecipient]), amount_units: z.string().regex(/^[1-9]\d{0,28}$/) })
    .refine(value => {
      if (!value.network || value.network === 'BSC') return value.wallet.startsWith('0x') && value.recipient.startsWith('0x') &&
        (!value.asset || value.asset === 'BNB' || value.asset === 'USDT');
      if (value.network === 'BITCOIN') return value.kind === 'transfer' && !value.grant_id && value.asset === 'BTC' &&
        btc.safeParse(value.wallet).success && btcRecipient.safeParse(value.recipient).success && value.wallet !== value.recipient &&
        /^\d+$/.test(value.amount_units) && BigInt(value.amount_units) <= 2100000000000000n;
      if (value.network === 'ETHEREUM') return value.kind === 'transfer' && !value.grant_id &&
        (value.asset === 'ETH' || value.asset === 'USDT') && bsc.safeParse(value.wallet).success &&
        /^0x[a-fA-F0-9]{40}$/.test(value.recipient) && value.recipient.toLowerCase() !== value.wallet &&
        !/^0x0{40}$/.test(value.recipient) && value.recipient.toLowerCase() !== erc20.contract.value;
      if (value.kind !== 'transfer' || value.grant_id || value.amount_units.length > 20) return false;
      if (value.network === 'TRON') return tron.safeParse(value.wallet).success && tron.safeParse(value.recipient).success &&
        value.wallet !== value.recipient && value.recipient !== trc20.value && (value.asset === 'USDT' ||
          (value.asset === 'TRX' && /^\d+$/.test(value.amount_units) && BigInt(value.amount_units) <= BigInt(Number.MAX_SAFE_INTEGER)));
      if (value.network === 'TON') return ton.safeParse(value.wallet).success && tonRecipient.safeParse(value.recipient).success &&
        (value.asset === 'GRAM' || value.asset === 'USDT');
      return sol.safeParse(value.wallet).success && sol.safeParse(value.recipient).success && (value.asset === 'SOL' || value.asset === 'USDT') &&
        /^\d+$/.test(value.amount_units) && BigInt(value.amount_units) < 2n ** 64n;
    }),
  execute_payment: z.strictObject({ ...operation, confirm: z.string().regex(/^[a-f0-9]{48}$/) }),
  get_payment: z.strictObject(operation),
};
export type CommerceAction = keyof typeof commerceTools;

const card = z.object({ project_id: objectId, merchant_id: objectId, name: z.string().optional() });
const network = { network: z.literal('BSC'), asset: z.literal('BNB') };
const managed = { ...network, owner: objectId, address: bsc };
const units = z.string().regex(/^\d+$/);
const usdt = { contract: z.literal('0x55d398326f99059ff775485246999027b3197955'), decimals: z.literal(18) };
const terms = z.object({ ...operation, ...network, asset: z.enum(['BNB', 'USDT']), project_id: objectId, kind: z.enum(['transfer', 'withdrawal']),
  contract: usdt.contract.optional(), decimals: usdt.decimals.optional(), fee_asset: z.literal('BNB').optional(),
  wallet: bsc, recipient: z.string().regex(/^0x[a-fA-F0-9]{40}$/), amount_units: units, fee_units: units, total_units: units });
const state = { state: z.enum(['prepared', 'reserving', 'review', 'unknown', 'submitted', 'completed', 'failed', 'denied', 'revoked', 'expired']),
  hash: z.string().regex(/^0x[a-f0-9]{64}$/).optional() };
const bscPayment = terms.extend({ ...state, confirm: z.string().regex(/^[a-f0-9]{48}$/), expires_at: z.iso.datetime(),
  mode: controlMode.optional(), approval_id: z.uuidv4().optional(), authorization_url: z.url().optional() }).refine(value => {
  if (value.asset === 'USDT') {
    if (!value.contract || value.decimals !== 18 || value.fee_asset !== 'BNB' || value.kind !== 'transfer' ||
        value.amount_units !== value.total_units || BigInt(value.fee_units) === 0n) return false;
  } else if (value.contract || BigInt(value.amount_units) + BigInt(value.fee_units) !== BigInt(value.total_units)) return false;
  if (value.kind === 'transfer') return !value.authorization_url && !value.approval_id;
  if (!value.authorization_url && !value.approval_id) return value.mode === 'auto' || value.mode === 'full';
  return value.approval_id && value.authorization_url === `https://mvse.ws/wc?liber_access=${value.approval_id}&methods=email%2Cgoogle%2Capple`;
});
const solManaged = { network: z.literal('SOLANA'), asset: z.literal('SOL'), owner: objectId, address: sol };
const solState = { state: state.state, hash: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/).optional() };
const solTerms = z.object({ ...operation, project_id: objectId, network: z.literal('SOLANA'), kind: z.literal('transfer'),
  asset: z.enum(['SOL', 'USDT']), wallet: sol, recipient: sol, amount_units: units, total_units: units, fee_units: units,
  fee_asset: z.literal('SOL'), rent_units: units, decimals: z.union([z.literal(6), z.literal(9)]), mint: mint.optional() });
const solPayment = solTerms.extend({ ...solState, confirm: z.string().regex(/^[a-f0-9]{48}$/), expires_at: z.iso.datetime(),
  approval_id: z.never().optional(), authorization_url: z.never().optional() }).refine(value =>
  BigInt(value.fee_units) > 0n && BigInt(value.amount_units) > 0n && (value.asset === 'USDT'
    ? value.decimals === 6 && value.mint && value.total_units === value.amount_units
    : value.decimals === 9 && !value.mint && value.rent_units === '0' && BigInt(value.total_units) === BigInt(value.amount_units) + BigInt(value.fee_units)));
const tonManaged = { network: z.literal('TON'), asset: z.literal('GRAM'), owner: objectId, address: ton };
const tonHash = z.string().regex(/^[a-f0-9]{64}$/).optional();
const tonState = { state: state.state, hash: tonHash, transaction_hash: tonHash };
const tonTerms = z.object({ ...operation, project_id: objectId, network: z.literal('TON'), kind: z.literal('transfer'),
  asset: z.enum(['GRAM', 'USDT']), wallet: ton, recipient: tonRecipient, amount_units: units, total_units: units, fee_units: units,
  fee_asset: z.literal('GRAM'), attached_units: units, decimals: z.union([z.literal(6), z.literal(9)]),
  master: master.optional(), jetton_wallet: ton.optional() });
const tonPayment = tonTerms.extend({ ...tonState, confirm: z.string().regex(/^[a-f0-9]{48}$/), expires_at: z.iso.datetime(),
  approval_id: z.never().optional(), authorization_url: z.never().optional() }).refine(value =>
  value.fee_units === '10000000' && BigInt(value.amount_units) > 0n && (value.asset === 'USDT'
    ? value.decimals === 6 && value.master && value.jetton_wallet && value.attached_units === '100000000' && value.total_units === value.amount_units
    : value.decimals === 9 && !value.master && !value.jetton_wallet && value.attached_units === '0' &&
      BigInt(value.total_units) === BigInt(value.amount_units) + BigInt(value.fee_units)));
const btcNetwork = { network: z.literal('BITCOIN'), asset: z.literal('BTC') };
const btcManaged = { ...btcNetwork, owner: objectId, address: btc };
const btcState = { state: state.state, hash: z.string().regex(/^[a-f0-9]{64}$/).optional() };
const btcTerms = z.object({ ...operation, ...btcNetwork, project_id: objectId, kind: z.literal('transfer'), wallet: btc,
  recipient: btcRecipient, amount_units: units, total_units: units, fee_units: units, fee_asset: z.literal('BTC'), change_units: units,
  input_count: z.int().min(1).max(250), inputs_hash: z.string().regex(/^[a-f0-9]{64}$/), sat_per_vbyte: z.int().positive().max(5000)
}).refine(value => value.wallet !== value.recipient && BigInt(value.amount_units) > 0n && BigInt(value.fee_units) > 0n &&
  BigInt(value.amount_units) + BigInt(value.fee_units) === BigInt(value.total_units) &&
  BigInt(value.total_units) + BigInt(value.change_units) <= 2100000000000000n &&
  (value.change_units === '0' || BigInt(value.change_units) >= 294n));
const btcPayment = btcTerms.safeExtend({ ...btcState, confirm: z.string().regex(/^[a-f0-9]{48}$/), expires_at: z.iso.datetime() });
const ethNetwork = { network: z.literal('ETHEREUM'), asset: z.literal('ETH') };
const ethManaged = { ...ethNetwork, owner: objectId, address: bsc };
const erc20 = { contract: z.literal('0xdac17f958d2ee523a2206206994597c13d831ec7'), decimals: z.literal(6) };
const ethTerms = z.object({ ...operation, project_id: objectId, network: ethNetwork.network, kind: z.literal('transfer'),
  asset: z.enum(['ETH', 'USDT']), wallet: bsc, recipient: z.string().regex(/^0x[a-fA-F0-9]{40}$/),
  amount_units: units, total_units: units, fee_units: units, fee_asset: z.literal('ETH').optional(),
  contract: erc20.contract.optional(), decimals: erc20.decimals.optional() }).refine(value =>
    BigInt(value.fee_units) > 0n && (value.asset === 'USDT' ? value.contract && value.decimals === 6 &&
      value.fee_asset === 'ETH' && value.amount_units === value.total_units : !value.contract && !value.decimals &&
      BigInt(value.amount_units) + BigInt(value.fee_units) === BigInt(value.total_units)));
const ethPayment = ethTerms.safeExtend({ ...state, confirm: z.string().regex(/^[a-f0-9]{48}$/), expires_at: z.iso.datetime() });
const tronManaged = { network: z.literal('TRON'), asset: z.literal('TRX'), owner: objectId, address: tron };
const tronState = { state: state.state, hash: z.string().regex(/^[a-f0-9]{64}$/).optional() };
const tronTerms = z.object({ ...operation, project_id: objectId, network: z.literal('TRON'), kind: z.literal('transfer'),
  asset: z.enum(['TRX', 'USDT']), wallet: tron, recipient: tron, amount_units: units, total_units: units, fee_units: units,
  fee_asset: z.literal('TRX'), decimals: z.literal(6), energy_limit_units: units, bandwidth_units: units, activation_units: units,
  contract: trc20.optional() });
const tronPayment = tronTerms.extend({ ...tronState, confirm: z.string().regex(/^[a-f0-9]{48}$/), expires_at: z.iso.datetime(),
  approval_id: z.never().optional(), authorization_url: z.never().optional() }).refine(value =>
  BigInt(value.amount_units) > 0n && BigInt(value.fee_units) > 0n && value.wallet !== value.recipient && value.recipient !== trc20.value &&
  BigInt(value.fee_units) === BigInt(value.energy_limit_units) + BigInt(value.bandwidth_units) + BigInt(value.activation_units) &&
  (value.asset === 'USDT' ? value.contract && value.activation_units === '0' && BigInt(value.energy_limit_units) > 0n &&
    BigInt(value.bandwidth_units) > 0n && value.total_units === value.amount_units : !value.contract && value.energy_limit_units === '0' &&
    BigInt(value.total_units) === BigInt(value.amount_units) + BigInt(value.fee_units)));
const payment = z.union([bscPayment, solPayment, tonPayment, tronPayment, ethPayment, btcPayment]);
const settings = z.object({ currencies: z.array(symbol), networks: z.array(symbol), webhook: z.literal('configured').nullable() });
const changes = z.object({ 'settings.agentCurrencies': z.array(symbol).optional(), 'settings.agentNetworks': z.array(symbol).optional(),
  'settings.webhook': z.url().nullable().optional() });
const approval = z.strictObject({ approval_required: z.literal(true), approval_id: z.uuidv4(),
  authorization_url: z.url(), expires_at: z.iso.datetime() }).refine(value =>
  value.authorization_url === `https://mvse.ws/wc?liber_access=${value.approval_id}&methods=email%2Cgoogle%2Capple`);
const commerceOutput = {
  list_networks: z.object({ networks: z.array(z.union([z.object({ ...network, chain_id: z.literal(56), decimals: z.literal(18),
    usdt: z.object({ ...usdt, fee_asset: z.literal('BNB'), spending_enabled: z.boolean() }).optional(),
    create_wallet_enabled: z.boolean().default(false), receive_enabled: z.boolean().default(false),
    invoice_enabled: z.boolean().default(false), spending_enabled: z.boolean(), custody: z.literal('managed'),
    recovery: z.literal('operator_only').default('operator_only') }), z.object({ network: z.literal('SOLANA'), asset: z.literal('SOL'),
    genesis: z.literal('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'), decimals: z.literal(9), custody: z.literal('managed'),
    recovery: z.literal('operator_only').default('operator_only'), invoice_enabled: z.literal(false), create_wallet_enabled: z.boolean(),
    receive_enabled: z.boolean(), spending_enabled: z.boolean(), usdt: z.object({ mint, decimals: z.literal(6), fee_asset: z.literal('SOL'), spending_enabled: z.boolean() }) }),
    z.object({ network: z.literal('TON'), asset: z.literal('GRAM'), global_id: z.literal(-239), wallet_version: z.literal('V5R1'),
      decimals: z.literal(9), custody: z.literal('managed'), recovery: z.literal('operator_only').default('operator_only'),
      invoice_enabled: z.literal(false), create_wallet_enabled: z.boolean(), receive_enabled: z.boolean(), spending_enabled: z.boolean(),
      usdt: z.object({ master, decimals: z.literal(6), fee_asset: z.literal('GRAM'), spending_enabled: z.boolean() }) }),
    z.object({ ...btcNetwork, decimals: z.literal(8), custody: z.literal('managed'), confirmations: z.literal(6),
      genesis: z.literal('000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f'), invoice_enabled: z.literal(false),
      create_wallet_enabled: z.boolean(), receive_enabled: z.boolean(), spending_enabled: z.boolean() }),
    z.object({ ...ethNetwork, chain_id: z.literal(1), decimals: z.literal(18), custody: z.literal('managed'),
      invoice_enabled: z.literal(false), create_wallet_enabled: z.boolean(), receive_enabled: z.boolean(), spending_enabled: z.boolean(),
      usdt: z.object({ ...erc20, fee_asset: z.literal('ETH'), spending_enabled: z.boolean() }) }),
    z.object({ network: z.literal('TRON'), asset: z.literal('TRX'), decimals: z.literal(6), custody: z.literal('managed'),
      genesis: z.literal('00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc'), invoice_enabled: z.literal(false),
      create_wallet_enabled: z.boolean(), receive_enabled: z.boolean(), spending_enabled: z.boolean(),
      usdt: z.object({ contract: trc20, decimals: z.literal(6), fee_asset: z.literal('TRX'), spending_enabled: z.boolean() }) })])) }),
  list_merchants: z.object({ merchants: z.array(objectId), partial: z.boolean() }),
  list_projects: z.object({ projects: z.array(card), partial: z.boolean() }),
  get_project: card.extend({ settings }), create_project: z.union([approval, card]),
  update_project_settings: z.union([approval, z.object({ applied: z.literal(true), changes }), z.object({ before: settings, changes, confirm: z.string() })]),
  create_wallet: z.union([approval, z.object({ ...managed, project_id: objectId }), z.object({ ...solManaged, project_id: objectId }),
    z.object({ ...tonManaged, project_id: objectId }), z.object({ ...tronManaged, project_id: objectId }),
    z.object({ ...ethManaged, project_id: objectId }), z.object({ ...btcManaged, project_id: objectId })]),
  list_wallets: z.object({ owner: objectId, wallets: z.array(z.object({ address: z.string(), asset: z.string(),
    network: z.string(), cached_balance: z.string() })) }),
  get_wallet: z.union([z.object({ ...btcManaged, balance_units: units, history: z.array(z.object({ terms: btcTerms, ...btcState })) }),
    z.object({ ...ethManaged, balance_units: units, usdt: z.object({ ...erc20, balance_units: units }).optional(),
    history: z.array(z.object({ terms: ethTerms, ...state })) }), z.object({ ...managed, balance_units: units, usdt: z.object({ ...usdt, balance_units: units }).optional(),
    history: z.array(z.object({ terms, ...state })) }), z.object({ ...solManaged, balance_units: units,
    usdt: z.object({ mint, decimals: z.literal(6), account: sol, balance_units: units }).optional(),
    history: z.array(z.object({ terms: solTerms, ...solState })) }), z.object({ ...tonManaged, balance_units: units,
    usdt: z.object({ master, decimals: z.literal(6), account: ton, balance_units: units }).optional(),
    history: z.array(z.object({ terms: tonTerms, ...tonState })) }), z.object({ ...tronManaged, balance_units: units, active: z.boolean(),
    usdt: z.object({ contract: trc20, decimals: z.literal(6), balance_units: units }).optional(),
    history: z.array(z.object({ terms: tronTerms, ...tronState })) })]),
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
    if (action === 'prepare_payment' && 'asset' in data && data.asset === 'USDT' &&
        (!('kind' in data) || data.kind !== 'transfer' || 'grant_id' in data)) throw new LiberError('invalid_request');
    const result = await request(commerceOutput[action], `${liber}/${action}`, 'POST', data, this.#token);
    if (!result || typeof result !== 'object') throw new LiberError('invalid_response');
    if (action === 'prepare_payment' && (Reflect.get(result, 'asset') !== (Reflect.get(data, 'asset') ?? 'BNB') ||
        Reflect.get(result, 'network') !== (Reflect.get(data, 'network') ?? 'BSC'))) throw new LiberError('invalid_response');
    for (const key of ['project_id', 'invoice_id', 'operation_id', 'order_id', 'recipient', 'amount_units', 'wallet', 'kind', 'network', 'asset'] as const) {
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
