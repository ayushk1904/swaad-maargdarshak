import test from 'node:test';
import assert from 'node:assert/strict';
import { askOllama, chatWithOllama, getOllamaConfig, getOllamaHealth } from '../server/ai/services/ollamaService.js';

function setEnv(t, key, value) {
  const previous = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

test('configuration is read after module import and rejects invalid numeric settings', (t) => {
  setEnv(t, 'OLLAMA_MODEL', 'qwen-test:7b');
  setEnv(t, 'OLLAMA_TIMEOUT_MS', '-1');
  setEnv(t, 'OLLAMA_CONTEXT_LENGTH', 'invalid');
  assert.equal(getOllamaConfig().model, 'qwen-test:7b');
  assert.equal(getOllamaConfig().timeoutMs, 300000);
  assert.equal(getOllamaConfig().contextLength, 8192);
});

test('text and JSON use native Ollama payloads without API authentication', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.ok(url.endsWith('/api/chat'));
    assert.equal(options.headers.Authorization, undefined);
    const body = JSON.parse(options.body);
    assert.equal(body.stream, false);
    assert.equal(body.think, false);
    assert.equal(body.format, 'json');
    assert.equal(body.options.num_predict, 1024);
    return Response.json({ message: { content: '{"ready":true}' }, done: true });
  });
  assert.equal(await chatWithOllama([{ role: 'user', content: 'Return JSON.' }], { format: 'json', maxTokens: 1024 }), '{"ready":true}');
});

test('camera images reach the vision model as raw base64', async (t) => {
  setEnv(t, 'OLLAMA_VISION_MODEL', 'qwen-vision:test');
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'qwen-vision:test');
    if (url.endsWith('/api/show')) return Response.json({ capabilities: ['completion', 'vision'] });
    assert.equal(body.messages[0].content, 'Check the pan.');
    assert.deepEqual(body.messages[0].images, ['aGVsbG8=']);
    return Response.json({ message: { content: 'Stir gently.' } });
  });
  assert.equal(await askOllama('Check the pan.', { imageData: 'data:image/jpeg;base64,aGVsbG8=' }), 'Stir gently.');
});

test('text-only models cannot silently ignore camera images', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ capabilities: ['completion'] }));
  await assert.rejects(askOllama('Check the pan.', { imageData: 'data:image/png;base64,aGVsbG8=' }), /cannot read camera images/);
});

test('malformed camera data is rejected before contacting Ollama', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('No network call expected'));
  await assert.rejects(askOllama('Check the pan.', { imageData: 'not-an-image' }), /base64/);
});

test('missing models return a useful pull command', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'model not found' }, { status: 404 }));
  await assert.rejects(chatWithOllama([], { model: 'qwen-test:7b' }), /ollama pull qwen-test:7b/);
});

test('connection failures and timeouts provide setup guidance', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(askOllama('Hello'), /ollama serve/);
  mock.mock.mockImplementation(async () => { throw new DOMException('timeout', 'TimeoutError'); });
  await assert.rejects(askOllama('Hello'), /OLLAMA_TIMEOUT_MS/);
});

test('empty, truncated, and invalid JSON responses fail clearly', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ message: { content: '' } }));
  await assert.rejects(askOllama('Hello'), /empty response/);
  mock.mock.mockImplementation(async () => Response.json({ message: { content: 'partial' }, done_reason: 'length' }));
  await assert.rejects(askOllama('Hello'), /length limit/);
  mock.mock.mockImplementation(async () => new Response('invalid JSON'));
  await assert.rejects(askOllama('Hello'), /invalid JSON/);
  mock.mock.mockImplementation(async () => Response.json(null));
  await assert.rejects(askOllama('Hello'), /invalid response object/);
});

test('health distinguishes service availability from model installation', async (t) => {
  setEnv(t, 'OLLAMA_MODEL', 'qwen-test');
  setEnv(t, 'OLLAMA_VISION_MODEL', 'qwen-vision:test');
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ models: [{ name: 'qwen-test:latest' }] }));
  assert.deepEqual(await getOllamaHealth(), { available: true, modelAvailable: true, visionModelAvailable: false });
  mock.mock.mockImplementation(async () => { throw new TypeError('offline'); });
  const health = await getOllamaHealth();
  assert.equal(health.available, false);
  assert.match(health.message, /ollama serve/);
});
