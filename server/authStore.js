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
const USERS_FILE = path.join(DATA_DIR, 'users.json');

export const SESSION_COOKIE_NAME = 'tomtom_session';
const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

const DEFAULT_ADMIN_USERNAME = 'Admin';
const DEFAULT_ADMIN_PASSWORD = process.env.ADMIN_DEFAULT_PASSWORD || 'tms28695516';

function getSessionSecret() {
  const seed =
    process.env.AUTH_SECRET ||
    process.env.GEMINI_API_KEY ||
    process.env.TOMTOM_API_KEY ||
    'tomtom-mcp-web-default-session-secret-v1';
  return crypto.createHash('sha256').update(`tomtom-auth:${seed}`).digest();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) {
    return false;
  }
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

function normalizeKey(username) {
  return String(username || '').trim().toLowerCase();
}

function toPublicUser(u) {
  if (!u) return null;
  return {
    username: u.username,
    displayName: u.displayName || u.username,
    role: u.role === 'admin' ? 'admin' : 'user',
    isSystemAdmin: normalizeKey(u.username) === normalizeKey(DEFAULT_ADMIN_USERNAME),
    createdAt: u.createdAt || null,
  };
}

class AuthStore {
  constructor() {
    this.users = new Map(); // normalized username -> user record
    this._loadFromDisk();
    this._ensureDefaultAdmin();
  }

  _loadFromDisk() {
    try {
      if (!fs.existsSync(USERS_FILE)) return;
      const raw = fs.readFileSync(USERS_FILE, 'utf8');
      const items = JSON.parse(raw);
      if (Array.isArray(items)) {
        for (const item of items) {
          if (item && item.username && item.passwordHash) {
            this.users.set(normalizeKey(item.username), item);
          }
        }
      }
    } catch (err) {
      console.warn('[AuthStore] Failed to load users from disk:', err.message);
    }
  }

  _saveToDisk() {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const list = Array.from(this.users.values());
      fs.writeFileSync(USERS_FILE, JSON.stringify(list, null, 2), 'utf8');
    } catch (err) {
      console.warn('[AuthStore] Failed to save users to disk:', err.message);
    }
  }

  _ensureDefaultAdmin() {
    const adminKey = normalizeKey(DEFAULT_ADMIN_USERNAME);
    if (!this.users.has(adminKey)) {
      this.users.set(adminKey, {
        username: DEFAULT_ADMIN_USERNAME,
        displayName: '系統管理者',
        role: 'admin',
        passwordHash: hashPassword(DEFAULT_ADMIN_PASSWORD),
        createdAt: new Date().toISOString(),
      });
      this._saveToDisk();
    }
  }

  getByUsername(username) {
    return this.users.get(normalizeKey(username)) || null;
  }

  listUsers() {
    return Array.from(this.users.values())
      .sort((a, b) => {
        if (a.role === 'admin' && b.role !== 'admin') return -1;
        if (a.role !== 'admin' && b.role === 'admin') return 1;
        return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
      })
      .map(toPublicUser);
  }

  authenticate(username, password) {
    const rec = this.getByUsername(username);
    if (!rec) return null;
    if (!verifyPassword(password, rec.passwordHash)) return null;
    return toPublicUser(rec);
  }

  createUser({ username, password, displayName, role = 'user' }) {
    const cleanUsername = String(username || '').trim();
    const cleanPassword = String(password || '');
    if (!cleanUsername || cleanUsername.length < 2 || cleanUsername.length > 40) {
      throw new Error('使用者 ID 長度須介於 2 至 40 個字元之間');
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(cleanUsername)) {
      throw new Error('使用者 ID 僅能包含英文字母、數字、底線（_）、點（.）或連字號（-）');
    }
    if (!cleanPassword || cleanPassword.length < 4) {
      throw new Error('密碼長度至少須為 4 個字元');
    }
    const key = normalizeKey(cleanUsername);
    if (this.users.has(key)) {
      throw new Error(`使用者 ID「${cleanUsername}」已存在`);
    }
    const record = {
      username: cleanUsername,
      displayName: String(displayName || '').trim() || cleanUsername,
      role: role === 'admin' ? 'admin' : 'user',
      passwordHash: hashPassword(cleanPassword),
      createdAt: new Date().toISOString(),
    };
    this.users.set(key, record);
    this._saveToDisk();
    return toPublicUser(record);
  }

  updatePassword(username, newPassword) {
    const rec = this.getByUsername(username);
    if (!rec) {
      throw new Error('找不到指定的使用者帳號');
    }
    const cleanPassword = String(newPassword || '');
    if (cleanPassword.length < 4) {
      throw new Error('新密碼長度至少須為 4 個字元');
    }
    rec.passwordHash = hashPassword(cleanPassword);
    this._saveToDisk();
    return toPublicUser(rec);
  }

  deleteUser(username) {
    const key = normalizeKey(username);
    if (key === normalizeKey(DEFAULT_ADMIN_USERNAME)) {
      throw new Error('系統預設管理者帳號（Admin）無法刪除');
    }
    const existed = this.users.delete(key);
    if (!existed) {
      throw new Error('找不到指定的使用者帳號');
    }
    this._saveToDisk();
    return true;
  }
}

export const authStore = new AuthStore();

// ---------- Signed Stateless Cookie Sessions (Works Locally & on Vercel) ----------

export function createSessionToken(user) {
  const payload = {
    u: user.username,
    d: user.displayName || user.username,
    r: user.role === 'admin' ? 'admin' : 'user',
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(body)
    .digest('base64url');
  return `${body}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(body)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload?.u || !payload?.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    // Hydrate from store if available; still work across stateless Vercel containers
    const stored = authStore.getByUsername(payload.u);
    if (stored) return toPublicUser(stored);
    return {
      username: payload.u,
      displayName: payload.d || payload.u,
      role: payload.r === 'admin' ? 'admin' : 'user',
      isSystemAdmin: normalizeKey(payload.u) === normalizeKey(DEFAULT_ADMIN_USERNAME),
      createdAt: null,
    };
  } catch {
    return null;
  }
}

export function parseCookies(req) {
  const header = req.headers?.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function getRequestUser(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE_NAME];
  return verifySessionToken(token);
}

export function setSessionCookie(res, token) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${SESSION_TTL_SEC}`,
  ];
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function requireAuth(req, res, next) {
  const user = getRequestUser(req);
  if (!user) {
    return res.status(401).json({
      ok: false,
      error: '請先登入系統後再進行操作',
      authRequired: true,
    });
  }
  req.user = user;
  next();
}

export function requireAdmin(req, res, next) {
  const user = req.user || getRequestUser(req);
  if (!user) {
    return res.status(401).json({
      ok: false,
      error: '請先登入系統後再進行操作',
      authRequired: true,
    });
  }
  if (user.role !== 'admin') {
    return res.status(403).json({
      ok: false,
      error: '此功能僅限系統管理者（Admin）使用',
    });
  }
  req.user = user;
  next();
}
