import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const IS_VERCEL = Boolean(process.env.VERCEL);
const DATA_DIR = IS_VERCEL
  ? path.join(os.tmpdir(), 'tomtom-mcp-web-data')
  : path.resolve(__dirname, '..', 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');

export const SESSION_COOKIE_NAME = 'tomtom_session';
export const REGISTRY_COOKIE_NAME = 'tomtom_user_registry';
const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days
const REGISTRY_TTL_SEC = 60 * 60 * 24 * 365; // 1 year
const REDIS_USERS_KEY = 'tomtom_mcp_web:users_v1';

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

function getKvConfig() {
  // 1. Check standard Vercel KV & Upstash Redis variable names first
  const standardPairs = [
    ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'],
    ['KV_REST_API_URL', 'KV_REST_API_TOKEN'],
  ];
  for (const [urlKey, tokenKey] of standardPairs) {
    const url = (process.env[urlKey] || '').trim().replace(/\/+$/, '');
    const token = (process.env[tokenKey] || '').trim();
    if (url && token) {
      return { url, token, envName: urlKey };
    }
  }

  // 2. Auto-discover custom-prefixed Vercel Marketplace Upstash Redis variables
  //    e.g. MYDB_KV_REST_API_URL + MYDB_KV_REST_API_TOKEN or *_REDIS_REST_URL + *_REDIS_REST_TOKEN
  for (const [key, rawUrl] of Object.entries(process.env)) {
    if (!rawUrl) continue;
    let tokenKey = null;
    if (key.endsWith('_REST_API_URL')) {
      tokenKey = `${key.slice(0, -'_REST_API_URL'.length)}_REST_API_TOKEN`;
    } else if (key.endsWith('_REDIS_REST_URL')) {
      tokenKey = `${key.slice(0, -'_REDIS_REST_URL'.length)}_REDIS_REST_TOKEN`;
    }
    if (tokenKey && process.env[tokenKey]) {
      const url = rawUrl.trim().replace(/\/+$/, '');
      const token = process.env[tokenKey].trim();
      if (url && token) {
        return { url, token, envName: key };
      }
    }
  }

  return null;
}

async function kvCommand(args) {
  const kv = getKvConfig();
  if (!kv) return null;
  const res = await fetch(kv.url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${kv.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok || json?.error) {
    const detail = json?.error || text.slice(0, 200) || `HTTP ${res.status}`;
    throw new Error(`Upstash Redis 錯誤：${detail}`);
  }
  return json?.result ?? null;
}

async function kvGetUsers() {
  const result = await kvCommand(['GET', REDIS_USERS_KEY]);
  if (result === null || result === undefined) return [];
  const parsed = typeof result === 'string' ? JSON.parse(result) : result;
  return Array.isArray(parsed) ? parsed : [];
}

async function kvSetUsers(usersArray) {
  await kvCommand(['SET', REDIS_USERS_KEY, JSON.stringify(usersArray)]);
  return true;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) {
    return false;
  }
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const storedBuf = Buffer.from(keyHex, 'hex');
  const derived = crypto.scryptSync(String(password), salt, storedBuf.length);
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

// ---------- Encrypted HttpOnly Registry Cookie (Vercel Serverless Cold-Start Resilience) ----------

function encryptRegistryPayload(usersArray) {
  // Store compact user records (excluding default Admin unless password changed) so it stays well under 4KB
  const compact = usersArray.slice(0, 25).map((u) => ({
    u: u.username,
    d: u.displayName || u.username,
    r: u.role === 'admin' ? 'admin' : 'user',
    h: u.passwordHash,
    c: u.createdAt || null,
  }));
  const key = getSessionSecret();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(compact), 'utf8');
  const enc = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

function decryptRegistryPayload(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const key = getSessionSecret();
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const enc = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(enc), decipher.final()]);
    const parsed = JSON.parse(dec.toString('utf8'));
    if (!Array.isArray(parsed)) return null;
    return parsed
      .filter((x) => x && x.u && x.h)
      .map((x) => ({
        username: x.u,
        displayName: x.d || x.u,
        role: x.r === 'admin' ? 'admin' : 'user',
        passwordHash: x.h,
        createdAt: x.c || null,
      }));
  } catch {
    return null;
  }
}

function appendSetCookie(res, cookieStr) {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [existing, cookieStr]);
  }
}

function setRegistryCookie(res, usersArray) {
  if (!res) return;
  try {
    const encrypted = encryptRegistryPayload(usersArray);
    if (encrypted.length > 3800) return; // stay safely under browser 4KB cookie limit
    const parts = [
      `${REGISTRY_COOKIE_NAME}=${encodeURIComponent(encrypted)}`,
      'Path=/',
      'HttpOnly',
      'SameSite=Lax',
      `Max-Age=${REGISTRY_TTL_SEC}`,
    ];
    if (IS_VERCEL || process.env.NODE_ENV === 'production') {
      parts.push('Secure');
    }
    appendSetCookie(res, parts.join('; '));
  } catch (err) {
    console.warn('[AuthStore] Failed to write registry cookie:', err.message);
  }
}

class AuthStore {
  constructor() {
    this.users = new Map();
    this._loadFromDisk();
    this._loadFromEnvSeed();
    this._ensureDefaultAdmin();
  }

