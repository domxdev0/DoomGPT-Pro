// DoomGPT Pro — Cloudflare Worker entry.
// Chat mode answers directly via the brain (no browser minutes used).
// Web tasks use Cloudflare Browser Run via the BROWSER binding.
// Secrets (set with `wrangler secret put`, never in files):
//   BRAIN_API_URL, TEST_ACCESS_CODE
import { HTML } from './ui.js';
import { LOGO_PNG_BASE64 } from './logo.js';
import { classifyTask } from './classify.js';
import { chatAnswer } from './brain.js';
import { runBrowseTask } from './agent.js';

const MANIFEST = {
  name: 'DoomGPT Pro',
  short_name: 'DoomGPT Pro',
  description: 'Tell it. It chats, browses, and gets it done.',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#ffffff',
  theme_color: '#e10600',
  icons: [{ src: '/logo.png', sizes: '192x192', type: 'image/png', purpose: 'any' }],
};

const SW_JS = `self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(clients.claim()));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith('/api/')) return;
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
`;

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function logoResponse() {
  const bin = atob(LOGO_PNG_BASE64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Response(bytes, {
    headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' },
  });
}

async function handleTask(request, env, ctx) {
  let task = '';
  let code = '';
  try {
    const j = await request.json();
    task = String(j.task || '').trim();
    code = String(j.code || '');
  } catch { /* bad json */ }

  const accessCode = env.TEST_ACCESS_CODE || '';
  if (accessCode && code !== accessCode && request.headers.get('x-access-code') !== accessCode) {
    return json(401, { error: 'This test link needs its access code. Open the full link Bro sent you.' });
  }
  if (!task) return json(400, { error: 'Type a task first.' });
  if (task.length > 500) return json(400, { error: 'Task is too long (max 500 characters).' });

  // Single streaming NDJSON response: one JSON event per line
  // ({type:'step'|'shot'|'result'|'ask'|'error', ...}).
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const emit = (event) => {
    writer.write(encoder.encode(JSON.stringify(event) + '\n')).catch(() => {});
  };

  const run = (async () => {
    try {
      if (classifyTask(task) === 'chat') {
        const answer = await chatAnswer(env, task).catch(() => null);
        if (answer) emit({ type: 'result', text: answer });
        else emit({ type: 'error', text: 'I could not get an answer just now. Try again in a moment.' });
      } else {
        await runBrowseTask(env, task, emit);
      }
    } catch (err) {
      emit({ type: 'error', text: `Something went wrong: ${err.message || err}` });
    } finally {
      emit({ type: 'end' });
      await writer.close().catch(() => {});
    }
  })();
  ctx.waitUntil(run);

  return new Response(readable, {
    headers: {
      'content-type': 'application/x-ndjson',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === '/api/health') {
      return json(200, {
        ok: true,
        app: 'DoomGPT Pro',
        mode: 'free-testing',
        browserConfigured: Boolean(env.BROWSER),
        brainConfigured: Boolean(env.BRAIN_API_URL),
      });
    }
    if (url.pathname === '/api/task' && request.method === 'POST') {
      return handleTask(request, env, ctx);
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response(HTML, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    if (url.pathname === '/logo.png' || url.pathname === '/favicon.ico') {
      return logoResponse();
    }
    if (url.pathname === '/manifest.webmanifest') {
      return new Response(JSON.stringify(MANIFEST), {
        headers: { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=3600' },
      });
    }
    if (url.pathname === '/sw.js') {
      return new Response(SW_JS, {
        headers: { 'content-type': 'text/javascript', 'cache-control': 'no-store' },
      });
    }
    return json(404, { error: 'Not found.' });
  },
};
