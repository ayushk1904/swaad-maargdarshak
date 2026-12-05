const DEFAULT_MODEL = 'qwen2.5:7b';
const DEFAULT_VISION_MODEL = 'qwen3.5:4b';
const visionChecks = new Map();
const warmups = new Map();

export function getOllamaConfig() {
  const visionModel = process.env.OLLAMA_VISION_MODEL || DEFAULT_VISION_MODEL;
  return {
    baseUrl: (process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/+$/, ''),
    model: process.env.OLLAMA_MODEL || DEFAULT_MODEL,
    translationModel: /^(?:none|false)$/i.test(process.env.OLLAMA_TRANSLATION_MODEL || '') ? '' : process.env.OLLAMA_TRANSLATION_MODEL || '',
    visionModel,
    callModel: process.env.OLLAMA_CALL_MODEL || visionModel,
    timeoutMs: positiveInteger(process.env.OLLAMA_TIMEOUT_MS, 300000),
    contextLength: positiveInteger(process.env.OLLAMA_CONTEXT_LENGTH, 8192),
    callContextLength: positiveInteger(process.env.OLLAMA_CALL_CONTEXT_LENGTH, 4096),
    keepAlive: process.env.OLLAMA_KEEP_ALIVE || '20m'
  };
}
function positiveInteger(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}
function ollamaError(message, status = 503) {
  return Object.assign(new Error(message), { status, publicMessage: message });
}
function mapError(error, config, signal) {
  if (signal?.aborted) return signal.reason || new DOMException('Cancelled', 'AbortError');
  if (error.publicMessage) return error;
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return ollamaError('Ollama took too long to respond. Try a smaller local model or increase OLLAMA_TIMEOUT_MS in .env.');
  if (error instanceof SyntaxError) return ollamaError('Ollama returned an invalid JSON response.', 502);
  return ollamaError(`Cannot connect to Ollama at ${config.baseUrl}. Start Ollama or run "ollama serve", then try again.`);
}
function checkProviderError(response, data, model) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw ollamaError('Ollama returned an invalid response object.', 502);
  if (response.ok && !data.error) return;
  if (response.status === 404 && model) throw ollamaError(`Ollama model "${model}" is not installed. Run "ollama pull ${model}", then try again.`);
  if (/vision|image.*not supported|does not support.*image/i.test(String(data.error))) throw ollamaError('The selected model cannot read camera images. Set OLLAMA_VISION_MODEL to an installed vision-capable model.');
  throw ollamaError(`Ollama could not complete the request: ${String(data.error || response.statusText).slice(0, 300)}`, 502);
}
async function requestOllama(path, body, options = {}) {
  const config = getOllamaConfig();
  try {
    const response = await fetch(`${config.baseUrl}${path}`, {
      method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.any([AbortSignal.timeout(options.timeoutMs || config.timeoutMs), ...(options.signal ? [options.signal] : [])])
    });
    const data = await response.json();
    checkProviderError(response, data, options.model);
    return data;
  } catch (error) { throw mapError(error, config, options.signal); }
}
function chatBody(messages, options, stream) {
  const config = getOllamaConfig();
  return {
    model: options.model || config.model, messages, stream, think: false,
    keep_alive: config.keepAlive,
    ...(options.format ? { format: options.format } : {}),
    options: {
      temperature: options.temperature ?? 0.3,
      num_ctx: options.contextLength || config.contextLength,
      num_predict: options.maxTokens || 2048
    }
  };
}
export async function chatWithOllama(messages, options = {}) {
  const body = chatBody(messages, options, false);
  const data = await requestOllama('/api/chat', body, { model: body.model, signal: options.signal, timeoutMs: options.timeoutMs });
  const content = data.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw ollamaError('Ollama returned an empty response. Try again or choose another installed model.', 502);
  if (data.done_reason === 'length') throw ollamaError('Ollama reached the response length limit. Try a simpler request.', 502);
  return content.trim();
}

