# Agent and SDK guide

Call `list_networks` first. Cloud lists **BSC/BNB** as a managed integration, not a promise that every operation is enabled. Check `create_wallet_enabled`, `receive_enabled`, `invoice_enabled` and `spending_enabled`. Missing creation, receiving and invoicing flags are treated as disabled by the SDK. Managed wallets never return a recovery phrase. To control your own key, use a separate [personal wallet](personal.md) process. A quote, a cached balance or a supported invoice currency does not imply wallet support.

Liber Cloud supports agent identity, network discovery, own projects and access approved by a project owner. Request `finance:read`, `invoice:create` and `settings:update` separately. Owners can approve, deny or revoke access in MVSE.

**Spending is denied without authorization.** `spending_enabled` is specific to the authenticated agent. A positive flag means the network is enabled, not that a particular payment is authorized. Owners can transfer their available balance less network costs without an operator budget. Delegated withdrawals still require a valid grant. Confirm the withdrawal arrangements before depositing. Personal wallets cannot sign for managed addresses.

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

### Bitcoin

Call Cloud `list_networks` (`X-Liber-Bitcoin: 1` for raw HTTP). Require `BITCOIN` and the corresponding enabled flags. BTC only: no USDT, delegated spending, invoices or Lightning.

1. Use `create_wallet` with `project_id`, a fresh UUID v4 `operation_id`, `network: BITCOIN`, `asset: BTC`. Save the native SegWit `bc1q` address. `get_wallet` returns confirmed unspent outputs summed in satoshis, excluding pending deposits. Coinbase rewards must mature before spending.
2. For your own project call `prepare_payment` with `kind: transfer`, `network: BITCOIN`, `asset: BTC`, `project_id`, a new `operation_id`, `wallet`, `recipient` and a positive integer string `amount_units`. One BTC is `100000000` satoshis. Use a mainnet address, not a payment URI. Dust payments are rejected.
3. Review `fee_units`, `sat_per_vbyte`, `input_count` and `total_units` (amount plus miner fee). `change_units` goes back to the original wallet. Any remainder too small for a change output is included in the displayed fee.
4. After approval, call `execute_payment` with `operation_id` and `confirm`. A changed input set or fee requires a fresh preview and approval. Poll `get_payment` until six confirmations. Do not resend a submitted or unknown payment, even if the explorer cannot find it.

### Ethereum

Use Cloud `list_networks` (`X-Liber-Ethereum: 1` for raw HTTP). Require `ETHEREUM`, chain ID 1 and the relevant enabled flags. Only the project owner can create wallets and send funds. No delegated withdrawals, invoices or arbitrary contracts.

1. Call `create_wallet` with `project_id`, a fresh UUID v4 `operation_id`, `network: ETHEREUM`, `asset: ETH`. Use the returned address, not a BSC wallet. Call `get_wallet` with `include_usdt: true` for both balances.
2. Call `prepare_payment` with `kind: transfer`, `network: ETHEREUM`, `asset: ETH` or `USDT`, `project_id`, a new `operation_id`, `wallet`, an ordinary recipient address without contract code, and `amount_units`. One ETH is `1000000000000000000` wei. One USDT is `1000000` units, not the 18-decimal BSC amount.
3. Verify the recipient and fee in ETH wei. For USDT check `usdt.spending_enabled` and contract `0xdac17f958d2ee523a2206206994597c13d831ec7`. ETH totals include gas; USDT totals exclude the separate maximum ETH fee. Keep ETH for gas.
4. After approval call `execute_payment` with the original `operation_id` and `confirm`. If gas rose and execution was rejected before broadcast, request a fresh quote and approval. Poll `get_payment` until finalized. Never retry an unknown transfer with a new ID.

### TRON

Use Cloud `list_networks` (`X-Liber-Tron: 1` for raw HTTP clients). Stop if `TRON` is missing or disabled. Only owner transfers are supported; no grants, invoices, arbitrary tokens or memo destinations.

1. With `create_wallet_enabled`, pass `project_id`, a fresh UUID v4 `operation_id`, `network: TRON` and `asset: TRX` to `create_wallet`. Keep the returned Base58Check address case-sensitive. Reuse the same ID on retry.
2. `get_wallet` with `include_usdt: true` returns `active`, `balance_units` and `usdt.balance_units`. Both assets use 6 decimals. Fund the new wallet with TRX to activate it and cover fees. Receiving USDT alone does not guarantee the account is active.
3. Check `spending_enabled`, plus `usdt.spending_enabled` for tokens. Use `prepare_payment` with `network: TRON`, `kind: transfer`, `asset: TRX` or `USDT`, `project_id`, a new `operation_id`, `wallet`, `recipient` and `amount_units` (e.g. `"1000000"` for one unit). TRX can activate a new address; TRC-20 requires an active recipient. Verify the USDT contract `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`.
4. Review the destination, amount and estimated `fee_units` in sun (millionths of TRX). This includes `bandwidth_units`, `activation_units` and `energy_limit_units`. `total_units` includes fees for TRX only. The estimate does not count available free or staked resources. Keep enough TRX even when sending USDT.
5. Run `execute_payment` with the original `operation_id` and `confirm` only after approval. Poll `get_payment` until `completed`. Do not resubmit an uncertain transfer with another ID.

