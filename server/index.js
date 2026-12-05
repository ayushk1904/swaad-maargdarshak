import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import {
  startCooking,
  handleCookingMessage
} from "./routes/cooking.js";
import { routeCommunity } from "./routes/community.js";
import { getOllamaConfig, getOllamaHealth, warmOllama } from './ai/services/ollamaService.js';
import { generateChefRecipe } from './ai/services/recipeService.js';
import { kitchenVision, validateCameraFrame } from './ai/services/kitchenVisionService.js';
import { getSession } from './ai/services/sessionManager.js';
import { RecipeJobs } from './ai/services/recipeJobs.js';

loadEnv();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const port = process.env.PORT || 8787;
const authSecret = process.env.AUTH_SECRET || 'dev-only-change-this-secret';
let mongoClientPromise;
let usersCollectionPromise;
let authStoreMode = String(process.env.AUTH_STORAGE || 'file').toLowerCase();
let authFileLock = Promise.resolve();
const authUsersFile = path.resolve(root, '.data', 'auth-users.json');
const authStoragePreference = String(process.env.AUTH_STORAGE || 'file').toLowerCase();
const recipeJobs = new RecipeJobs({ generate: generateChefRecipe, format: formatRecipeResponse });

export const server = createServer(async (req, res) => {
  setCors(res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === 'GET' && url.pathname === '/api/health') {
      const { model, visionModel } = getOllamaConfig();
      sendJson(res, {
        ok: true,
        aiProvider: 'ollama',
        ollama: { ...await getOllamaHealth(), model, visionModel },
        youtubeConfigured: Boolean(process.env.YOUTUBE_API_KEY),
        mongoConfigured: Boolean(process.env.MONGODB_URI),
        authStorage: authStoreMode,
        kitchenVision: kitchenVision.status()
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/register') {
      const result = await registerUser(await readJson(req));
      sendJson(res, result, 201);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/auth/login') {
      sendJson(res, await loginUser(await readJson(req)));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/auth/me') {
      sendJson(res, { user: await requireUser(req) });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/recipe/jobs') {
      sendJson(res, recipeJobs.create(normalizeRecipeRequest(await readJson(req))), 202);
      return;
    }
    const recipeJobMatch = /^\/api\/recipe\/jobs\/([\w-]+)$/.exec(url.pathname);
    if (recipeJobMatch && req.method === 'GET') {
      res.setHeader('Cache-Control', 'no-store');
      sendJson(res, recipeJobs.get(recipeJobMatch[1])); return;
    }
    if (recipeJobMatch && req.method === 'DELETE') {
      recipeJobs.cancel(recipeJobMatch[1]); sendJson(res, { status: 'cancelled' }); return;
    }

    if (req.method === 'POST' && url.pathname === '/api/recipe') {
      const payload = normalizeRecipeRequest(await readJson(req));
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      const result = await generateChefRecipe(payload, { signal: controller.signal });
      sendJson(res, formatRecipeResponse(result));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/cooking/prepare') {
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      kitchenVision.start().catch(() => {});
      sendJson(res, { ...await warmOllama({ signal: controller.signal }), kitchenVision: kitchenVision.status() });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/cooking/detect') {
      const body = await readJson(req);
      if (!getSession(body.sessionId)) throw httpError(404, 'Cooking session expired. Generate a recipe first.');
      validateCameraFrame(body.imageData);
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      sendJson(res, await kitchenVision.detect(body.imageData, { signal: controller.signal }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/cooking/start') {
      const body = await readJson(req);
      sendJson(res, await startCooking(body.recipe));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/cooking/message') {
      const body = await readJson(req);
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      if (body.imageData) validateCameraFrame(body.imageData);
      const context = { imageData: body.imageData, language: body.language, mode: body.mode, signal: controller.signal, useKitchenVision: true };
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
        res.flushHeaders();
        const write = (record) => { if (!res.destroyed) res.write(`${JSON.stringify(record)}\n`); };
        try {
          const result = await handleCookingMessage(body.sessionId, body.message, { ...context,
            onChunk: async (text) => write({ type: 'delta', text }), onVision: async (vision) => write({ type: 'vision', vision }) });
          if (!controller.signal.aborted) write({ type: 'done', ...result });
        } catch (error) {
          if (!controller.signal.aborted) write({ type: 'error', message: publicHttpError(error).message });
        }
        res.end();
      } else {
        sendJson(res, await handleCookingMessage(body.sessionId, body.message, context));
      }
      return;
    }

    if (url.pathname.startsWith('/api/community')) {
      const handled = await routeCommunity(req, res, url, {
        readJson,
        sendJson,
        requireUser
      });
      if (handled) return;
    }

    if (req.method === 'GET') {
      await serveStatic(url.pathname, res);
      return;
    }

    sendJson(res, { message: 'Not found' }, 404);
  } catch (error) {
    if (!error.publicMessage) console.error(error);
    const publicError = publicHttpError(error);
    sendJson(
      res,
      { message: publicError.message },
      publicError.status
    );
  }
});

server.listen(port, () => {
  console.log(`Swaad Margdarshak running on http://127.0.0.1:${server.address().port}`);
});
server.on('close', () => { recipeJobs.close(); kitchenVision.stop(); });
process.once('exit', () => kitchenVision.stop());

function formatRecipeResponse(result) {
  return {
    recipe: { ...result.recipe, references: result.references, grounding: result.grounding },
    videos: result.videos || [], usedDemo: false, cached: Boolean(result.cached),
    integrations: { ollama: 'live', youtube: result.references.length ? 'referenced' : result.videos?.length ? 'tutorials' : 'search' },
    warnings: result.warnings, grounding: result.grounding,
    ...(result.localization ? { localization: result.localization } : {})
  };
}

function loadEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!existsSync(envPath)) return;
  const text = readFileSync(envPath, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/);
    if (!match || match[1].startsWith('#')) continue;
    if (!process.env[match[1]]) process.env[match[1]] = match[2].replace(/^["']|["']$/g, '');
  }
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res, data, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    // Preserve Marathi and other multibyte text across network chunk boundaries.
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 8_000_000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

async function registerUser(body = {}) {
  const name = String(body.name || '').trim();
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');

  validateAuthFields({ name, email, password, requireName: true });

  const users = await getUsersCollection();
  const existing = await users.findOne({ email });
  if (existing) throw httpError(409, 'An account with this email already exists.');

  const user = {
    name,
    email,
    passwordHash: hashPassword(password),
    createdAt: new Date()
  };

  let result;
  try {
    result = await users.insertOne(user);
  } catch (error) {
    if (error?.code === 11000) throw httpError(409, 'An account with this email already exists.');
    throw error;
  }

  const publicUser = { id: String(result.insertedId), name, email };
  return { user: publicUser, token: signToken(publicUser) };
}

async function loginUser(body = {}) {
  const email = normalizeEmail(body.email);
  const password = String(body.password || '');

  validateAuthFields({ email, password });

  const users = await getUsersCollection();
  const user = await users.findOne({ email });
  if (!user || !verifyPassword(password, user.passwordHash)) {
    throw httpError(401, 'Invalid email or password.');
  }

  const publicUser = { id: String(user._id), name: user.name, email: user.email };
  return { user: publicUser, token: signToken(publicUser) };
}

async function requireUser(req) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  const payload = verifyToken(token);
  if (!payload) throw httpError(401, 'Please log in again.');

  const users = await getUsersCollection();
  const user = await users.findOne({ email: payload.email });
  if (!user) throw httpError(401, 'Please log in again.');
  return { id: String(user._id), name: user.name, email: user.email };
}

function validateAuthFields({ name, email, password, requireName = false }) {
  if (requireName && name.length < 2) throw httpError(400, 'Please enter your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Please enter a valid email.');
  if (password.length < 8) throw httpError(400, 'Password must be at least 8 characters.');
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('base64url');
  const hash = crypto.pbkdf2Sync(password, salt, 120000, 32, 'sha256').toString('base64url');
  return `pbkdf2_sha256$120000$${salt}$${hash}`;
}

function verifyPassword(password, storedHash = '') {
  const [scheme, iterationsText, salt, expected] = storedHash.split('$');
  if (scheme !== 'pbkdf2_sha256' || !iterationsText || !salt || !expected) return false;
  const actual = crypto
    .pbkdf2Sync(password, salt, Number(iterationsText), 32, 'sha256')
    .toString('base64url');
  return safeEqual(actual, expected);
}

function signToken(user) {
  const header = base64UrlJson({ alg: 'HS256', typ: 'JWT' });
  const payload = base64UrlJson({
    sub: user.id,
    name: user.name,
    email: user.email,
    exp: Math.floor(Date.now() / 1000) + (7 * 24 * 60 * 60)
  });
  const signature = signTokenPart(`${header}.${payload}`);
  return `${header}.${payload}.${signature}`;
}

function verifyToken(token) {
  const [header, payload, signature] = String(token || '').split('.');
  if (!header || !payload || !signature) return null;
  if (!safeEqual(signTokenPart(`${header}.${payload}`), signature)) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    return data;
  } catch {
    return null;
  }
}

