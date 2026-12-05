import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRecipePresentation } from '../server/ai/services/recipeNormalization.js';

const item = (name, quantity) => ({ name, canonicalName: name, quantity });

test('cosmetic fields are filled without changing the dish or mutating model output', () => {
  const original = { title: 'Egg Skillet', servings: 2, ingredients: [item('Eggs', '4')], steps: ['Beat the eggs.'] };
  const output = normalizeRecipePresentation(original, { servings: 2, language: 'en' });
  assert.equal(output.canonicalDish, 'Egg Skillet');
  assert.equal(output.summary, 'Recipe for 2 servings.');
  assert.equal(output.subtitle, '');
  assert.equal(output.chefTip, '');
  assert.deepEqual(output.referenceIds, []);
  assert.equal(output.youtubeSearch, 'Egg Skillet recipe');
  assert.equal(original.ingredients[0].quantity, '4');
  assert.equal(original.summary, undefined);
});

test('English canonical identity is never invented for a non-English title', () => {
  const recipe = { title: 'अंडा करी' };
  assert.equal(normalizeRecipePresentation(recipe, { language: 'hi' }).canonicalDish, undefined);
  assert.equal(normalizeRecipePresentation(recipe, { language: 'en' }).canonicalDish, undefined);
  assert.equal(normalizeRecipePresentation({ title: 'Egg Skillet', canonicalDish: 'Wrong Dish' }, { language: 'en' }).canonicalDish, 'Wrong Dish');
});

test('small bare whole numbers become counts only for known countable ingredients', () => {
  const ingredients = [item('Eggs', '4'), item('Onion', '1'), item('Tomato', '2'), item('Potato', '2'), item('Green chillies', '2'), item('Paneer', '400'), item('Flour', '2'), item('Egg powder', '4'), item('Eggs', '25'), item('Eggs', '0.5')];
  const output = normalizeRecipePresentation({ ingredients });
  assert.deepEqual(output.ingredients.map((value) => value.quantity), ['4 pieces', '1 piece', '2 pieces', '2 pieces', '2 pieces', '400', '2', '4', '25', '0.5']);
});

test('an explicit matching amount and unit can be recovered from an ingredient name', () => {
  const output = normalizeRecipePresentation({ ingredients: [item('2 tbsp olive oil', '2'), item('200 g paneer', '200'), item('1/2 tsp salt', '0.5'), item('3 tbsp oil', '2')] });
  assert.deepEqual(output.ingredients.map((value) => value.quantity), ['2 tbsp', '200 g', '1/2 tsp', '2']);
});

test('only explicitly measured missing basic staples are added', () => {
  const original = { ingredients: [item('Eggs', '4 pieces')], steps: ['Heat 2 tbsp vegetable oil over medium heat.', 'Add 100 ml water and stir.', 'Season with 1/4 tsp ground black pepper.'] };
  const output = normalizeRecipePresentation(original);
  assert.deepEqual(output.ingredients.slice(1), [item('Oil', '2 tbsp'), item('Water', '100 ml'), item('Black pepper', '1/4 tsp')]);
  assert.equal(original.ingredients.length, 1);
});

test('explicit salt and pepper to taste does not invent numeric measurements', () => {
  const output = normalizeRecipePresentation({ ingredients: [], steps: ['Season with salt and pepper to taste.'] });
  assert.deepEqual(output.ingredients, [item('Salt', 'to taste'), item('Black pepper', 'to taste')]);
  const salt = normalizeRecipePresentation({ ingredients: [], steps: ['Add salt to taste.'] });
  assert.deepEqual(salt.ingredients, [item('Salt', 'to taste')]);
});

test('unmeasured oil, arbitrary foods, washing and prohibitions remain for real validation', () => {
  const output = normalizeRecipePresentation({ ingredients: [], steps: ['Heat oil in a pan.', 'Add 2 tbsp cream.', 'Do not add 2 tbsp oil.', 'Rinse under 100 ml water.', 'Optionally add 1 tsp salt.'] });
  assert.deepEqual(output.ingredients, []);
});

test('provided ingredient quantities are preserved and normalization is idempotent', () => {
  const recipe = { title: 'Eggs', ingredients: [item('Cooking oil', '1 tsp')], steps: ['Heat 2 tbsp cooking oil. Add salt to taste.'] };
  const once = normalizeRecipePresentation(recipe, { language: 'en' });
  assert.equal(once.ingredients[0].quantity, '1 tsp');
  assert.deepEqual(normalizeRecipePresentation(once, { language: 'en' }), once);
});
