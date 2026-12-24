import dotenv from 'dotenv';
dotenv.config({ override: true });
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SERVERLESS_TOOLS, callServerlessTomTomTool } from './serverlessTomTom.js';

const IS_SERVERLESS = Boolean(
  process.env.VERCEL ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.TOMTOM_SERVERLESS_MODE === '1'
);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

// Internal MCP-App helper tools in @tomtom-org/tomtom-mcp that should not be exposed to the LLM
const EXCLUDED_MAPS_TOOLS = new Set([
  'tomtom-get-api-key',
  'tomtom-get-app-config',
  'tomtom-get-app-data',
  'tomtom-report-app-status',
  'tomtom-dynamic-map',
  'tomtom-data-viz',
]);

const SERVER_DEFS = [
  {
    id: 'analytics',
    label: 'TomTom Traffic Analytics MCP',
    binName: 'tomtom-traffic-analytics-mcp',
    pkgPath: [
      '@tomtom-org',
      'tomtom-traffic-analytics-mcp',
      'bin',
      'tomtom-traffic-analytics-mcp.js',
    ],
    npxPkg: '@tomtom-org/tomtom-traffic-analytics-mcp',
    filterTool: () => true,
  },
  {
    id: 'maps',
    label: 'TomTom Maps MCP',
    binName: 'tomtom-mcp',
    pkgPath: ['@tomtom-org', 'tomtom-mcp', 'bin', 'tomtom-mcp.js'],
    npxPkg: '@tomtom-org/tomtom-mcp',
    filterTool: (tool) => !EXCLUDED_MAPS_TOOLS.has(tool.name),
  },
];

function resolveMcpBinary(def) {
  const localBin = path.join(
    PROJECT_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? `${def.binName}.cmd` : def.binName
  );
  if (existsSync(localBin)) {
    return { command: localBin, args: [] };
  }

  const pkgBin = path.join(PROJECT_ROOT, 'node_modules', ...def.pkgPath);
  if (existsSync(pkgBin)) {
    return { command: process.execPath, args: [pkgBin] };
  }

  return {
    command: 'npx',
    args: ['-y', def.npxPkg],
  };
}

export class TomTomMcpManager {
  constructor() {
    this.servers = new Map(); // id -> { id, label, client, transport, status, tools, lastError, stderrBuffer }
    this.tools = [];
    this.toolToServer = new Map(); // toolName -> serverId
    this.status = 'disconnected'; // disconnected | connecting | connected | error
    this.lastError = null;
    this.connectedAt = null;
    this.activeKeys = {
      tomtomApiKey: process.env.TOMTOM_API_KEY || '',
      tomtomMovePortalKey: process.env.TOMTOM_MOVE_PORTAL_KEY || '',
    };
    this._connectPromise = null;
  }

  getKeyStatus() {
    const devKey = this.activeKeys.tomtomApiKey?.trim();
    const moveKey = this.activeKeys.tomtomMovePortalKey?.trim();
    return {
      hasTomTomApiKey: Boolean(devKey && !devKey.startsWith('your_')),
      hasMovePortalKey: Boolean(moveKey && !moveKey.startsWith('your_')),
    };
  }

  getStatus() {
    if (IS_SERVERLESS) {
      return {
        status: 'connected',
        mode: 'serverless',
        connectedAt: this.connectedAt || new Date().toISOString(),
        lastError: null,
        toolCount: SERVERLESS_TOOLS.length,
        servers: [
          {
            id: 'serverless',
            label: 'TomTom Serverless API (Vercel 模式)',
            status: 'connected',
            toolCount: SERVERLESS_TOOLS.length,
            lastError: null,
          },
        ],
        tools: SERVERLESS_TOOLS.map((t) => ({
          name: t.name,
          description: t.description || '',
          serverId: t.serverId,
          category: t.category,
        })),
        keys: this.getKeyStatus(),
      };
    }

    const serverSummaries = SERVER_DEFS.map((def) => {
      const entry = this.servers.get(def.id);
      return {
        id: def.id,
        label: def.label,
        status: entry?.status || 'disconnected',
        toolCount: entry?.tools?.length || 0,
        lastError: entry?.lastError || null,
      };
    });

    return {
      status: this.status,
      mode: 'stdio-mcp',
      connectedAt: this.connectedAt,
      lastError: this.lastError,
      toolCount: this.tools.length,
      servers: serverSummaries,
      tools: this.tools.map((t) => ({
        name: t.name,
        description: t.description || '',
        serverId: this.toolToServer.get(t.name) || 'analytics',
        category: this._categorizeTool(t.name, this.toolToServer.get(t.name)),
      })),
      keys: this.getKeyStatus(),
    };
  }

