import { buildCookingPrompt } from '../prompts/cookingPrompt.js';
import * as ollama from '../services/ollamaService.js';

export async function askCookingAgent(recipe, currentStep, userMessage, context = {}) {
  const prompt = buildCookingPrompt(recipe, currentStep, userMessage, context);
  const modelContext = { ...context, temperature: 0.2, maxTokens: context.mode === 'watch' ? 100 : 180 };
  if (context.onChunk && context.mode !== 'watch') {
    let reply = '';
    for await (const chunk of ollama.streamAskOllama(prompt, modelContext)) {
      context.signal?.throwIfAborted();
      reply += chunk;
      await context.onChunk(chunk);
    }
    return { reply: reply.trim() };
  }
  return { reply: await ollama.askOllama(prompt, modelContext) };
}
