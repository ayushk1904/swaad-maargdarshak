import { chatWithOllama } from './ollamaService.js';

const languageNames = { hi: 'Hindi', mr: 'Marathi', ta: 'Tamil', te: 'Telugu', bn: 'Bengali', gu: 'Gujarati', kn: 'Kannada', ml: 'Malayalam', pa: 'Punjabi' };
const scripts = { hi: /\p{Script=Devanagari}/u, mr: /\p{Script=Devanagari}/u, ta: /\p{Script=Tamil}/u,
  te: /\p{Script=Telugu}/u, bn: /\p{Script=Bengali}/u, gu: /\p{Script=Gujarati}/u,
  kn: /\p{Script=Kannada}/u, ml: /\p{Script=Malayalam}/u, pa: /\p{Script=Gurmukhi}/u };
const digitStarts = [0x30, 0x660, 0x6f0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xff10];
const wordNumbers = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const cookingUnits = 'seconds?|minutes?|hours?|grams?|kilograms?|milliliters?|liters?|cups?|teaspoons?|tablespoons?|pieces?|cloves?';

function explicitNumbers(text) {
  // Make spelled-out cooking times explicit before translating; preserve values.
  return String(text).replace(new RegExp(`\\b(${Object.keys(wordNumbers).join('|')})(?:[- ](one|two|three|four|five|six|seven|eight|nine))?(?=\\s+(?:${cookingUnits})\\b)`, 'gi'),
    (_match, tens, ones) => String(wordNumbers[tens.toLowerCase()] + (wordNumbers[ones?.toLowerCase()] || 0)));
}

export function recipeNumbers(text) {
  const normalized = explicitNumbers(text).replace(/\p{Nd}/gu, (character) => {
    const point = character.codePointAt(0), start = digitStarts.find((value) => point >= value && point < value + 10);
    return start === undefined ? character : String(point - start);
  }).replace(/(\d+)\s*([¼½¾])/g, (_match, whole, fraction) => String(Number(whole) + ({ '¼': 0.25, '½': 0.5, '¾': 0.75 })[fraction]))
    .replace(/[¼½¾]/g, (value) => ({ '¼': '0.25', '½': '0.5', '¾': '0.75' })[value]);
  return (normalized.match(/(?<!\d)[+-]?\d+(?:\.\d+)?(?:\s*\/\s*\d+)?/g) || []).map((value) => {
    const parts = value.split('/').map(Number); return parts.length === 2 ? parts[0] / parts[1] : parts[0];
  }).sort((a, b) => a - b);
}

