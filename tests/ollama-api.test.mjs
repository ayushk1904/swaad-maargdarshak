import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readCallStream } from '../src/call-utils.js';

test('recipe and cooking APIs use Ollama and handle provider failures', async (t) => {
  const recipe = {
    title: 'Paneer Curry', canonicalDish: 'Paneer Curry', summary: 'Paneer simmered in tomato gravy.', assumptions: [], safetyNotes: [], referenceIds: [], subtitle: 'Homestyle curry', timeMinutes: 25,
    servings: 2, difficulty: 'Easy', ingredients: [{ name: 'Paneer', canonicalName: 'Paneer', quantity: '200 g' }, {name:'Tomato',canonicalName:'Tomato',quantity:'2 medium'},{name:'Oil',canonicalName:'Cooking oil',quantity:'1 tbsp'},{name:'Water',canonicalName:'Water',quantity:'100 ml'}],
    autoAddedStaples: ['Salt'], steps: ['Chop the tomatoes and cut paneer into cubes before starting the cooking.', 'Heat oil over medium heat and cook the tomatoes for 8 minutes until softened, stirring often.', 'Add paneer and 100 ml water, then simmer gently for 4 minutes until the sauce coats the pieces.'],
    chefTip: 'Stir gently.', youtubeSearch: 'paneer curry recipe'
  };
  let mode = 'normal';
  const requests = [];
  const ollama = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    requests.push({ path: req.url, body });
    res.setHeader('Content-Type', 'application/json');
    if (mode === 'missing') {
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'model not found' }));
    } else if (req.url === '/api/tags') {
      res.end(JSON.stringify({ models: [{ name: 'qwen-test:7b' }, { name: 'qwen-vision:test' }] }));
    } else if (req.url === '/api/show') {
      res.end(JSON.stringify({ capabilities: ['completion', 'vision'] }));
    } else {
      const content = mode === 'bad-json' ? 'not json' : mode === 'incomplete' ? '{}' :
        typeof body.format === 'object' ? JSON.stringify(recipe) : 'Keep the heat low and stir gently.';
      res.end(JSON.stringify({ message: { content }, done: true }));
    }
  });
  ollama.listen(0, '127.0.0.1');
  await once(ollama, 'listening');
  t.after(() => new Promise((resolve) => ollama.close(resolve)));
  process.env.PORT = '0';
  process.env.KITCHEN_VISION_ENABLED = 'false';
  process.env.OLLAMA_BASE_URL = `http://127.0.0.1:${ollama.address().port}`;
  process.env.OLLAMA_MODEL = 'qwen-test:7b';
  process.env.OLLAMA_VISION_MODEL = 'qwen-vision:test';
  process.env.OLLAMA_CALL_MODEL = 'qwen-vision:test';
  const { server } = await import('../server/index.js');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  if (!server.listening) await once(server, 'listening');
  process.env.YOUTUBE_API_KEY = '';
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (path, body) => {
    const response = await fetch(`${base}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };

  await t.test('health reports provider and installed models', async () => {
    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.aiProvider, 'ollama');
    assert.equal(health.ollama.modelAvailable, true);
    assert.equal(health.groqConfigured, undefined);
  });
  await t.test('recipe JSON reaches the app and preserves request context', async () => {
    const result = await post('/api/recipe', { dish: 'Paneer Curry', ingredients: ['Paneer'], servings: 2, language: 'hi', diet: 'Vegetarian' });
    assert.equal(result.status, 200);
    assert.equal(result.body.recipe.title, recipe.title);
    assert.equal(result.body.integrations.ollama, 'live');
    assert.equal(result.body.integrations.groq, undefined);
    const call = requests.find((request) => typeof request.body.format === 'object');
    assert.equal(call.body.model, 'qwen-test:7b');
    assert.match(call.body.messages[1].content, /Output language: Hindi/);
    assert.match(call.body.messages[1].content, /Paneer Curry/);
  });
  const start = await post('/api/cooking/start', { recipe });
  const sessionId = start.body.sessionId;
  await t.test('HTTP call endpoint streams deltas and completion in the browser protocol', async () => {
    const response = await fetch(`${base}/api/cooking/message`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, message: 'How should I stir the pan?', stream: true })
    });
    assert.match(response.headers.get('content-type'), /application\/x-ndjson/);
    let text = '';
    const result = await readCallStream(response, (delta) => { text += delta; });
    assert.match(text, /heat low/);
    assert.equal(result.aiReply, text);
  });
  await t.test('step navigation is immediate and never calls the model', async () => {
    const before = requests.length;
    const result = await post('/api/cooking/message', { sessionId, message: 'next' });
    assert.equal(result.body.currentStep, 1);
    assert.equal(result.body.fastPath, true);
    assert.equal(requests.length, before);
  });
  await t.test('conflicting diet requests are clarified before inference', async () => {
    const before = requests.length;
    const result = await post('/api/recipe', { dish: 'Chicken Curry', ingredients: ['Chicken'], diet: 'Vegetarian' });
    assert.equal(result.status, 400);
    assert.match(result.body.message, /conflicts/);
    assert.equal(requests.length, before);
  });
  await t.test('cooking questions use Qwen and camera frames use the vision model', async () => {
    const question = await post('/api/cooking/message', { sessionId, message: 'How hot should the pan be?' });
    assert.equal(question.status, 200);
    assert.match(question.body.aiReply, /heat low/);
    const vision = await post('/api/cooking/message', { sessionId, message: 'Check my pan', imageData: 'data:image/jpeg;base64,aGVsbG8=' });
    assert.equal(vision.status, 200);
    assert.equal(requests.at(-1).body.model, 'qwen-vision:test');
    assert.deepEqual(requests.at(-1).body.messages[0].images, ['aGVsbG8=']);
  });
  for (const failure of ['bad-json', 'incomplete', 'missing']) {
    await t.test(`${failure} recipes fail honestly without a made-up substitute`, async () => {
      mode = failure;
      const result = await post('/api/recipe', { ingredients: ['Potato'] });
      assert.equal(result.status, failure === 'missing' ? 503 : 422);
      assert.equal(result.body.recipe, undefined);
      assert.match(result.body.message, /reliable recipe|ollama pull/);
    });
  }
  await t.test('cooking errors tell the user how to install the missing model', async () => {
    const result = await post('/api/cooking/message', { sessionId, message: 'How do I stir?' });
    assert.equal(result.status, 503);
    assert.match(result.body.message, /ollama pull qwen-vision:test/);
  });
});
