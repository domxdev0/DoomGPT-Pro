# DoomGPT Pro

Chat + browser-agent app on **Cloudflare Workers** (free tier, no card).
Renamed from DoomAgent. Red chat UI, real DoomGPT logo, FREE TESTING.

- **Chat mode** — greetings, questions, writing, code: answered directly by
  the brain, **no browser minutes used**.
- **Browse mode** — search / open site / prices / latest news: opens a real
  headless Chrome via **Cloudflare Browser Run**, enters the top result site
  (not just snippets), clicks/scrolls as the brain decides (max 8 steps),
  streams live steps + screenshots, answers with the source URL.
- Safety: public sites only; stops and asks instead of login / pay / submit /
  send / download / delete; never types into password/email/phone fields;
  private/local addresses blocked.

## Free-tier limit (important)

Cloudflare Browser Run on Workers Free = **10 browser-minutes per day**
(3 concurrent browsers). One browse task uses roughly 20–40 seconds of
browser time, so about **15–30 browse tasks/day** free. Chat mode does not
use browser minutes. When the daily minutes finish, browsing fails with a
friendly message and returns the next day; chat keeps working.

## Files

- `src/worker.js` — routes: `/` UI, `/api/task` (streaming NDJSON),
  `/api/health`, `/logo.png`, `/manifest.webmanifest`, `/sw.js`
- `src/agent.js` — Browser Run agent (`@cloudflare/puppeteer`,
  `puppeteer.launch(env.BROWSER)`)
- `src/brain.js` — upstream brain client (URL only from `env.BRAIN_API_URL`)
- `src/classify.js` — chat-vs-browse heuristic
- `src/safety.js` — URL/danger checks (Workers-safe, no node:dns)
- `src/ui.html` / `src/ui.js` — chat UI (ui.js is generated from ui.html)
- `src/logo.js` — 192px logo as base64 (Worker is self-contained)
- `wrangler.toml` — name `doomgpt-pro`, `[browser] binding = "BROWSER"`
- `test/heuristic.test.mjs` — unit tests (`npm test`)

## Deploy (needs Cloudflare login)

```bash
cd ~/workspace/doomgpt-pro
npm install
npx wrangler login
npx wrangler secret put BRAIN_API_URL     # paste upstream API URL when prompted
npx wrangler secret put TEST_ACCESS_CODE  # paste the private test code
npm run deploy
```

Then open `https://doomgpt-pro.<your-subdomain>.workers.dev/?code=<TEST_ACCESS_CODE>`
and check `https://doomgpt-pro.<your-subdomain>.workers.dev/api/health`
(`ok:true`, `browserConfigured:true`, `brainConfigured:true`).

Notes:

- Secrets are never written in this repo. `BRAIN_API_URL` and
  `TEST_ACCESS_CODE` exist only as Worker secrets (and local `.dev.vars`,
  which is gitignored — see `.dev.vars.example`).
- The Browser Run binding is declared in `wrangler.toml`; no dashboard
  setup is needed beyond login + secrets + deploy.
- Local dev: `cp .dev.vars.example .dev.vars`, fill values, `npm run dev`.
  Browser Run works in local dev via Wrangler's remote bindings only if
  configured; chat mode and the UI work locally regardless.
- Custom domain later: add a route/custom domain for the Worker in the
  Cloudflare dashboard (e.g. `pro.doomgpt.prod.page` if DNS allows).
