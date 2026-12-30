import dotenv from 'dotenv';
dotenv.config({ override: true });
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { mcpManager } from './mcpClient.js';
import { runTrafficAnalysisAgent } from './agent.js';
import { reportStore } from './reportStore.js';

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
      defaultModel: process.env.GEMINI_MODEL || 'gemini-4-neon',
      availableModels: [
        { id: 'gemini-4-neon', label: 'Gemini Neon（Medium・極速模式｜預設）' },
        { id: 'gemini-3.6-flash', label: 'Gemini 3.6 Flash（快速均衡）' },
        { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite（輕量低成本）' },
        { id: 'gemini-3-flash-preview', label: 'Gemini 3 Flash Preview（相容模式）' },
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

// Report Management Endpoints (Page 1 -> Page 2 Report Flow)
app.get('/api/reports', (_req, res) => {
  res.json({
    ok: true,
    reports: reportStore.listSummaries(12),
  });
});

app.post('/api/reports', (req, res) => {
  const { query, model } = req.body || {};
  if (typeof query !== 'string' || !query.trim()) {
    return res.status(400).json({ ok: false, error: '請輸入要查詢的路況分析內容' });
  }
  const report = reportStore.create({
    query: query.trim(),
    model: typeof model === 'string' && model.trim() ? model.trim() : undefined,
  });
  res.status(201).json({ ok: true, report });
});

app.get('/api/reports/:id', (req, res) => {
  const report = reportStore.get(req.params.id);
  if (!report) {
    return res.status(404).json({ ok: false, error: '找不到此分析報告，可能已被清除。' });
  }
  res.json({ ok: true, report });
});

app.delete('/api/reports/:id', (req, res) => {
  const removed = reportStore.remove(req.params.id);
  res.json({ ok: removed });
});

app.post('/api/reports/:id/run', async (req, res) => {
  const { geminiApiKey, tomtomApiKey, tomtomMovePortalKey, model, query: bodyQuery } =
    req.body || {};

  let report = reportStore.get(req.params.id);
  if (!report && typeof bodyQuery === 'string' && bodyQuery.trim()) {
    // Support stateless Vercel serverless instances where Page 1 and Page 2 hit different containers
    report = reportStore.create({
      query: bodyQuery.trim(),
      model: typeof model === 'string' && model.trim() ? model.trim() : undefined,
    });
  }
  if (!report) {
    return res.status(404).json({ ok: false, error: '找不到此分析報告，請返回首頁重新查詢。' });
  }

  const activeModel = (
    model ||
    report.model ||
    process.env.GEMINI_MODEL ||
    'gemini-4-neon'
  ).trim();

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
  });

  const sendEvent = (payload) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  reportStore.update(report.id, {
    status: 'running',
    model: activeModel,
    error: null,
  });

  try {
    const result = await runTrafficAnalysisAgent({
      messages: [{ role: 'user', content: report.query }],
      model: activeModel,
      geminiApiKey,
      tomtomApiKey,
      tomtomMovePortalKey,
      signal: abortController.signal,
      onEvent: sendEvent,
    });

    const completedReport = reportStore.update(report.id, {
      status: 'completed',
      model: result.model,
      completedAt: new Date().toISOString(),
      reportMarkdown: result.text,
      visualization: result.visualization,
      toolHistory: result.toolHistory,
      error: null,
    });

    sendEvent({ type: 'done', reportId: report.id, report: completedReport });
  } catch (error) {
    const message = error.message || '分析過程發生未預期的錯誤';
    reportStore.update(report.id, {
      status: 'error',
      error: message,
    });
    if (!abortController.signal.aborted) {
      sendEvent({ type: 'error', message });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
});

// Direct Chat SSE Endpoint (backward compatible)
app.post('/api/chat', async (req, res) => {
  const { messages, model, geminiApiKey, tomtomApiKey, tomtomMovePortalKey } = req.body || {};

  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ ok: false, error: 'messages 不可為空' });
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const abortController = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      abortController.abort();
    }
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
      tomtomApiKey,
      tomtomMovePortalKey,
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

// TomTom Map Display & Live Traffic Tile Proxy (keeps TOMTOM_API_KEY server-side)
app.get('/api/tiles/map/:z/:x/:y', async (req, res) => {
  const { z, x, y } = req.params;
  const key = mcpManager.activeKeys.tomtomApiKey || process.env.TOMTOM_API_KEY || '';
  if (!/^\d+$/.test(z) || !/^\d+$/.test(x) || !/^\d+$/.test(y)) {
    return res.status(400).end();
  }

  const upstream =
    key && !key.startsWith('your_')
      ? `https://api.tomtom.com/map/1/tile/basic/main/${z}/${x}/${y}.png?key=${encodeURIComponent(key)}&language=zh-TW&tileSize=256`
      : `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;

  try {
    const tileRes = await fetch(upstream, {
      headers: { 'User-Agent': 'TomTom-MCP-Web/1.0' },
    });
    if (!tileRes.ok) {
      return res.status(tileRes.status).end();
    }
    res.setHeader('Content-Type', tileRes.headers.get('content-type') || 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    const buf = Buffer.from(await tileRes.arrayBuffer());
    res.send(buf);
  } catch {
    res.status(502).end();
  }
});

app.get('/api/tiles/traffic/:z/:x/:y', async (req, res) => {
  const { z, x, y } = req.params;
  const key = mcpManager.activeKeys.tomtomApiKey || process.env.TOMTOM_API_KEY || '';
  if (!/^\d+$/.test(z) || !/^\d+$/.test(x) || !/^\d+$/.test(y) || !key || key.startsWith('your_')) {
    return res.status(204).end();
  }

  const upstream = `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/${z}/${x}/${y}.png?key=${encodeURIComponent(key)}&tileSize=256&thickness=6`;
  try {
    const tileRes = await fetch(upstream);
    if (!tileRes.ok) {
      return res.status(204).end();
    }
    res.setHeader('Content-Type', tileRes.headers.get('content-type') || 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=60');
    const buf = Buffer.from(await tileRes.arrayBuffer());
    res.send(buf);
  } catch {
    res.status(204).end();
  }
});

app.get('/report', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'report.html'));
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

async function startServer() {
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

if (!process.env.VERCEL) {
  startServer();
}

export default app;
