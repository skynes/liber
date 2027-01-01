# Personal wallets over stdio

This optional mode creates **one independent wallet per configured network**, on your computer. It does not register a Liber account, use a Liber project, or share a key with Cloud. Use separate MCP processes for separate modes.

| Mode | Network and native asset | Receive | Send | Recovery |
| --- | --- | --- | --- | --- |
| Personal | `BSC` / BNB (56), `ETHEREUM` / ETH (1) | Address, finalized balance and transfer check | Direct RPC, separate owner approval | Owner terminal |
| Managed Cloud | `BSC` / BNB (56) | Only if enabled | Only if enabled with budget and permissions | Operator only |
| Watch-only | `BSC` / BNB (56) | Preconfigured addresses and invoices | Never | External wallet |

No tokens, contract calls, bridges or other networks are supported by personal mode. Never send a token just because its address looks compatible. `list_networks` describes configured capabilities, not RPC availability. Start there before each workflow.

## Set up

Use Node 22.13+ or 24 and the built workspace. The optional signer requires a trusted installation of `ethers` v6 (tested with 6.17.0) resolvable from the MCP process; it is **not** installed by the base workspace. For an existing managed dependency directory set `NODE_PATH` to its absolute `node_modules` path. Check with `node -p "require('ethers').version"`. Run `node --test test/personal.test.mjs` before using your own configuration. It uses disposable keys and simulated RPC responses.

Run under a dedicated OS account. Do not give the agent a shell, filesystem access, terminal capture or access to the server's environment. A process with the password and database can control the funds outside MCP. Create a private directory outside the checkout (0700 on POSIX; restrict Windows ACLs) and a separate private configuration file:

```json
{
  "directory": "/secure/personal-wallet",
  "rpc": { "BSC": "https://bsc.example.invalid/", "ETHEREUM": "https://ethereum.example.invalid/" },
  "allow_broadcast": false
}
```

Replace placeholders with trusted HTTPS RPCs supporting `finalized`, or omit an unused network. Set `LIBER_PERSONAL_CONFIG` to the absolute configuration path and inject `LIBER_PERSONAL_PASSWORD` (random, at least 32 characters) from a secret store. Never supply secrets as tool arguments. Do not mix these variables with Cloud or watch-only credentials. Run `node mcp/dist/index.js` over stdio.

## Before receiving

1. Call `create_wallet` with `network` and a UUID v4 `operation_id`. Keep the same ID for retries. `list_wallets` returns addresses and recovery display status, not secrets.
2. In a private, unrecorded terminal with the same configuration, run `node mcp/dist/index.js --show-recovery-once BSC` (or `ETHEREUM`). Type `SHOW`. Save the words offline, verify the address in a compatible offline wallet and clear scrollback. Never give the words to the model. The display flag is consumed before printing; interruption can consume it. This is a one-time UI, not a guarantee against copying the encrypted keystore. The standard derivation path is `m/44'/60'/0'/0/0`.
3. Back up the directory with the process stopped, and store the password separately. Do not fund before verifying recovery. Do not delete initialization markers or restore a stale operation journal and resume spending without reconciliation.
4. `get_wallet` takes `network` and reads the finalized balance. `check_transfer` takes `network`, transaction `hash` and expected `amount_units` in wei. Only `exact` indicates a successful finalized direct native transfer to this address matching the amount. It does **not** bind a buyer or order. Deduplicate `(network, hash)` persistently and check payer and timing before crediting. This is not an invoice service.

## Direct transfers

`prepare_payment` takes a new UUID v4 `operation_id`, `network`, a lowercase `recipient` address and positive integer `amount_units` as a string. Only simple native transfers to addresses without code are supported. Both assets use 18 decimals. Review network, sender, recipient, amount, fee and total in wei, and expiry. Never reuse an ID for different terms.

Sending is disabled by default. To authorize **real funds**, the owner must enable `allow_broadcast`, restart the process, then run `node mcp/dist/index.js --approve-payment <operation_id>` in a private terminal. Independently verify the displayed terms and enter the intended recipient. This creates a local approval for the exact preview, valid only until its five-minute expiry. The agent must never create approval files. Call `execute_payment` with `operation_id` and the original `confirm`. The transaction goes to the configured RPC, not Liber.

After a timeout use `get_payment` with the same `operation_id`. `unknown` and `submitted` block other sends on that network until reconciled. Never change IDs to retry. Only `completed` indicates confirmed success. Disabling broadcast cannot cancel submitted transactions.