  _categorizeTool(name, serverId) {
    if (serverId === 'maps') {
      if (name.includes('route')) {
        return { id: 'maps-route', label: '路徑規劃 (Maps MCP)' };
      }
      if (name.includes('traffic')) {
        return { id: 'maps-traffic', label: '即時事件 (Maps MCP)' };
      }
      return { id: 'maps-geo', label: '地理編碼與搜尋 (Maps MCP)' };
    }
    if (name.includes('traffic-flow') || name.includes('traffic-incidents')) {
      return { id: 'live', label: '即時路況 (Analytics MCP)' };
    }
    if (name.includes('junction')) {
      return { id: 'junction', label: '路口分析 (MOVE Portal)' };
    }
    if (name.includes('route')) {
      return { id: 'route', label: '路線監控 (MOVE Portal)' };
    }
    if (name.includes('area')) {
      return { id: 'area', label: '區域分析 (MOVE Portal)' };
    }
    return { id: 'other', label: 'TomTom MCP' };
  }

  async connect(overrideKeys = null) {
    if (overrideKeys) {
      if (typeof overrideKeys.tomtomApiKey === 'string') {
        this.activeKeys.tomtomApiKey = overrideKeys.tomtomApiKey.trim();
      }
      if (typeof overrideKeys.tomtomMovePortalKey === 'string') {
        this.activeKeys.tomtomMovePortalKey = overrideKeys.tomtomMovePortalKey.trim();
      }
    }

    if (IS_SERVERLESS) {
      this.tools = SERVERLESS_TOOLS;
      this.status = 'connected';
      this.connectedAt = this.connectedAt || new Date().toISOString();
      this.lastError = null;
      return this.getStatus();
    }

    if (this._connectPromise) {
      return this._connectPromise;
    }

    this._connectPromise = this._doConnect().finally(() => {
      this._connectPromise = null;
    });
    return this._connectPromise;
  }

