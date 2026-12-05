import test from 'node:test';
import assert from 'node:assert/strict';
import { readCallStream, createSentenceBuffer, needsVisualContext } from '../src/call-utils.js';

const encoder = new TextEncoder();
function byteStream(bytes, step = 1) {
  return new ReadableStream({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += step) controller.enqueue(bytes.slice(offset, offset + step));
      controller.close();
    }
  });
}

test('call parser reconstructs fragmented NDJSON and multi-byte UTF-8 with a final unterminated line', async () => {
  const expected = 'कांदा हलवा. 🔥';
  const data = JSON.stringify({ type: 'delta', text: 'कांदा ' }) + '\r\n\n' +
    JSON.stringify({ type: 'delta', text: 'हलवा. 🔥' }) + '\n' +
    JSON.stringify({ type: 'done', aiReply: expected, currentStep: 1 });
  const response = new Response(byteStream(encoder.encode(data)));
  const chunks = [];
  const done = await readCallStream(response, (text) => chunks.push(text));
  assert.equal(chunks.join(''), expected);
  assert.deepEqual(done, { type: 'done', aiReply: expected, currentStep: 1 });
  assert.equal(response.body.locked, false);
});

test('deltas reach the UI before the done event or the end of the response', async () => {
  let controller, firstDelta;
  const observed = new Promise((resolve) => { firstDelta = resolve; });
  const response = new Response(new ReadableStream({ start(value) { controller = value; } }));
  const chunks = [];
  const reading = readCallStream(response, (text) => { chunks.push(text); firstDelta(); });
  controller.enqueue(encoder.encode(JSON.stringify({ type: 'delta', text: 'Lower the heat. ' }) + '\n'));
  await observed;
  assert.deepEqual(chunks, ['Lower the heat. ']);
  controller.enqueue(encoder.encode(JSON.stringify({ type: 'done', aiReply: 'Lower the heat.' }) + '\n'));
  controller.close();
  const result = await reading;
  assert.equal(result.aiReply, 'Lower the heat.');
});

for (const [name, line, pattern] of [
  ['provider error record', JSON.stringify({ type: 'error', message: 'The model is unavailable.' }), /model is unavailable/],
  ['malformed JSON record', '{malformed json}', /JSON|property|Unexpected/i]
]) {
  test(`parser cancels the open network reader and releases its lock after a ${name}`, async () => {
    let cancelled = false;
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(encoder.encode(line + '\n')); },
      cancel() { cancelled = true; }
    }));
    await assert.rejects(readCallStream(response, () => {}), pattern);
    assert.equal(cancelled, true, 'the source was still open when parser exited');
    assert.equal(response.body.locked, false);
  });
}

test('a failed delta callback cancels the unfinished response instead of leaving a reader locked', async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode('{"type":"delta","text":"Hello"}\n')); },
    cancel() { cancelled = true; }
  }));
  await assert.rejects(readCallStream(response, () => { throw new Error('UI stopped accepting this turn'); }), /UI stopped/);
  assert.equal(cancelled, true);
  assert.equal(response.body.locked, false);
});

test('closed streams without done and unavailable bodies are explicit failures', async () => {
  const response = new Response(byteStream(encoder.encode('{"type":"delta","text":"partial"}\n'), 5));
  await assert.rejects(readCallStream(response, () => {}), /interrupted/);
  assert.equal(response.body.locked, false);
  await assert.rejects(readCallStream(new Response(null), () => {}), /stream is unavailable/);
});

test('a network read failure also releases the stream lock', async () => {
  const response = new Response(new ReadableStream({ start(controller) { controller.error(new Error('connection dropped')); } }));
  await assert.rejects(readCallStream(response, () => {}), /connection dropped/);
  assert.equal(response.body.locked, false);
});

test('sentence buffer emits complete sentences before generation ends and flushes the remaining words once', () => {
  const spoken = [];
  const speech = createSentenceBuffer((sentence) => spoken.push(sentence));
  speech.push('Lower the ');
  assert.deepEqual(spoken, []);
  speech.push('heat. Keep stirring');
  assert.deepEqual(spoken, ['Lower the heat.']);
  speech.push(' gently! ');
  assert.deepEqual(spoken, ['Lower the heat.', 'Keep stirring gently!']);
  speech.push('Then taste');
  speech.finish();
  speech.finish();
  assert.deepEqual(spoken, ['Lower the heat.', 'Keep stirring gently!', 'Then taste']);
});

test('sentence buffering supports Devanagari danda, closing quotation marks, and decimal amounts', () => {
  const spoken = [];
  const speech = createSentenceBuffer((sentence) => spoken.push(sentence));
  speech.push('Add 0.5 tsp salt. ');
  speech.push('आच कमी करा। ');
  speech.push('Say "stop." ');
  assert.deepEqual(spoken, ['Add 0.5 tsp salt.', 'आच कमी करा।', 'Say "stop."']);
});

test('visual intent recognizes explicit English, Hindi, and Marathi inspection questions', () => {
  for (const message of ['Look at the pan.', 'What vegetables can you see?', 'Identify this utensil.', 'Is the onion burning?', 'कैमरा देखो, यह क्या है?', 'हे भांडे ओळखा.', 'मला काय दिसते ते सांगा.']) {
    assert.equal(needsVisualContext(message), true, message);
  }
});

test('ordinary recipe and substitution questions avoid unnecessary image inference', () => {
  for (const message of ['How much salt should I add?', 'Can I use curd instead of cream?', 'Can I replace this butter with oil?', 'How do I chop vegetables?', 'How long should I simmer?', 'कितना नमक डालना चाहिए?', 'पाणी किती घालायचे?']) {
    assert.equal(needsVisualContext(message), false, message);
  }
});
