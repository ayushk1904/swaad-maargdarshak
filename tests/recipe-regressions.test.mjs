import test from 'node:test';
import assert from 'node:assert/strict';
import { validateChefRecipe } from '../server/ai/services/recipeService.js';

const request = { dish: '', ingredients: ['Onion', 'Tomato', 'Potato', 'Eggs'], servings: 2, diet: 'No restriction', language: 'en' };
function fixture() {
  return {
    title: 'Potato and Egg Skillet', canonicalDish: 'Potato and Egg Skillet',
    summary: 'Eggs and diced potato cooked with onion and tomato.', chefTip: 'Dice the potato small so the pieces cook evenly.',
    timeMinutes: 25, servings: 2,
    ingredients: [
      { name: 'Eggs', canonicalName: 'Eggs', quantity: '4 pieces' },
      { name: 'Potato', canonicalName: 'Potato', quantity: '1 medium' },
      { name: 'Onion', canonicalName: 'Onion', quantity: '1 medium' },
      { name: 'Tomato', canonicalName: 'Tomato', quantity: '2 medium' },
      { name: 'Oil', canonicalName: 'Oil', quantity: '1 tbsp' },
      { name: 'Salt', canonicalName: 'Salt', quantity: 'to taste' }
    ],
    steps: [
      'Dice the potato into small cubes and finely chop the onion and tomatoes.',
      'Heat the oil over medium heat. Cook the potato for 8 minutes, stirring often, until tender.',
      'Add onion and tomato and cook for 5 minutes until softened, then stir in beaten eggs and salt until the eggs are set.'
    ],
    safetyNotes: []
  };
}

test('the screenshot pantry produces a valid baseline recipe fixture', () => {
  assert.deepEqual(validateChefRecipe(fixture(), request), []);
});

test('natural ingredient counts are accepted as quantities', () => {
  for (const [name, quantity] of [['Eggs', '4 eggs'], ['Potato', '2 potatoes'], ['Onion', '1 onion'], ['Tomato', '2 tomatoes']]) {
    const recipe = fixture();
    recipe.ingredients.find((item) => item.name === name).quantity = quantity;
    assert.deepEqual(validateChefRecipe(recipe, request), [], quantity);
  }
});

test('garlic cloves are a count unit rather than an extra clove-spice ingredient', () => {
  const recipe = fixture();
  recipe.ingredients.push({ name: 'Garlic', canonicalName: 'Garlic', quantity: '2 cloves' });
  recipe.steps[0] += ' Peel and mince 2 cloves of garlic.';
  assert.deepEqual(validateChefRecipe(recipe, request), []);
});

test('genuine clove spice still requires a measured ingredient', () => {
  const recipe = fixture();
  recipe.steps[1] += ' Add whole cloves and stir briefly.';
  assert.ok(validateChefRecipe(recipe, request).some((message) => /Missing:.*cloves/.test(message)));
});

test('changing egg preparation state does not lose the supplied protein', () => {
  const recipe = fixture();
  recipe.ingredients[0].canonicalName = 'Boiled eggs';
  assert.deepEqual(validateChefRecipe(recipe, request), []);
});
