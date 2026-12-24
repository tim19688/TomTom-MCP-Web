import 'dotenv/config';
import { mcpManager } from './mcpClient.js';

async function main() {
  console.log('Testing connection to TomTom Traffic Analytics MCP...');
  try {
    const status = await mcpManager.connect();
    console.log('\nConnection Status:', status.status);
    console.log('Keys configured:', status.keys);
    console.log(`Loaded ${status.toolCount} tools:\n`);
    for (const tool of mcpManager.tools) {
      const firstLine = (tool.description || '').split('\n')[0];
      console.log(`  - ${tool.name}: ${firstLine}`);
    }
  } catch (err) {
    console.error('Failed to connect to TomTom MCP:', err.message);
    process.exitCode = 1;
  } finally {
    await mcpManager.disconnect();
  }
}

main();
