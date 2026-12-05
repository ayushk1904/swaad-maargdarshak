import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, createWriteStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const error = (message, status = 503) => Object.assign(new Error(message), { status, publicMessage: message });
export function validateCameraFrame(imageData) {
  if (typeof imageData !== 'string' || imageData.length > 5_400_000 ||
      !/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(imageData)) {
    throw error('Send a valid JPEG or PNG camera frame smaller than 4 MB.', 400);
  }
  return imageData;
}

export class KitchenVisionService {
  constructor({ spawnWorker, timeoutMs = 90000, startupTimeoutMs = 600000 } = {}) {
    this.spawnWorker = spawnWorker;
    this.timeoutMs = timeoutMs;
    this.startupTimeoutMs = startupTimeoutMs;
    this.state = { status: 'not-started', model: process.env.KITCHEN_VISION_MODEL || 'google/owlv2-base-patch16-ensemble' };
    this.worker = null;
    this.pending = null;
    this.ready = null;
    this.retryAfter = 0;
  }
  status() { return { ...this.state, ...(process.env.KITCHEN_VISION_ENABLED === 'false' ? { status: 'disabled' } : {}), busy: Boolean(this.pending) }; }
  start() {
    if (process.env.KITCHEN_VISION_ENABLED === 'false') return Promise.reject(error('Kitchen detection is disabled.'));
    if (this.ready) return this.ready;
    if (Date.now() < this.retryAfter) return Promise.reject(error(this.state.message));
    this.state = { ...this.state, status: 'loading', message: 'Loading kitchen detector; the first run downloads model weights.' };
    this.ready = new Promise((resolve, reject) => {
      let startupTimer;
      const fail = (reason) => {
        clearTimeout(startupTimer);
        if (worker && this.worker !== worker) return;
        this.state = { ...this.state, status: 'unavailable', message: reason.publicMessage || reason.message };
        this.worker = null; this.ready = null; this.retryAfter = Date.now() + 30000;
        this.pending?.reject(reason); this.pending = null;
        reject(reason);
        worker?.kill();
      };
      let worker;
      this.startupReject = reject;
      try {
        const localPython = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
        const python = process.env.KITCHEN_VISION_PYTHON || (existsSync(localPython) ? localPython : 'python');
        worker = this.spawnWorker ? this.spawnWorker() : spawn(python, [
          '-u', path.join(root, 'kitchen_vision.py'), '--worker',
          '--device', process.env.KITCHEN_VISION_DEVICE || 'auto',
          '--threshold', process.env.KITCHEN_VISION_THRESHOLD || '0.25'
        ], { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: {
          ...process.env, PYTHONIOENCODING: 'utf-8', HF_HOME: process.env.HF_HOME || path.join(root, '.runtime', 'models'),
          HF_HUB_DISABLE_PROGRESS_BARS: '1', TOKENIZERS_PARALLELISM: 'false'
        } });
        this.worker = worker;
        if (!this.spawnWorker) {
          mkdirSync(path.join(root, '.runtime'), { recursive: true });
          const diagnostics = createWriteStream(path.join(root, '.runtime', 'kitchen-vision.log'), { flags: 'a' });
          diagnostics.on('error', () => {});
          worker.stderr.pipe(diagnostics);
          worker.once('close', () => diagnostics.end());
        }
        worker.on('error', () => fail(error('Kitchen detector could not start. Install requirements.txt in .venv and check KITCHEN_VISION_PYTHON.')));
        worker.on('exit', () => fail(error('Kitchen detector stopped. Check the Python dependencies, model download and available memory.')));
        // Do not forward model logs, local paths, or credentials to browser clients.
        worker.stderr.on('data', () => {});
        worker.stdin.on('error', () => fail(error('Kitchen detector connection closed. Try again.')));
        createInterface({ input: worker.stdout }).on('line', (line) => {
          if (this.worker !== worker) return;
          let record;
          try { record = JSON.parse(line); } catch { return fail(error('Kitchen detector returned an invalid response.')); }
          if (record.type === 'ready') {
            clearTimeout(startupTimer);
            this.startupReject = null;
            this.state = { status: 'ready', model: record.model, device: record.device, threshold: record.threshold };
            resolve(this.status());
          } else if (this.pending && record.id === this.pending.id) {
            const pending = this.pending; this.pending = null;
            if (record.type === 'result') pending.resolve(record.result);
            else pending.reject(error(record.message || 'Kitchen detection failed.', 422));
          }
        });
        startupTimer = setTimeout(() => fail(error('Kitchen model loading timed out. Check the model download and restart detection.')), this.startupTimeoutMs);
        startupTimer.unref?.();
        this.startupTimer = startupTimer;
      } catch { queueMicrotask(() => fail(error('Kitchen detector could not start. Install requirements.txt in .venv.'))); }
    });
    // A background warmup may have no waiting HTTP client.
    this.ready?.catch(() => {});
    return this.ready;
  }
  async detect(imageData, { signal, waitForReady = false } = {}) {
    validateCameraFrame(imageData);
    signal?.throwIfAborted();
    if (process.env.KITCHEN_VISION_ENABLED === 'false') throw error('Kitchen detection is disabled. Enable KITCHEN_VISION_ENABLED to use OWLv2.');
    if (this.state.status !== 'ready') {
      const ready = this.start();
      if (waitForReady) await ready;
      else { ready.catch(() => {}); throw error(this.state.status === 'unavailable' ? this.state.message : 'Kitchen detector is loading. The camera assistant can still inspect the image.'); }
    }
    signal?.throwIfAborted();
    const frameKey = crypto.createHash('sha256').update(imageData).digest('hex');
    if (this.pending) {
      if (this.pending.frameKey === frameKey) return this.subscribeFrame(this.pending, signal);
      throw error('Kitchen detector is busy with another frame. Try again shortly.', 429);
    }
    const id = crypto.randomUUID();
    const entry = { id, frameKey };
    this.pending = entry;
    entry.promise = new Promise((resolve, reject) => {
      let timer;
      entry.resolve = (value) => { clearTimeout(timer); resolve(value); };
      entry.reject = (reason) => { clearTimeout(timer); reject(reason); };
      const configuredTimeout = Number(process.env.KITCHEN_VISION_TIMEOUT_MS);
      timer = setTimeout(() => {
        this.pending?.reject(error('Kitchen detection took too long. Try a smaller, well-lit frame.'));
        this.pending = null;
        this.stop();
      }, configuredTimeout > 0 && Number.isFinite(configuredTimeout) ? configuredTimeout : this.timeoutMs);
      this.worker.stdin.write(`${JSON.stringify({ id, imageData })}\n`);
    });
    entry.promise.catch(() => {});
    return this.subscribeFrame(entry, signal);
  }
  subscribeFrame(entry, signal) {
    signal?.throwIfAborted();
    if (!signal) return entry.promise;
    return new Promise((resolve, reject) => {
      const cleanup = () => signal.removeEventListener('abort', abort);
      const abort = () => { cleanup(); reject(signal.reason); };
      signal.addEventListener('abort', abort, { once: true });
      entry.promise.then((value) => { cleanup(); resolve(value); }, (reason) => { cleanup(); reject(reason); });
    });
  }
  stop() {
    const worker = this.worker;
    clearTimeout(this.startupTimer);
    this.startupReject?.(error('Kitchen detector stopped.')); this.startupReject = null;
    this.pending?.reject(error('Kitchen detector stopped.')); this.pending = null;
    this.worker = null; this.ready = null;
    this.state = { ...this.state, status: 'not-started' };
    worker?.kill();
  }
}

export const kitchenVision = new KitchenVisionService();

export async function detectKitchenForReply(imageData, { signal, detector = kitchenVision, budgetMs } = {}) {
  const configured = Number(budgetMs ?? process.env.KITCHEN_VISION_REPLY_BUDGET_MS);
  const budget = configured > 0 && Number.isFinite(configured) ? configured : 1200;
  const deadline = AbortSignal.timeout(budget);
  try {
    return await detector.detect(imageData, { signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
  } catch (error) {
    signal?.throwIfAborted();
    if (deadline.aborted || error.status === 429) return {
      status: 'pending', message: 'Detailed ingredient detection is still processing. This reply uses the current camera image.'
    };
    return { status: 'unavailable', message: error.publicMessage || 'Ingredient detector unavailable; using the current image only.' };
  }
}

export function detectorEvidence(result) {
  if (!result?.detections) return '';
  return JSON.stringify({ model: result.model, width: result.width, height: result.height,
    candidates: result.detections.slice(0, 30).map((item) => ({
      label: String(item.label).slice(0, 60), category: item.category, score: item.score,
      box: item.box_xyxy, alternatives: item.alternatives
    })) });
}
