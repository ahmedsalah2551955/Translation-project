'use strict';

const origin = 'https://translation.googleapis.com/*';
const endpoint = 'https://translation.googleapis.com/language/translate/v2';
const store = chrome.storage.session;
const grantKey = tabId => `grant:${tabId}`;
const hasPermission = () => chrome.permissions.contains({ origins: [origin] });
const denied = { error: 'permission' };
const inFlight = new Map();

// Serialize grant/configuration changes with the start of a request, never with its network wait.
// Chrome exposes session storage to extension pages only once set. Firefox has no setAccessLevel
// (session storage is already limited to extension pages there), so skip the call when it is absent.
let state = store.setAccessLevel ? store.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }) : Promise.resolve();
function locked(work) {
  const result = state.then(work);
  state = result.catch(() => {});
  return result;
}

function tell(tabId, grant, action) {
  return chrome.tabs.sendMessage(tabId, { scope: 'reader', action, run: grant.run }, { documentId: grant.documentId });
}

async function revoke(tabId, grant) {
  for (const [controller, owner] of inFlight) if (owner === tabId) controller.abort();
  await store.remove(grantKey(tabId));
  if (grant) await tell(tabId, grant, 'revoked').catch(() => {});
}

async function clearConfig() {
  const saved = await store.get(null);
  await store.remove('googleKey');
  await Promise.all(Object.entries(saved).filter(([key]) => key.startsWith('grant:'))
    .map(([key, grant]) => revoke(Number(key.slice(6)), grant)));
}

async function settings() {
  const { googleKey } = await store.get('googleKey');
  return { configured: !!googleKey && await hasPermission() };
}

async function configure(message) {
  if (!message.enabled) {
    await clearConfig();
    await chrome.permissions.remove({ origins: [origin] });
    return { configured: false };
  }
  if (!await hasPermission()) return denied;
  const { googleKey } = await store.get('googleKey');
  const key = message.key?.trim() || googleKey;
  if (typeof key !== 'string' || !key || key.length > 512) return { error: 'key' };
  if (key !== googleKey) {
    await clearConfig();
    await store.set({ googleKey: key });
  }
  return { configured: true };
}

async function grantDocument({ tabId, documentId, run }) {
  if (!Number.isInteger(tabId) || !documentId || !run || !(await settings()).configured) return denied;
  const grant = { documentId, run };
  // The browser must still be addressing the very document shown in the popup.
  const current = await tell(tabId, grant, 'status');
  if (current?.run !== run) return denied;
  const key = grantKey(tabId);
  const old = (await store.get(key))[key];
  if (old?.documentId === documentId && old.run === run) {
    if (current.allowed) return { granted: true };
  } else {
    if (old) await revoke(tabId, old);
    await store.set({ [key]: grant });
  }
  try {
    const reply = await tell(tabId, grant, 'allow');
    if (reply?.allowed && reply.run === run) return { granted: true };
  } catch { /* The tab navigated or restored during the prompt. */ }
  await revoke(tabId, grant);
  return denied;
}

function validBatch({ source, q }) {
  if (!Array.isArray(q) || !q.length || q.length > 128) return false;
  if (source !== undefined) {
    try {
      if (typeof source !== 'string' || ['ar', 'und'].includes(new Intl.Locale(source).language)) return false;
    } catch { return false; }
  }
  let size = 0;
  for (const text of q) {
    if (typeof text !== 'string' || !text.trim() || text.length > 10000) return false;
    size += [...text].length;
    if (size > 5000) return false;
  }
  return true;
}

function apiError(status, error) {
  const reasons = [error?.status, error?.message, ...(error?.errors || []).map(e => e.reason), ...(error?.details || []).map(e => e.reason)].join(' ');
  if (status === 429 || /quota|rate.?limit|daily.?limit|resource_exhausted/i.test(reasons)) return 'quota';
  if ([401, 403].includes(status) || /api.?key|keyInvalid|billing/i.test(reasons)) return 'key';
  return status >= 500 ? 'network' : 'provider';
}

