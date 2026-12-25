// DoomGPT Pro browser agent on Cloudflare Browser Run (@cloudflare/puppeteer).
// Ported from the Node/Playwright DoomAgent: deterministic first step
// (URL / Wikipedia / Brave search then ENTER top result), then brain-chosen
// click/scroll/goto/done, max 8 brain steps to save free browser minutes.
import puppeteer from '@cloudflare/puppeteer';
import { askBrain, extractJson, summarize } from './brain.js';
import { checkPublicUrl, dangerInTask, dangerInElement, hostnameLooksPrivate } from './safety.js';
import { extractUrlFromTask, siteSearchUrl } from './classify.js';

const MAX_STEPS = 8;
const TASK_TIMEOUT_MS = 100000;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function wikipediaUrl(task) {
  if (!/wikipedia/i.test(task)) return null;
  const m = task.match(/(?:for|about|on)\s+(.+?)(?:\s+and\b|\s+then\b|$)/i);
  const topic = (m ? m[1] : task.replace(/.*wikipedia/i, '')).trim().replace(/[?.!]+$/, '');
  if (!topic) return 'https://en.wikipedia.org/';
  return 'https://en.wikipedia.org/wiki/' + encodeURIComponent(topic.replace(/\s+/g, '_'));
}

function searchQuery(task) {
  const q = task
    .replace(/^(please\s+)?(search|google|look up|find|check)\s+(for\s+)?/i, '')
    .replace(/\s+and\s+(summarize|tell me|give me|show me).*$/i, '')
    .replace(/\s+(and\s+)?summarize.*$/i, '')
    .trim();
  return q || task;
}

async function snapshot(page) {
  return page.evaluate(() => {
    const els = [];
    const nodes = document.querySelectorAll('a[href], button, input, textarea, select, [role="button"]');
    let i = 0;
    for (const el of nodes) {
      if (i >= 40) break;
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || style.visibility === 'hidden' || style.display === 'none') continue;
      el.setAttribute('data-doom-idx', String(i));
      els.push({
        i,
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type') || '',
        text: (el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 80),
        href: el.href || '',
        placeholder: el.getAttribute('placeholder') || '',
        name: el.getAttribute('name') || el.id || '',
      });
      i++;
    }
    const links = [];
    const seenL = new Set();
    for (const a of document.querySelectorAll('a[href]')) {
      const href = a.href || '';
      const text = (a.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 120);
      if (!/^https?:\/\//.test(href) || seenL.has(href) || text.length < 8) continue;
      seenL.add(href);
      links.push({ text, href });
      if (links.length >= 60) break;
    }
    return {
      title: document.title,
      url: location.href,
      text: (document.body ? document.body.innerText : '').replace(/\n{3,}/g, '\n\n').slice(0, 7000),
      elements: els,
      links,
    };
  });
}

async function decideWithBrain(env, task, snap, history) {
  const elements = snap.elements.map(e =>
    `[${e.i}] ${e.tag}${e.type ? ':' + e.type : ''} "${e.text}"${e.href ? ' -> ' + e.href.slice(0, 100) : ''}`).join('\n');
  const prompt = `Task: ${task}
Current page title: ${snap.title}
Current URL: ${snap.url}
Steps already taken: ${history.join(' | ') || 'none'}

Page text (excerpt):
${snap.text.slice(0, 2500)}

Clickable/typable elements:
${elements || '(none)'}

Choose ONE next action. Reply with ONLY one JSON object:
{"action":"click","index":N}
{"action":"type","index":N,"text":"..."}
{"action":"goto","url":"https://..."}
{"action":"scroll"}
{"action":"done"}
{"action":"ask","question":"..."}
YOU decide what to click — the user will not tell you. Think: what is the goal, what on this page moves toward it? If a consent/cookie wall blocks the page, click Reject all (or Accept all). If there is a search box and the task needs searching, type the query into it. If results are shown and the task asks to open/play/read a specific one, click the best-matching result yourself. If the task only asks to search/list/find, the results page is enough: use "done". Use "done" when the page contains enough information to answer. Never log in, pay, submit forms, send messages, or download files; use "ask" for those.`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = await askBrain(env, [
        { role: 'system', content: 'You control a web browser. Reply with ONLY one JSON object, no other text.' },
        { role: 'user', content: attempt === 0 ? prompt : prompt + '\n\nYour last reply was not valid JSON. Reply with ONLY the JSON object.' },
      ], { timeoutMs: 35000 });
      const obj = extractJson(raw);
      if (obj && typeof obj.action === 'string') return obj;
    } catch { /* retry once, then heuristic */ }
  }
  return null;
}

