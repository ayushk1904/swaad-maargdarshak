import test from 'node:test';
import assert from 'node:assert/strict';
import { RecipeJobs } from '../server/ai/services/recipeJobs.js';
import { generateRecipeThroughJobs, readApiResponse } from '../src/recipe-client.js';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

test('recipe creation returns immediately and status polling never repeats inference', async (t) => {
  const generation = deferred(); let calls = 0;
  const jobs = new RecipeJobs({ generate: () => { calls++; return generation.promise; } });
  t.after(() => jobs.close());
  const started = jobs.create({ dish: 'Curry' });
  assert.equal(started.status, 'running');
  await tick();
  for (let i = 0; i < 10; i++) assert.equal(jobs.get(started.jobId).status, 'running');
  assert.equal(calls, 1);
  generation.resolve({ recipe: { title: 'Curry' } }); await tick();
  assert.equal(jobs.get(started.jobId).status, 'succeeded');
  assert.equal(jobs.get(started.jobId).result.recipe.title, 'Curry');
});

test('recipe cancellation aborts generation and cannot be overwritten by a late result', async (t) => {
  const generation = deferred(); let signal;
  const jobs = new RecipeJobs({ generate: (_payload, options) => { signal = options.signal; return generation.promise; } });
  t.after(() => jobs.close());
  const started = jobs.create({}); await tick();
  jobs.cancel(started.jobId); assert.equal(signal.aborted, true);
  generation.resolve({ recipe: {} }); await tick();
  assert.equal(jobs.get(started.jobId).status, 'cancelled');
  assert.equal(jobs.get(started.jobId).result, undefined);
});

test('job failures expose public errors and enforce capacity and expiry', async (t) => {
  const jobs = new RecipeJobs({ maxActive: 1, ttlMs: 1000,
    generate: async () => { throw Object.assign(new Error('private provider detail'), { status: 504, publicMessage: 'The model took too long.' }); } });
  t.after(() => jobs.close());
  const started = jobs.create({});
  assert.throws(() => jobs.create({}), (error) => error.status === 429);
  await tick();
  const failed = jobs.get(started.jobId);
  assert.deepEqual(failed.error, { status: 504, message: 'The model took too long.' });
  jobs.jobs.get(started.jobId).finishedAt = Date.now() - 2000;
  assert.throws(() => jobs.get(started.jobId), /expired/);
});

test('HTML gateway timeouts have a useful message without exposing gateway markup', async () => {
  await assert.rejects(readApiResponse(new Response('<html>Gateway Time-out private upstream</html>', { status: 504 })), (error) => {
    assert.equal(error.status, 504); assert.match(error.message, /connection timed out/);
    assert.doesNotMatch(error.message, /invalid response|<html>|private upstream/); return true;
  });
});

test('mobile polling recovers from a gateway timeout without resubmitting the recipe', async () => {
  const requests = []; let polls = 0;
  const result = await generateRecipeThroughJobs({ dish: 'Curry' }, { sleep: async () => {}, fetchImpl: async (url, options) => {
    requests.push([url, options.method || 'GET']);
    if (options.method === 'POST') return Response.json({ jobId: 'example-job', status: 'running' }, { status: 202 });
    if (++polls === 1) return new Response('<html>timeout</html>', { status: 504 });
    if (polls === 2) return Response.json({ jobId: 'example-job', status: 'running' });
    return Response.json({ jobId: 'example-job', status: 'succeeded', result: { recipe: { title: 'Curry' } } });
  } });
  assert.equal(result.recipe.title, 'Curry');
  assert.equal(requests.filter(([, method]) => method === 'POST').length, 1);
  assert.equal(polls, 3);
});

test('cancelling during mobile polling sends one DELETE for the existing job', async () => {
  const controller = new AbortController(); const requests = [];
  await assert.rejects(generateRecipeThroughJobs({}, { signal: controller.signal,
    sleep: async () => { controller.abort(); controller.signal.throwIfAborted(); },
    fetchImpl: async (url, options) => {
      requests.push(options.method || 'GET');
      return Response.json({ jobId: 'job', status: 'running' }, { status: 202 });
    }
  }), { name: 'AbortError' });
  assert.deepEqual(requests, ['POST', 'DELETE']);
});

test('a backgrounded mobile tab retrieves a completed job after its local timer elapsed', async (t) => {
  let clock = 0;
  t.mock.method(Date, 'now', () => clock);
  const result = await generateRecipeThroughJobs({}, { sleep: async () => { clock = 300000; },
    fetchImpl: async (_url, options) => options.method === 'POST'
      ? Response.json({ jobId: 'mobile-job', status: 'running' }, { status: 202 })
      : Response.json({ jobId: 'mobile-job', status: 'succeeded', result: { recipe: { title: 'Ready while away' } } })
  });
  assert.equal(result.recipe.title, 'Ready while away');
});

test('an incomplete polling status fails clearly instead of polling forever', async () => {
  const methods = [];
  await assert.rejects(generateRecipeThroughJobs({}, { sleep: async () => {}, fetchImpl: async (_url, options) => {
    methods.push(options.method || 'GET');
    if (options.method === 'POST') return Response.json({ jobId: 'job', status: 'running' });
    return Response.json({});
  } }), /status was incomplete/);
  assert.deepEqual(methods, ['POST', 'GET', 'DELETE']);
});
