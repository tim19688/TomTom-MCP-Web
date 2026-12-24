import dotenv from 'dotenv';
dotenv.config({ override: true });
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { mcpManager } from './mcpClient.js';
import { runTrafficAnalysisAgent } from './agent.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '2mb' }));
app.use(express.static(PUBLIC_DIR));

function hasServerGeminiKey() {
  const key = process.env.GEMINI_API_KEY?.trim();
  return Boolean(key && !key.startsWith('your_'));
}

app.get('/api/status', (_req, res) => {
  res.json({
    ok: true,
    mcp: mcpManager.getStatus(),
    gemini: {
      hasServerKey: hasServerGeminiKey(),
      defaultModel: process.env.GEMINI_MODEL || 'gemini-3-flash-preview',
      availableModels: [
        { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash（推薦・快速均衡）' },
        { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite（輕量極速）' },
        { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro（深度推理）' },
      ],
    },
  });
});

app.post('/api/mcp/reconnect', async (req, res) => {
  const { tomtomApiKey, tomtomMovePortalKey } = req.body || {};
  const overrides = {};
  if (typeof tomtomApiKey === 'string' && tomtomApiKey.trim()) {
    overrides.tomtomApiKey = tomtomApiKey.trim();
  }
  if (typeof tomtomMovePortalKey === 'string' && tomtomMovePortalKey.trim()) {
    overrides.tomtomMovePortalKey = tomtomMovePortalKey.trim();
  }

  try {
    const status = await mcpManager.connect(
      Object.keys(overrides).length > 0 ? overrides : null
    );
    res.json({ ok: true, mcp: status });
  } catch (error) {
    res.status(500).json({
      ok: false,
      error: error.message || '重新連線 TomTom MCP 失敗',
      mcp: mcpManager.getStatus(),
    });
  }
});

app.post('/api/chat', async (req, res) => {
  const { messages, model, geminiApiKey } = req.body || {};

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ ok: false, error: 'messages 不可為空' });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const abortController = new AbortController();
  req.on('close', () => {
    abortController.abort();
  });

  const sendEvent = (payload) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    await runTrafficAnalysisAgent({
      messages,
      model,
      geminiApiKey,
      signal: abortController.signal,
      onEvent: sendEvent,
    });
    sendEvent({ type: 'done' });
  } catch (error) {
    if (!abortController.signal.aborted) {
      sendEvent({
        type: 'error',
        message: error.message || '分析過程發生未預期的錯誤',
      });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

async function startServer() {
  // Connect to TomTom MCP on startup (non-fatal if keys are configured later)
  try {
    await mcpManager.connect();
  } catch (error) {
    console.warn('[Server] Initial MCP connection warning:', error.message);
  }

  const server = app.listen(PORT, () => {
    console.log(`[Server] TomTom MCP Web running at http://localhost:${PORT}`);
  });

  const shutdown = async () => {
    console.log('\n[Server] Shutting down...');
    server.close();
    await mcpManager.disconnect();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer();