async function google({ q, source }, key, signal) {
  try {
    const response = await fetch(endpoint, { method: 'POST', credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key },
      body: JSON.stringify({ q, target: 'ar', format: 'text', ...(source ? { source } : {}) }) });
    const body = await response.json().catch(() => null);
    if (!response.ok) return { error: apiError(response.status, body?.error) };
    const rows = body?.data?.translations;
    if (!Array.isArray(rows) || rows.length !== q.length || !rows.every(r => typeof r?.translatedText === 'string' && r.translatedText.trim())) {
      return { error: 'response' };
    }
    const results = rows.map(row => {
      let detected;
      if (row.detectedSourceLanguage) {
        try { detected = new Intl.Locale(row.detectedSourceLanguage).language; } catch { /* Unknown. */ }
      }
      return { text: row.translatedText, detected };
    });
    return signal.aborted ? denied : { results };
  } catch { return signal.aborted ? denied : { error: 'network' }; }
}

async function fromDocument(message, sender) {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId) || sender.frameId !== 0 || !sender.documentId || !/^https?:\/\//.test(sender.url)) return denied;
  const authorized = await locked(async () => {
    const key = grantKey(tabId);
    const saved = await store.get([key, 'googleKey']);
    const grant = saved[key];
    if (!grant || grant.documentId !== sender.documentId || grant.run !== message.run) return denied;
    if (message.action === 'end') { await revoke(tabId, grant); return { ended: true }; }
    // Firefox does not report documentLifecycle; Chrome always does.
    if ((sender.documentLifecycle && sender.documentLifecycle !== 'active') || !saved.googleKey || !await hasPermission()) return denied;
    if (!validBatch(message)) return { error: 'request' };
    const controller = new AbortController();
    inFlight.set(controller, tabId);
    return { delivery: google(message, saved.googleKey, controller.signal).finally(() => inFlight.delete(controller)) };
  });
  return authorized.delivery || authorized;
}

// Local engine. Firefox runs it here (event page). Chrome and Edge run it in an offscreen document.
let creating;
async function ensureOffscreen() {
  const url = chrome.runtime.getURL('engine.html');
  if ((await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] })).length) return;
  creating ??= chrome.offscreen.createDocument({ url: 'engine.html', reasons: ['WORKERS'], justification: 'Run the local translation engine' })
    .finally(() => { creating = null; });
  await creating;
}

async function engineTranslate({ pair, texts }) {
  if (pair !== 'en-ar' || !Array.isArray(texts) || !texts.length || texts.length > 64 || !texts.every(t => typeof t === 'string' && t.length <= 10000)) return { error: 'request' };
  try {
    if (globalThis.ArabicEngine) return { results: await ArabicEngine.translate(pair, texts) };
    await ensureOffscreen();
    return await chrome.runtime.sendMessage({ scope: 'offscreen', pair, texts });
  } catch (error) { return { error: error?.code || 'engine' }; }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.scope === 'engine' && sender.id === chrome.runtime.id && message.action === 'translate' &&
      Number.isInteger(sender.tab?.id) && sender.frameId === 0 && /^https?:\/\//.test(sender.url)) {
    engineTranslate(message).then(respond);
    return true;
  }
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.scope !== 'service' || sender.id !== chrome.runtime.id) return;
  const options = sender.url === chrome.runtime.getURL('options.html');
  const popup = sender.url === chrome.runtime.getURL('popup.html');
  let reply;
  if ((popup || options) && message.action === 'settings') reply = locked(settings);
  else if (options && message.action === 'configure') reply = locked(() => configure(message));
  else if (popup && message.action === 'grant') reply = locked(() => grantDocument(message));
  else if (['batch', 'end'].includes(message.action)) reply = fromDocument(message, sender);
  else { respond(denied); return; }
  reply.then(respond, () => respond(denied));
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => { locked(() => revoke(tabId)).catch(() => {}); });
// pagehide normally ends the run. Also collect a stale grant if a renderer was discarded.
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== 'complete') return;
  locked(async () => {
    const key = grantKey(tabId);
    const grant = (await store.get(key))[key];
    if (!grant) return;
    const active = await chrome.tabs.sendMessage(tabId, { scope: 'reader', action: 'status', run: grant.run }, { frameId: 0 }).catch(() => null);
    if (active?.run !== grant.run) await revoke(tabId, grant);
  }).catch(() => {});
});
chrome.permissions.onRemoved.addListener(change => {
  if (change.origins?.length) locked(async () => { if (!await hasPermission()) await clearConfig(); }).catch(() => {});
});
