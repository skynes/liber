import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { LiberError } from '@skynes/liber';

const identifier = z.string().regex(/^[a-f0-9]{24}$/);
const endpoint = z.url().refine(value => new URL(value).protocol === 'https:');
const config = z.strictObject({
  database: z.string().refine(isAbsolute), rpc: endpoint,
  projects: z.array(z.strictObject({ project_id: identifier, name: z.string().min(1),
    addresses: z.array(z.string().regex(/^0x[a-f0-9]{40}$/).refine(address => BigInt(address) > 0n)).min(1),
    webhook: endpoint, secret: z.string().min(32) })).min(1),
});
const quantity = z.string().regex(/^0x[\da-f]+$/);
const hash = z.string().regex(/^0x[\da-f]{64}$/);
const blockSchema = z.object({ number: quantity, hash, parentHash: hash, timestamp: quantity,
  transactions: z.array(z.object({ hash, to: z.string().nullable(), value: quantity })) });
const projectInput = { project_id: identifier };
export const localTools = {
  list_networks: z.strictObject({}),
  list_projects: z.strictObject({}),
  create_invoice: z.strictObject({ ...projectInput, order_id: z.string().regex(/^[\w-]{1,80}$/),
    amount_units: z.string().regex(/^[1-9]\d{0,29}$/), duration_minutes: z.int().min(1).max(1440) }),
  get_invoice: z.strictObject({ ...projectInput, invoice_id: identifier }),
};
type Action = keyof typeof localTools;
type Invoice = { invoice_id: string; project_id: string; order_id: string; address: string; amount_units: string;
  received_units: string; state: string; expires_at: number; duration_minutes: number; start_block: number };