export async function translateRecipePresentation(recipe, language, { model, signal, timeoutMs = 45000, chat = chatWithOllama } = {}) {
  const name = languageNames[language];
  if (!name) return structuredClone(recipe);
  const started = Date.now();
  const string = { type: 'string' };
  const list = (length) => ({ type: 'array', minItems: length, maxItems: length, items: string });
  const source = { title: recipe.title, ingredientNames: recipe.ingredients.map((item) => item.name),
    steps: recipe.steps.map(explicitNumbers), assumptions: recipe.assumptions || [], safetyNotes: recipe.safetyNotes || [] };
  const schema = { type: 'object', additionalProperties: false, required: Object.keys(source), properties: {
    title: string, ingredientNames: list(source.ingredientNames.length), steps: list(source.steps.length),
    assumptions: list(source.assumptions.length), safetyNotes: list(source.safetyNotes.length)
  } };
  const failure = (reason) => Object.assign(new Error(`A faithful ${name} translation could not be completed. Try again, or choose English for the already prepared recipe.`), {
    status: 422, cause: reason, publicMessage: `A faithful ${name} translation could not be completed. Try again, or choose English for the already prepared recipe.`
  });
  let translated;
  try {
    translated = JSON.parse(await chat([
      { role: 'system', content: `Translate the supplied recipe faithfully into natural ${name}. You are a translator, not a recipe author. Preserve every number, measurement, cooking time, ingredient, heat level and texture cue. Keep array order and all numbers as supplied; local digit forms are allowed. Do not add or remove instructions, citations, ingredients or commentary. Translate only display text. Use ${name}, not English or another language. ${language === 'mr' ? 'Use मराठी. Translucent means पारदर्शक, not सोनेरी (golden). Medium heat means मध्यम आच; low heat means मंद आच.' : ''} Return only the specified JSON.` },
      { role: 'user', content: JSON.stringify(source) }
    ], { model, format: schema, temperature: 0, contextLength: 4096, maxTokens: 1600, signal, timeoutMs }));
  } catch (error) { signal?.throwIfAborted(); if (error.publicMessage) throw error; throw failure(); }
  if (!translated || typeof translated.title !== 'string' || !translated.title.trim()) throw failure('Missing translated title');
  for (const field of ['ingredientNames', 'steps', 'assumptions', 'safetyNotes']) {
    if (!Array.isArray(translated[field]) || translated[field].length !== source[field].length ||
      translated[field].some((value) => typeof value !== 'string' || !value.trim())) throw failure(`Invalid translated ${field} length or text`);
  }
  // Quantities are immutable fields outside the translation. Check numeric
  // cooking instructions and notes; display names may omit redundant amounts.
  const fields = [{ key: 'title', before: source.title, read: () => translated.title, write: (text) => { translated.title = text; } },
    ...['steps', 'assumptions', 'safetyNotes'].flatMap((field) => source[field].map((before, index) => ({
      key: `${field}_${index}`, before, read: () => translated[field][index], write: (text) => { translated[field][index] = text; }
    })))];
  const numbersChanged = (field) => JSON.stringify(recipeNumbers(field.before)) !== JSON.stringify(recipeNumbers(field.read()));
  const changed = fields.filter(numbersChanged);
  if (changed.length) {
    signal?.throwIfAborted();
    const remaining = timeoutMs - (Date.now() - started);
    if (remaining <= 0) throw failure('Translation repair deadline reached');
    const repair = JSON.parse(await chat([
      { role: 'system', content: `Repair only these ${name} translations. Keep the meaning and the exact numeric values supplied in numbers; do not add or remove numbers, ingredients, cooking actions or citations. Return only the required JSON keys with translated strings.` },
      { role: 'user', content: JSON.stringify(changed.map((field) => ({ key: field.key, source: field.before,
        translation: field.read(), numbers: recipeNumbers(field.before) }))) }
    ], { model, signal, timeoutMs: remaining, temperature: 0, contextLength: 2048, maxTokens: Math.min(1200, changed.length * 250 + 100),
      format: { type: 'object', additionalProperties: false, required: changed.map((field) => field.key),
        properties: Object.fromEntries(changed.map((field) => [field.key, string])) } }));
    for (const field of changed) if (typeof repair[field.key] === 'string' && repair[field.key].trim()) field.write(repair[field.key]);
  }
  if (fields.some(numbersChanged)) throw failure('Translated quantities or times changed');
  const letters = Array.from(`${translated.title} ${translated.steps.join(' ')}`).filter((character) => /\p{L}/u.test(character));
  if (!letters.length || letters.filter((character) => scripts[language].test(character)).length / letters.length < 0.35) throw failure('Translation did not use the requested script');
  const ingredients = recipe.ingredients.map((item, index) => ({ ...item, name: translated.ingredientNames[index] }));
  return { ...structuredClone(recipe), title: translated.title, language, ingredients,
    autoAddedStaples: ingredients.filter((item) => item.source === 'staple').map((item) => item.name),
    missingIngredients: ingredients.filter((item) => item.source === 'needed').map(({ name, quantity }) => ({ name, quantity })),
    steps: translated.steps, assumptions: translated.assumptions, safetyNotes: translated.safetyNotes };
}