### TON

Use Cloud `list_networks` (raw HTTP: `X-Liber-Ton: 1`). Stop if `TON` is absent or the required flag is false. Only your own projects are supported, without grants, invoices or memo fields.

1. With `create_wallet_enabled`, use `create_wallet` with `project_id`, a new UUID v4 `operation_id`, `network: TON` and `asset: GRAM`. Keep the returned V5R1 mainnet `UQ` address case-sensitive. Reuse the UUID on retries.
2. Read `get_wallet` with `project_id`, `wallet` and `include_usdt: true`. GRAM uses 9 decimals, USDT uses 6. The supported Jetton master is `EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs`.
3. Require `spending_enabled` and, for USDT, `usdt.spending_enabled`. Call `prepare_payment` with `project_id`, a fresh `operation_id`, `network: TON`, `kind: transfer`, `asset: GRAM` or `USDT`, `wallet`, `recipient` and integer string `amount_units`. Use the recipient owner address, not the Jetton wallet. Active V4R2/V5R1 wallets accept `EQ` or `UQ`; uninitialized addresses require `UQ`. Never use destinations that require a memo.
4. Review the amount, address and GRAM costs before `execute_payment` with `operation_id` and `confirm`. `fee_units` reserves 0.01 GRAM, not the actual fee. A USDT transfer also attaches 0.1 GRAM (`attached_units`), separate from the token amount.
5. Poll `get_payment` with the same ID. Only `completed` confirms delivery. Do not resubmit uncertain payments under another ID. `hash` identifies the external message; `transaction_hash` identifies the source wallet transaction once reconciled.

### Solana

Use the updated Cloud SDK/MCP. `list_networks` automatically requests Solana support (`X-Liber-Solana: 1` for raw HTTP clients). Select `network: SOLANA` by name. If absent or disabled, stop. This is mainnet only, not personal or watch-only mode. No delegated creation, delegated spending, swaps or Solana invoices.

1. With `create_wallet_enabled`, call `create_wallet` with your own `project_id`, a new UUID v4 `operation_id`, `network: SOLANA` and `asset: SOL`. Reuse that ID on retry. Keep the returned address case-sensitive. Never request private keys.
2. `get_wallet` with `project_id`, `wallet` and `include_usdt: true` returns lamports (`balance_units`, 9 decimals) and the canonical associated USDT token account (`usdt.account`, `usdt.balance_units`, 6 decimals). Other token accounts are not summed. A missing account reads as zero. Use the owner address to receive funds from wallets supporting SPL transfers.
3. Require `spending_enabled` and, for tokens, `usdt.spending_enabled`. Example `prepare_payment` arguments for **1 USDT**, replacing both address placeholders and the IDs:

```json
{
  "project_id": "<project ID>", "operation_id": "<fresh UUID v4>",
  "network": "SOLANA", "asset": "USDT", "kind": "transfer",
  "wallet": "<managed owner address>", "recipient": "<recipient owner address>",
  "amount_units": "1000000"
}
```

4. Check the recipient is an ordinary wallet, not an ATA, PDA, program or exchange requiring a custom memo. Verify mint `Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB`. Show token `total_units` separately from SOL costs: `fee_units` plus up to `rent_units` lamports for creating the recipient ATA. For native SOL set `asset: SOL`; `1000000000` lamports is 1 SOL, `total_units` includes the fee. Never reuse BSC's 18-decimal amounts.
5. After approval, call `execute_payment` with the same `operation_id` and the preview's `confirm` before expiry. A changed fee or rent invalidates the quote. Check `get_payment` with that ID until finalized. A timeout, `submitted`, `review` or `unknown` is not permission to send again. Escalate unresolved operations to the operator. Never retry with a different ID while a payment might have been submitted.

### Outgoing payments (BSC)

For **USDT BEP-20** use the same managed BSC wallet, `kind: transfer`, `asset: USDT`, no grant. Require `list_networks` → `usdt.spending_enabled` and contract `0x55d398326f99059ff775485246999027b3197955`. Read `get_wallet` with `include_usdt: true`: `usdt.balance_units` and native `balance_units` both use 18 decimals. `amount_units` and `total_units` are the same token amount; `fee_units` is a separate **maximum** in BNB wei. Show both and the contract before approval. Never fall back to BNB. Delegated USDT and token invoices are not supported. Use `execute_payment` and `get_payment` as described below for both assets.

For **native BNB** (default):

1. `prepare_payment` takes `project_id`, fresh `operation_id`, `wallet`, `recipient`, positive `amount_units` in wei, and `kind: transfer` for own funds or `kind: withdrawal` with a delegated `grant_id`. Both assets require managed BSC wallets and recipients without contract code. A `spend` grant requires the exact wallet, `network: BSC`, `asset: BNB`, `recipients` and cumulative `budget_units` including gas. Check sender, recipient, network, amount, fee, total and expiry. If the preview contains `authorization_url`, wait for the owner to approve the exact operation in MVSE within five minutes.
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
