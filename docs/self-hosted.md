# Self-hosted BSC payments

Node 24, SQLite, one local database and one watcher per instance. No Liber Cloud account, backend, private keys or signing. Supports only direct native BNB transfers on chain 56, not tokens, internal transfers or exchanges. `node:sqlite` is experimental in the tested runtime.

Run `npm ci --ignore-scripts` and `npm test` from the workspace. Put a private JSON file outside the checkout. Use an existing protected directory for SQLite. Replace every example value, especially the receiving address, with your own. Give each project a distinct 24-character lowercase hex ID, fresh never-used lowercase addresses and a random secret shared with its webhook receiver.

```json
{
  "database": "/absolute/private/shop.sqlite",
  "rpc": "https://your-bsc-rpc.invalid/",
  "projects": [{
    "project_id": "aaaaaaaaaaaaaaaaaaaaaaaa",
    "name": "Shop",
    "addresses": ["REPLACE_WITH_UNUSED_PUBLIC_ADDRESS"],
    "webhook": "https://your-shop.invalid/events",
    "secret": "REPLACE_WITH_RANDOM_SECRET"
  }]
}
```

Set `LIBER_LOCAL_CONFIG` to the absolute path for both processes. Do not set Cloud credentials. Start `node mcp/dist/index.js --watch` under a process supervisor. Connect the MCP host to `node /absolute/path/mcp/dist/index.js` without `--watch` using the same config. Restrict both processes and file permissions to trusted operators. Use a trusted HTTPS BSC RPC supporting `finalized`, full blocks and transaction receipts. The watcher must keep running even when MCP is closed.

`list_projects` shows configured IDs. `create_invoice` takes `project_id`, a unique `order_id`, positive integer `amount_units` in wei and `duration_minutes` (1–1440). Replay the same order to recover the same invoice. Each address is permanently consumed; append new addresses and restart both processes before the pool runs out. `get_invoice` takes `project_id` and `invoice_id`.

Only `paid` is an exact finalized payment. `underpaid` can become `paid` via a top-up. Review `late`, `expired` and `overpaid` manually. The watcher tracks finalized blocks, not mempool deposits. Validate `X-Liber-Signature` (hex HMAC-SHA256 of the raw JSON body), project, invoice, amount and state. Use the signed `event_id` and a unique order constraint in the same transaction as fulfillment. Return 2xx only after durable processing. Delivery is at least once and can arrive out of order. The endpoint is pinned when an event is queued.

## Backup and recovery

Each new invoice is recorded in the main database and an adjacent SQLite allocation journal (`shop.sqlite.allocations`) in one transaction. Use local durable storage for both files. The journal retains the order ID, invoice ID, assigned address, original destination, amount, expiry and starting height. Do not delete it when rolling back the main database. A missing, mismatched or incomplete journal stops startup rather than recycling addresses. On the first upgrade from a pre-journal deployment keep all existing projects configured; the initial journal is seeded from the current invoices.

1. Stop both processes. Back up the database, allocation journal and protected config together. Keep an independent current copy of the journal, particularly after issuing new invoices.
2. Restore the database with the **newest intact journal for that instance**. Leave the current journal in place if only the main database was rolled back. Start the watcher first. It reconstructs newer invoices and replays finalized blocks from the saved cursor. Replayed events keep their IDs. Webhooks stay pinned to the endpoint recorded at issuance. A changed destination pauses delivery until the original endpoint is configured again.
3. Reconcile orders before reopening checkout. If both files were lost or rolled back, neither can prove later address assignments. Recover those orders from the merchant and remove all potentially issued addresses from the available pool. Never use an empty database with an old address pool.
4. Keep old project IDs and webhook secrets. For upgrades back up first, build and test in a fresh checkout, then replace both processes together. Never run two versions against one database.