  getStorageInfo() {
    const kv = getKvConfig();
    if (kv) {
      return {
        mode: 'redis-kv',
        persistent: true,
        envName: kv.envName,
        label: `Upstash Redis 已連線（${kv.envName}・永久跨裝置同步）`,
      };
    }
    if (!IS_VERCEL) {
      return {
        mode: 'local-disk',
        persistent: true,
        label: '本機永久儲存（data/users.json）',
      };
    }
    return {
      mode: 'vercel-cookie-fallback',
      persistent: false,
      label: 'Vercel 加密 Cookie 保活模式（尚未偵測到 Upstash Redis 環境變數；綁定後請 Redeploy）',
    };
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

  _loadFromEnvSeed() {
    const raw = (process.env.AUTH_USERS_JSON || '').trim();
    if (!raw) return;
    try {
      const items = JSON.parse(raw);
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (!item?.username) continue;
        const key = normalizeKey(item.username);
        if (this.users.has(key)) continue;
        const passwordHash = item.passwordHash || (item.password ? hashPassword(item.password) : null);
        if (!passwordHash) continue;
        this.users.set(key, {
          username: String(item.username).trim(),
          displayName: String(item.displayName || item.username).trim(),
          role: item.role === 'admin' ? 'admin' : 'user',
          passwordHash,
          createdAt: item.createdAt || new Date().toISOString(),
        });
      }
    } catch (err) {
      console.warn('[AuthStore] Failed to parse AUTH_USERS_JSON:', err.message);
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

  /**
   * Synchronize in-memory map from the authoritative backing store before reads/writes:
   * 1) Upstash Redis / Vercel KV (if configured — authoritative cloud database)
   * 2) Local disk (when not on Vercel)
   * 3) Encrypted HttpOnly registry cookie (on Vercel without Redis)
   */
  async _syncFromBacking(req = null) {
    if (getKvConfig()) {
      const remote = await kvGetUsers();
      if (remote && remote.length > 0) {
        this.users.clear();
        for (const item of remote) {
          if (item && item.username && item.passwordHash) {
            this.users.set(normalizeKey(item.username), item);
          }
        }
        const hadAdmin = this.users.has(normalizeKey(DEFAULT_ADMIN_USERNAME));
        this._ensureDefaultAdmin();
        if (!hadAdmin) {
          await kvSetUsers(Array.from(this.users.values()));
        }
        return;
      }
      // First time initializing empty Redis DB: seed default Admin + env users into Redis
      this._ensureDefaultAdmin();
      await kvSetUsers(Array.from(this.users.values()));
      return;
    }

    // Reload from disk in case another process/restart updated it
    this._loadFromDisk();

    // On Vercel without Redis KV, hydrate from the server-encrypted registry cookie
    if (IS_VERCEL && req) {
      const cookies = parseCookies(req);
      const cookieUsers = decryptRegistryPayload(cookies[REGISTRY_COOKIE_NAME]);
      if (cookieUsers && cookieUsers.length > 0) {
        this.users.clear();
        for (const u of cookieUsers) {
          this.users.set(normalizeKey(u.username), u);
        }
      }
    }

    this._loadFromEnvSeed();
    this._ensureDefaultAdmin();
  }

  async _persist(res = null) {
    const list = Array.from(this.users.values());
    this._saveToDisk();

    if (getKvConfig()) {
      // Strictly persist to Upstash Redis so Admin immediately sees any DB error
      await kvSetUsers(list);
    } else if (IS_VERCEL && res) {
      setRegistryCookie(res, list);
    }
  }

  async syncAndResolveUser(sessionUser, req = null) {
    if (!sessionUser?.username) return null;
    await this._syncFromBacking(req);
    const rec = this.users.get(normalizeKey(sessionUser.username));
    return rec ? toPublicUser(rec) : null;
  }

  getByUsernameSync(username) {
    return this.users.get(normalizeKey(username)) || null;
  }

  async listUsers(req = null) {
    await this._syncFromBacking(req);
    return Array.from(this.users.values())
      .sort((a, b) => {
        if (a.role === 'admin' && b.role !== 'admin') return -1;
        if (a.role !== 'admin' && b.role === 'admin') return 1;
        return new Date(a.createdAt || 0) - new Date(b.createdAt || 0);
      })
      .map(toPublicUser);
  }

  async authenticate(username, password, req = null) {
    await this._syncFromBacking(req);
    const rec = this.users.get(normalizeKey(username));
    if (!rec) return null;
    if (!verifyPassword(password, rec.passwordHash)) return null;
    return toPublicUser(rec);
  }

  async createUser({ username, password, displayName, role = 'user' }, req = null, res = null) {
    await this._syncFromBacking(req);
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
    await this._persist(res);
    return toPublicUser(record);
  }

  async updatePassword(username, newPassword, req = null, res = null) {
    await this._syncFromBacking(req);
    const rec = this.users.get(normalizeKey(username));
    if (!rec) {
      throw new Error('找不到指定的使用者帳號');
    }
    const cleanPassword = String(newPassword || '');
    if (cleanPassword.length < 4) {
      throw new Error('新密碼長度至少須為 4 個字元');
    }
    rec.passwordHash = hashPassword(cleanPassword);
    await this._persist(res);
    return toPublicUser(rec);
  }

  async deleteUser(username, req = null, res = null) {
    await this._syncFromBacking(req);
    const key = normalizeKey(username);
    if (key === normalizeKey(DEFAULT_ADMIN_USERNAME)) {
      throw new Error('系統預設管理者帳號（Admin）無法刪除');
    }
    const existed = this.users.delete(key);
    if (!existed) {
      throw new Error('找不到指定的使用者帳號');
    }
    await this._persist(res);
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
    const stored = authStore.getByUsernameSync(payload.u);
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
  if (IS_VERCEL || process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  appendSetCookie(res, parts.join('; '));
}

export function clearSessionCookie(res) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (IS_VERCEL || process.env.NODE_ENV === 'production') {
    parts.push('Secure');
  }
  appendSetCookie(res, parts.join('; '));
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
