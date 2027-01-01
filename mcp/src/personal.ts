import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { LiberError } from '@skynes/liber';

const chains = { BSC: { asset: 'BNB', chain_id: 56 }, ETHEREUM: { asset: 'ETH', chain_id: 1 } } as const;
const network = z.enum(['BSC', 'ETHEREUM']);
type Network = z.output<typeof network>;
const operation = { operation_id: z.uuidv4() };
const address = z.string().regex(/^0x[a-f0-9]{40}$/);
const units = z.string().regex(/^[1-9]\d{0,28}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const transactionHash = z.string().regex(/^0x[a-f0-9]{64}$/);
const endpoint = z.url().refine(value => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
});
const configuration = z.strictObject({ directory: z.string().refine(isAbsolute),
  rpc: z.strictObject({ BSC: endpoint.optional(), ETHEREUM: endpoint.optional() }),
  allow_broadcast: z.boolean().default(false) });
export const personalTools = {
  list_networks: z.strictObject({}),
  create_wallet: z.strictObject({ network, ...operation }),
  list_wallets: z.strictObject({}),
  get_wallet: z.strictObject({ network }),
  check_transfer: z.strictObject({ network, hash: transactionHash, amount_units: units }),
  prepare_payment: z.strictObject({ network, ...operation, recipient: address, amount_units: units }),
  execute_payment: z.strictObject({ ...operation, confirm: digest }),
  get_payment: z.strictObject(operation),
};
type Action = keyof typeof personalTools;
type Saved = { network: Network; address: string; encrypted: string; shown: number; operation_id: string };
type Terms = z.output<typeof personalTools.prepare_payment> & { wallet: string; chain_id: number; asset: string;
  nonce: number; gas_price: string; fee_units: string; total_units: string; expires_at: string };
type Payment = { terms: string; state: string; hash: string | null };
function requireThat(value: unknown, error: string): asserts value {
  if (!value) throw new LiberError(error);
}
function quantity(value: unknown) {
  requireThat(typeof value === 'string' && /^0x(?:0|[1-9a-f][a-f0-9]{0,63})$/i.test(value), 'invalid_rpc_quantity');
  return BigInt(value);
}

