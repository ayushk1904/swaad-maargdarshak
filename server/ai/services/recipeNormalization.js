const normalize = (value) => String(value || '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const stapleDefinitions = [
  { name: 'Oil', aliases: ['oil', 'cooking oil', 'vegetable oil', 'canola oil', 'olive oil'], term: '(?:(?:cooking|vegetable|canola|olive|extra virgin olive)\\s+)?oil' },
  { name: 'Salt', aliases: ['salt', 'table salt'], term: '(?:(?:table|sea|fine)\\s+)?salt' },
  { name: 'Water', aliases: ['water'], term: '(?:(?:warm|hot|cold|boiling)\\s+)?water' },
  { name: 'Black pepper', aliases: ['black pepper', 'ground black pepper'], term: '(?:(?:ground|freshly ground)\\s+)?black\\s+pepper' }
];
const amount = '(\\d+(?:\\.\\d+)?(?:\\s*\\/\\s*\\d+)?)';
const unit = '(kg|kilograms?|grams?|g|mg|ml|millilit(?:er|re)s?|lit(?:er|re)s?|l|tsp|tbsp|teaspoons?|tablespoons?|cups?|pieces?|cloves?|medium|small|large)';
const measured = new RegExp(`\\b${amount}\\s*${unit}(?![a-z])`, 'i');
const bareNumber = /^\d+(?:\.\d+)?$/;

function numberValue(value) {
  const parts = value.replace(/\s/g, '').split('/').map(Number);
  return parts.length === 2 ? parts[0] / parts[1] : parts[0];
}

function hasAlias(ingredient, aliases) {
  const name = ` ${normalize(`${ingredient?.canonicalName || ''} ${ingredient?.name || ''}`)} `;
  return aliases.some((alias) => name.includes(` ${alias} `));
}

function countableIngredient(ingredient) {
  const names = [ingredient?.canonicalName, ingredient?.name].map(normalize);
  return names.some((name) =>
    !/\b(?:powder|paste|juice|puree|flour|extract|oil|sauce)\b/.test(name) &&
    /\b(?:eggs?|onions?|tomatoes|tomato|potatoes|potato|green chillies|green chilli|green chilies|green chili)\b/.test(name)
  );
}

function normalizeQuantity(ingredient) {
  if (!ingredient || typeof ingredient !== 'object') return;
  const quantity = String(ingredient.quantity ?? '').trim();
  if (!bareNumber.test(quantity)) return;
  const numeric = Number(quantity);
  // Recover an explicitly supplied unit, never guess grams/ml from a bare amount.
  let explicitMeasureInName = false;
  for (const name of [ingredient.name, ingredient.canonicalName]) {
    const match = measured.exec(String(name || ''));
    if (match) explicitMeasureInName = true;
    if (match && numeric > 0 && numberValue(match[1]) === numeric) {
      ingredient.quantity = `${match[1].replace(/\s/g, '')} ${match[2]}`;
      return;
    }
  }
  if (explicitMeasureInName) return;
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= 24 && countableIngredient(ingredient)) {
    ingredient.quantity = `${numeric} ${numeric === 1 ? 'piece' : 'pieces'}`;
  }
}

function addExplicitStaples(recipe) {
  if (!Array.isArray(recipe.ingredients) || !Array.isArray(recipe.steps)) return;
  const exists = (definition) => recipe.ingredients.some((item) => hasAlias(item, definition.aliases));
  const add = (definition, quantity) => {
    if (!exists(definition)) recipe.ingredients.push({ name: definition.name, canonicalName: definition.name, quantity });
  };
  // Preserve decimals while splitting natural-language sentences.
  const sentences = recipe.steps.filter((step) => typeof step === 'string')
    .flatMap((step) => step.split(/(?<=[.!?;])\s+|\n+/));
  for (const sentence of sentences) {
    // Optional/prohibited or washing-only mentions are not evidence of actual use.
    if (/\b(?:without|omit|skip|avoid|never|do not|don't|optionally?|if using|wash|washing|rinse|rinsing)\b/i.test(sentence)) continue;
    for (const definition of stapleDefinitions) {
      const pattern = new RegExp(`\\b${amount}\\s*${unit}(?![a-z])\\s+(?:of\\s+)?${definition.term}\\b`, 'i');
      const match = pattern.exec(sentence);
      if (match && numberValue(match[1]) > 0) add(definition, `${match[1].replace(/\s/g, '')} ${match[2]}`);
    }
    const saltAndPepper = /\bsalt\s+and\s+(?:black\s+)?pepper\s+to\s+taste\b|\bto\s+taste\s+with\s+salt\s+and\s+(?:black\s+)?pepper\b/i.test(sentence);
    if (saltAndPepper || /\bsalt\s+to\s+taste\b|\bto\s+taste\s+with\s+salt\b/i.test(sentence)) add(stapleDefinitions[1], 'to taste');
    if (saltAndPepper || /\bblack\s+pepper\s+to\s+taste\b/i.test(sentence)) add(stapleDefinitions[3], 'to taste');
  }
}

/** Repair presentation and explicitly evidenced omissions without changing the dish. */
export function normalizeRecipePresentation(recipe, payload = {}) {
  if (!recipe || typeof recipe !== 'object' || Array.isArray(recipe)) return recipe;
  const result = structuredClone(recipe);
  const servings = Number.isInteger(payload.servings) && payload.servings > 0 ? payload.servings : Number.isInteger(result.servings) && result.servings > 0 ? result.servings : 2;
  if (typeof result.summary !== 'string' || !result.summary.trim()) result.summary = `Recipe for ${servings} servings.`;
  if (typeof result.subtitle !== 'string') result.subtitle = '';
  if (typeof result.chefTip !== 'string') result.chefTip = '';
  if ((typeof result.canonicalDish !== 'string' || !result.canonicalDish.trim()) &&
      (payload.language || 'en') === 'en' && typeof result.title === 'string' && /^[\x20-\x7e]+$/.test(result.title)) result.canonicalDish = result.title;
  for (const field of ['autoAddedStaples', 'assumptions', 'safetyNotes', 'referenceIds']) if (!Array.isArray(result[field])) result[field] = [];
  if (typeof result.youtubeSearch !== 'string' || !result.youtubeSearch.trim()) result.youtubeSearch = `${typeof result.title === 'string' ? result.title : 'cooking'} recipe`;
  if (Array.isArray(result.ingredients)) result.ingredients.forEach(normalizeQuantity);
  addExplicitStaples(result);
  return result;
}
