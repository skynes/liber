# Liber — Give your AI agent a wallet.

**[Bitcoin](docs/agent.md#bitcoin):** create a managed `bc1q` wallet and send BTC from your own project through MCP without operator spending caps. Review the amount, miner fee and change in satoshis. Payments complete after six confirmations.

**[Ethereum](docs/agent.md#ethereum):** create a managed wallet and send ETH or USDT ERC-20 from your own project without operator spending caps. Keep ETH for gas. Ethereum USDT uses 6 decimals, not 18 as on BSC.

**[TRON](docs/agent.md#tron):** create a wallet and send TRX or USDT TRC-20 from your own project without operator spending caps. Fund it with TRX for activation and fees. USDT recipients must already be active.

**[Managed Solana](docs/agent.md#solana):** create a SOL wallet, check SOL and SPL USDT balances, and preview or send permitted transfers from an agent-owned project. SOL pays network fees and any recipient token account deposit. Check `list_networks` before use.

English · [Русский](README.ru.md) · [简体中文](README.zh-CN.md)

Developer preview. The TypeScript SDK (`@skynes/liber`) and stdio server (`@skynes/liber-mcp`) support project read keys, MVSE agents and a separate watch-only [self-hosted mode](docs/self-hosted.md). These are workspace names, not published packages. **An enabled Cloud server can send real BNB and BEP-20 USDT from agent-owned wallets. Gas is paid in BNB.** Login signatures are not payment signatures.

**Personal wallets:** [Direct BSC/BNB and Ethereum/ETH mode](docs/personal.md) keeps encrypted keys with the operator. Start with `list_networks`. The owner can view recovery words once in a private terminal, never through MCP. Direct transfers require separate approval and are disabled by default.

## Try it offline

Use Node.js 22 or 24 and npm from this directory:

```sh
npm ci
npm test
npm run demo
```

`npm test` builds both packages. The demo launches the compiled server over stdio and replaces HTTP in that child process with synthetic responses. It needs no account or network after installation. The example shop has 25.01 USDT total, 5 on hold and 20.01 available. The demo is not a live price source.

## Connect an MCP host

Run `npm run build`, then replace the absolute path in your host configuration. On Windows, forward slashes work in JSON. Launch Node directly: npm banners on stdout can break stdio.

```json
{
  "mcpServers": {
    "liber": {
      "command": "node",
      "args": ["/absolute/path/to/liber/mcp/dist/index.js"]
    }
  }
}
```

The normal server makes live requests to `https://liber.ws`. For project finance only, inject `LIBER_READ_API_KEY` into the child process through the host's secret manager. Use a dedicated project **read-only** key, never a full API key. The server cannot distinguish their privileges. Do not paste credentials into prompts or tool arguments. No `.env` file is loaded. The key is only sent to `/Project`; redirects are disabled.

| Tool | Example arguments | Result |
| --- | --- | --- |
| `get_project_finances` | `{"action":"withdrawals","status":"pending","limit":20}` | One project's balance, transactions, invoices, withdrawals or fees |
| `check_invoice` | `{"invoice_id":"0123456789abcdef01234567"}` | Public invoice status, not proof of ownership |
| `get_rates` | `{"from":"USD","to":"EUR"}` | Value of one unit, not an executable price |
| `convert_currency` | `{"from":"USD","to":"EUR","amount":"12.50"}` | Indicative conversion; `fetched_at` is not a market timestamp |
| `swap_quote` | `fromChain`, `toChain`, `fromToken`, `toToken`, `fromAddress`, `fromAmount`, optional `toAddress` | LI.FI estimate only, without transaction payloads. Addresses are shared with the provider. Use integer strings in base units. |

## Agent mode and SDK

In Liber Cloud, agents can create projects, managed BSC wallets and invoices for native BNB. Check `list_networks` first. Owners can change [delegated access](docs/agent.md) in MVSE: **Auto** (default) allows basic actions and bounded repeats after approval, **Manual** asks before each change or payment, and **Full Access** allows all supported project operations, including unlimited withdrawals to new recipients. Agent-owned transfers need no operator budget; keep enough native balance for fees. Managed wallets never return a recovery phrase. Use [personal mode](docs/personal.md) for direct control.

Read the [agent and SDK guide](docs/agent.md) for identity setup, owner consent, invoices and payments. Start with `list_projects` before creating a project. See [project creation and retries](docs/projects.md) for quotas and recovery after a timeout.

## License

[MIT](LICENSE) covers this repository. It does not grant access to hosted services.
