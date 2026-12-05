const sessions = new Map();
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_SESSIONS = 100;
const MAX_HISTORY = 8;

function inputError(message) {
  return Object.assign(new Error(message), { status: 400, publicMessage: message });
}

export function createSession(sessionId, recipe) {
  if (!recipe || typeof recipe.title !== 'string' || !recipe.title.trim() ||
      !Array.isArray(recipe.steps) || !recipe.steps.length || recipe.steps.length > 80 ||
      recipe.steps.some((step) => typeof step !== 'string' || !step.trim() || step.length > 4000)) {
    throw inputError('A recipe with a title and clear cooking steps is required. Generate a recipe first.');
  }
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.updatedAt > SESSION_TTL_MS) {
      session.activeRequest?.controller.abort();
      sessions.delete(id);
    }
  }
  while (sessions.size >= MAX_SESSIONS) {
    const oldestId = sessions.keys().next().value;
    sessions.get(oldestId).activeRequest?.controller.abort();
    sessions.delete(oldestId);
  }
  const session = {
    recipe: structuredClone(recipe), currentStep: 0, completedSteps: [],
    history: [], lastVisual: null, finished: false, activeRequest: null,
    updatedAt: now
  };
  sessions.set(sessionId, session);
  return session;
}

export function getSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (Date.now() - session.updatedAt > SESSION_TTL_MS) {
    session.activeRequest?.controller.abort();
    sessions.delete(sessionId);
    return null;
  }
  session.updatedAt = Date.now();
  return session;
}

export function rememberTurn(session, userMessage, reply, { visual = false, mode = 'user' } = {}) {
  if (mode !== 'watch') {
    session.history.push({ user: String(userMessage).slice(0, 1200), assistant: String(reply).slice(0, 1600) });
    session.history = session.history.slice(-MAX_HISTORY);
  }
  if (visual) session.lastVisual = { summary: String(reply).slice(0, 800), capturedAt: Date.now() };
  session.updatedAt = Date.now();
}

export function advanceStep(sessionId) {
  const session = getSession(sessionId);
  if (!session) return null;
  if (!session.completedSteps.includes(session.currentStep)) session.completedSteps.push(session.currentStep);
  if (session.currentStep >= session.recipe.steps.length - 1) {
    session.finished = true;
  } else {
    session.currentStep++;
  }
  return session;
}
