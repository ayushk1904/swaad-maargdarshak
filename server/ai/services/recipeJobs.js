import crypto from 'node:crypto';

const publicError = (status, message) => Object.assign(new Error(message), { status, publicMessage: message });

// Jobs outlive individual HTTP requests. Polling never starts another generation.
export class RecipeJobs {
  constructor({ generate, format = (result) => result, maxActive = 2, maxJobs = 64, ttlMs = 10 * 60_000 } = {}) {
    this.generate = generate; this.format = format;
    this.maxActive = maxActive; this.maxJobs = maxJobs; this.ttlMs = ttlMs;
    this.jobs = new Map();
  }
  cleanup() {
    for (const [id, job] of this.jobs) {
      if (Date.now() - (job.finishedAt || job.createdAt) > this.ttlMs) {
        job.controller.abort(); this.jobs.delete(id);
      }
    }
  }
  create(payload) {
    this.cleanup();
    if ([...this.jobs.values()].filter((job) => job.status === 'running').length >= this.maxActive) {
      throw publicError(429, 'The cooking assistant is busy. Please try again in a moment.');
    }
    if (this.jobs.size >= this.maxJobs) {
      const completed = [...this.jobs.values()].find((job) => job.status !== 'running');
      if (completed) this.jobs.delete(completed.id);
      else throw publicError(429, 'The cooking assistant is busy. Please try again shortly.');
    }
    const job = { id: crypto.randomUUID(), status: 'running', createdAt: Date.now(), controller: new AbortController() };
    this.jobs.set(job.id, job);
    const configured = Number(process.env.OLLAMA_RECIPE_TIMEOUT_MS);
    Promise.resolve().then(() => this.generate(payload, {
      signal: job.controller.signal, timeoutMs: configured > 0 ? configured : 90000
    })).then((result) => {
      if (job.status !== 'running') return;
      job.result = this.format(result); job.status = 'succeeded'; job.finishedAt = Date.now();
    }).catch((error) => {
      if (job.status !== 'running') return;
      job.status = 'failed'; job.finishedAt = Date.now();
      job.error = { status: error.status || 503,
        message: error.publicMessage || 'The local cooking model could not finish this recipe. Please try again.' };
    });
    return this.describe(job);
  }
  describe(job) {
    return { jobId: job.id, status: job.status, elapsedMs: (job.finishedAt || Date.now()) - job.createdAt,
      ...(job.result ? { result: job.result } : {}), ...(job.error ? { error: job.error } : {}) };
  }
  get(id) {
    this.cleanup();
    const job = this.jobs.get(id);
    if (!job) throw publicError(404, 'This recipe request expired or the server restarted. Generate your recipe again.');
    return this.describe(job);
  }
  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return;
    if (job.status === 'running') { job.status = 'cancelled'; job.finishedAt = Date.now(); job.controller.abort(); }
  }
  close() { for (const job of this.jobs.values()) job.controller.abort(); this.jobs.clear(); }
}
