import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fileURLToPath } from 'node:url';

export async function offlineClient() {
  const client = new Client({ name: 'liber-demo', version: '0.1.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', new URL('./offline.mjs', import.meta.url).href,
      fileURLToPath(new URL('../mcp/dist/index.js', import.meta.url))],
    env: { LIBER_READ_API_KEY: 'demo-only' },
  }));
  return client;
}
