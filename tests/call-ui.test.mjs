import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { needsVisualContext, createSentenceBuffer, readCallStream } from '../src/call-utils.js';
import { generateRecipeThroughJobs, readApiResponse } from '../src/recipe-client.js';

const source = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8')
  .replace(/^import .*?;\r?\n/gm, '');
const tick = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

async function until(predicate, message) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (predicate()) return;
    await tick();
  }
  assert.fail(message);
}

function callStream() {
  let controller;
  const stream = new ReadableStream({ start(value) { controller = value; } });
  const encoder = new TextEncoder();
  return {
    response: new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson' } }),
    send(event) { controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); },
    close() { controller.close(); }
  };
}

function createUI(fetchImpl, mediaImpl = async () => ({ getTracks: () => [] })) {
  const timers = new Map();
  let nextTimer = 0;
  const root = { innerHTML: '' };
  const elements = new Map();
  const spoken = [];
  const speech = {
    cancelled: 0,
    speak(utterance) { spoken.push(utterance); },
    // Browsers need not dispatch onend when cancel() clears queued utterances.
    cancel() { this.cancelled++; }
  };
  class Utterance {
    constructor(text) { this.text = text; }
  }
  const context = {
    needsVisualContext, createSentenceBuffer, readCallStream,
    generateRecipeThroughJobs, readApiResponse,
    console, URL, performance, AbortController, Response, TextDecoder,
    SpeechSynthesisUtterance: Utterance, speechSynthesis: speech,
    fetch: fetchImpl,
    setTimeout(callback) { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    clearInterval() {},
    localStorage: { getItem: () => null },
    window: {
      location: { protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:8787', port: '8787' },
      addEventListener() {}, matchMedia: () => ({ matches: false }), speechSynthesis: speech
    },
    document: {
      getElementById: (id) => id === 'root' ? root : elements.get(id) || null,
      querySelector: () => null, querySelectorAll: () => []
    },
    navigator: { mediaDevices: { getUserMedia: mediaImpl } }
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  vm.runInContext(`
    state.currentSessionId = 'test-session';
    state.cameraCallActive = true;
    state.recipe = { title: 'Test curry', steps: ['Stir gently.', 'Simmer the curry.'] };
  `, context);
  return {
    spoken, speech, timers, context, elements,
    run: (code) => vm.runInContext(code, context),
    state: () => vm.runInContext('state', context)
  };
}

test('a complete streamed sentence starts speech before the full reply arrives', { timeout: 2000 }, async () => {
  const stream = callStream();
  const ui = createUI(async (_url, options) => {
    assert.equal(JSON.parse(options.body).stream, true);
    assert.equal(JSON.parse(options.body).imageData, undefined);
    return stream.response;
  });
  let completed = false;
  const task = ui.run("processCameraMessage('How should I stir?')");
  task.then(() => { completed = true; });
  stream.send({ type: 'delta', text: 'Lower the heat. ' });
  await until(() => ui.spoken.length === 1, 'The first sentence was not spoken while the stream was open.');
  assert.equal(ui.spoken[0].text, 'Lower the heat.');
  assert.equal(completed, false);
  assert.equal(ui.state().cameraReply, 'Lower the heat. ');

  stream.send({ type: 'delta', text: 'Stir gently.' });
  stream.send({ type: 'done', aiReply: 'Lower the heat. Stir gently.', currentStep: 0 });
  stream.close();
  await until(() => ui.spoken.length === 2, 'The final buffered sentence was not spoken.');
  assert.equal(completed, false, 'The turn should remain active until queued speech finishes.');
  ui.spoken.forEach((utterance) => utterance.onend());
  await task;
  assert.equal(ui.state().cameraBusy, false);
  assert.equal(ui.state().cameraReply, 'Lower the heat. Stir gently.');
});

test('interim and low-confidence speech require confirmation before executing step commands', async () => {
  let recognition;
  const ui = createUI(() => assert.fail('Uncertain speech must not reach the API.'));
  ui.context.window.SpeechRecognition = class {
    constructor() { recognition = this; }
    start() {} stop() {} abort() {}
  };
  const input = { value: '' }; ui.elements.set('call-question', input);
  ui.run('listenDuringCall()');
  assert.equal(recognition.maxAlternatives, 3);
  const interim = [{ transcript: 'next', confidence: 0.99 }]; interim.isFinal = false;
  recognition.onresult({ results: [interim] });
  assert.equal(ui.state().pendingTranscript, '');
  recognition.onend();
  assert.equal(ui.state().pendingTranscript, 'next');
  assert.equal(input.value, 'next');
  ui.run("state.pendingTranscript = ''; listenDuringCall()");
  const uncertain = [{ transcript: 'next step', confidence: 0.4 }]; uncertain.isFinal = true;
  recognition.onresult({ results: [uncertain] });
  assert.equal(ui.state().pendingTranscript, 'next step');
});

test('final speech is sent once and voice output selects a matching language voice', async () => {
  let recognition, requests = 0;
  const ui = createUI(async (_url, options) => {
    requests++; assert.equal(JSON.parse(options.body).message, 'next step');
    return new Response('{"type":"done","currentStep":1,"aiReply":""}\n', { headers: { 'Content-Type': 'application/x-ndjson' } });
  });
  ui.context.window.SpeechRecognition = class { constructor() { recognition = this; } start() {} stop() {} abort() {} };
  ui.run('listenDuringCall()');
  const final = [{ transcript: 'next step', confidence: 0.92 }]; final.isFinal = true;
  recognition.onresult({ results: [final] }); recognition.onend();
  await until(() => requests === 1 && !ui.state().cameraBusy, 'Final recognition was not processed once.');
  assert.equal(requests, 1);
  ui.speech.getVoices = () => [{ lang: 'en-US', name: 'English' }, { lang: 'hi-IN', name: 'Hindi', localService: true }];
  ui.run("state.language = 'hi'; const spoken = new SpeechSynthesisUtterance('नमस्ते'); configureSpeechVoice(spoken); globalThis.selectedVoice = spoken.voice.name;");
  assert.equal(ui.context.selectedVoice, 'Hindi');
});

test('full camera view changes layout without recreating the camera stream and exits cleanly', () => {
  const ui = createUI(() => assert.fail('Layout changes require no network.'));
  const classes = new Set(); const attributes = new Map();
  const panel = { classList: { toggle(name, on) { on ? classes.add(name) : classes.delete(name); } }, setAttribute(name, value) { attributes.set(name, value); }, removeAttribute(name) { attributes.delete(name); } };
  ui.elements.set('camera-call', panel);
  const stream = { getTracks: () => [] }; ui.state().cameraStream = stream;
  ui.run('setCameraFullView(true)');
  assert.ok(classes.has('camera-full-view'));
  assert.equal(attributes.get('aria-modal'), 'true');
  assert.equal(ui.state().cameraStream, stream);
  ui.run('setCameraFullView(false)');
  assert.equal(classes.has('camera-full-view'), false);
  assert.equal(attributes.has('aria-modal'), false);
});

test('full-view preference applies when a video call starts and ending releases the camera', async () => {
  let stopped = false;
  const stream = { getTracks: () => [{ stop() { stopped = true; } }] };
  const ui = createUI(async () => Response.json({ ready: true }), async (constraints) => {
    assert.equal(constraints.audio, false); return stream;
  });
  ui.run('state.cameraCallActive = false; state.cameraOpenFull = true');
  await ui.run('startAiVideoCall()');
  assert.equal(ui.state().cameraCallActive, true);
  assert.equal(ui.state().cameraFullView, true);
  assert.equal(ui.state().cameraStream, stream);
  assert.ok(ui.spoken.length > 0);
  ui.run('stopAiVideoCall()');
  assert.equal(stopped, true);
  assert.equal(ui.state().cameraFullView, false);
});

test('voice finishes before a detailed snapshot and the snapshot still updates afterward', async () => {
  const details = deferred(); const stream = callStream(); const frames = [];
  const ui = createUI(async (url, options) => {
    frames.push(JSON.parse(options.body).imageData);
    if (url.endsWith('/api/cooking/detect')) return details.promise;
    return stream.response;
  });
  ui.run("captureCameraFrame = () => 'data:image/jpeg;base64,aGVsbG8='");
  const task = ui.run("processCameraMessage('Inspect this ingredient', 'inspect')");
  stream.send({ type: 'vision', vision: { status: 'pending', message: 'Detailed scan pending.' } });
  stream.send({ type: 'delta', text: 'It looks like a tomato. ' });
  stream.send({ type: 'done', aiReply: 'It looks like a tomato.', currentStep: 0 }); stream.close();
  await until(() => ui.spoken.length === 1, 'Speech waited for the detailed detector.');
  ui.spoken[0].onend(); await task;
  assert.equal(ui.state().cameraBusy, false);
  assert.equal(ui.state().detectionResult, null);
  details.resolve(Response.json({ width: 100, height: 100, detections: [{ label: 'tomato' }], items: [{ label: 'tomato', visible_count: 1 }] }));
  await until(() => ui.state().detectionResult?.detections.length === 1, 'Detailed snapshot did not arrive independently.');
  assert.equal(frames.length, 2); assert.equal(frames[0], frames[1]);
});

test('cancelling settles pending speech even when speechSynthesis.cancel emits no end event', { timeout: 2000 }, async () => {
  const ui = createUI(() => assert.fail('No network request expected.'));
  const speechTask = ui.run('createCallSpeech(cameraTurn)');
  speechTask.push('Stir the onions gently. ');
  assert.equal(ui.spoken.length, 1);
  let settled = false;
  const done = speechTask.finish().then(() => { settled = true; });
  await tick();
  assert.equal(settled, false);

  ui.run('cancelCallTurn()');
  await done;
  assert.equal(settled, true);
  assert.equal(ui.speech.cancelled, 1);
  assert.equal(ui.state().cameraBusy, false);
});

test('cancelled turn ignores late buffered reply chunks and final response', { timeout: 2000 }, async () => {
  const stream = callStream();
  let signal;
  // Deliberately keep delivering buffered data after abort to exercise the turn guard.
  const ui = createUI(async (_url, options) => { signal = options.signal; return stream.response; });
  const task = ui.run("processCameraMessage('How long should I stir?')");
  stream.send({ type: 'delta', text: 'An unfinished reply ' });
  await until(() => ui.state().cameraReply === 'An unfinished reply ', 'The first delta was not received.');
  ui.run("cancelCallTurn(); state.cameraReply = 'A newer turn has priority.';");
  assert.equal(signal.aborted, true);
  stream.send({ type: 'delta', text: 'must not replace the new reply. ' });
  stream.send({ type: 'done', aiReply: 'Stale final reply', currentStep: 1 });
  stream.close();
  await task;
  assert.equal(ui.state().cameraReply, 'A newer turn has priority.');
  assert.equal(ui.state().completedSteps.length, 0);
  assert.equal(ui.spoken.length, 0);
  assert.equal(ui.state().cameraBusy, false);
});

test('ending a call during model preparation never requests camera or microphone access', { timeout: 2000 }, async () => {
  const preparing = deferred();
  let cameraRequests = 0, prepareRequests = 0;
  const ui = createUI(async (url) => {
    assert.ok(url.endsWith('/api/cooking/prepare'));
    prepareRequests++;
    return preparing.promise;
  }, async () => { cameraRequests++; return { getTracks: () => [] }; });
  ui.run('state.cameraCallActive = false');
  const task = ui.run('startAiVideoCall()');
  await until(() => prepareRequests === 1, 'The model preparation request did not start.');
  ui.run('stopAiVideoCall()');
  preparing.resolve(Response.json({ ready: true }));
  await task;
  assert.equal(cameraRequests, 0);
  assert.equal(ui.state().cameraCallActive, false);
  assert.equal(ui.state().cameraActive, false);
  assert.equal(ui.state().cameraStatus, 'Call ended');
});