function topResults(snap) {
  // Keep search-engine order (best first); skip video/social pages with no readable text.
  const seen = new Set();
  const items = (snap.links || snap.elements).map(e => {
    // Unwrap DuckDuckGo redirect links to the real destination.
    try {
      const u = new URL(e.href);
      const dest = u.searchParams.get('uddg');
      if (dest && /^https?:\/\//.test(dest)) return { ...e, href: dest };
    } catch {}
    return e;
  });
  return items.filter(e => {
    if ((e.tag && e.tag !== 'a') || !e.href || !/^https?:\/\//.test(e.href)) return false;
    if (/(duckduckgo\.com|bing\.com|microsoft\.com|brave\.com|google\.|youtube\.com|youtu\.be|reddit\.com|facebook\.com|instagram\.com|tiktok\.com|x\.com|twitter\.com)/.test(e.href)) return false;
    if (e.text.trim().length < 8 || dangerInElement(e.text)) return false;
    if (seen.has(e.href)) return false;
    seen.add(e.href);
    return true;
  });
}
function topResult(snap) { return topResults(snap)[0] || null; }

function bytesToBase64(bytes) {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export async function runBrowseTask(env, task, emit) {
  const danger = dangerInTask(task);
  if (danger) {
    emit({ type: 'ask', text: `I stopped before starting: this task involves "${danger}". In this free testing version I only browse public pages — I don't log in, pay, submit forms, send messages, or download files. Please do that part yourself, or give me a browsing-only task.` });
    return { status: 'ask' };
  }
  if (!env.BROWSER) {
    emit({ type: 'error', text: 'Browser is not configured on this deployment yet (missing BROWSER binding). Chat still works — ask me a normal question.' });
    return { status: 'error' };
  }

  let browser;
  const history = [];
  const deadline = Date.now() + TASK_TIMEOUT_MS;

  const shot = async (page, label) => {
    try {
      const buf = await page.screenshot({ type: 'jpeg', quality: 38 });
      const b64 = typeof buf === 'string' ? buf : bytesToBase64(new Uint8Array(buf));
      if (b64.length > 260000) return; // cap screenshot size in the stream
      emit({ type: 'shot', url: `data:image/jpeg;base64,${b64}`, label });
    } catch { /* screenshot is best-effort */ }
  };

  try {
    emit({ type: 'step', text: 'Opening browser…' });
    try {
      browser = await puppeteer.launch(env.BROWSER);
    } catch (err) {
      emit({ type: 'error', text: `Could not start the browser (${err.message}). On the free plan, browser time is limited to 10 minutes a day — if that is finished, chat still works and browsing returns tomorrow.` });
      return { status: 'error' };
    }
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.setUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 DoomGPTPro/0.1');
    page.on('dialog', d => d.dismiss().catch(() => {}));
    // Block heavy subresources (saves time) and anything private/non-http.
    await page.setRequestInterception(true).catch(() => {});
    page.on('request', (req) => {
      try {
        if (['image', 'media', 'font'].includes(req.resourceType())) return req.abort().catch(() => {});
        const u = new URL(req.url());
        if (!['http:', 'https:', 'data:', 'blob:'].includes(u.protocol) || hostnameLooksPrivate(u.hostname)) {
          return req.abort().catch(() => {});
        }
        return req.continue().catch(() => {});
      } catch { return req.abort().catch(() => {}); }
    });

    const goto = async (url, why) => {
      const check = checkPublicUrl(url);
      if (!check.ok) { emit({ type: 'ask', text: check.reason }); return false; }
      emit({ type: 'step', text: `${why}: opening ${check.url}` });
      history.push(`goto ${check.url}`);
      try {
        await page.goto(check.url, { timeout: 30000, waitUntil: 'domcontentloaded' });
      } catch (err) {
        await sleep(2000);
        const readable = await page.evaluate(() => (document.body?.innerText || '').trim().length > 200).catch(() => false);
        if (!readable && !/interrupted by another navigation/i.test(err.message)) throw err;
        emit({ type: 'step', text: 'Page is slow to finish loading, but content is readable — continuing.' });
      }
      await page.waitForFunction(
        () => (document.body?.innerText || '').trim().length > 300,
        { timeout: 10000 }
      ).catch(() => {});
      await sleep(700);
      // Dismiss cookie/consent walls (e.g. YouTube "Before you continue"):
      // prefer Reject all, then Accept all / I agree / OK.
      const dismissed = await page.evaluate(() => {
        const btns = [...document.querySelectorAll('button, [role="button"]')];
        const pick = (re) => btns.find(b => re.test((b.innerText || '').trim()));
        const btn = pick(/^(reject all|alles afwijzen|tout refuser|alle ablehnen|rechazar todo)$/i) || pick(/^(accept all|alles accepteren|tout accepter|alle akzeptieren|aceptar todo)$/i) || pick(/^(i agree|agree|ok|got it|allow all|akkoord)$/i);
        if (btn) { btn.click(); return (btn.innerText || '').trim(); }
        return null;
      }).catch(() => null);
      if (dismissed) {
        emit({ type: 'step', text: `Auto: dismissed consent wall ("${dismissed}")` });
        await sleep(1800);
      }
      await shot(page, `Opened ${check.url}`);
      return true;
    };

    // --- First step: deterministic heuristic ---
    const taskUrl = extractUrlFromTask(task);
    const wikiUrl = wikipediaUrl(task);
    const siteSearch = siteSearchUrl(task);
    let onSearchResults = false;
    let skipBrainLoop = false;
    if (siteSearch) {
      // e.g. "Open youtube.com and search for Dom-X goku" -> land directly
      // on the site's results page, screenshot it, list what was found.
      emit({ type: 'step', text: `Auto: searching the site for "${siteSearch.query}"` });
      if (!await goto(siteSearch.url, 'Auto (site search)')) return { status: 'ask' };
      await sleep(1500);
      await shot(page, `Search results for ${siteSearch.query}`);
      /* brain loop decides next clicks itself */
    } else if (taskUrl) {
      if (!await goto(taskUrl, 'Auto')) return { status: 'ask' };
    } else if (wikiUrl) {
      if (!await goto(wikiUrl, 'Auto')) return { status: 'ask' };
    } else {
      const q = searchQuery(task);
      onSearchResults = true;
      // Search with fallbacks: Brave sometimes shows a bot-verify wall to
      // headless browsers, so try DuckDuckGo HTML, then Bing.
      const engines = [
        `https://search.brave.com/search?q=${encodeURIComponent(q)}`,
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
        `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
      ];
      let searched = false;
      for (const engine of engines) {
        if (!await goto(engine, 'Auto (search)')) return { status: 'ask' };
        // If a Verify button wall appears, click it once and wait.
        const verifyClicked = await page.evaluate(() => {
          const btn = [...document.querySelectorAll('button')].find(b => /^verify$/i.test((b.innerText || '').trim()));
          if (btn) { btn.click(); return true; }
          return false;
        }).catch(() => false);
        if (verifyClicked) await sleep(3500);
        const snapTry = await snapshot(page);
        const botWall = /verifying you're not a bot|quick check before you continue|unusual traffic|are you a robot/i.test(snapTry.text || '');
        if (!botWall && topResults(snapTry).length) { searched = true; break; }
        emit({ type: 'step', text: 'That search engine blocked the browser — trying another one.' });
      }
      if (!searched) emit({ type: 'step', text: 'Search engines are blocking right now — I will answer from what I can read.' });
    }

    // --- If we searched, ENTER the top result site (not just snippets) ---
    let clickedResult = false;
    if (onSearchResults && !/^\s*(search|google)\b.*\b(results|links)\b/i.test(task)) {
      const snap0 = await snapshot(page);
      for (const cand of topResults(snap0).slice(0, 3)) {
        emit({ type: 'step', text: `Auto: entering result "${cand.text.slice(0, 60)}"` });
        history.push(`enter result ${cand.href}`);
        clickedResult = true; onSearchResults = false;
        if (!await goto(cand.href, 'Auto')) return { status: 'ask' };
        const readable = await page.evaluate(() => (document.body?.innerText || '').trim().length).catch(() => 0);
        if (readable > 400) break;
        emit({ type: 'step', text: 'That page had little readable text — trying the next result.' });
      }
    }

    // --- Brain-driven loop (max 8 steps: free browser minutes are scarce) ---
    let lastActionKey = '';
    for (let i = 0; !skipBrainLoop && i < MAX_STEPS && Date.now() < deadline; i++) {
      const snap = await snapshot(page);
      emit({ type: 'step', text: `Reading page: "${snap.title || snap.url}" (${snap.elements.length} clickable elements)` });
      const decision = await decideWithBrain(env, task, snap, history);

      if (!decision) {
        emit({ type: 'step', text: 'Brain did not return a usable action — using auto fallback.' });
        if (onSearchResults && !clickedResult) {
          const first = topResult(snap);
          if (first) {
            emit({ type: 'step', text: `Auto: entering top result "${first.text.slice(0, 60)}"` });
            history.push(`enter result ${first.href}`);
            clickedResult = true; onSearchResults = false;
            if (!await goto(first.href, 'Auto')) return { status: 'ask' };
            continue;
          }
        }
        break;
      }

      const key = JSON.stringify(decision);
      if (key === lastActionKey) { emit({ type: 'step', text: 'Brain repeated itself — finishing with what I have.' }); break; }
      lastActionKey = key;

      if (decision.action === 'done') {
        emit({ type: 'step', text: 'Brain: page has enough information.' });
        if (onSearchResults && !clickedResult && !/^\s*(search|google)\b.*\b(results|links)\b/i.test(task)) {
          const first = topResult(snap);
          if (first) {
            emit({ type: 'step', text: `Auto: entering top result "${first.text.slice(0, 60)}" for detail` });
            history.push(`enter result ${first.href}`);
            clickedResult = true; onSearchResults = false;
            if (!await goto(first.href, 'Auto')) return { status: 'ask' };
            continue;
          }
        }
        break;
      }
      if (decision.action === 'ask') {
        if (snap.text.trim().length > 200) {
          emit({ type: 'step', text: 'Brain: this page has enough content — answering from it.' });
          break;
        }
        emit({ type: 'ask', text: decision.question || 'I need your help to continue this task.' });
        return { status: 'ask' };
      }
      if (decision.action === 'goto' && decision.url) {
        const url = /^https?:\/\//i.test(decision.url) ? decision.url : 'https://' + decision.url;
        if (url === snap.url) break;
        const check = checkPublicUrl(url);
        if (!check.ok) {
          if (onSearchResults && !clickedResult) {
            const first = topResult(snap);
            if (first) {
              emit({ type: 'step', text: `Auto: entering result "${first.text.slice(0, 60)}"` });
              history.push(`enter result ${first.href}`);
              clickedResult = true; onSearchResults = false;
              if (!await goto(first.href, 'Auto')) return { status: 'ask' };
              continue;
            }
          }
          emit({ type: 'step', text: `Brain suggested an unusable address (${check.reason}) — answering from the current page.` });
          break;
        }
        if (!await goto(url, 'Brain')) return { status: 'ask' };
        onSearchResults = /(duckduckgo\.com|search\.brave\.com\/search)/.test(url);
        continue;
      }
      if (decision.action === 'scroll') {
        emit({ type: 'step', text: 'Brain: scrolling down' });
        history.push('scroll');
        await page.evaluate(() => window.scrollBy(0, 900)).catch(() => {});
        await sleep(700);
        await shot(page, 'Scrolled');
        continue;
      }
      if (decision.action === 'click' && Number.isInteger(decision.index)) {
        const el = snap.elements.find(e => e.i === decision.index);
        if (!el) break;
        if (dangerInElement(el.text)) {
          emit({ type: 'ask', text: `I stopped: the next step was clicking "${el.text}", which looks like a login/payment/submit action. I don't do those in this testing version — please do that part yourself.` });
          return { status: 'ask' };
        }
        emit({ type: 'step', text: `Brain: clicking "${el.text || el.tag}"` });
        history.push(`click ${el.text}`);
        if (onSearchResults) { clickedResult = true; onSearchResults = false; }
        try {
          await Promise.race([
            page.click(`[data-doom-idx="${el.i}"]`, { timeout: 10000 }),
            sleep(10000),
          ]);
        } catch { emit({ type: 'step', text: 'That click did not work — finishing with what I have.' }); break; }
        await sleep(1400);
        await shot(page, `Clicked "${el.text}"`);
        continue;
      }
      if (decision.action === 'type' && Number.isInteger(decision.index) && typeof decision.text === 'string') {
        const el = snap.elements.find(e => e.i === decision.index);
        if (!el) break;
        if (['password', 'email', 'tel'].includes((el.type || '').toLowerCase())) {
          emit({ type: 'ask', text: 'I stopped: that field asks for personal/login details, which I never enter. Please do that part yourself.' });
          return { status: 'ask' };
        }
        emit({ type: 'step', text: `Brain: typing "${decision.text}" into ${el.placeholder || el.name || 'search box'}` });
        history.push(`type ${decision.text}`);
        try {
          await page.click(`[data-doom-idx="${el.i}"]`, { timeout: 8000 });
          await page.keyboard.type(decision.text, { delay: 10 });
          const searchLike = el.type === 'search' || /search|query|^q$/i.test(el.name + ' ' + el.placeholder);
          if (searchLike) { await page.keyboard.press('Enter'); await sleep(1700); }
        } catch { break; }
        await shot(page, 'Typed into page');
        continue;
      }
      break; // unknown action
    }

    const finalSnap = await snapshot(page);
    await shot(page, 'Final page');
    // Close the browser BEFORE summarizing: brain time should not burn
    // free browser minutes.
    await browser.close().catch(() => {});
    browser = null;
    emit({ type: 'step', text: 'Writing your answer from the page…' });
    const answer = await summarize(env, task, finalSnap.title, finalSnap.url, finalSnap.text);
    emit({ type: 'result', text: answer, url: finalSnap.url, title: finalSnap.title });
    return { status: 'done', answer, url: finalSnap.url };
  } catch (err) {
    emit({ type: 'error', text: `Something went wrong while browsing: ${err.message}. The site may block bots, need a login, or be unreachable. Try a simpler task or a direct link.` });
    return { status: 'error', error: err.message };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}
