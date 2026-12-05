import crypto from 'node:crypto';
import { createSession, getSession, advanceStep, rememberTurn } from '../ai/services/sessionManager.js';
import { askCookingAgent } from '../ai/agents/cookingAgent.js';
import { kitchenVision } from '../ai/services/kitchenVisionService.js';

function requestError(status, message) {
  return Object.assign(new Error(message), { status, publicMessage: message });
}

export async function startCooking(recipe) {
  const sessionId = crypto.randomUUID();
  const session = createSession(sessionId, recipe);
  return { sessionId, currentStep: session.currentStep, instruction: session.recipe.steps[0] };
}

function fastCommand(message) {
  const normalized = message.toLowerCase().trim().replace(/[.!?,]+$/u, '').trim();
  if (['done', 'next', 'next step', 'continue', 'next please', 'done with this step', 'अगला', 'अगला कदम', 'आगे', 'पुढे', 'झाले'].includes(normalized)) return 'next';
  if (['repeat', 'repeat please', 'say that again', 'again', 'repeat that', 'can you repeat', 'फिर से', 'दोबारा', 'पुन्हा'].includes(normalized)) return 'repeat';
  if (['previous', 'previous step', 'go back', 'back one step', 'पिछला कदम', 'मागे'].includes(normalized)) return 'previous';
  if (['status', 'where am i', 'what should i do now', 'what now', 'current step', 'अब क्या करूँ', 'आता काय'].includes(normalized)) return 'status';
  return null;
}

function commandResponse(sessionId, session, command) {
  session.activeRequest?.controller.abort(new DOMException('A step command superseded the answer.', 'AbortError'));
  session.activeRequest = null;
  if (command === 'next') {
    advanceStep(sessionId);
    if (session.finished) {
      return { currentStep: session.currentStep, finished: true, completedSteps: session.completedSteps.length,
        totalSteps: session.recipe.steps.length, message: 'All steps are complete. Check the seasoning, then serve when ready.',
        aiReply: 'All steps are complete. Check the seasoning, then serve when ready.' };
    }
  } else if (command === 'previous') {
    session.finished = false;
    session.currentStep = Math.max(0, session.currentStep - 1);
    session.completedSteps = session.completedSteps.filter((step) => step < session.currentStep);
  }
  const instruction = session.recipe.steps[session.currentStep];
  return { currentStep: session.currentStep, instruction, aiReply: instruction,
    completedSteps: session.completedSteps.length, totalSteps: session.recipe.steps.length, fastPath: true };
}

export async function handleCookingMessage(sessionId, message, context = {}) {
  const session = getSession(sessionId);
  if (!session) throw requestError(404, 'This cooking session has expired. Generate a recipe to start a new one.');
  if (typeof message !== 'string' || !message.trim() || message.length > 2000) {
    throw requestError(400, 'Ask a cooking question of up to 2,000 characters.');
  }
  context.signal?.throwIfAborted();
  if (context.mode === 'watch' && !context.imageData) {
    return { currentStep: session.currentStep, aiReply: '', silent: true, skipped: true };
  }
  const command = context.mode === 'watch' ? null : fastCommand(message);
  if (command) {
    const result = commandResponse(sessionId, session, command);
    rememberTurn(session, message, result.aiReply);
    if (context.onChunk) await context.onChunk(result.aiReply);
    return result;
  }
  // Spoken questions take priority over passive camera checks. A newer question
  // cancels stale generation instead of waiting behind it in the model queue.
  if (context.mode === 'watch' && session.activeRequest) {
    return { currentStep: session.currentStep, aiReply: '', silent: true, skipped: true };
  }
  session.activeRequest?.controller.abort(new DOMException('A newer question superseded the answer.', 'AbortError'));
  const request = { id: crypto.randomUUID(), controller: new AbortController(), mode: context.mode || 'user' };
  session.activeRequest = request;
  const signal = context.signal ? AbortSignal.any([request.controller.signal, context.signal]) : request.controller.signal;
  const requestContext = {
    ...context, signal, history: session.history, lastVisual: session.lastVisual,
    finished: session.finished
  };
  try {
    let vision;
    if (context.imageData && context.useKitchenVision) {
      try {
        vision = await kitchenVision.detect(context.imageData, { signal });
        requestContext.detections = vision;
      } catch (error) {
        signal.throwIfAborted();
        vision = { status: 'unavailable', message: error.publicMessage || 'Ingredient detector unavailable; using the current image only.' };
      }
      await context.onVision?.(vision);
    }
    const aiResponse = await askCookingAgent(session.recipe, session.currentStep, message.trim(), requestContext);
    signal.throwIfAborted();
    const reply = aiResponse.reply.trim();
    const silent = context.mode === 'watch' && /^\[NO_UPDATE\][.!\s]*$/i.test(reply);
    if (!silent) rememberTurn(session, message, reply, { visual: Boolean(context.imageData), mode: context.mode });
    if (!silent && context.mode === 'watch' && context.onChunk) await context.onChunk(reply);
    return { currentStep: session.currentStep, instruction: session.recipe.steps[session.currentStep],
      aiReply: silent ? '' : reply, silent, visual: Boolean(context.imageData), ...(vision ? { vision } : {}) };
  } finally {
    if (session.activeRequest?.id === request.id) session.activeRequest = null;
  }
}
