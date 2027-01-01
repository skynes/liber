# Agent and SDK guide

Call `list_networks` first. Cloud lists **BSC/BNB** as a managed integration, not a promise that every operation is enabled. Check `create_wallet_enabled`, `receive_enabled`, `invoice_enabled` and `spending_enabled`. Missing creation, receiving and invoicing flags are treated as disabled by the SDK. Managed wallets never return a recovery phrase. To control your own key, use a separate [personal wallet](personal.md) process. A quote, a cached balance or a supported invoice currency does not imply wallet support.

Liber Cloud supports agent identity, network discovery, own projects and access approved by a project owner. Request `finance:read`, `invoice:create` and `settings:update` separately. Owners can approve, deny or revoke access in MVSE.

**Spending is denied without authorization.** `spending_enabled` is specific to the authenticated agent. A positive flag indicates a remaining budget or Full Access, not authorization for a particular wallet or payment. Confirm the withdrawal arrangements before depositing. Personal wallets cannot sign for managed addresses.

## Owner controls

Open [My grants](https://mvse.ws/wc?liber_access=manage) as the owner. Verify the agent fingerprint, project ID and expiry. Each grant is independent. Check all grants for the same agent before assuming its rights have been reduced. The agent cannot choose its mode. Existing grants without a mode use Manual.

- **Auto** (default for new grants): basic operations within the approved scope need no prompt. Settings changes require approval unless the same change from the same configuration already succeeded. For withdrawals, approve the first payment in MVSE and reconcile it with `get_payment` until `completed`. Only then can the same wallet pay the same recipient without another prompt, up to both the approved amount and the approved total including gas. A larger payment requires fresh approval. A different recipient must be on the grant and separately approved.
- **Manual**: reads and previews do not prompt. Each write and withdrawal requires a separate approval. For `approval_required: true`, show the owner the `authorization_url`, wait for approval and repeat the identical input, including any operation ID. Never treat an approval request as a successful write.
- **Full Access**: only the owner can enable it on an active grant by entering the project ID. It overrides the original scope inside that project, **including spending the entire balance to any supported recipient without another prompt**. It cannot change owner controls, export keys, bypass anti-spam checks or access unrelated projects. Creating additional projects under the owner requires a separate `project:create` permission.

The cumulative budget is in wei and includes fees for the entire grant period. For example, with 0.3 BNB total, three payments of 0.1 BNB plus gas would exceed the budget. Editing the budget retains previous reservations; changing the mode or budget invalidates pending payment previews and learned repeats. Full Access spending is not charged to a capped grant budget. Revoke access to end it early. Stop spending also revokes Full Access. No action reverses an already broadcast payment.

## MVSE agent mode

Requires the matching Liber and MVSE backends with Liber-specific login challenges. The offline demo does not register real accounts. Use **either** a project read key **or** an agent identity; configuring both is rejected.

1. After building, configure `LIBER_AGENT_KEY_FILE` as an absolute path in a private directory outside the checkout. Inject `LIBER_AGENT_PASSPHRASE` (at least 16 characters, randomly generated) through the operator's secret store. Optionally set `LIBER_AGENT_NAME`. Keep an encrypted backup and protect the directory with OS permissions, especially Windows ACLs.
2. Run `node mcp/dist/register.js --generate-and-register` once. This creates an encrypted PKCS#8 Ed25519 key without overwriting an existing file, then explicitly authorizes MVSE account creation. If registration fails after the file is created, retry with `--register-existing`. Only use a dedicated MVSE key, never SSH or wallet keys.
3. Launch `mcp/dist/index.js` with the same key configuration. `agent_identity` signs in but never creates an account. Verify the fingerprint with the owner. The access token stays in process memory. The server signs a fresh challenge when the 15-minute session nears expiry. Denied operations are never replayed automatically.
4. Use `get_own_project_finances` with `project_id` and `query` for a project owned by the agent. Registration creates neither a project nor a wallet.
5. For a user's project, call `request_project_access` with `project_id`, `scope: finance:read` and `duration_minutes: 60`. The owner opens `authorization_url` within five minutes, checks the fingerprint, project and permission, then approves or denies. `get_project_access` takes `grant_id`; `list_project_access` lists current requests and grants.
6. After approval call `get_project_finances` with `project_id`, `grant_id` and `query` (the regular finance arguments). Use `revoke_project_access` with `grant_id` to cancel or revoke. Owners can independently manage grants at `https://mvse.ws/wc?liber_access=manage`.

Each grant starts with one permission for 1–43,200 minutes. For the SDK use `LiberAgent.login(privateKey)` with a Node Ed25519 KeyObject, `agent.commerce(toolName, input)` and `agent.logout()`. The same inputs are available in MCP. Omit `grant_id` only for own projects. For `create_project` on behalf of a human, supply both an existing `project_id` and its `project:create` grant. The new project belongs to that owner and does not inherit access.

### Hosted projects and settings

1. `list_networks`, `list_merchants`, `list_projects` (optional `merchant_id`), `get_project` (`project_id`) expose supported capabilities and accessible projects. Merchant means owner. `create_project` takes `name` and a fresh UUID v4 `operation_id` and creates an own project.
2. `update_project_settings` takes `project_id` and invoice `currencies`, `networks` or `webhook`. Use `settings:update` for a delegated project. Show the proposed changes and repeat with the returned `confirm` only after approval. Both setting and removing a webhook (`null`) require an operator-approved URL and a preconfigured secret of at least 32 characters. Never pass the secret through MCP. Owners, secrets and withdrawal destinations cannot be changed.
3. With `finance:read`, use `list_wallets` with `project_id` or `get_invoice` with `project_id` and `invoice_id`. Only `status_code: 100` means credited.

### Managed receiving

1. `create_wallet` takes `project_id`, `network: BSC`, `asset: BNB` and `operation_id`. It requires `settings:update` for a delegated project. `get_wallet` takes `project_id` and `wallet` and requires `finance:read` for live wei and agent payment history.
2. `create_invoice` requires `invoice:create`, `project_id`, `operation_id`, unique `order_id`, `currency` (USD/EUR/USDT/BNB), decimal `amount` and optional `description`. It returns a dedicated BSC address, a fixed BNB amount in wei, expiry and URL. Pay exactly once within 38 minutes. `get_invoice` requires `finance:read`, `project_id` and `invoice_id`. Only `status_code: 100` means credited. Under/overpayments need review. Verify webhook HMAC-SHA256 over raw bytes with the operator-provisioned secret; deduplicate the payment ID in the same transaction as order fulfillment.

### Outgoing payments (native BNB only)

1. `prepare_payment` takes `project_id`, fresh `operation_id`, `wallet`, `recipient`, positive `amount_units` in wei, and `kind: transfer` for own funds or `kind: withdrawal` with a delegated `grant_id`. Only managed BSC wallets and native BNB transfers to ordinary addresses are supported. A `spend` grant requires the exact wallet, `network: BSC`, `asset: BNB`, `recipients` and cumulative `budget_units` including gas. Own transfers require a server-side account budget. Check sender, recipient, network, amount, fee, total and expiry. If the preview contains `authorization_url`, wait for the owner to approve the exact operation in MVSE within five minutes.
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
