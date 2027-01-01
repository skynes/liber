import { offlineClient } from './client.mjs';

const client = await offlineClient();
try {
  console.log('Offline demo — synthetic data only');
  console.log((await client.listTools()).tools.map(tool => tool.name));
  for (const action of ['balance', 'transactions', 'withdrawals']) {
    const response = await client.callTool({ name: 'get_project_finances', arguments: { action } });
    if (response.isError) throw new Error(response.content[0].text);
    console.log(response.structuredContent);
  }
} finally {
  await client.close();
}
