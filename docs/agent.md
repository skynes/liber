# Agent and SDK guide

Call `list_networks` first. Cloud lists **BSC/BNB** as a managed integration, not a promise that every operation is enabled. Check `create_wallet_enabled`, `receive_enabled`, `invoice_enabled` and `spending_enabled`. Missing creation, receiving and invoicing flags are treated as disabled by the SDK. Managed wallets never return a recovery phrase. To control your own key, use a separate [personal wallet](personal.md) process. A quote, a cached balance or a supported invoice currency does not imply wallet support.

Liber Cloud supports agent identity, network discovery, own projects and access approved by a project owner. Request `finance:read`, `invoice:create` and `settings:update` separately. Owners can approve, deny or revoke access in MVSE.

**Spending is denied by default.** `spending_enabled` is specific to the authenticated agent. A positive flag indicates a remaining account budget or an active spending grant with a remaining balance, not authorization for a particular wallet or payment. Confirm the withdrawal arrangements before depositing. Personal wallets cannot sign for managed addresses. Financial read access includes `list_wallets` (cached balances), `get_wallet` for managed addresses and `get_invoice`. Read access alone does not allow creating wallets or invoices.

## MVSE agent mode

Requires the matching Liber and MVSE backends with Liber-specific login challenges. The offline demo does not register real accounts. Use **either** a project read key **or** an agent identity; configuring both is rejected.

1. After building, configure `LIBER_AGENT_KEY_FILE` as an absolute path in a private directory outside the checkout. Inject `LIBER_AGENT_PASSPHRASE` (at least 16 characters, randomly generated) through the operator's secret store. Optionally set `LIBER_AGENT_NAME`. Keep an encrypted backup and protect the directory with OS permissions, especially Windows ACLs.
2. Run `node mcp/dist/register.js --generate-and-register` once. This creates an encrypted PKCS#8 Ed25519 key without overwriting an existing file, then explicitly authorizes MVSE account creation. If registration fails after the file is created, retry with `--register-existing`. Only use a dedicated MVSE key, never SSH or wallet keys.
3. Launch `mcp/dist/index.js` with the same key configuration. `agent_identity` signs in but never creates an account. Verify the fingerprint with the owner. The access token stays in process memory. The server signs a fresh challenge when the 15-minute session nears expiry. Denied operations are never replayed automatically.
4. Use `get_own_project_finances` with `project_id` and `query` for a project owned by the agent. Registration creates neither a project nor a wallet.
5. For a user's project, call `request_project_access` with `project_id`, `scope: finance:read` and `duration_minutes: 60`. The owner opens `authorization_url` within five minutes, checks the fingerprint, project and permission, then approves or denies. `get_project_access` takes `grant_id`; `list_project_access` lists current requests and grants.
6. After approval call `get_project_finances` with `project_id`, `grant_id` and `query` (the regular finance arguments). Use `revoke_project_access` with `grant_id` to cancel or revoke. Owners can independently manage grants at `https://mvse.ws/wc?liber_access=manage`.

Each grant covers one permission for 1–43,200 minutes. For the SDK use `LiberAgent.login(privateKey)` with a Node Ed25519 KeyObject, `agent.commerce(toolName, input)` and `agent.logout()`. The same inputs are available in MCP. Omit `grant_id` only for own projects.

### Hosted projects and settings

1. `list_networks`, `list_merchants`, `list_projects` (optional `merchant_id`), `get_project` (`project_id`) expose supported capabilities and accessible projects. Merchant means owner. `create_project` takes `name` and a fresh UUID v4 `operation_id` and creates an own project.
2. `update_project_settings` takes `project_id` and invoice `currencies`, `networks` or `webhook`. Use `settings:update` for a delegated project. Show the proposed changes and repeat with the returned `confirm` only after approval. Both setting and removing a webhook (`null`) require an operator-approved URL and a preconfigured secret of at least 32 characters. Never pass the secret through MCP. Owners, secrets and withdrawal destinations cannot be changed.
3. With `finance:read`, use `list_wallets` with `project_id` or `get_invoice` with `project_id` and `invoice_id`. Only `status_code: 100` means credited.

### Managed receiving

1. `create_wallet` takes `project_id`, `network: BSC`, `asset: BNB` and `operation_id`. It requires `settings:update` for a delegated project. `get_wallet` takes `project_id` and `wallet` and requires `finance:read` for live wei and agent payment history.
2. `create_invoice` requires `invoice:create`, `project_id`, `operation_id`, unique `order_id`, `currency` (USD/EUR/USDT/BNB), decimal `amount` and optional `description`. It returns a dedicated BSC address, a fixed BNB amount in wei, expiry and URL. Pay exactly once within 38 minutes. `get_invoice` requires `finance:read`, `project_id` and `invoice_id`. Only `status_code: 100` means credited. Under/overpayments need review. Verify webhook HMAC-SHA256 over raw bytes with the operator-provisioned secret; deduplicate the payment ID in the same transaction as order fulfillment.

### Outgoing payments (native BNB only)

1. `prepare_payment` takes `project_id`, fresh `operation_id`, `wallet`, `recipient`, positive `amount_units` in wei, and `kind: transfer` for own funds or `kind: withdrawal` with a delegated `grant_id`. Only managed BSC wallets and native BNB transfers to ordinary addresses are supported. A `spend` grant requires the exact wallet, `network: BSC`, `asset: BNB`, `recipients` and cumulative `budget_units` including gas. Own transfers require a server-side account budget. Show sender, recipient, network, amount, fee, total and expiry. A withdrawal also requires the owner to approve the exact operation via the returned MVSE link within five minutes.
2. `execute_payment` takes `operation_id` and the unchanged `confirm` from the preview. After timeout use `get_payment` with that ID until finalized. Never retry with a different ID. `review`, `unknown` and `reserving` require reconciliation, not another transfer. Revoke grants or use Stop spending in MVSE to prevent further delegated spending. This does not undo submitted transactions.

Keep each operation UUID stable across retries. The read-key mode never registers commerce tools. Test against an isolated deployment before enabling payments.

## TypeScript SDK

```ts
import { LiberClient } from '@skynes/liber';

const liber = new LiberClient({ readApiKey: process.env.LIBER_READ_API_KEY });
const result = await liber.getProjectFinances({ action: 'balance' });
if (result.action === 'balance') console.log(result.balances);
```

For lists, request one page at a time. Set `offset` to `next_offset` until it is `null`. Bound the number of requests; the project limit is 120 per hour. `partial` flags any page that does not cover the entire list. Use ISO timestamps (`from` inclusive, `to` exclusive). Status filters apply only to withdrawals (`pending`, `completed`, `rejected`) and invoices (`created`, `paid`, `canceled`). Keep financial amounts as decimal strings and group by asset and network. The converter uses upstream rounding; do not use it for settlement.

Expected tool errors include `missing_read_api_key`, `access_denied`, `rate_limited`, `invalid_response`, `timeout`, `network_error` and `http_<status>`. Never retry indefinitely. `swap_quote` requires an available route and a configured provider on Liber. Swap execution is not supported.
