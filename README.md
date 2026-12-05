# Swaad Maargdarshak

A multilingual cooking web app with local AI recipe generation, step-by-step guidance, camera-assisted conversations, YouTube tutorial matching, accounts, and a MongoDB-backed community.

[Open Swaad Maargdarshak](https://punk-referred-books-opportunities.trycloudflare.com) · [GitHub repository](https://github.com/ayushk1904/swaad-maargdarshak)

Swaad uses its own Cloudflare Quick Tunnel forwarding to `http://127.0.0.1:8787`. Keep the host computer, Node server, Ollama and cloudflared running. This temporary address changes when the Cloudflare tunnel restarts. The existing `circle-nectar-carrousel.ngrok-free.dev` address is reserved for **Manzil AI on port 8000**.

## Architecture

```mermaid
flowchart TD
    Browser[Browser: HTML, CSS, JavaScript] -->|HTTPS| Tunnel[Swaad Cloudflare public endpoint]
    Tunnel -->|HTTP port 8787| App[Node.js HTTP server]
    Local[Local browser] --> App
    App --> Assets[index.html and src assets]
    App --> Auth[Accounts and bearer tokens]
    Auth --> File[Private .data/auth-users.json]
    Auth -->|AUTH_STORAGE=mongo| Mongo[(MongoDB)]
    App --> Recipe[Recipe service and validation]
    App --> Jobs[Short recipe job requests and status polling]
    Jobs --> Recipe
    Recipe -->|Optional descriptions| YouTube[YouTube Data API v3]
    Recipe --> Ollama[Local Ollama: port 11434]
    App --> Cooking[Cooking agent and in-memory sessions]
    Cooking --> Ollama
    Cooking -->|Same browser frame| Detector[Persistent Python OWLv2 detector]
    Detector -->|Candidate labels and boxes| Cooking
    App --> Community[Community controllers and services]
    Community --> Mongo
    GitHub[GitHub source repository] -. checkout .-> App
```

GitHub stores the source. The application runs on the host computer; Cloudflare exposes its Node server through a separate HTTPS URL. GitHub Pages cannot run the Node API or local Ollama models. The host, internet connection, Node, Ollama, and cloudflared must remain running for public AI access. MongoDB must also be available for community features. Manzil AI runs independently on port 8000 through its existing ngrok address.

| Layer | Implementation |
| --- | --- |
| Frontend | Buildless HTML, CSS and native JavaScript ES modules; responsive UI and client state |
| Backend | Node built-in `node:http`; native `fetch`; no Express or frontend build step |
| Recipe AI | Ollama `qwen2.5:7b`; JSON schema, normalization, validation, one repair attempt |
| Regional recipes | Validate an English plan, then translate display text with `gemma3:4b`; preserve canonical names, quantities, numeric timings and step counts |
| Cooking AI | Ollama `qwen3.5:4b` for text and images; bounded conversation history |
| Object detection | Python OWLv2 ensemble through a persistent JSON-lines worker; candidate boxes cross-checked by the image assistant |
| Camera and voice | Browser `getUserMedia`, sampled JPEG frames, speech recognition where supported and speech synthesis |
| Persistence | Local JSON accounts by default; MongoDB driver for optional Mongo accounts and community |
| Sharing | Dedicated Cloudflare Quick Tunnel to Swaad's Node server; Manzil keeps its ngrok endpoint |
| Checks | Node test runner and UI smoke harness |

### Project structure

```text
index.html                         Browser entry point
src/
  main.js                          UI, auth, recipes, community, camera and calls
  styles.css                       Responsive styling
  call-utils.js                    Streaming parser, speech buffer, visual intent
  recipe-client.js                 Short job requests, retry, cancellation and gateway errors
  assets/                          Browser images
server/
  index.js                         HTTP server, environment loader, auth and static files
  routes/cooking.js                Sessions, step commands and streamed replies
  routes/community.js              Authenticated community route dispatcher
  ai/
    agents/cookingAgent.js         Cooking model orchestration
    prompts/cookingPrompt.js       Prompt construction and visual constraints
    models/                        Model definitions; active sessions use sessionManager
    services/ollamaService.js       Ollama transport, health, capabilities and warmup
    services/recipeService.js       Recipe generation, checks, repair and cache
    services/recipeJobs.js          Bounded recipe jobs independent of HTTP connections
    services/recipeLocalization.js  Constrained display translation and numeric checks
    services/recipeNormalization.js Presentation normalization
    services/recipeReferences.js    Optional YouTube description evidence
    services/sessionManager.js     Active in-memory sessions and history
    services/kitchenVisionService.js Python worker lifecycle, deadlines and frame validation
  community/
    controller.js                  HTTP input/output adapters
    service.js                     Profiles, feeds, posts and interactions
    validators.js                  Payload and pagination checks
    db.js                          MongoDB connection
    models.js                      Collections and indexes
    mediaStorage.js                External URL / inline data URL adapter
tests/                             UI, API, recipe, streaming and exposure checks
kitchen_vision.py                  OWLv2 CLI and browser-frame worker
requirements.txt                   Python vision dependencies
.env.example                       Safe configuration template
.env                               Private local configuration; Git ignored
.data/                             Private local accounts; Git ignored
.runtime/                          Optional process logs; Git ignored
```

## Local setup

Use Node.js 22 or newer (validated with Node 24), npm and Ollama. Git and GitHub CLI are used for publishing; cloudflared provides Swaad's public access. MongoDB and a YouTube API key are optional integrations.

Run from this project folder:

```powershell
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
ollama pull qwen2.5:7b
ollama pull qwen3.5:4b
ollama pull gemma3:4b
```

Before public use, set a unique `AUTH_SECRET` in `.env`. Generate a value with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Keep it private. Open Ollama's desktop app, or run `ollama serve` in a separate terminal if it is not already running. Then start the web app:

```powershell
npm start
```

Open **http://127.0.0.1:8787**. `npm run dev` and `npm run server` start the same server without automatic reloading. Stop with **Ctrl+C** and restart after changing `.env`.

### Configuration

The server reads `.env` from the working directory; existing process environment values take precedence. No hosted AI API key is required. Never commit secrets or saved user data.

| Variable | Default / purpose |
| --- | --- |
| `PORT` | `8787`; Node HTTP port |
| `OLLAMA_BASE_URL` | `http://127.0.0.1:11434`; backend-to-Ollama address |
| `OLLAMA_MODEL` | `qwen2.5:7b`; recipe model |
| `OLLAMA_TRANSLATION_MODEL` | `gemma3:4b` in `.env.example`; translates validated English recipes for regional languages; `none` disables this stage |
| `OLLAMA_VISION_MODEL` | `qwen3.5:4b`; vision model |
| `OLLAMA_CALL_MODEL` | Falls back to vision model; conversation and camera model |
| `OLLAMA_TIMEOUT_MS` | `300000`; general Ollama deadline |
| `OLLAMA_RECIPE_TIMEOUT_MS` | `90000`; total recipe budget, including reference lookup and repair |
| `OLLAMA_CONTEXT_LENGTH` | `8192`; general default; recipes explicitly request 4096 |
| `OLLAMA_CALL_CONTEXT_LENGTH` | `4096`; cooking context |
| `OLLAMA_KEEP_ALIVE` | `20m`; keep models resident |
| `YOUTUBE_API_KEY` | Optional; leave blank when unused |
| `AUTH_SECRET` | Unique random private signing secret required for public use |
| `AUTH_STORAGE` | `file` by default; `mongo` enables Mongo accounts |
| `MONGODB_URI` | Required for community and Mongo accounts; keep credentials private |
| `MONGODB_DB` | `swaad_maargdarshak` |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | `8000` |
| `MONGODB_CONNECT_TIMEOUT_MS` | `8000` |
| `MONGODB_TLS_ALLOW_INVALID_CERTIFICATES` | `false`; keep certificate validation enabled |

Model names must match `ollama list`. Camera requests require a vision-capable model. Cold starts and available RAM/VRAM determine latency. Increase `OLLAMA_RECIPE_TIMEOUT_MS` if cold recipe inference exceeds its budget, then restart Node.

### Install kitchen vision

Use Python 3.10 or newer with compatible PyTorch wheels (this host uses Python 3.14). Create an isolated environment and install both the supplied packages and OWLv2's image-processing dependencies:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

Node automatically selects `.venv/Scripts/python.exe` on Windows or `.venv/bin/python` on other systems. `KITCHEN_VISION_PYTHON` can override it. The first preparation of a cooking call loads `google/owlv2-base-patch16-ensemble` and downloads its weights into `.runtime/models`; subsequent frames reuse one worker and one loaded model. `.venv`, model files, camera snapshots and runtime data are excluded from Git. Browser frames are handled in memory, not saved to disk by the worker. Diagnostic sample images used during development stay under the ignored `.runtime` directory.

| Vision setting | Default / meaning |
| --- | --- |
| `KITCHEN_VISION_ENABLED` | `true`; set `false` to use only Ollama image guidance |
| `KITCHEN_VISION_MODEL` | `google/owlv2-base-patch16-ensemble` |
| `KITCHEN_VISION_DEVICE` | `auto`; CUDA if available, otherwise CPU; `cpu` or `cuda` can be selected explicitly |
| `KITCHEN_VISION_THRESHOLD` | `0.25`; minimum candidate score, not an accuracy percentage |
| `KITCHEN_VISION_TIMEOUT_MS` | `90000`; per-frame deadline |
| `KITCHEN_VISION_REPLY_BUDGET_MS` | `1200`; maximum detector wait before the image assistant starts its reply |
| `KITCHEN_VISION_PYTHON` | Optional absolute Python executable path |

The worker opens no host webcam: it analyzes the remote caller's JPEG/PNG frames. It rejects oversized/invalid images, bounds resolution, suppresses overlapping boxes and reports competing labels. One frame is processed at a time; additional requests receive a busy response instead of building a stale queue. Cancelled callers discard the result while the worker finishes or hits its deadline. A failed/missing detector is reported separately; Ollama can still inspect the current image. Worker diagnostics go to the ignored `.runtime/kitchen-vision.log`. `truststore` uses the OS certificate store for model downloads with TLS verification enabled.

For community use, configure MongoDB and preferably `AUTH_STORAGE=mongo` so accounts and community share the `users` collection. If Mongo authentication cannot connect, the server falls back to file accounts. This can make the community Mongo user directory inconsistent with local accounts; verify database connectivity when enabling it.

## Technical process

### Accounts

1. The browser submits registration or login JSON. The server normalizes email and validates fields.
2. Passwords use salted PBKDF2-SHA256 with 120,000 iterations. Accounts go to `.data/auth-users.json` or MongoDB's `users` collection.
3. The server issues an HS256 bearer token valid for seven days. The browser stores it in local storage under `swaad-auth-token` and sends it in `Authorization: Bearer <token>`.
4. `/api/auth/me` verifies the token and loads the user; community routes require the same authentication.

Local file writes are serialized within one process. The UI requires login before generating recipes, but the recipe and cooking HTTP routes currently do not enforce authentication, so public visitors can consume local inference resources directly.

### Recipes

1. The browser posts dish, ingredients, language, servings, diet and skill to `/api/recipe/jobs`, which returns a job ID with HTTP 202 immediately. It polls that job with short requests until a result is ready. Request checks allow up to 40 ingredients, a dish name up to 180 characters, and servings clamped to 1–12. Explicit dietary conflicts are rejected.
2. With a YouTube key, relevant public video descriptions are retrieved within a 1.5-second lookup budget and cached for one hour. Only substantive ingredient/method excerpts count as evidence; titles alone do not.
3. Ollama receives a chef prompt and compact JSON schema, with a 4096-token context and 1800-token output budget. Cosmetic presentation fields are filled locally instead of spending model output tokens on them. Prompts request concise steps while retaining preparation, quantities, heat, timing and observable cues.
4. Presentation normalization and validation check dish identity, requested protein, diet, servings, measured ingredients and method structure. One repair is attempted within the same deadline. Persistent failures return an error instead of a demo recipe.
5. The browser receives recipe, tutorials, used references, warnings and grounding information. Added staples and assumptions are displayed before cooking. Without useful evidence, the recipe states that it uses culinary knowledge.
6. Successful recipes are cached for 15 minutes with up to 64 entries. Equivalent in-flight requests are shared; work is cancelled when no subscribers remain.

When a translation model is configured, non-English requests first reuse or generate a validated English plan. A constrained translation changes only title, display ingredient names, method and notes. Canonical identities, servings, ingredient quantities and total cooking time remain fixed. Array lengths and numeric quantities/times in translated instructions are checked, including regional digit forms; untranslated English output is rejected. A numeric mismatch permits one small repair of only the affected translated fields, without replanning the recipe. English plans are cached/shared across language variants, and localized results have their own cache. Failed localization returns a clear language-specific error instead of silently changing the requested language or replacing the dish. This avoids repeatedly planning and repairing the whole recipe in a regional language.

Recipe jobs survive individual polling connections, so an intermittent mobile gateway timeout does not discard the result or start duplicate inference. Polls retry transient gateway/network failures three times; user cancellation sends DELETE and aborts the job's generation subscription. Up to two jobs can run, with at most 64 retained entries; completed jobs expire after ten minutes. Poll responses are never cached. The legacy synchronous `/api/recipe` route remains available, but the browser uses jobs to avoid holding one HTTP response open for the model's entire generation. Non-JSON gateway errors show an actionable connection message instead of “invalid response.”

In the final public-link Marathi check on this host, job acknowledgement took 0.08 seconds, fresh generation plus translation completed in about 41 seconds, and the cached repeat completed in 1.1 seconds. A local run of the same pipeline completed in about 34 seconds. These are individual measurements; fresh-generation speed varies with recipe complexity, model loading and concurrent use. JavaScript assets require revalidation, and the mobile entry script has a new version URL so a page refresh loads the updated request flow.

The app uses descriptions, not watched videos or transcripts. Supported recipe languages are English, Hindi, Marathi, Tamil, Telugu, Bengali, Gujarati, Kannada, Malayalam and Punjabi.

### Cooking, camera and streaming

1. `/api/cooking/start` snapshots the recipe and creates a random session ID. In-memory sessions expire after two hours of inactivity, are capped at 100 and retain eight conversation turns. Restarting Node clears sessions and recipe caches.
2. Next, previous, repeat and status commands run immediately without model inference. Other questions use the current step and bounded history.
3. `/api/cooking/prepare` prewarms the call model and starts loading OWLv2 without blocking call setup on the detector. General questions use text; visual questions and **Inspect camera** attach a fresh JPEG frame, up to 1280 pixels across.
4. OWLv2 proposes visible kitchen objects and bounding boxes. For spoken questions, it has a 1.2-second evidence budget: candidates ready within that budget go to Ollama alongside the same image for cross-checking. If CPU detection is still processing, the assistant proceeds from the fresh image. A separate browser snapshot request stays subscribed to that exact frame and can display detailed boxes after speech has finished. Identical frames share one worker inference, and subscribers cancel independently. Automatic snapshot scans retain the longer detection deadline and run about eight seconds after the previous scan completes while conversation is idle. They can be turned off. Boxes appear on the exact analyzed snapshot, not on moving video.
5. With `stream: true`, `/api/cooking/message` sends NDJSON records: optional `vision` metadata, `delta`, `done` or `error`. The browser reconstructs fragmented UTF-8, displays replies immediately and speaks complete sentences as they arrive.
6. New questions cancel stale inference; spoken questions take priority over passive checks. Typed questions work without microphone/camera permissions.

Camera and microphone access require HTTPS or localhost and browser permission. Speech recognition support varies and may use the browser vendor's service. AI inference runs on the host; camera frames travel through the public tunnel to that host. Appearance alone cannot establish allergens, hidden contents, exact temperatures or safe doneness.

Voice input waits for final recognition results. Interim-only or low-confidence results go into the editable question field for confirmation before an answer or step command is sent. The recognizer uses the selected language and pauses while the assistant speaks. Voice output chooses an installed voice matching that language, uses a measured speaking rate and resumes listening after speech finishes. If no matching installed voice exists, the app explains this and keeps text replies available. Natural conversational prompts preserve recipe quantities and ask a short clarification instead of inventing missing details. Browser speech recognition and installed system voices still determine transcription and pronunciation quality.

Select **Open full camera view when the call starts** before starting a call, or use **Full camera view** at any time. The expanded view fills the browser viewport while retaining call controls and questions. **Exit full camera view** or **Escape** restores the page; focus stays inside the expanded panel while it is open. The preview uses `object-fit: contain` so the camera field is not cropped.

OWLv2 scores are not calibrated correctness probabilities. No measured ingredient-accuracy percentage is claimed: clutter, poor light, small/occluded foods, similar herbs, paneer/tofu and unreadable packets remain difficult. The sample kitchen run verifies model execution and coordinate handling, not universal detection accuracy. For reliable results, show one item close-up, inspect competing candidates and confirm uncertain identities verbally.

On this host, CPU kitchen-sample checks took approximately 23–24 seconds per detailed detection. Before the reply-budget fix, a complete visual question took about 43 seconds because it waited for detection before running the assistant. After the fix, a warm-model check of the same kitchen image returned the first token in 5.5 seconds and finished in 9.1 seconds, with detailed detection correctly reported as pending. Spoken replies now wait at most the configured detector budget before image inference; detailed recognition still takes its own processing time. Generation/model-loading time remains hardware dependent. These development observations are not throughput or accuracy guarantees.

### Community and persistence

Authenticated requests pass through routes, controllers, validators and services to MongoDB. Features include feeds, discovery, reels, search, profiles, follows, posts, likes, saves, shares and comments.

Collections are `users`, `community_profiles`, `community_follows`, `community_posts`, `community_likes`, `community_saves` and `community_comments`. Unique/query/text indexes are created on first use, including usernames, follow pairs and like/save pairs.

The media adapter stores external media URLs or inline data URLs as MongoDB metadata; it does not upload to an object store. Back up MongoDB and private local accounts separately from the Git repository.

## API reference

JSON request bodies are used throughout. Protected endpoints require a bearer token.

| Method | Path | Purpose / access |
| --- | --- | --- |
| GET | `/api/health` | Public app/Ollama/model status and configuration flags |
| POST | `/api/auth/register` | `{ name, email, password }` |
| POST | `/api/auth/login` | `{ email, password }` |
| GET | `/api/auth/me` | Current user; authenticated |
| POST | `/api/recipe` | `{ dish, ingredients, language, servings, diet, skill }` |
| POST | `/api/recipe/jobs` | Same recipe payload; returns HTTP 202 with `{ jobId, status }` |
| GET | `/api/recipe/jobs/:id` | Poll running/succeeded/failed/cancelled state; result/error included when ready |
| DELETE | `/api/recipe/jobs/:id` | Cancel the corresponding generation subscription |
| POST | `/api/cooking/prepare` | Warm the call model |
| POST | `/api/cooking/detect` | `{ sessionId, imageData }`; OWLv2 candidates for a current cooking session |
| POST | `/api/cooking/start` | `{ recipe }` |
| POST | `/api/cooking/message` | `{ sessionId, message, imageData?, language?, mode?, stream? }` |
| GET | `/api/community/feed`, `/api/community/discover`, `/api/community/reels`, `/api/community/search` | Community browsing; authenticated |
| GET | `/api/community/profile/:id` | Read profile; authenticated |
| PATCH | `/api/community/profile` | Update own profile; authenticated |
| POST / DELETE | `/api/community/follow/:id` | Follow/unfollow; authenticated |
| GET | `/api/community/followers/:id`, `/api/community/following/:id` | Follow lists; authenticated |
| POST | `/api/community/posts` | Create post; authenticated |
| POST / DELETE | `/api/community/posts/:id/like`, `/api/community/posts/:id/save` | Like/save or undo; authenticated |
| POST | `/api/community/posts/:id/share` | Record share; authenticated |
| GET / POST | `/api/community/posts/:id/comments` | List/create comments; authenticated |

```powershell
Invoke-RestMethod http://127.0.0.1:8787/api/health | ConvertTo-Json -Depth 6
```

Top-level `ok: true` means the app handled the health request. Check nested Ollama availability and installed-model flags for AI readiness. `mongoConfigured` indicates a URI is present, not a successful database connection.

## Publish source on GitHub

The public repository excludes `.env`, `.data`, `.runtime`, dependencies, logs and ngrok config. The dependency lockfile is committed for reproducible installs. No license has been selected; public visibility alone does not grant an open-source license.

For a folder that is not yet a Git repository:

```powershell
git init -b main
git add .
git status --short
git commit -m "Prepare Swaad Maargdarshak for public deployment"
gh auth login --hostname github.com --git-protocol https --web
gh repo create swaad-maargdarshak --public --source=. --remote=origin --push
```

Inspect staged files before committing. Complete GitHub's browser/device authorization without putting access tokens in project files. If the repository already exists, configure its URL as `origin` and push there instead of creating it again.

For later updates:

```powershell
git add .
git diff --cached --stat
git commit -m "Describe your change"
git push
```

Run `npm ci` and `npm test` before publishing changes. Tests use mocked Ollama and do not download AI models. Publishing source does not restart or deploy the app: pull updates on the host and restart Node to serve them. A GitHub Actions workflow can be added later using credentials with permission to write workflows.

## Separate public access for Swaad and Manzil

Keep the two apps on separate ports and hostnames:

| App | Local origin | Public access |
| --- | --- | --- |
| Swaad Maargdarshak | `http://127.0.0.1:8787` | Its own `trycloudflare.com` URL |
| Manzil AI | `http://127.0.0.1:8000` | `https://circle-nectar-carrousel.ngrok-free.dev` |

The current ngrok account is on the Free plan, which supplies one assigned development domain. A second custom ngrok hostname was rejected with `ERR_NGROK_313`. Swaad therefore uses Cloudflare Quick Tunnel, which needs no Cloudflare account or domain. Do not redirect Manzil's ngrok address to Swaad or enable endpoint pooling between these apps.

With Ollama and Swaad's Node server running, start Swaad's tunnel in a separate terminal:

```powershell
cloudflared tunnel --no-autoupdate --url http://127.0.0.1:8787 --protocol quic
```

Share the HTTPS `trycloudflare.com` URL printed in the terminal. The browser uses its current origin for API requests, so UI and API use the same tunnel without client changes. Expose only Swaad's Node port; keep Ollama port `11434`, MongoDB and tunnel inspectors private.

This host uses QUIC because the HTTP/2 connection to Cloudflare's edge failed certificate verification; the QUIC tunnel connected successfully. TLS verification remains enabled. Both public app titles, Swaad's AI health, cooking NDJSON responses and private-file protection were checked through the separate public links on 5 December 2026.

Quick Tunnels have no uptime guarantee, allow up to 200 concurrent in-flight requests, and do not support Server-Sent Events. This app uses NDJSON over fetch rather than SSE. The hostname changes each time the tunnel is created. For a stable address, configure a named Cloudflare Tunnel with a domain you control, or provision a separate ngrok domain on a suitable plan. Stop a foreground tunnel with **Ctrl+C**.

Manzil's separate ngrok command is:

```powershell
ngrok http http://127.0.0.1:8000 --url https://circle-nectar-carrousel.ngrok-free.dev
```

Keep ngrok credentials outside the repository. Start only one instance of each intended endpoint; stop an existing instance before replacing it.

The assisted deployment runs background processes. Swaad's logs are `.runtime/server.log`, `.runtime/server-error.log`, `.runtime/swaad-cloudflare.log` and `.runtime/swaad-cloudflare-error.log`; its PIDs are `.runtime/server.pid` and `.runtime/swaad-cloudflare.pid`. The Cloudflare hostname appears in the Cloudflare log. Manzil's separate ngrok logs/PID use `.runtime/manzil-ngrok*`. These files are excluded from Git. After reboot, start the apps and their respective tunnel commands again; update Swaad's shared link and this README with the newly generated hostname.

### Exposure boundaries

Only `index.html` and browser assets under `src/` are served publicly. Requests for secrets, saved accounts, Git files, backend code, dependencies and other repository files return 403; missing allowed assets return 404. Git ignore rules separately exclude private data from commits.

This is a single-host demo deployment. The app currently has permissive CORS, public inference routes, no rate limiting, no account recovery/token revocation and in-memory cooking state. Broader unattended hosting needs authentication on inference routes, request/concurrency limits and durable session planning. Rotating `AUTH_SECRET` invalidates existing tokens. Avoid using sensitive real account data in a public demo.

## Verification and troubleshooting

```powershell
npm test
```

The smoke harness checks UI behavior. Test files run in isolated processes so mocked providers, model caches and environment changes do not leak between files. Checks cover recipe validation/normalization, mocked Ollama API integration, vision capabilities, cancellation, streaming, speech buffering and private-file exposure. They require no downloaded models or API keys and do not certify live model quality or MongoDB connectivity.

Additional checks cover worker reuse, frame validation, concurrency, cancellation, deadlines, candidate grounding, final/uncertain speech handling, language voice selection and full-camera view state.

Recipe-job tests also cover immediate acknowledgement, polling without repeated generation, transient HTML 504 recovery, cancellation, capacity limits and expiry. Visual-reply tests verify that slow detection respects the reply budget and user cancellation.

Localization checks cover fixed recipe quantities/identity, translated step counts, numeric timing preservation, native-script output and shared English planning. JSON request decoding preserves UTF-8 across HTTP chunks, and JSON replies declare UTF-8 explicitly.

Python frame-decoding and inventory checks run with:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py"
```

| Symptom | Resolution |
| --- | --- |
| `EADDRINUSE` | Stop the old Swaad server, or change its `PORT` and Cloudflare upstream together |
| Ollama unavailable | Start Ollama; check `OLLAMA_BASE_URL`, `ollama list` and nested health details |
| Missing model / unsupported camera | Pull the configured model; use a vision-capable model for images |
| Recipe timeout | Allow a larger recipe deadline for cold loads; consider a smaller model |
| Community unavailable | Check Mongo URI, database, network permissions and TLS; community requires Mongo even with file accounts |
| Camera or voice unavailable | Use HTTPS/localhost, allow permissions, check browser support or type questions |
| ngrok authentication error | Complete local ngrok account setup and check config; never commit its token |
| Cloudflare gateway/upstream error | Confirm Swaad runs on port 8787 and cloudflared remains connected |
| Swaad URL changed | Read the new hostname from the cloudflared terminal/log after restart |
| Manzil address shows Swaad | Restore ngrok to port 8000; use Cloudflare exclusively for Swaad |
| GitHub device code expired | Run `gh auth login --web` again and approve the new code promptly |
| Private file returns 403 | Expected protection; keep those paths private |

## References

- [Ollama chat API](https://docs.ollama.com/api/chat), [streaming](https://docs.ollama.com/capabilities/streaming), [keep-alive](https://docs.ollama.com/faq)
- [Qwen 2.5](https://ollama.com/library/qwen2.5), [Qwen 3.5](https://ollama.com/library/qwen3.5)
- [Gemma 3 local model](https://ollama.com/library/gemma3)
- [YouTube caption authorization](https://developers.google.com/youtube/v3/docs/captions/download)
- [GitHub CLI repository creation](https://cli.github.com/manual/gh_repo_create)
- [ngrok setup](https://ngrok.com/docs/start), [agent CLI](https://ngrok.com/docs/gateway/agent/cli)
- [ngrok domain restrictions](https://ngrok.com/docs/gateway/domains)
- [Cloudflare Quick Tunnels and limitations](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
- [OWLv2 model and postprocessing](https://huggingface.co/docs/transformers/v4.57.3/model_doc/owlv2)
- [Speech recognition final results](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognitionResult/isFinal)
- [Secure OS certificate stores with truststore](https://truststore.readthedocs.io/en/latest/)
