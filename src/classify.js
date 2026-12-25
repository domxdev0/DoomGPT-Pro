// Chat vs browse heuristic. Browser minutes are scarce on the Cloudflare
// free tier (10/day), so only tasks that clearly need the live web open a
// browser. Everything else is answered directly by the brain (chat mode).

const URL_RE = /https?:\/\/[^\s"']+/i;
const DOMAIN_RE = /\b([a-z0-9-]+\.)+(com|org|net|io|dev|site|page|ng|co|info|edu|gov)(\/[^\s"']*)?/i;

// Explicit web intent.
const BROWSE_RE = /\b(search|google|browse|open|visit|go to|check (the |a )?(price|website|site|page)|look up|find (me )?(the )?(price|latest|news)|latest|breaking|news|today'?s|current(ly)?|right now|weather|score|exchange rate|dollar rate|price of|how much is|wikipedia|website|web ?site|online|on the internet|link)\b/i;

// Writing / thinking / general-knowledge tasks the brain can do alone.
const CHAT_RE = /^(hi|hello|hey|yo|good (morning|afternoon|evening)|thanks|thank you|bye|ok|okay)\b|\b(write|draft|compose|poem|story|essay|letter|email|song|rap|joke|explain|what is|what are|who is|who was|why|how (do|does|can|to)|translate|meaning of|calculate|solve|code|function|script|idea|ideas|advice|help me|tell me about yourself|your name)\b/i;

export function extractUrlFromTask(task) {
  const full = String(task).match(URL_RE);
  if (full) return full[0].replace(/[.,)]$/, '');
  const domain = String(task).match(DOMAIN_RE);
  if (domain) return 'https://' + domain[0].replace(/[.,)]$/, '');
  return null;
}

// Returns 'browse' or 'chat'.
export function classifyTask(task) {
  const t = String(task || '').trim();
  if (!t) return 'chat';
  if (extractUrlFromTask(t)) return 'browse';
  if (/wikipedia/i.test(t)) return 'browse';
  // "search/google/open/go to/check price/latest/news..." wins over chat words,
  // e.g. "search for what is an API" must browse.
  if (/^(please\s+)?(search|google|browse|open|visit|go to|look up)\b/i.test(t)) return 'browse';
  if (/\b(latest|breaking news|today'?s news|current price|price of|how much is|weather|exchange rate|dollar rate|live score)\b/i.test(t)) return 'browse';
  if (CHAT_RE.test(t)) return 'chat';
  if (BROWSE_RE.test(t)) return 'browse';
  // Short messages are almost always chat; longer task-like ones browse.
  return t.split(/\s+/).length <= 6 ? 'chat' : 'browse';
}

// "Open youtube.com and search for X" -> direct site-search URL for known
// sites, so the agent lands on results instead of hoping the brain types.
const SITE_SEARCH = [
  [/youtube\.com|youtu\.be/i, q => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=en`],
  [/google\./i, q => `https://www.google.com/search?q=${encodeURIComponent(q)}`],
  [/bing\.com/i, q => `https://www.bing.com/search?q=${encodeURIComponent(q)}`],
  [/duckduckgo\.com/i, q => `https://duckduckgo.com/?q=${encodeURIComponent(q)}`],
  [/wikipedia\.org/i, q => `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(q)}`],
  [/github\.com/i, q => `https://github.com/search?q=${encodeURIComponent(q)}`],
  [/amazon\./i, q => `https://www.amazon.com/s?k=${encodeURIComponent(q)}`],
  [/jiji\./i, q => `https://jiji.ng/?query=${encodeURIComponent(q)}`],
];
export function siteSearchUrl(task) {
  const t = String(task || '');
  const m = t.match(/\bsearch(?:\s+for)?\s+(.+)$/i);
  if (!m) return null;
  const query = m[1].trim().replace(/\s+and\s+(summarize|tell me|show me|list|open|play|click|watch).*$/i, '').trim();
  if (!query) return null;
  for (const [re, make] of SITE_SEARCH) if (re.test(t)) return { url: make(query), query };
  return null;
}