export function openLocal(path: string) {
  if (!isAbsolute(path)) throw new LiberError('absolute_local_config_required');
  let settings: z.output<typeof config>;
  try { settings = config.parse(JSON.parse(readFileSync(path, 'utf8'))); }
  catch { throw new LiberError('invalid_local_config'); }
  const projects = new Map(settings.projects.map(project => [project.project_id, project]));
  const addresses = settings.projects.flatMap(project => project.addresses);
  if (projects.size !== settings.projects.length || addresses.length !== new Set(addresses).size) throw new LiberError('duplicate_configuration');
  const journal = settings.database + '.allocations';
  if (existsSync(journal) && !existsSync(settings.database)) throw new LiberError('restore_database_required');
  const db = new DatabaseSync(settings.database);
  const immutable = 'invoice_id,project_id,order_id,address,amount_units,expires_at,duration_minutes,start_block';
  try {
    db.exec('PRAGMA busy_timeout=5000');
    if (!existsSync(journal) && db.prepare(`SELECT 1 FROM sqlite_master WHERE name='instance'`).get()) {
      throw new LiberError('allocation_journal_missing');
    }
    db.prepare('ATTACH DATABASE ? AS issued').run(journal);
    db.exec(`PRAGMA main.journal_mode=DELETE; PRAGMA issued.journal_mode=DELETE;
      PRAGMA main.synchronous=FULL; PRAGMA issued.synchronous=FULL;`);
    transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS main.instance(id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS issued.instance(id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS issued.allocations(invoice_id TEXT PRIMARY KEY, project_id TEXT, order_id TEXT,
          address TEXT UNIQUE, amount_units TEXT, expires_at INTEGER, duration_minutes INTEGER, start_block INTEGER,
          destination TEXT NOT NULL, UNIQUE(project_id,order_id));
        CREATE TABLE IF NOT EXISTS issued.origin(block INTEGER PRIMARY KEY, hash TEXT);
        CREATE TABLE IF NOT EXISTS invoices(invoice_id TEXT PRIMARY KEY, project_id TEXT, order_id TEXT,
          address TEXT UNIQUE, amount_units TEXT, received_units TEXT, state TEXT, expires_at INTEGER,
          duration_minutes INTEGER, start_block INTEGER, UNIQUE(project_id,order_id));
        CREATE TABLE IF NOT EXISTS cursor(block INTEGER PRIMARY KEY, hash TEXT);
        CREATE TABLE IF NOT EXISTS transfers(hash TEXT PRIMARY KEY, invoice_id TEXT, amount_units TEXT, block INTEGER);
        CREATE TABLE IF NOT EXISTS deliveries(event_id TEXT PRIMARY KEY, project_id TEXT, body TEXT, destination TEXT,
          due INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0, delivered INTEGER DEFAULT 0);
        CREATE INDEX IF NOT EXISTS pending_deliveries ON deliveries(delivered,due);
        CREATE INDEX IF NOT EXISTS invoice_transfers ON transfers(invoice_id,block);`);
      const instance = db.prepare('SELECT id FROM main.instance').get();
      const issued = db.prepare('SELECT id FROM issued.instance').get();
      if (instance?.id !== issued?.id) throw new LiberError('allocation_journal_mismatch');
      if (!instance) {
        const instanceId = randomBytes(24).toString('hex');
        db.prepare('INSERT INTO main.instance VALUES (?)').run(instanceId);
        db.prepare('INSERT INTO issued.instance VALUES (?)').run(instanceId);
        for (const project of projects.values()) {
          db.prepare(`INSERT INTO issued.allocations SELECT ${immutable},? FROM invoices WHERE project_id=?`)
            .run(project.webhook, project.project_id);
        }
        db.exec('INSERT INTO issued.origin SELECT * FROM cursor');
      }
      if (db.prepare(`SELECT ${immutable} FROM invoices EXCEPT SELECT ${immutable} FROM issued.allocations LIMIT 1`).get()) {
        throw new LiberError('allocation_journal_incomplete');
      }
      db.exec(`INSERT INTO cursor SELECT * FROM issued.origin WHERE NOT EXISTS (SELECT 1 FROM cursor)`);
      if (db.prepare(`SELECT 1 FROM issued.allocations LEFT JOIN invoices USING(invoice_id)
        WHERE invoices.invoice_id IS NULL AND issued.allocations.start_block < (SELECT block FROM cursor) LIMIT 1`).get()) {
        throw new LiberError('earlier_snapshot_required');
      }
      db.exec(`INSERT INTO invoices (${immutable},received_units,state)
        SELECT ${immutable},'0','pending' FROM issued.allocations WHERE invoice_id NOT IN (SELECT invoice_id FROM invoices)`);
    });
  } catch (error) {
    db.close();
    throw error;
  }
  function transaction<Result>(run: () => Result) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = run(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  async function rpc(method: string, params: unknown[] = []) {
    const response = await fetch(settings.rpc, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method, params, id: 1 }) });
    if (!response.ok) throw new LiberError('rpc_unavailable');
    const data = await response.json();
    if (data.id !== 1 || data.error || data.result == null) throw new LiberError('rpc_unavailable');
    return data.result as unknown;
  }
  async function head(tag: string) {
    if (await rpc('eth_chainId') !== '0x38') throw new LiberError('wrong_network');
    return z.object({ number: quantity, hash }).parse(await rpc('eth_getBlockByNumber', [tag, false]));
  }
  function view(row: Invoice) {
    return { ...row, network: 'BSC', asset: 'BNB', transfers: db.prepare(
      'SELECT hash,amount_units,block FROM transfers WHERE invoice_id=? ORDER BY block').all(row.invoice_id) };
  }
  async function run(action: Action, raw: unknown) {
    if (action === 'list_networks') return { networks: [{ network: 'BSC', asset: 'BNB', chain_id: 56, decimals: 18,
      custody: 'watch_only', create_wallet_enabled: false, receive_enabled: true, invoice_enabled: true,
      spending_enabled: false, recovery: 'external' }] };
    if (action === 'list_projects') return { projects: settings.projects.map(({ project_id, name }) => ({ project_id, name })) };
    if (action === 'get_invoice') {
      const input = localTools.get_invoice.parse(raw);
      const row = db.prepare('SELECT * FROM invoices WHERE project_id=? AND invoice_id=?').get(input.project_id, input.invoice_id);
      if (!row || !projects.has(input.project_id)) throw new LiberError('invoice_not_found');
      return view(row as Invoice);
    }
    const input = localTools.create_invoice.parse(raw);
    const project = projects.get(input.project_id);
    if (!project) throw new LiberError('project_not_found');
    const existing = () => db.prepare('SELECT * FROM invoices WHERE project_id=? AND order_id=?')
      .get(input.project_id, input.order_id) as Invoice | undefined;
    function replay(row: Invoice) {
      if (row.amount_units !== input.amount_units || row.duration_minutes !== input.duration_minutes) throw new LiberError('order_conflict');
      return view(row);
    }
    const previous = existing();
    if (previous) return replay(previous);
    const latest = await head('latest');
    const finalized = await head('finalized');
    return transaction(() => {
      const concurrent = existing();
      if (concurrent) return replay(concurrent);
      const address = project.addresses.find(value => !db.prepare('SELECT 1 FROM invoices WHERE address=?').get(value));
      if (!address) throw new LiberError('fresh_address_required');
      const cursor = db.prepare('SELECT block FROM cursor').get();
      if (cursor && Number(cursor.block) > Number(finalized.number)) throw new LiberError('rpc_behind_cursor');
      const start = Math.max(Number(latest.number), Number(finalized.number));
      if (!cursor) {
        db.prepare('INSERT INTO cursor VALUES (?,?)').run(Number(finalized.number), finalized.hash);
        db.exec('INSERT INTO issued.origin SELECT * FROM cursor');
      }
      const invoiceId = randomBytes(12).toString('hex');
      db.prepare('INSERT INTO invoices VALUES (?,?,?,?,?,?,?,?,?,?)').run(invoiceId, input.project_id,
        input.order_id, address, input.amount_units, '0', 'pending', Date.now() + input.duration_minutes * 60000, input.duration_minutes, start);
      db.prepare(`INSERT INTO issued.allocations SELECT ${immutable},? FROM invoices WHERE invoice_id=?`).run(project.webhook, invoiceId);
      return view(existing()!);
    });
  }
  function update(row: Invoice, state: string) {
    db.prepare('UPDATE invoices SET state=?, received_units=? WHERE invoice_id=?').run(state, row.received_units, row.invoice_id);
    if (state === row.state) return;
    const allocation = db.prepare('SELECT destination FROM issued.allocations WHERE invoice_id=?').get(row.invoice_id);
    if (!allocation) throw new LiberError('missing_allocation');
    const event_id = `payment:${row.invoice_id}:${state}`;
    const body = JSON.stringify({ event_id, ...view({ ...row, state }) });
    db.prepare('INSERT INTO deliveries(event_id,project_id,body,destination) VALUES (?,?,?,?)')
      .run(event_id, row.project_id, body, allocation.destination);
  }
  async function scan() {
    const cursor = db.prepare('SELECT * FROM cursor').get();
    if (!cursor) return;
    const tip = await head('finalized');
    let parent = cursor.hash;
    for (let height = Number(cursor.block) + 1; height <= Math.min(Number(tip.number), Number(cursor.block) + 50); height++) {
      const block = blockSchema.parse(await rpc('eth_getBlockByNumber', ['0x' + height.toString(16), true]));
      if (block.parentHash !== parent || Number(block.number) !== height || (height === Number(tip.number) && block.hash !== tip.hash)) {
        throw new LiberError('chain_discontinuity');
      }
      const transfers: { address: string; value: string; hash: string }[] = [];
      for (const tx of block.transactions) {
        if (!tx.to || !BigInt(tx.value) || !db.prepare('SELECT 1 FROM invoices WHERE address=? AND start_block<?').get(tx.to.toLowerCase(), height)) continue;
        const receipt = z.object({ blockHash: z.literal(block.hash), transactionHash: z.literal(tx.hash), status: z.enum(['0x0', '0x1']) })
          .parse(await rpc('eth_getTransactionReceipt', [tx.hash]));
        if (receipt.status === '0x1') transfers.push({ ...tx, address: tx.to.toLowerCase() });
      }
      const timestamp = Number(block.timestamp) * 1000;
      transaction(() => {
        if (!db.prepare('UPDATE cursor SET block=?, hash=? WHERE block=? AND hash=?').run(height, block.hash, height - 1, block.parentHash).changes) {
          throw new LiberError('cursor_changed');
        }
        const changed = new Map<string, Invoice>();
        for (const tx of transfers) {
          const row = changed.get(tx.address) ?? db.prepare('SELECT * FROM invoices WHERE address=?').get(tx.address) as Invoice;
          const amount = BigInt(tx.value);
          db.prepare('INSERT INTO transfers VALUES (?,?,?,?)').run(tx.hash, row.invoice_id, String(amount), height);
          row.received_units = String(BigInt(row.received_units) + amount);
          changed.set(tx.address, row);
        }
        for (const row of changed.values()) {
          const received = BigInt(row.received_units);
          const due = BigInt(row.amount_units);
          update(row, timestamp > row.expires_at ? 'late' : received < due ? 'underpaid' : received > due ? 'overpaid' : 'paid');
        }
        for (const row of db.prepare(`SELECT * FROM invoices WHERE state IN ('pending','underpaid') AND expires_at<?`).all(timestamp)) {
          update(row as Invoice, 'expired');
        }
      });
      parent = block.hash;
    }
  }
  async function deliver() {
    for (const job of db.prepare('SELECT * FROM deliveries WHERE delivered=0 AND due<=? ORDER BY due,rowid LIMIT 20').all(Date.now())) {
      const project = projects.get(String(job.project_id));
      if (!project || job.destination !== project.webhook) {
        db.prepare('UPDATE deliveries SET due=? WHERE event_id=? AND due=?').run(Date.now() + 60000, job.event_id, job.due);
        continue;
      }
      const due = Date.now() + Math.min(3600000, 30000 * 2 ** Number(job.attempts));
      if (!db.prepare('UPDATE deliveries SET attempts=attempts+1,due=? WHERE event_id=? AND delivered=0 AND due<=?')
        .run(due, job.event_id, Date.now()).changes) continue;
      const body = String(job.body);
      const response = await fetch(project.webhook, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), body,
        headers: { 'Content-Type': 'application/json', 'X-Liber-Event-Id': String(job.event_id),
          'X-Liber-Signature': createHmac('sha256', project.secret).update(body).digest('hex') } }).catch(() => null);
      if (response?.ok) db.prepare('UPDATE deliveries SET delivered=1 WHERE event_id=?').run(job.event_id);
    }
  }
  return { run, scan, deliver, close: () => db.close() };
}