export function openPersonal(path: string) {
  const password = process.env.LIBER_PERSONAL_PASSWORD;
  requireThat(isAbsolute(path) && password && password.length >= 32, 'personal_configuration_required');
  const config = configuration.parse(JSON.parse(readFileSync(path, 'utf8')));
  const directory = lstatSync(config.directory);
  requireThat(directory.isDirectory() && (!process.getuid || (directory.uid === process.getuid() && !(directory.mode & 0o077))), 'private_directory_required');
  const networks = network.options.filter(name => config.rpc[name]);
  requireThat(networks.length, 'rpc_required');
  const ethers = createRequire(import.meta.url)('ethers');
  requireThat(/^6\./.test(ethers.version), 'ethers_v6_required');
  const database = join(config.directory, 'personal.sqlite');
  const stat = lstatSync(database, { throwIfNoEntry: false });
  const marker = join(config.directory, 'personal.initialized');
  const initialized = lstatSync(marker, { throwIfNoEntry: false });
  requireThat(!initialized || (initialized.isFile() && stat?.size), 'restore_wallet_database');
  requireThat(!stat || (stat.isFile() && stat.nlink === 1), 'invalid_wallet_database');
  const db = new DatabaseSync(database);
  db.exec(`PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS wallets(network TEXT PRIMARY KEY, address TEXT UNIQUE, encrypted TEXT, shown INTEGER DEFAULT 0, operation_id TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS payments(operation_id TEXT PRIMARY KEY, network TEXT, terms TEXT, state TEXT, hash TEXT UNIQUE);
    CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON payments(network) WHERE state IN ('unknown','submitted');`);
  if (!initialized) writeFileSync(marker, 'personal.sqlite', { flag: 'wx', mode: 0o600, flush: true });
  const saved = (name: Network) => db.prepare('SELECT * FROM wallets WHERE network=?').get(name) as Saved | undefined;
  const find = (id: string) => db.prepare('SELECT * FROM payments WHERE operation_id=?').get(id) as Payment | undefined;
  const describe = (row: Saved) => ({ network: row.network, ...chains[row.network], address: row.address,
    custody: 'personal', recovery_shown: Boolean(row.shown) });
  const confirm = (text: string) => createHash('sha256').update(text).digest('hex');
  const view = (row: Payment) => ({ ...JSON.parse(row.terms), confirm: confirm(row.terms), state: row.state, hash: row.hash });
  function enabled(name: Network) {
    requireThat(networks.includes(name), 'network_disabled');
  }
  async function unlock(row: Saved) {
    const signer = await ethers.Wallet.fromEncryptedJson(row.encrypted, password);
    requireThat(signer.address.toLowerCase() === row.address, 'wallet_mismatch');
    return signer;
  }
  async function reveal(name: Network) {
    const row = saved(network.parse(name));
    requireThat(row && !row.shown, 'recovery_not_available');
    const signer = await unlock(row);
    const phrase = signer.mnemonic?.phrase;
    requireThat(phrase && ethers.Wallet.fromPhrase(phrase).address === signer.address, 'invalid_recovery');
    requireThat(db.prepare('UPDATE wallets SET shown=1 WHERE network=? AND shown=0').run(name).changes, 'already_shown');
    return phrase as string;
  }
  async function rpc(name: Network, method: string, params: unknown[] = []) {
    enabled(name);
    const response = await fetch(config.rpc[name]!, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }) });
    const data = await response.json() as Record<string, unknown>;
    requireThat(response.ok && data.id === 1 && !data.error && Object.hasOwn(data, 'result'), 'rpc_failed');
    return data.result;
  }
  async function verify(name: Network) {
    requireThat(quantity(await rpc(name, 'eth_chainId')) === BigInt(chains[name].chain_id), 'wrong_network');
  }
  async function finalized(name: Network, hash: string) {
    const receipt = await rpc(name, 'eth_getTransactionReceipt', [hash]);
    if (receipt === null) return null;
    const tx = z.object({ transactionHash: z.literal(hash), status: z.enum(['0x0', '0x1']),
      blockNumber: z.string(), blockHash: transactionHash, from: address, to: address }).parse(receipt);
    const head = z.object({ number: z.string() }).parse(await rpc(name, 'eth_getBlockByNumber', ['finalized', false]));
    if (quantity(head.number) < quantity(tx.blockNumber)) return null;
    const block = z.object({ number: z.literal(tx.blockNumber), hash: z.literal(tx.blockHash), transactions: z.array(z.string()) })
      .parse(await rpc(name, 'eth_getBlockByNumber', [tx.blockNumber, false]));
    requireThat(block.transactions.includes(hash), 'receipt_mismatch');
    return tx;
  }
  async function checkTransfer(name: Network, wallet: string, recipient: string, total: bigint) {
    requireThat(recipient !== wallet && BigInt(recipient) > 65535n && await rpc(name, 'eth_getCode', [recipient, 'latest']) === '0x', 'invalid_recipient');
    const nonce = quantity(await rpc(name, 'eth_getTransactionCount', [wallet, 'pending']));
    requireThat(nonce <= BigInt(Number.MAX_SAFE_INTEGER) && nonce === quantity(await rpc(name, 'eth_getTransactionCount', [wallet, 'latest'])), 'pending_transaction');
    requireThat(quantity(await rpc(name, 'eth_getBalance', [wallet, 'pending'])) >= total, 'insufficient_balance');
    return Number(nonce);
  }
  async function run(action: Action, raw: unknown): Promise<Record<string, unknown>> {
    personalTools[action].parse(raw);
    if (action === 'list_networks') return { networks: networks.map(name => ({ network: name, ...chains[name], decimals: 18,
      custody: 'personal', create_wallet_enabled: true, receive_enabled: true, spending_enabled: config.allow_broadcast,
      invoice_enabled: false, approval: 'owner_file', recovery: 'owner_terminal_once' })) };
    if (action === 'list_wallets') return { wallets: networks.flatMap(name => { const row = saved(name); return row ? [describe(row)] : []; }) };
    if (action === 'create_wallet') {
      const { network: name, operation_id } = personalTools.create_wallet.parse(raw);
      enabled(name);
      const existing = saved(name);
      if (existing) {
        requireThat(existing.operation_id === operation_id, 'wallet_exists');
        return describe(existing);
      }
      await verify(name);
      const signer = ethers.Wallet.createRandom();
      const encrypted = await signer.encrypt(password);
      const restored = await ethers.Wallet.fromEncryptedJson(encrypted, password);
      requireThat(restored.address === signer.address && restored.mnemonic?.phrase === signer.mnemonic.phrase, 'recovery_check_failed');
      db.prepare('INSERT INTO wallets(network,address,encrypted,operation_id) VALUES(?,?,?,?)').run(name, signer.address.toLowerCase(), encrypted, operation_id);
      return describe(saved(name)!);
    }
    if (action === 'get_wallet') {
      const { network: name } = personalTools.get_wallet.parse(raw);
      const row = saved(name);
      requireThat(row, 'wallet_missing');
      await verify(name);
      return { ...describe(row), balance_units: String(quantity(await rpc(name, 'eth_getBalance', [row.address, 'finalized']))) };
    }
    if (action === 'check_transfer') {
      const { network: name, hash, amount_units } = personalTools.check_transfer.parse(raw);
      const row = saved(name);
      requireThat(row, 'wallet_missing');
      await verify(name);
      const receipt = await finalized(name, hash);
      const base = { network: name, asset: chains[name].asset, address: row.address, hash };
      if (!receipt) return { ...base, state: 'unconfirmed' };
      if (receipt.status !== '0x1') return { ...base, state: 'failed' };
      requireThat(receipt.to === row.address && receipt.from !== row.address, 'not_incoming');
      const transfer = z.object({ hash: z.literal(hash), from: z.literal(receipt.from), to: z.literal(row.address),
        blockHash: z.literal(receipt.blockHash), blockNumber: z.literal(receipt.blockNumber), value: z.string(), input: z.literal('0x') })
        .parse(await rpc(name, 'eth_getTransactionByHash', [hash]));
      const received = quantity(transfer.value);
      return { ...base, received_units: String(received), state: received === BigInt(amount_units) ? 'exact' : 'amount_mismatch' };
    }
    const { operation_id } = z.object(operation).parse(raw);
    const prior = find(operation_id);
    if (action === 'prepare_payment') {
      const input = personalTools.prepare_payment.parse(raw);
      const { network: name, amount_units, recipient } = input;
      enabled(name);
      if (prior) {
        const stored = view(prior);
        requireThat(stored.network === name && stored.recipient === recipient && stored.amount_units === amount_units, 'operation_conflict');
        return stored;
      }
      const row = saved(name);
      requireThat(row?.shown, 'owner_backup_required');
      await verify(name);
      const gas = quantity(await rpc(name, 'eth_gasPrice'));
      requireThat(gas > 0n && gas <= 100000000000n, 'invalid_gas_price');
      const fee = 21000n * gas;
      const total = BigInt(amount_units) + fee;
      const nonce = await checkTransfer(name, row.address, recipient, total);
      const terms: Terms = { ...input, ...chains[name], wallet: row.address, nonce, gas_price: String(gas),
        fee_units: String(fee), total_units: String(total), expires_at: new Date(Date.now() + 300000).toISOString() };
      db.prepare("INSERT INTO payments VALUES(?,?,?,'prepared',NULL)").run(operation_id, name, JSON.stringify(terms));
      return view(find(operation_id)!);
    }
    requireThat(prior, 'operation_missing');
    const terms: Terms = JSON.parse(prior.terms);
    const name = network.parse(terms.network);
    if (action === 'execute_payment') {
      const input = personalTools.execute_payment.parse(raw);
      requireThat(input.confirm === confirm(prior.terms), 'confirmation_mismatch');
      if (prior.state !== 'prepared') return view(prior);
      requireThat(config.allow_broadcast, 'spending_disabled');
      const row = saved(name);
      requireThat(row?.shown && row.address === terms.wallet && terms.chain_id === chains[name].chain_id, 'wallet_mismatch');
      const permit = join(config.directory, operation_id + '.allow');
      const approved = () => {
        const file = lstatSync(permit, { throwIfNoEntry: false });
        requireThat(file?.isFile() && file.nlink === 1 && file.size <= 66 && readFileSync(permit, 'utf8').trim() === input.confirm, 'owner_approval_required');
        requireThat(Date.parse(terms.expires_at) > Date.now(), 'payment_expired');
      };
      approved();
      await verify(name);
      requireThat(await checkTransfer(name, row.address, terms.recipient, BigInt(terms.total_units)) === terms.nonce, 'nonce_changed');
      const signer = await unlock(row);
      const signed = await signer.signTransaction({ chainId: terms.chain_id, type: 0, nonce: terms.nonce,
        value: BigInt(terms.amount_units), gasLimit: 21000n, gasPrice: BigInt(terms.gas_price), to: terms.recipient });
      const hash = ethers.keccak256(signed);
      approved();
      const claimed = db.prepare("UPDATE OR IGNORE payments SET state='unknown',hash=? WHERE operation_id=? AND state='prepared' AND terms=?")
        .run(hash, operation_id, prior.terms);
      requireThat(claimed.changes, 'payment_conflict');
      if (await rpc(name, 'eth_sendRawTransaction', [signed]).catch(() => null) === hash) {
        db.prepare("UPDATE payments SET state='submitted' WHERE operation_id=? AND state='unknown'").run(operation_id);
      }
    } else if (['submitted', 'unknown'].includes(prior.state)) {
      await verify(name);
      const tx = await finalized(name, transactionHash.parse(prior.hash));
      if (tx) {
        requireThat(tx.from === terms.wallet && tx.to === terms.recipient, 'receipt_mismatch');
        db.prepare("UPDATE payments SET state=? WHERE operation_id=? AND state IN ('submitted','unknown')")
          .run(tx.status === '0x1' ? 'completed' : 'failed', operation_id);
      }
    }
    return view(find(operation_id)!);
  }
  function approve(id: string, confirmation: string) {
    const row = find(operation.operation_id.parse(id));
    requireThat(config.allow_broadcast && row?.state === 'prepared' && confirm(row.terms) === confirmation &&
      Date.parse(JSON.parse(row.terms).expires_at) > Date.now(), 'approval_unavailable');
    writeFileSync(join(config.directory, id + '.allow'), confirmation, { mode: 0o600, flag: 'wx', flush: true });
  }
  return { run, reveal, approve, close: () => db.close() };
}
