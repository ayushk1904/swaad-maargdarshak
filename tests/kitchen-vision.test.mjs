import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { KitchenVisionService, validateCameraFrame, detectKitchenForReply } from '../server/ai/services/kitchenVisionService.js';
import { buildCookingPrompt } from '../server/ai/prompts/cookingPrompt.js';
import { readCallStream } from '../src/call-utils.js';

const frame = 'data:image/jpeg;base64,aGVsbG8=';
const otherFrame = 'data:image/jpeg;base64,d29ybGQ=';
function setup(t, options = {}) {
  const worker = new EventEmitter();
  worker.stdout = new PassThrough(); worker.stderr = new PassThrough(); worker.requests = [];
  worker.stdin = new Writable({ write(chunk, _encoding, done) { worker.requests.push(JSON.parse(chunk)); done(); } });
  worker.kill = () => { worker.killed = true; queueMicrotask(() => worker.emit('exit', 0)); };
  worker.send = (record) => worker.stdout.write(`${JSON.stringify(record)}\n`);
  const service = new KitchenVisionService({ spawnWorker: () => worker, ...options });
  t.after(() => service.stop());
  const ready = service.start();
  worker.send({ type: 'ready', model: 'test-owlv2', device: 'cpu', threshold: 0.25 });
  return { worker, service, ready };
}

test('detector validates images before starting a worker', async () => {
  const service = new KitchenVisionService({ spawnWorker: () => assert.fail('Must not spawn') });
  for (const invalid of ['', 'https://example.com/image.jpg', 'data:image/svg+xml;base64,aGVsbG8=', `${frame}!`, 'data:image/png;base64,' + 'A'.repeat(5_400_000)]) {
    assert.throws(() => validateCameraFrame(invalid), /JPEG or PNG/);
    await assert.rejects(service.detect(invalid), /JPEG or PNG/);
  }
});

test('persistent detector returns boxes and rejects concurrent work instead of queuing frames', async (t) => {
  const { worker, service, ready } = setup(t); await ready;
  const first = service.detect(frame);
  await assert.rejects(service.detect(otherFrame), (error) => error.status === 429);
  const result = { width: 640, height: 480, detections: [{ label: 'tomato', score: 0.7, box_xyxy: [1, 2, 20, 30] }] };
  worker.send({ id: worker.requests[0].id, type: 'result', result });
  assert.deepEqual(await first, result);
  const second = service.detect(frame);
  worker.send({ id: worker.requests[1].id, type: 'result', result });
  assert.deepEqual(await second, result);
  assert.equal(service.status().busy, false);
});

test('cancelled detection keeps its slot until the worker finishes and discards stale results', async (t) => {
  const { worker, service, ready } = setup(t); await ready;
  const controller = new AbortController();
  const pending = service.detect(frame, { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(service.detect(otherFrame), (error) => error.status === 429);
  worker.send({ type: 'result', id: worker.requests[0].id, result: { detections: [] } });
  assert.equal(service.status().busy, false);
});

test('hung detection stops its worker and releases resources', async (t) => {
  const { worker, service, ready } = setup(t, { timeoutMs: 20 }); await ready;
  await assert.rejects(service.detect(frame), /too long/);
  assert.equal(worker.killed, true);
  assert.equal(service.status().busy, false);
});

test('voice and snapshot subscribers share one inference and cancel independently', async (t) => {
  const { worker, service, ready } = setup(t); await ready;
  const controller = new AbortController();
  const voice = service.detect(frame, { signal: controller.signal });
  const snapshot = service.detect(frame);
  assert.equal(worker.requests.length, 1);
  controller.abort(); await assert.rejects(voice, { name: 'AbortError' });
  worker.send({ id: worker.requests[0].id, type: 'result', result: { detections: [{ label: 'tomato' }] } });
  assert.equal((await snapshot).detections[0].label, 'tomato');
});

test('stopping during model loading settles startup and worker failures are actionable', async (t) => {
  const worker = new EventEmitter(); worker.stdout = new PassThrough(); worker.stderr = new PassThrough(); worker.stdin = new PassThrough(); worker.kill = () => {};
  const service = new KitchenVisionService({ spawnWorker: () => worker });
  t.after(() => service.stop());
  const ready = service.start(); service.stop();
  await assert.rejects(ready, /stopped/);
  const failed = new KitchenVisionService({ spawnWorker: () => { throw new Error('private system details'); } });
  await assert.rejects(failed.start(), /Install requirements/);
  assert.doesNotMatch(failed.status().message, /private system/);
});

test('visual prompt cross-checks detector evidence without leaking the recipe into identification', () => {
  const recipe = { title: 'Secret dish name', steps: ['Add secret ingredient.'] };
  const detections = { model: 'test', width: 640, height: 480, detections: [{ label: 'green chilli', category: 'ingredient', score: 0.31, box_xyxy: [10, 20, 50, 70], alternatives: ['green beans'] }] };
  const prompt = buildCookingPrompt(recipe, 0, 'Identify this ingredient', { imageData: frame, detections });
  assert.match(prompt, /green chilli/); assert.match(prompt, /green beans/);
  assert.match(prompt, /NOT calibrated probabilities/); assert.match(prompt, /Reject a label/);
  assert.doesNotMatch(prompt, /Secret dish name|secret ingredient/);
  const withoutImage = buildCookingPrompt(recipe, 0, 'How long?', { detections });
  assert.doesNotMatch(withoutImage, /green chilli/);
});

test('camera metadata arrives before spoken deltas through the NDJSON parser', async () => {
  const events = [];
  const response = new Response('{"type":"vision","vision":{"detections":[]}}\n{"type":"delta","text":"Show me a closer view. "}\n{"type":"done","aiReply":"Show me a closer view."}\n');
  await readCallStream(response, (text) => events.push(['text', text]), (vision) => events.push(['vision', vision]));
  assert.deepEqual(events.map(([type]) => type), ['vision', 'text']);
});

test('spoken visual replies do not wait for a slow detector and preserve user cancellation', async () => {
  const detector = { detect: (_frame, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }) };
  // Keep the test alive while AbortSignal.timeout uses an unreferenced timer.
  const keeper = setTimeout(() => {}, 1000);
  try {
    const result = await detectKitchenForReply(frame, { detector, budgetMs: 20 });
    assert.equal(result.status, 'pending');
    assert.match(result.message, /current camera image/);
    const controller = new AbortController();
    const pending = detectKitchenForReply(frame, { detector, signal: controller.signal, budgetMs: 500 });
    controller.abort(); await assert.rejects(pending, { name: 'AbortError' });
  } finally { clearTimeout(keeper); }
});
