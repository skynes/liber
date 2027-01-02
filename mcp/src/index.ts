#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { agentLogin } from './identity.js';
import {
  LiberAgent, LiberClient, LiberError, conversionInput, delegatedInput, financeInput, grantId, grantInput,
  invoiceInput, ownInput, pairInput, quoteInput, commerceTools, type CommerceAction,
} from '@skynes/liber';

const agentMode = Boolean(process.env.LIBER_AGENT_KEY_FILE || process.env.LIBER_AGENT_PASSPHRASE);
const localPath = process.env.LIBER_LOCAL_CONFIG;
const personalPath = process.env.LIBER_PERSONAL_CONFIG;
if (personalPath !== undefined || process.env.LIBER_PERSONAL_PASSWORD !== undefined) {
  if (!personalPath || localPath !== undefined || agentMode || process.env.LIBER_READ_API_KEY) throw new LiberError('choose_one_auth_mode');
}
const personalModule = personalPath ? await import('./personal.js') : undefined;
const personal = personalModule?.openPersonal(personalPath!);
if (process.argv.includes('--show-recovery-once') || process.argv.includes('--approve-payment')) {
  if (!personal || !process.stdin.isTTY || !process.stdout.isTTY || process.argv.length !== 4 ||
      !['--show-recovery-once', '--approve-payment'].includes(process.argv[2])) throw new LiberError('private_terminal_required');
  const { createInterface } = await import('node:readline/promises');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if (process.argv[2] === '--approve-payment') {
      const row = await personal.run('get_payment', { operation_id: process.argv[3] });
      if (row.state !== 'prepared') throw new LiberError('not_prepared');
      console.log(JSON.stringify(row, null, 2));
      const answer = await terminal.question('Amounts in wei. Type the full recipient address to authorize real funds: ');
      if (answer === row.recipient) personal.approve(process.argv[3], String(row.confirm));
      else throw new LiberError('cancelled');
    } else {
      const answer = await terminal.question('Private terminal only. Never paste the words into chat. Type SHOW to reveal once: ');
      if (answer === 'SHOW') console.log(await personal.reveal(process.argv[3] as 'BSC' | 'ETHEREUM'));
    }
  } catch { console.error('Owner action cancelled or unavailable'); process.exitCode = 1; }
  finally { terminal.close(); personal.close(); }
  process.exit();
}
if (localPath !== undefined && (!localPath || agentMode || process.env.LIBER_READ_API_KEY)) throw new LiberError('choose_one_auth_mode');
const localModule = localPath ? await import('./local.js') : undefined;
const local = localModule?.openLocal(localPath!);
if (process.argv.includes('--watch')) {
  if (!local) throw new LiberError('local_config_required');
  const { setTimeout: pause } = await import('node:timers/promises');
  for (;;) {
    await local.scan().catch(() => console.error('Local BSC scan failed; cursor retained'));
    await local.deliver().catch(() => console.error('Local delivery failed; retry pending'));
    await pause(3000);
  }
}
if (agentMode && process.env.LIBER_READ_API_KEY) throw new LiberError('choose_one_auth_mode');
let session: Promise<LiberAgent> | undefined;

async function authenticated(operation: (agent: LiberAgent) => Promise<Record<string, unknown>>) {
  const previous = session;
  if (previous && (await previous).expiresAt <= Date.now() + 30000 && session === previous) session = undefined;
  session ??= agentLogin().catch(error => {
    session = undefined;
    throw error;
  });
  const current = session;
  const agent = await current;
  try {
    return await operation(agent);
  } catch (error) {
    if (session === current && error instanceof LiberError && error.message === 'invalid_agent_session') session = undefined;
    throw error;
  }
}

if (agentMode) process.stdin.once('end', () => {
  void session?.then(agent => agent.logout()).catch(() => {});
});

const client = new LiberClient({ readApiKey: process.env.LIBER_READ_API_KEY });
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: true };

async function result(request: Promise<Record<string, unknown>>) {
  try {
    const data = await request;
    return { content: [{ type: 'text' as const, text: JSON.stringify(data) }], structuredContent: data };
  } catch (error) {
    const text = error instanceof LiberError ? error.message : 'invalid_request';
    return { isError: true, content: [{ type: 'text' as const, text }] };
  }
}

