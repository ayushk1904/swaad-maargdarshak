export function responseErrorMessage(response) {
  if ([502, 503, 504, 524].includes(response.status)) return 'The public connection timed out or the local assistant is busy. Please try again shortly.';
  if (response.status === 429) return 'The cooking assistant is busy. Please try again in a moment.';
  return `The server could not complete the request (${response.status}). Please try again.`;
}

export async function readApiResponse(response) {
  const text = await response.text();
  if (!text.trim()) return { message: response.ok ? '' : responseErrorMessage(response) };
  try { return JSON.parse(text); }
  catch {
    const error = new Error(response.ok ? 'The server returned an incomplete response. Please try again.' : responseErrorMessage(response));
    error.status = response.status; throw error;
  }
}

function delay(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const finish = () => { signal?.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(finish, ms);
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(signal.reason); };
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function generateRecipeThroughJobs(payload, {
  baseUrl = '', headers = {}, signal, onProgress = () => {}, fetchImpl = fetch, sleep = delay
} = {}) {
  let jobId, completed = false, cancelSent = false;
  const request = async (path, options = {}) => {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...options, headers, signal: AbortSignal.any([signal || new AbortController().signal, AbortSignal.timeout(12000)])
    });
    const data = await readApiResponse(response);
    if (!response.ok) { const error = new Error(data.message || responseErrorMessage(response)); error.status = response.status; throw error; }
    return data;
  };
  const cancel = () => {
    if (!jobId || completed || cancelSent) return;
    cancelSent = true;
    fetchImpl(`${baseUrl}/api/recipe/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE', headers, keepalive: true, signal: AbortSignal.timeout(5000)
    }).catch(() => {});
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    let job = await request('/api/recipe/jobs', { method: 'POST', body: JSON.stringify(payload) });
    jobId = job.jobId;
    if (!jobId) throw new Error('The server could not start the recipe. Refresh the page and try again.');
    if (signal?.aborted) { cancel(); signal.throwIfAborted(); }
    const deadline = Date.now() + 120000;
    let failures = 0;
    while (true) {
      signal?.throwIfAborted();
      if (!['running', 'succeeded', 'failed', 'cancelled'].includes(job.status)) throw new Error('The recipe status was incomplete. Please refresh the page and try again.');
      if (job.status === 'succeeded') {
        if (!job.result?.recipe || typeof job.result.recipe.title !== 'string') throw new Error('The recipe result was incomplete. Please try again.');
        completed = true; return job.result;
      }
      if (job.status === 'failed') { completed = true; throw new Error(job.error?.message || 'Recipe generation failed. Please try again.'); }
      if (job.status === 'cancelled') throw new Error('Recipe generation was cancelled.');
      onProgress(job);
      await sleep(failures ? 1500 : 700, signal);
      try {
        job = await request(`/api/recipe/jobs/${encodeURIComponent(jobId)}`);
        failures = 0;
      } catch (error) {
        signal?.throwIfAborted();
        if (error.status && ![502, 503, 504, 524].includes(error.status)) throw error;
        if (++failures > 3) throw new Error('The connection was interrupted. Please check your internet connection and try again.');
        onProgress({ ...job, reconnecting: true });
      }
      // A mobile browser may suspend timers while backgrounded. Fetch the
      // completed result before deciding that elapsed wall time is a timeout.
      if (job.status === 'running' && Date.now() > deadline) throw new Error('The local model is still taking too long. Please try a more specific dish.');
    }
  } catch (error) { cancel(); throw error; }
  finally { signal?.removeEventListener('abort', cancel); }
}