function base64UrlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function signTokenPart(value) {
  return crypto.createHmac('sha256', authSecret).update(value).digest('base64url');
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function getUsersCollection() {
  if (!usersCollectionPromise) {
    usersCollectionPromise = (async () => {
      if (authStoragePreference === 'mongo' && process.env.MONGODB_URI) {
        try {
          const { MongoClient } = await import('mongodb');
          mongoClientPromise ||= new MongoClient(process.env.MONGODB_URI, mongoClientOptions()).connect();
          const client = await mongoClientPromise;
          const db = client.db(process.env.MONGODB_DB || 'swaad_maargdarshak');
          const users = db.collection('users');
          await users.createIndex({ email: 1 }, { unique: true });
          authStoreMode = 'mongo';
          return users;
        } catch (error) {
          mongoClientPromise = null;
          console.warn(`Mongo auth unavailable, falling back to local storage: ${describeError(error)}`);
        }
      }

      authStoreMode = 'file';
      return createFileUsersCollection();
    })().catch((error) => {
      usersCollectionPromise = null;
      mongoClientPromise = null;
      authStoreMode = 'uninitialized';
      throw error;
    });
  }

  return usersCollectionPromise;
}

async function createFileUsersCollection() {
  await mkdir(path.dirname(authUsersFile), { recursive: true });
  return {
    async createIndex() {},
    async findOne(query = {}) {
      const users = await readAuthUsers();
      return findStoredUser(users, query);
    },
    async insertOne(doc) {
      return withAuthFileLock(async () => {
        const users = await readAuthUsers();
        const email = normalizeEmail(doc.email);

        if (users.some((user) => normalizeEmail(user.email) === email)) {
          throw httpError(409, 'An account with this email already exists.');
        }

        const insertedId = crypto.randomUUID();
        const storedUser = {
          ...doc,
          _id: insertedId,
          email,
          createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : doc.createdAt || new Date().toISOString()
        };

        users.push(storedUser);
        await writeAuthUsers(users);
        return { insertedId };
      });
    }
  };
}

async function withAuthFileLock(task) {
  const run = authFileLock.then(task, task);
  authFileLock = run.then(() => undefined, () => undefined);
  return run;
}

async function readAuthUsers() {
  try {
    const text = await readFile(authUsersFile, 'utf8');
    const parsed = JSON.parse(text);
    return Array.isArray(parsed.users) ? parsed.users : [];
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

async function writeAuthUsers(users) {
  await writeFile(
    authUsersFile,
    `${JSON.stringify({ users }, null, 2)}\n`,
    'utf8'
  );
}

function findStoredUser(users, query = {}) {
  if (query.email) {
    const email = normalizeEmail(query.email);
    return users.find((user) => normalizeEmail(user.email) === email) || null;
  }

  if (query._id) {
    return users.find((user) => String(user._id) === String(query._id)) || null;
  }

  return null;
}

function mongoClientOptions() {
  return {
    serverSelectionTimeoutMS: Number(process.env.MONGODB_SERVER_SELECTION_TIMEOUT_MS) || 8000,
    connectTimeoutMS: Number(process.env.MONGODB_CONNECT_TIMEOUT_MS) || 8000,
    ...(process.env.MONGODB_TLS_ALLOW_INVALID_CERTIFICATES === 'true'
      ? { tlsAllowInvalidCertificates: true }
      : {})
  };
}

function httpError(status, publicMessage) {
  const error = new Error(publicMessage);
  error.status = status;
  error.publicMessage = publicMessage;
  return error;
}

function publicHttpError(error) {
  if (error.publicMessage) {
    return { status: error.status || 500, message: error.publicMessage };
  }

  if (error?.code === 11000) {
    return { status: 409, message: 'An account with this email already exists.' };
  }

  if (error?.name === 'MongoServerSelectionError' || error?.name === 'MongoNetworkError') {
    return {
      status: 503,
      message: 'Could not connect to MongoDB. Check your Atlas connection string, network access, and TLS settings.'
    };
  }

  return { status: error.status || 500, message: 'Could not complete the request.' };
}

async function serveStatic(pathname, res) {
  const cleanPath = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  const filePath = path.resolve(root, `.${cleanPath}`);
  const relativePath = path.relative(root, filePath).split(path.sep).join('/');
  // Only browser assets are public. Never serve repository files, secrets,
  // account storage, server source, or installed dependencies through a tunnel.
  const allowed = relativePath === 'index.html' ||
    (relativePath.startsWith('src/') &&
      !relativePath.split('/').some((part) => part.startsWith('.')) &&
      /\.(?:js|css|png|jpe?g|svg|webp|gif|ico|woff2?)$/i.test(relativePath));
  if (!allowed || relativePath.startsWith('../') || path.isAbsolute(relativePath)) {
    sendJson(res, { message: 'Forbidden' }, 403);
    return;
  }

  try {
    const content = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': contentType(filePath), 'Cache-Control': 'no-cache' });
    res.end(content);
  } catch {
    sendJson(res, { message: 'Not found' }, 404);
  }
}

function contentType(filePath) {
  const ext = path.extname(filePath);
  return {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml'
  }[ext] || 'application/octet-stream';
}

function normalizeRecipeRequest(body = {}) {
  if (body.ingredients !== undefined && (!Array.isArray(body.ingredients) || body.ingredients.length > 40 || body.ingredients.some((item) => typeof item !== 'string' || item.length > 120))) {
    throw httpError(400, 'Provide up to 40 ingredient names, each under 120 characters.');
  }
  const ingredients = (body.ingredients || []).map((item) => item.trim()).filter(Boolean);
  const dish = typeof body.dish === 'string' ? body.dish.trim() : '';
  if (dish.length > 180) throw httpError(400, 'Please use a shorter dish name.');
  const diet = String(body.diet || 'No restriction');
  if (diet === 'Allergen-safe') throw httpError(400, 'Please name the allergens you need to avoid in the dish request. A general allergen-safe label cannot establish food safety.');
  return {
    ingredients, dish, language: String(body.language || 'en'),
    servings: Math.min(12, Math.max(1, Math.round(Number(body.servings) || 2))),
    diet, skill: String(body.skill || 'Beginner')
  };
}

function describeError(error) {
  return [error?.message, error?.cause?.code, error?.cause?.message].filter(Boolean).join(' - ') || 'Unknown error';
}
