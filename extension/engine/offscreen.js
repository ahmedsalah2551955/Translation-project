// Chrome and Edge: a service worker cannot start Workers, so the background asks this page to translate.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.scope !== 'offscreen' || sender.id !== chrome.runtime.id || sender.tab) return;
  ArabicEngine.translate(message.pair, message.texts).then(results => respond({ results }), error => respond({ error: error.code || 'engine' }));
  return true;
});
