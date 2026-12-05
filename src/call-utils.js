export function needsVisualContext(message) {
  return /\b(look|see|show|camera|identify|recogn[iz]e|visible)\b|\b(?:what|which|is|are|does|do)\b.{0,45}\b(?:this|these|those|my pan|my onions|my vegetables)\b|\b(?:this|these|those)\b.{0,35}\b(?:ready|cooked|burnt|brown|colour|color|chill?i|utensil)\b|\b(?:is|are)\s+(?:the|my|these|those)\b.{0,40}\b(?:burning|burnt|browned|ready|cooked|done)\b|दिख|देख|कैमरा|पहा|दिस|ओळख/i.test(message);
}

export function createSentenceBuffer(onSentence) {
  let buffer = '';
  return {
    push(text) {
      buffer += text;
      let match;
      while ((match = /[.!?।](?:["')\]]*)\s+/.exec(buffer))) {
        const end = match.index + match[0].length;
        const sentence = buffer.slice(0, end).trim();
        buffer = buffer.slice(end);
        if (sentence) onSentence(sentence);
      }
    },
    finish() { if (buffer.trim()) onSentence(buffer.trim()); buffer = ''; }
  };
}

export async function readCallStream(response, onDelta, onVision = () => {}) {
  if (!response.body) throw new Error('The response stream is unavailable. Please try again.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '', result;
  const parse = (line) => {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === 'error') throw new Error(event.message || 'The cooking guide could not respond.');
    if (event.type === 'delta' && event.text) onDelta(event.text);
    if (event.type === 'vision') onVision(event.vision);
    if (event.type === 'done') result = event;
  };
  try {
    while (true) {
      const part = await reader.read();
      buffer += part.done ? decoder.decode() : decoder.decode(part.value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) { parse(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1); }
      if (part.done) break;
    }
    if (buffer.trim()) parse(buffer);
    if (!result) throw new Error('The response was interrupted. Please try again.');
    return result;
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}
