import test from 'node:test';
import assert from 'node:assert/strict';
import { streamOllama, streamAskOllama, warmOllama } from '../server/ai/services/ollamaService.js';
const encoder = new TextEncoder();
const collect = async (iterator) => { let result = ''; for await (const text of iterator) result += text; return result; };
function response(records, fragment = false) {
  const bytes = encoder.encode(records.map((record) => JSON.stringify(record)).join('\n'));
  return new Response(new ReadableStream({ start(controller) {
    if (fragment) for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    else controller.enqueue(bytes);
    controller.close();
  } }));
}

test('Ollama deltas reconstruct fragmented Unicode and a final record without newline', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.stream, true);
    assert.equal(body.think, false);
    return response([{ message: { content: 'कांदा ' } }, { message: { content: 'हलवा.' }, done: true }], true);
  });
  assert.equal(await collect(streamOllama([{ role: 'user', content: 'Hello' }])), 'कांदा हलवा.');
});

test('first delta arrives before completion, and done does not wait for remote EOF', async (t) => {
  let controller, cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({ start(value) { controller = value; }, cancel() { cancelled = true; } })));
  const iterator = streamOllama([]);
  const first = iterator.next();
  await new Promise((resolve) => setImmediate(resolve));
  controller.enqueue(encoder.encode('{"message":{"content":"Lower the heat. "}}\n'));
  assert.equal((await first).value, 'Lower the heat. ');
  controller.enqueue(encoder.encode('{"done":true}\n'));
  assert.equal((await iterator.next()).done, true);
  assert.equal(cancelled, true);
});

test('ending a consumer early cancels the upstream stream', async (t) => {
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(encoder.encode('{"message":{"content":"First sentence. "}}\n')); }, cancel() { cancelled = true; } })));
  for await (const text of streamOllama([])) { assert.match(text, /First/); break; }
  assert.equal(cancelled, true);
});

test('truncation, provider errors, malformed content and missing completion fail clearly', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => response([{ message: { content: 'Partial' }, done: true, done_reason: 'length' }]));
  await assert.rejects(collect(streamOllama([])), /cut short/);
  mock.mock.mockImplementation(async () => response([{ error: 'model failed' }]));
  await assert.rejects(collect(streamOllama([])), /model failed/);
  mock.mock.mockImplementation(async () => response([{ message: { content: 123 }, done: true }]));
  await assert.rejects(collect(streamOllama([])), /invalid response text/);
  mock.mock.mockImplementation(async () => response([{ message: { content: 'Partial' } }]));
  await assert.rejects(collect(streamOllama([])), /interrupted/);
});

test('a caller abort is preserved rather than reported as an Ollama outage', async (t) => {
  t.mock.method(globalThis, 'fetch', () => assert.fail('An already cancelled turn must not start inference'));
  const controller = new AbortController();
  controller.abort(new DOMException('Superseded', 'AbortError'));
  await assert.rejects(collect(streamOllama([], { signal: controller.signal })), { name: 'AbortError', message: 'Superseded' });
});

test('call text uses the same resident model as vision with a short output budget', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.model, process.env.OLLAMA_CALL_MODEL || 'qwen3.5:4b');
    assert.equal(body.options.num_ctx, 4096);
    assert.equal(body.options.num_predict, 160);
    assert.equal(body.messages[0].images, undefined);
    assert.equal(body.keep_alive, '20m');
    return response([{ message: { content: 'Use low heat.' }, done: true }]);
  });
  assert.equal(await collect(streamAskOllama('How should I simmer?')), 'Use low heat.');
});

test('prewarm coalesces concurrent requests and does not require generated text', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    calls++;
    const body = JSON.parse(options.body);
    assert.deepEqual(body.messages, []);
    assert.equal(body.options.num_ctx, 4096);
    await new Promise((resolve) => setImmediate(resolve));
    return Response.json({ done: true });
  });
  const results = await Promise.all([warmOllama(), warmOllama()]);
  assert.equal(calls, 1);
  assert.ok(results.every((result) => result.ready));
});