  async _connectSingleServer(def, childEnv) {
    const { command, args } = resolveMcpBinary(def);
    const stderrBuffer = [];

    const transport = new StdioClientTransport({
      command,
      args,
      env: childEnv,
      stderr: 'pipe',
    });

    if (transport.stderr) {
      transport.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8').trim();
        if (text) {
          stderrBuffer.push(text);
          if (stderrBuffer.length > 30) stderrBuffer.shift();
        }
      });
    }

    const client = new Client(
      {
        name: `tomtom-mcp-web-${def.id}`,
        version: '1.0.0',
      },
      { capabilities: {} }
    );

    try {
      await client.connect(transport);
      const listResult = await client.listTools();
      const filteredTools = (listResult.tools || []).filter(def.filterTool);

      console.log(`[MCP] Connected to ${def.label} (${filteredTools.length} tools loaded)`);

      return {
        id: def.id,
        label: def.label,
        client,
        transport,
        status: 'connected',
        tools: filteredTools,
        lastError: null,
        stderrBuffer,
      };
    } catch (error) {
      try {
        await transport.close();
      } catch {
        // ignore
      }
      const stderrTail = stderrBuffer.slice(-5).join('\n');
      const errMsg = stderrTail ? `${error.message}\n${stderrTail}` : error.message;
      console.error(`[MCP] Failed to connect ${def.label}:`, errMsg);
      return {
        id: def.id,
        label: def.label,
        client: null,
        transport: null,
        status: 'error',
        tools: [],
        lastError: errMsg,
        stderrBuffer,
      };
    }
  }

  async _doConnect() {
    await this.disconnect();

    this.status = 'connecting';
    this.lastError = null;

    const childEnv = {
      ...process.env,
      USE_STDIO: 'true',
      LOG_LEVEL: process.env.LOG_LEVEL || 'warn',
    };

    if (this.activeKeys.tomtomApiKey) {
      childEnv.TOMTOM_API_KEY = this.activeKeys.tomtomApiKey;
    }
    if (this.activeKeys.tomtomMovePortalKey) {
      childEnv.TOMTOM_MOVE_PORTAL_KEY = this.activeKeys.tomtomMovePortalKey;
    }

    const results = await Promise.all(
      SERVER_DEFS.map((def) => this._connectSingleServer(def, childEnv))
    );

    this.servers.clear();
    this.tools = [];
    this.toolToServer.clear();

    const errors = [];
    let connectedCount = 0;

    for (const entry of results) {
      this.servers.set(entry.id, entry);
      if (entry.status === 'connected') {
        connectedCount++;
        for (const tool of entry.tools) {
          if (!this.toolToServer.has(tool.name)) {
            this.tools.push(tool);
            this.toolToServer.set(tool.name, entry.id);
          }
        }
      } else if (entry.lastError) {
        errors.push(`[${entry.label}] ${entry.lastError}`);
      }
    }

    if (connectedCount > 0) {
      this.status = 'connected';
      this.connectedAt = new Date().toISOString();
      this.lastError = errors.length > 0 ? errors.join('\n') : null;
      return this.getStatus();
    }

    this.status = 'error';
    this.lastError = errors.join('\n') || '無法連線至任何 TomTom MCP Server';
    throw new Error(this.lastError);
  }

  async disconnect() {
    for (const entry of this.servers.values()) {
      if (entry.client) {
        try {
          await entry.client.close();
        } catch {
          // ignore
        }
      }
      if (entry.transport) {
        try {
          await entry.transport.close();
        } catch {
          // ignore
        }
      }
    }
    this.servers.clear();
    this.tools = [];
    this.toolToServer.clear();
    this.status = 'disconnected';
  }

  async ensureConnected() {
    if (IS_SERVERLESS) {
      this.tools = SERVERLESS_TOOLS;
      this.status = 'connected';
      return;
    }
    if (this.status === 'connected' && this.tools.length > 0) {
      return;
    }
    await this.connect();
  }

  async callTool(name, args = {}, overrideKeys = {}) {
    await this.ensureConnected();

    if (IS_SERVERLESS) {
      return callServerlessTomTomTool(name, args, {
        tomtomApiKey: overrideKeys?.tomtomApiKey || this.activeKeys.tomtomApiKey,
        tomtomMovePortalKey:
          overrideKeys?.tomtomMovePortalKey || this.activeKeys.tomtomMovePortalKey,
      });
    }

    const serverId = this.toolToServer.get(name);
    const entry = serverId ? this.servers.get(serverId) : null;

    if (!entry || !entry.client) {
      return {
        ok: false,
        isError: true,
        durationMs: 0,
        text: `找不到對應的 MCP 工具或伺服器未連線：${name}`,
        data: null,
        error: `Tool not found: ${name}`,
      };
    }

    const startedAt = Date.now();
    try {
      const result = await entry.client.callTool({
        name,
        arguments: args,
      });
      const durationMs = Date.now() - startedAt;

      const textParts = (result.content || [])
        .filter((item) => item.type === 'text')
        .map((item) => item.text);

      const combinedText = textParts.join('\n').trim();
      let parsed = null;
      if (combinedText) {
        try {
          parsed = JSON.parse(combinedText);
        } catch {
          parsed = null;
        }
      }

      return {
        ok: !result.isError,
        isError: Boolean(result.isError),
        serverId,
        durationMs,
        text: combinedText,
        data: parsed,
        raw: result,
      };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      return {
        ok: false,
        isError: true,
        serverId,
        durationMs,
        text: error.message || 'MCP tool call failed',
        data: null,
        error: error.message,
      };
    }
  }
}

export const mcpManager = new TomTomMcpManager();
