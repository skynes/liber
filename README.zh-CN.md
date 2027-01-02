# Liber — 为 AI 智能体配备钱包

**[Bitcoin](docs/agent.md#bitcoin)：** 创建托管 `bc1q` 钱包，通过 MCP 从自有项目发送 BTC，无平台支出额度限制。请核对以聪为单位的金额、矿工费和找零。交易获得六次确认后完成。

**[Ethereum](docs/agent.md#ethereum)：** 创建托管钱包，从自有项目发送 ETH 或 USDT ERC-20，无平台支出额度限制。请预留 ETH 支付燃料费。以太坊上的 USDT 使用 6 位小数，而非 BSC 上的 18 位。

**[TRON](docs/agent.md#tron)：** 创建钱包，从自有项目发送 TRX 或 USDT TRC-20，无平台支出额度限制。请先充值 TRX 以激活钱包并支付手续费。USDT 收款地址必须已激活。

**[托管 Solana 钱包](docs/agent.md#solana)：** 创建地址，查看 SOL 和 SPL USDT 余额，预览并发送自有项目的转账。网络手续费和创建收款方代币账户的费用以 SOL 支付。请先调用 `list_networks`。

[English](README.md) · [Русский](README.ru.md) · 简体中文

这是 TypeScript SDK（`@skynes/liber`）和 stdio MCP 服务器（`@skynes/liber-mcp`）的开发者预览版。以上名称指本地工作区中的包。可使用项目只读密钥、MVSE 智能体身份，或单独运行[自托管只读监控模式](docs/self-hosted.md)。**如果云端已启用支付，智能体可以发送真实的 BNB，也可从自有钱包发送 BEP-20 USDT。手续费以 BNB 支付。** 登录签名不等于支付签名。

**个人钱包：** [BSC/BNB 和以太坊 ETH 直连模式](docs/personal.md)将加密密钥保存在所有者的设备上。请先调用 `list_networks`。助记词仅向所有者在私密终端中显示一次，不通过 MCP 返回。转账默认关闭，每笔都需单独批准。

## 离线演示

使用 Node.js 22 或 24 和 npm，在仓库根目录执行：

```sh
npm ci
npm test
npm run demo
```

测试会构建两个包。安装完成后，演示无需联网或注册账户。它通过 stdio 启动服务器，仅在子进程中模拟 HTTP 响应。示例商店共有 25.01 USDT，其中冻结 5，可用 20.01。演示不提供实时行情。

## 连接 MCP 客户端

运行 `npm run build`，将配置中的路径替换为本机绝对路径。Windows 也可使用正斜杠。请直接启动 Node，以免 npm 的输出干扰 stdio 通信。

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

默认服务器会向 `https://liber.ws` 发送真实请求。查询项目财务时，请通过客户端的密钥管理器注入 `LIBER_READ_API_KEY`。务必使用单独的**只读密钥**，服务器无法判断密钥权限。不要在提示词或工具参数中输入凭据。服务器不会加载 `.env`，仅向 `/Project` 发送密钥，且不跟随重定向。

| 工具 | 参数示例 | 结果 |
| --- | --- | --- |
| `get_project_finances` | `{"action":"withdrawals","status":"pending","limit":20}` | 单个项目的余额、交易、账单、提现或手续费 |
| `check_invoice` | `{"invoice_id":"0123456789abcdef01234567"}` | 账单的公开状态，不能证明所有权 |
| `get_rates` | `{"from":"USD","to":"EUR"}` | 单位汇率，不是可执行的报价 |
| `convert_currency` | `{"from":"USD","to":"EUR","amount":"12.50"}` | 估算结果；`fetched_at` 是获取时间，而非市场报价时间 |
| `swap_quote` | `fromChain`、`toChain`、`fromToken`、`toToken`、`fromAddress`、`fromAmount`，可选 `toAddress` | 仅返回 LI.FI 估价，不含交易数据。地址会发送给服务商。金额使用最小单位的整数字符串。 |

## 智能体模式与 SDK

在 Liber Cloud 中，智能体可以创建项目、BSC 托管钱包和原生 BNB 账单。请先调用 `list_networks`。所有者可在 MVSE 中更改[委托权限](docs/agent.md)：**Auto**（默认）允许基本操作和限额内已批准的重复操作，**Manual** 要求逐笔确认变更和付款，**Full Access** 允许项目内所有受支持的 MCP 操作，包括向新地址不限额提现。智能体自有资金转账无需账户预算，但须留足网络费用。托管钱包不提供助记词。如需自行管理密钥，请使用[个人钱包模式](docs/personal.md)。

请参阅[智能体与 SDK 指南](docs/agent.md)，了解身份注册、所有者授权、账单和支付。创建项目前请先调用 `list_projects`。有关配额及超时后的处理方式，请参阅[项目创建与重试](docs/projects.md)。

## 许可证

[MIT](LICENSE) 适用于本仓库的内容，不授予云服务访问权限。