serveStdio(() => {
  const server = new McpServer({ name: 'liber', version: '0.1.0' });
  if (personal && personalModule) {
    const tools = personalModule.personalTools;
    const descriptions: Record<keyof typeof tools, string> = {
      list_networks: 'Check configured personal networks, native assets, recovery and spending permissions before use.',
      create_wallet: 'Create one encrypted personal wallet per enabled network. Reuse operation_id. Owner backs up in a private terminal, never in chat.',
      list_wallets: 'List personal receive addresses and backup status. Do not fund before owner backup.',
      get_wallet: 'Read the personal receive address and finalized native balance in wei.',
      check_transfer: 'Check a native incoming transaction by hash and expected wei. Only exact is finalized and matched. Deduplicate before fulfillment.',
      prepare_payment: 'Preview a native transfer in wei. Show network, addresses, amount, fee, total, expiry and confirmation digest to owner.',
      execute_payment: 'Broadcast once after independent owner approval. Never create approval files. On timeout use get_payment with the same ID.',
      get_payment: 'Check original transfer and canonical finality. Do not retry unknown transfers.',
    };
    for (const name of Object.keys(tools) as (keyof typeof tools)[]) {
      server.registerTool(name, { description: descriptions[name], inputSchema: tools[name],
        annotations: { readOnlyHint: name.startsWith('list_') || name === 'get_wallet' || name === 'check_transfer', destructiveHint: name === 'execute_payment', openWorldHint: true } },
      (input: unknown) => result(personal.run(name, input)));
    }
    return server;
  }
  if (local && localModule) {
    const tools = localModule.localTools;
    for (const name of Object.keys(tools) as (keyof typeof tools)[]) {
      server.registerTool(name, { description: `Self-hosted BSC: ${name}. Native BNB amounts in wei. Only paid means exact finalized payment.`,
        inputSchema: tools[name], annotations: { readOnlyHint: name !== 'create_invoice', destructiveHint: false } },
      (input: unknown) => result(local.run(name, input)));
    }
    return server;
  }
  if (agentMode) {
    const descriptions: Record<CommerceAction, string> = {
      list_networks: 'Check managed network and asset pairs first. Only enabled actions are available. Managed recovery is operator-only; no seed is returned.',
      list_merchants: 'List merchant IDs accessible to this agent.',
      list_projects: 'List own and delegated finance projects, optionally by merchant.',
      get_project: 'Read public project configuration. Delegation requires finance:read.',
      create_project: 'Create an agent-owned project, or supply both project_id and a project:create grant_id to create one for that owner. Reuse operation_id for retries.',
      update_project_settings: 'Preview invoice currencies, networks or approved webhook changes. Show diff before resubmitting with confirm.',
      create_wallet: 'Check list_networks first. Create managed BITCOIN/BTC (native SegWit), BSC/BNB, ETHEREUM/ETH, SOLANA/SOL, TON/GRAM V5R1 or TRON/TRX when create_wallet_enabled. Only BSC supports delegated creation. No seed export.',
      list_wallets: 'List project addresses and cached balances without provisioning.',
      get_wallet: 'Read managed balance and history. Bitcoin: confirmed unspent satoshis, no USDT. include_usdt=true reads BEP-20, ERC-20, SPL, Jetton or TRC-20 USDT. BSC and native ETH: 18 decimals. SOL and GRAM: 9. TRX and all non-BSC USDT: 6. Check active for TRON.',
      create_invoice: 'Issue an invoice. Use one stable operation_id per order. Delegation requires invoice:create.',
      get_invoice: 'Read a project invoice and webhook state. Only status_code 100 means credited.',
      prepare_payment: 'BITCOIN/BTC: owner only, satoshis (8 decimals). Show fee, sat_per_vbyte, total and change returned to sender. BSC: BNB (default) or USDT, 18 decimals. Explicit ETHEREUM/ETH (18 decimals) or ETHEREUM/USDT (ERC-20, 6 decimals, fees in ETH). Never substitute BSC. Explicit SOLANA/SOL or TON/GRAM (9 decimals), TRON/TRX (6) or non-BSC USDT (6). Use recipient owner address. TON: no memo, show attached_units. TRON: show activation, bandwidth and energy in sun; TRC-20 requires active destination. Only BNB supports delegated withdrawals. Check usdt.spending_enabled for tokens. Show mint/master/contract, amount, native fee and ATA rent separately. Wait for authorization_url if present.',
      execute_payment: 'Sends real funds. Verify recipient, fee, total and required approvals against the preview. On timeout check get_payment, never change operation_id.',
      get_payment: 'Reconcile Bitcoin (6 confirmations), BSC, Ethereum, Solana or TRON finality, or TON message delivery. Unknown is NOT failure; never resend.',
    };
    for (const name of Object.keys(commerceTools) as CommerceAction[]) {
      const readOnlyHint = name.startsWith('list_') || name.startsWith('get_');
      const consent = ['create_project', 'create_wallet', 'create_invoice', 'update_project_settings'].includes(name)
        ? ' If approval_required, give authorization_url to the owner and retry identical input only after approval.' : '';
      server.registerTool(name, { description: descriptions[name] + consent, inputSchema: commerceTools[name],
        annotations: { readOnlyHint, destructiveHint: ['execute_payment', 'update_project_settings'].includes(name), openWorldHint: true } },
      (input: unknown) => result(authenticated(agent => agent.commerce(name, commerceTools[name].parse(input)))));
    }
    server.registerTool('agent_identity', {
      description: 'Sign in with the configured MVSE identity and show its public account and fingerprint. Does not register accounts.',
      inputSchema: z.strictObject({}), annotations: { readOnlyHint: false, destructiveHint: false },
    }, () => result(authenticated(agent => agent.me())));
    server.registerTool('request_project_access', {
      description: 'Request one project permission. Give the authorization URL to the owner. No access until approved. Spend limits are total integer base units and require a wallet, network, asset and allowed recipients. No funds are sent.',
      inputSchema: grantInput, annotations: { readOnlyHint: false, destructiveHint: false },
    }, input => result(authenticated(agent => agent.requestAccess(input))));
    server.registerTool('list_project_access', {
      description: 'List pending and active Liber permissions for this identity.',
      inputSchema: z.strictObject({}), annotations,
    }, () => result(authenticated(agent => agent.listAccess())));
    server.registerTool('get_project_access', {
      description: 'Check whether the owner approved a permission.', inputSchema: grantId, annotations,
    }, input => result(authenticated(agent => agent.getAccess(input))));
    server.registerTool('revoke_project_access', {
      description: 'Revoke this agent’s grant or cancel a pending request. A new request will need fresh approval.',
      inputSchema: grantId, annotations: { readOnlyHint: false, destructiveHint: true },
    }, input => result(authenticated(agent => agent.revokeAccess(input))));
    server.registerTool('get_own_project_finances', {
      description: 'Read a project owned directly by this MVSE agent. Never uses a delegated grant.',
      inputSchema: ownInput, annotations,
    }, input => result(authenticated(agent => agent.ownFinances(input))));
    server.registerTool('get_project_finances', {
      description: 'Requires an active finance:read grant for the explicit project_id. Pass the action and filters in query. Use next_offset for pages.',
      inputSchema: delegatedInput, annotations,
    }, input => result(authenticated(agent => agent.finances(input))));
  } else server.registerTool('get_project_finances', {
    description: 'Read the configured project. For lists, request one page at a time using next_offset as offset. Never total a partial list or mix assets and networks. Dates only apply to lists; status only to invoices or withdrawals.',
    annotations, inputSchema: financeInput,
  }, input => result(client.getProjectFinances(input)));
  server.registerTool('check_invoice', {
    description: 'Check a Liber invoice by ID without signing or paying. Public status does not prove project ownership.',
    annotations, inputSchema: invoiceInput,
  }, input => result(client.checkInvoice(input)));
  server.registerTool('get_rates', {
    description: 'Indicative value of one source unit in the target currency. fetched_at is retrieval time, not market time.',
    annotations, inputSchema: pairInput,
  }, input => result(client.getRates(input)));
  server.registerTool('convert_currency', {
    description: 'Estimate an amount in another currency. No trade or transfer. Market timestamp unavailable.',
    annotations, inputSchema: conversionInput,
  }, input => result(client.convertCurrency(input)));
  server.registerTool('swap_quote', {
    description: 'Request an indicative LI.FI quote via Liber. Public addresses are sent to the provider. Amounts are base units. Does not sign or execute.',
    annotations, inputSchema: quoteInput,
  }, input => result(client.swapQuote(input)));
  return server;
});
