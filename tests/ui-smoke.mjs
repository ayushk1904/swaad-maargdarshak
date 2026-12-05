import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { needsVisualContext, createSentenceBuffer, readCallStream } from '../src/call-utils.js';
import { generateRecipeThroughJobs, readApiResponse } from '../src/recipe-client.js';

// Exercise the buildless UI without external services or creating user accounts.
const elements = new Map();
const root = { innerHTML: '' };
const controls = new Map();
const control = (dataset = {}) => ({
  dataset, handlers: {}, value: '', checked: false,
  addEventListener(event, handler) { this.handlers[event] = handler; },
  focus() {}, setAttribute() {},
  classList: { toggle() {}, remove() {} },
  closest() { return this; }
});
const context = {
  needsVisualContext, createSentenceBuffer, readCallStream, generateRecipeThroughJobs, readApiResponse, console, assert, URL, setTimeout: () => {}, clearTimeout, clearInterval,
  localStorage: { getItem: () => null },
  window: {
    location: { protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:8787', port: '8787' },
    addEventListener() {}, matchMedia: () => ({ matches: false })
  },
  document: {
    getElementById: (id) => id === 'root' ? root : elements.get(id),
    querySelector: (selector) => elements.get(selector) || null,
    querySelectorAll: (selector) => controls.get(selector) || []
  },
  navigator: { clipboard: { writeText: async (text) => { context.copied = text; } } }
};
vm.createContext(context);
vm.runInContext(fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8').replace(/^import .*?;\r?\n/gm, ''), context);
vm.runInContext(String.raw`
  assert.match(app.innerHTML, /Log in & start cooking/);
  state.integrations = { ollama: 'live', youtube: 'fallback' };
  assert.match(statusTemplate(), /Recipe generated/);
  assert.doesNotMatch(statusTemplate(), /Groq/);
  state.integrations.ollama = 'fallback';
  assert.match(statusTemplate(), /AI unavailable/);
  state.integrations = null;
  assert.doesNotMatch(generatorTemplate(), /data-action="generate"[^>]*disabled/);
  addIngredient('Garlic, Ginger, onion, , Garlic');
  assert.equal(state.ingredients.filter(i => i.toLowerCase() === 'garlic').length, 1);
  assert.ok(state.ingredients.includes('Ginger'));
  assert.equal(state.ingredientDraft, '');
  for (let i = 0; i < 20; i++) updateServings(-1);
  assert.equal(state.servings, 1);
  for (let i = 0; i < 20; i++) updateServings(1);
  assert.equal(state.servings, 12);
  assert.match(generatorTemplate(), /aria-label="More servings" disabled/);
  state.recipe = {
    title: 'Test curry', subtitle: 'A warm meal', timeMinutes: 20, servings: 2,
    difficulty: 'Easy', ingredients: [{ name: 'Tomato', quantity: '2' }],
    steps: ['Chop vegetables', 'Simmer gently'], autoAddedStaples: ['Salt'],
    chefTip: 'Taste as you go', youtubeSearch: 'curry'
  };
  assert.ok(recipeTemplate().includes('0 / 2 complete'));
  state.completedSteps = [0, 1];
  assert.match(recipeTemplate(), /All done!/);
  assert.match(recipeTemplate(), /aria-pressed="true"/);
  state.checkedIngredients = [0];
  assert.match(recipeTemplate(), /data-ingredient-check="0" checked/);
  state.view = 'auth'; state.authMode = 'register'; render();
  assert.match(app.innerHTML, /Create account/);
  assert.doesNotMatch(app.innerHTML, /with MongoDB/);
  state.view = 'community'; state.user = null; render();
  assert.match(app.innerHTML, /Login to Community/);
`, context);

const quick = control({ quick: 'Paneer' });
controls.set('[data-quick]', [quick]);
vm.runInContext('bindEvents()', context);
quick.handlers.click();
assert.equal(vm.runInContext("state.ingredients.includes('Paneer')", context), true);
quick.handlers.click();
assert.equal(vm.runInContext("state.ingredients.includes('Paneer')", context), false);

const step = control({ stepCheck: '0' });
controls.set('[data-step-check]', [step]);
vm.runInContext('bindEvents()', context);
step.handlers.click();
assert.equal(vm.runInContext('state.completedSteps.includes(0)', context), false);

const generate = control({ action: 'generate' });
controls.set('[data-action]', [generate]);
vm.runInContext('bindEvents()', context);
generate.handlers.click({});
assert.equal(vm.runInContext('state.view', context), 'auth');

const preset = control({ preset: '1' });
controls.set('[data-preset]', [preset]);
vm.runInContext('bindEvents()', context);
preset.handlers.click();
assert.equal(vm.runInContext('state.dish', context), 'Paneer Curry');
assert.equal(vm.runInContext("state.ingredients.includes('Paneer')", context), true);
preset.dataset.preset = '2';
preset.handlers.click();
assert.equal(vm.runInContext('state.diet', context), 'Non-vegetarian');
assert.equal(vm.runInContext("state.ingredients.includes('Chicken')", context), true);

const menu = control({ action: 'toggle-menu' });
controls.set('[data-action]', [menu]);
elements.set('.menu-toggle', menu);
vm.runInContext('bindEvents()', context);
menu.handlers.click({});
assert.equal(vm.runInContext('state.menuOpen', context), true);
menu.handlers.click({});
assert.equal(vm.runInContext('state.menuOpen', context), false);

await vm.runInContext('copyRecipe()', context);
assert.match(context.copied, /1\. Chop vegetables/);
assert.match(context.copied, /2\. Simmer gently/);
console.log('UI smoke checks passed: ingredients, serving limits, login, quick adds, presets, cooking progress, and recipe copying.');