// Parse complete NDJSON records even when a UTF-8 character or record spans chunks.
export async function* streamOllama(messages, options = {}) {
  const config = getOllamaConfig();
  const body = chatBody(messages, options, true);
  let reader;
  try {
    options.signal?.throwIfAborted();
    const response = await fetch(`${config.baseUrl}/api/chat`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.any([AbortSignal.timeout(config.timeoutMs), ...(options.signal ? [options.signal] : [])])
    });
    if (!response.ok) { checkProviderError(response, await response.json(), body.model); }
    if (!response.body) throw ollamaError('Ollama returned no response stream.', 502);
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '', content = '', done = false;
    const parse = (line) => {
      const record = JSON.parse(line);
      checkProviderError(response, record, body.model);
      if (record.done_reason === 'length') throw ollamaError('The AI response was cut short. Please ask again.', 502);
      if (record.done) done = true;
      const content = record.message?.content;
      if (content !== undefined && typeof content !== 'string') throw ollamaError('Ollama returned invalid response text.', 502);
      return content || '';
    };
    while (true) {
      options.signal?.throwIfAborted();
      const part = await reader.read();
      buffer += part.done ? decoder.decode() : decoder.decode(part.value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim(); buffer = buffer.slice(newline + 1);
        if (!line) continue;
        const delta = parse(line); if (delta) { content += delta; yield delta; }
        if (done) break;
      }
      if (done || part.done) break;
    }
    if (!done && buffer.trim()) { const delta = parse(buffer); if (delta) { content += delta; yield delta; } }
    if (!done) throw ollamaError('The AI response was interrupted. Please try again.', 502);
    if (!content.trim()) throw ollamaError('Ollama returned an empty response.', 502);
  } catch (error) { throw mapError(error, config, options.signal); }
  finally { if (reader) { await reader.cancel().catch(() => {}); reader.releaseLock(); } }
}
async function checkVisionModel(model, signal) {
  const config = getOllamaConfig();
  const key = `${config.baseUrl}|${model}`;
  if ((visionChecks.get(key) || 0) > Date.now()) return;
  const details = await requestOllama('/api/show', { model }, { model, timeoutMs: 10000, signal });
  if (!details.capabilities?.includes('vision')) throw ollamaError(`Ollama model "${model}" cannot read camera images. Configure an installed vision-capable model in OLLAMA_VISION_MODEL.`);
  visionChecks.set(key, Date.now() + 5 * 60 * 1000);
}
async function cookingRequest(prompt, context) {
  const config = getOllamaConfig();
  const message = { role: 'user', content: prompt };
  const model = context.imageData ? config.visionModel : config.callModel;
  if (context.imageData) {
    const image = /^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(context.imageData);
    if (!image) throw ollamaError('The camera frame must be a base64 JPEG, PNG, or WebP image.', 400);
    await checkVisionModel(model, context.signal);
    message.images = [image[1].replace(/\s/g, '')];
  }
  return { messages: [message], options: { model, contextLength: config.callContextLength, maxTokens: context.maxTokens || 160, temperature: context.temperature ?? 0.25, signal: context.signal } };
}
export async function askOllama(prompt, context = {}) {
  const { messages, options } = await cookingRequest(prompt, context);
  return chatWithOllama(messages, options);
}
export async function* streamAskOllama(prompt, context = {}) {
  const { messages, options } = await cookingRequest(prompt, context);
  yield* streamOllama(messages, options);
}
// Load the same model/context used during the call, before the first question.
export async function warmOllama({ signal } = {}) {
  const config = getOllamaConfig();
  const key = `${config.baseUrl}|${config.callModel}|${config.callContextLength}`;
  if (!warmups.has(key)) {
    const promise = requestOllama('/api/chat', { ...chatBody([], { model: config.callModel, contextLength: config.callContextLength, maxTokens: 1 }, false) }, { model: config.callModel, signal });
    warmups.set(key, promise);
    promise.finally(() => warmups.delete(key)).catch(() => {});
  }
  await warmups.get(key);
  return { ready: true, model: config.callModel };
}
export async function getOllamaHealth() {
  const config = getOllamaConfig();
  try {
    const data = await requestOllama('/api/tags', undefined, { timeoutMs: 3000 });
    const names = new Set((data.models || []).flatMap((item) => [item.name, item.model]));
    const installed = (model) => names.has(model) || (!model.includes(':') && names.has(`${model}:latest`));
    return { available: true, modelAvailable: installed(config.model), visionModelAvailable: installed(config.visionModel),
      ...(config.translationModel ? { translationModel: config.translationModel, translationModelAvailable: installed(config.translationModel) } : {}) };
  } catch (error) { return { available: false, modelAvailable: false, visionModelAvailable: false, message: error.publicMessage,
    ...(config.translationModel ? { translationModel: config.translationModel, translationModelAvailable: false } : {}) }; }
}
