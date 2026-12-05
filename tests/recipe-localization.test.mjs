import test from 'node:test';
import assert from 'node:assert/strict';
import { translateRecipePresentation, recipeNumbers } from '../server/ai/services/recipeLocalization.js';

const recipe = () => ({ title: 'Paneer Curry', canonicalDish: 'Paneer Curry', servings: 2, timeMinutes: 25, difficulty: 'Easy',
  ingredients: [{ name: 'Paneer', canonicalName: 'Paneer', quantity: '200 g' }, { name: 'Water', canonicalName: 'Water', quantity: '100 ml' }],
  steps: ['Cut the paneer into cubes.', 'Add 200 g paneer and 100 ml water.', 'Simmer for twenty minutes until tender.'],
  assumptions: [], safetyNotes: [], referenceIds: [] });
const translated = () => ({ title: 'पनीर करी', ingredientNames: ['पनीर', 'पाणी'],
  steps: ['पनीरचे लहान तुकडे करून घ्या.', '२०० g पनीर आणि १०० ml पाणी घाला.', '२० मिनिटे मंद आचेवर मऊ होईपर्यंत शिजवा.'], assumptions: [], safetyNotes: [] });

test('localization changes display text while preserving measured quantities and recipe identity', async () => {
  const original = recipe(); const copy = structuredClone(original);
  const localized = await translateRecipePresentation(original, 'mr', { model: 'translation-test', chat: async (messages, options) => {
    assert.equal(options.model, 'translation-test');
    assert.match(messages[0].content, /not a recipe author/);
    assert.match(messages[1].content, /20 minutes/);
    return JSON.stringify(translated());
  } });
  assert.equal(localized.title, 'पनीर करी'); assert.equal(localized.language, 'mr');
  assert.equal(localized.canonicalDish, original.canonicalDish);
  assert.equal(localized.ingredients[0].quantity, '200 g');
  assert.equal(localized.ingredients[0].canonicalName, 'Paneer');
  assert.equal(localized.timeMinutes, 25); assert.deepEqual(original, copy);
});

test('translation cannot change amounts, lose steps, or silently remain English', async () => {
  for (const mutate of [
    (value) => { value.steps[1] = '५०० g पनीर आणि १०० ml पाणी घाला.'; },
    (value) => { value.steps.pop(); },
    (value) => { value.title = 'Paneer Curry'; value.steps = recipe().steps; }
  ]) {
    const value = translated(); mutate(value);
    await assert.rejects(translateRecipePresentation(recipe(), 'mr', { chat: async () => JSON.stringify(value) }), /faithful Marathi translation/);
  }
});

test('regional digits, cooking times, fractions and negative numbers compare by value', () => {
  assert.deepEqual(recipeNumbers('२० मिनिटे, १०० ml'), [20, 100]);
  assert.deepEqual(recipeNumbers('twenty minutes, 100 ml'), [20, 100]);
  assert.deepEqual(recipeNumbers('1½ cups, 1/2 tsp'), [0.5, 1.5]);
  assert.deepEqual(recipeNumbers('-18 degrees; 5-10 minutes'), [-18, 5, 10]);
});

test('a numeric translation mistake repairs only that field without planning another recipe', async () => {
  let calls = 0;
  const localized = await translateRecipePresentation(recipe(), 'mr', { chat: async (messages, options) => {
    if (++calls === 1) { const value = translated(); value.steps[1] = '५०० g पनीर आणि १०० ml पाणी घाला.'; return JSON.stringify(value); }
    assert.deepEqual(options.format.required, ['steps_1']);
    assert.match(messages[1].content, /200/);
    return JSON.stringify({ steps_1: translated().steps[1] });
  } });
  assert.equal(calls, 2); assert.equal(localized.steps[1], translated().steps[1]);
  assert.equal(localized.ingredients[0].quantity, '200 g');
});
