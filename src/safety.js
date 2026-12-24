// Safety rails: public websites only, no private network,
// no logins/payments/submissions/downloads. The agent stops and asks instead.
// Workers version: no node:dns/net, so IP checks are done by parsing literals.
// Hostnames that resolve to private IPs cannot be pre-checked here; literal
// private IPs, localhost and internal suffixes are blocked, and request
// interception re-checks every subresource host the same way.

function parseIpv4(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map(p => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every(n => Number.isInteger(n) && n >= 0 && n <= 255) ? nums : null;
}

export function isPrivateIp(ip) {
  const v4 = parseIpv4(ip);
  if (v4) {
    const [a, b] = v4;
    return a === 10 || a === 127 || a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224;
  }
  const low = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (!low.includes(':')) return false;
  return low === '::1' || low === '::' || low.startsWith('fe80') ||
    low.startsWith('fc') || low.startsWith('fd') ||
    low.startsWith('::ffff:127.') || low.startsWith('::ffff:10.') ||
    low.startsWith('::ffff:192.168.') || low.startsWith('::ffff:172.');
}

export function hostnameLooksPrivate(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') ||
      h.endsWith('.lan') || h.endsWith('.home') || h.endsWith('.corp')) return true;
  if (parseIpv4(h) || h.includes(':')) return isPrivateIp(h);
  return false;
}

// Validate a URL the agent wants to open. Returns {ok,url} or {ok:false,reason}.
export function checkPublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return { ok: false, reason: 'That is not a valid URL.' }; }
  if (!['http:', 'https:'].includes(u.protocol)) {
    return { ok: false, reason: `Blocked: only http/https websites are allowed (got ${u.protocol}).` };
  }
  if (u.username || u.password) {
    return { ok: false, reason: 'Blocked: URLs with embedded login details are not allowed.' };
  }
  if (hostnameLooksPrivate(u.hostname)) {
    return { ok: false, reason: 'Blocked: private/local addresses are not allowed.' };
  }
  return { ok: true, url: u.href };
}

// Tasks the agent must not do on its own: it stops and asks the user instead.
const DANGER_TASK = /\b(log ?in|sign ?in|password|pay(ment)?\b|checkout|place (an )?order|send (a |the )?message|submit (the |a )?form|download|transfer money|delete (my|the|a)|book (a|the|my) (flight|hotel|ticket))\b/i;

export function dangerInTask(task) {
  const m = String(task || '').match(DANGER_TASK);
  return m ? m[0] : null;
}

// Buttons/links the agent must never click without the user.
const DANGER_ELEMENT = /\b(log ?in|sign ?in|sign up|register|pay|checkout|buy now|place order|confirm order|submit|send|download|delete|subscribe|add to cart)\b/i;

export function dangerInElement(text) {
  return DANGER_ELEMENT.test(text || '');
}
