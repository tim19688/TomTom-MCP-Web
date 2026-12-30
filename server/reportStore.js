import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = process.env.VERCEL
  ? path.join(os.tmpdir(), 'tomtom-mcp-web-data')
  : path.resolve(__dirname, '..', 'data');
const STORE_FILE = path.join(DATA_DIR, 'reports.json');
const MAX_REPORTS = 40;

class ReportStore {
  constructor() {
    this.reports = new Map();
    this._loadFromDisk();
  }

  _loadFromDisk() {
    try {
      if (!fs.existsSync(STORE_FILE)) return;
      const raw = fs.readFileSync(STORE_FILE, 'utf8');
      const items = JSON.parse(raw);
      if (Array.isArray(items)) {
        for (const item of items) {
          if (item && item.id) {
            this.reports.set(item.id, item);
          }
        }
      }
    } catch (err) {
      console.warn('[ReportStore] Failed to load reports from disk:', err.message);
    }
  }

  _saveToDisk() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const list = Array.from(this.reports.values())
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, MAX_REPORTS);
      fs.writeFileSync(STORE_FILE, JSON.stringify(list, null, 2), 'utf8');
    } catch (err) {
      console.warn('[ReportStore] Failed to save reports to disk:', err.message);
    }
  }

  create({ query, model }) {
    const id = crypto.randomBytes(6).toString('hex');
    const record = {
      id,
      query,
      model: model || process.env.GEMINI_MODEL || 'gemini-3-flash-preview',
      status: 'pending', // pending | running | completed | error
      createdAt: new Date().toISOString(),
      completedAt: null,
      reportMarkdown: '',
      visualization: null,
      toolHistory: [],
      error: null,
    };
    this.reports.set(id, record);
    this._saveToDisk();
    return record;
  }

  get(id) {
    return this.reports.get(id) || null;
  }

  update(id, patch) {
    const existing = this.reports.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    this.reports.set(id, updated);
    this._saveToDisk();
    return updated;
  }

  listSummaries(limit = 12) {
    return Array.from(this.reports.values())
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, limit)
      .map((r) => ({
        id: r.id,
        query: r.query,
        title: r.visualization?.title || r.query,
        model: r.model,
        status: r.status,
        createdAt: r.createdAt,
        toolCount: r.toolHistory?.length || 0,
        kpiCount: r.visualization?.kpis?.length || 0,
        hasMap: Boolean(
          r.visualization?.map &&
            ((r.visualization.map.markers?.length || 0) > 0 ||
              (r.visualization.map.polylines?.length || 0) > 0 ||
              (r.visualization.map.polygons?.length || 0) > 0)
        ),
        chartCount: r.visualization?.charts?.length || 0,
      }));
  }

  remove(id) {
    const existed = this.reports.delete(id);
    if (existed) this._saveToDisk();
    return existed;
  }
}

export const reportStore = new ReportStore();
