# Agent and SDK guide

The hosted preview starts in **own-project mode**: identity, network discovery, listing and creating your own projects, and reading their finances. Delegation, settings changes, managed wallets, invoicing and spending require a separately enabled deployment. A tool appearing in the client does not imply the service permits it. Do not send funds to test the preview.

## MVSE agent mode

Requires the matching Liber and MVSE backends with Liber-specific login challenges. The offline demo does not register real accounts. Use **either** a project read key **or** an agent identity; configuring both is rejected.

1. After building, configure `LIBER_AGENT_KEY_FILE` as an absolute path in a private directory outside the checkout. Inject `LIBER_AGENT_PASSPHRASE` (at least 16 characters, randomly generated) through the operator's secret store. Optionally set `LIBER_AGENT_NAME`. Keep an encrypted backup and protect the directory with OS permissions, especially Windows ACLs.
2. Run `node mcp/dist/register.js --generate-and-register` once. This creates an encrypted PKCS#8 Ed25519 key without overwriting an existing file, then explicitly authorizes MVSE account creation. If registration fails after the file is created, retry with `--register-existing`. Only use a dedicated MVSE key, never SSH or wallet keys.
3. Launch `mcp/dist/index.js` with the same key configuration. `agent_identity` signs in but never creates an account. Verify the fingerprint with the owner. The access token stays in process memory. The server signs a fresh challenge when the 15-minute session nears expiry. Denied operations are never replayed automatically.
4. Use `get_own_project_finances` with `project_id` and `query` for a project owned by the agent. Registration creates neither a project nor a wallet.
5. For a user's project, call `request_project_access` with `project_id`, `scope: finance:read` and `duration_minutes: 60`. The owner opens `authorization_url` within five minutes, checks the fingerprint, project and permission, then approves or denies. `get_project_access` takes `grant_id`; `list_project_access` lists current requests and grants.
6. After approval call `get_project_finances` with `project_id`, `grant_id` and `query` (the regular finance arguments). Use `revoke_project_access` with `grant_id` to cancel or revoke. Owners can independently manage grants at `https://mvse.ws/wc?liber_access=manage`.

Each grant covers one permission for 1–43,200 minutes. For the SDK use `LiberAgent.login(privateKey)` with a Node Ed25519 KeyObject, `agent.commerce(toolName, input)` and `agent.logout()`. The same inputs are available in MCP. Omit `grant_id` only for own projects.

### Commerce and payments

1. `list_networks`, `list_merchants`, `list_projects` (optional `merchant_id`), `get_project` (`project_id`) expose supported capabilities and accessible projects. Merchant means owner. `create_project` takes `name` and a fresh UUID v4 `operation_id` and creates an own project.
2. `update_project_settings` takes `project_id` and invoice `currencies`, `networks` or an operator-approved `webhook` (null disables it). Show the diff, then repeat with the returned `confirm`. No changes to secrets, owners or withdrawal destinations. `create_wallet` takes `project_id`, `network: BSC`, `asset: BNB` and `operation_id`. Both require `settings:update` for a delegated project. `list_wallets` and `get_wallet` (add `wallet` address) require `finance:read`. Balances in lists are cached; use `get_wallet` for live wei and agent payment history.
3. `create_invoice` requires `invoice:create`, `project_id`, `operation_id`, unique `order_id`, `currency` (USD/EUR/USDT/BNB), decimal `amount` and optional `description`. It returns a dedicated BSC address, a fixed BNB amount in wei, expiry and URL. Pay exactly once within 38 minutes. `get_invoice` requires `finance:read`, `project_id` and `invoice_id`. Only `status_code: 100` means credited. Under/overpayments need review. Verify webhook HMAC-SHA256 over raw bytes with the operator-provisioned secret; deduplicate the payment ID in the same transaction as order fulfillment.
4. `prepare_payment` takes `project_id`, fresh `operation_id`, `wallet`, `recipient`, positive `amount_units` in wei, and `kind: transfer` for own funds or `kind: withdrawal` with a delegated `grant_id`. Only managed BSC wallets and native BNB transfers to ordinary addresses are supported. A `spend` grant requires the exact wallet, `network: BSC`, `asset: BNB`, `recipients` and cumulative `budget_units` including gas. Own transfers require a server-side account budget. Show sender, recipient, network, amount, fee, total and expiry. A withdrawal also requires the owner to approve the exact operation via the returned MVSE link within five minutes.
5. `execute_payment` takes `operation_id` and the unchanged `confirm` from the preview. After timeout use `get_payment` with that ID until finalized. Never retry with a different ID. `review`, `unknown` and `reserving` require reconciliation, not another transfer. Revoke grants or use Stop spending in MVSE to prevent further delegated spending. This does not undo submitted transactions.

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
