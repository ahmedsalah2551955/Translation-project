// No test may reach the real service. The test API key and all inputs are fixtures.
self.googleFixture = { calls: [], mode: 'success', gates: [] };
const isGoogleOrigin = details => details.origins?.length === 1 && details.origins[0] === 'https://translation.googleapis.com/*';
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!message.fixturePermission || sender.url !== chrome.runtime.getURL('options.html')) return;
  const ok = isGoogleOrigin(message.fixturePermission) && googleFixture.acceptPermission;
  chrome.storage.session.set({ fixturePermission: ok }).then(() => reply(ok));
  return true;
});
chrome.permissions.contains = async details => isGoogleOrigin(details) && !!(await chrome.storage.session.get('fixturePermission')).fixturePermission;
chrome.permissions.remove = async () => { await chrome.storage.session.remove('fixturePermission'); return true; };
const realFetch = self.fetch.bind(self);
self.fetch = async (url, options) => {
  if (!options) return realFetch(url);
  const body = JSON.parse(options.body);
  googleFixture.calls.push({ url, body, headers: options.headers, credentials: options.credentials,
    referrerPolicy: options.referrerPolicy, method: options.method, redirect: options.redirect });
  const mode = googleFixture.mode;
  if (mode === 'network') throw new TypeError();
  if (mode === 'key') return Response.json({ error: { message: 'API key not valid' } }, { status: 400 });
  if (mode === 'quota') return Response.json({ error: { errors: [{ reason: 'dailyLimitExceeded' }] } }, { status: 403 });
  if (mode === 'slow') await new Promise(resolve => googleFixture.gates.push(resolve));
  const translations = body.q.map(text => ({ translatedText: `سحابي ${text}`, ...(!body.source && { detectedSourceLanguage: 'en' }) }));
  if (mode === 'count') translations.pop();
  return Response.json({ data: { translations } });
};
// Lets the Firefox test (which has no worker handle) read and steer the fixture from extension pages.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!message.fixtureGoogle || !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  const { reset, mode, acceptPermission } = message.fixtureGoogle;
  if (reset) googleFixture.calls = [];
  if (mode) googleFixture.mode = mode;
  if (acceptPermission !== undefined) googleFixture.acceptPermission = acceptPermission;
  reply(googleFixture.calls);
});
