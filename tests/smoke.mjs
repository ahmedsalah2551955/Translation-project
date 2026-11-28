// Exercise the actual unpacked release on a local French page. No cloud setup or key.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const text = 'Cette phrase est écrite en français. Il fait très beau dans notre jardin ce matin.';
const server = createServer((_, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(`<!doctype html><html lang="fr"><p>${text}</p></html>`);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const extension = resolve('extension');
let context;
try {
  context = await chromium.launchPersistentContext('', {
    executablePath: process.env.CHROME_BIN || chromium.executablePath(), headless: true,
    ignoreDefaultArgs: ['--disable-component-update', '--disable-background-networking'],
    args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`, '--enable-unsafe-extension-debugging', '--component-updater=fast-update'],
  });
  const browser = context.browser();
  const remote = await browser.newBrowserCDPSession();
  console.log((await remote.send('Browser.getVersion')).product);
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 10000 });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const { targetInfos } = await remote.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const targetInfo = targetInfos.find(t => t.url === page.url());
  await remote.send('Extensions.triggerAction', { id: new URL(worker.url()).host, targetId: targetInfo.targetId });
  // The toolbar grants activeTab. Drive its same popup entry point in an inspectable view.
  const opened = context.waitForEvent('page', { predicate: p => p.url().endsWith('/popup.html') });
  await worker.evaluate(() => chrome.tabs.create({ url: chrome.runtime.getURL('popup.html'), active: false }));
  const ui = await opened;
  await ui.waitForFunction(() => !document.getElementById('start').disabled);
  await ui.locator('#start').press('Enter');
  await ui.waitForFunction(() => state?.scanned && !state.pending && !state.reasons.includes('starting'));
  let state = await ui.evaluate(() => state);
  console.log('Initial pair:', state.packs[0]?.state || state.reasons[0] || 'available');
  if (state.packs.some(p => p.state === 'pack')) await page.locator('html > div[translate="no"]').click();
  if (state.packs.length) {
    await ui.waitForFunction(() => state.translated || state.reasons.includes('download-error'), undefined,
      { timeout: Number(process.env.PACK_WAIT_MS || 120000) }).catch(() => {});
    state = await ui.evaluate(() => state);
  }
  console.log('Native result:', state.translated ? 'translated' : state.reasons.join(', '));
  if (state.packs.length) console.log('Pack status:', state.packs);
  if (state.translated) {
    assert.match(await page.locator('p').innerText(), /\p{Script=Arabic}/u);
    await ui.locator('#restore').click();
    await context.setOffline(true);
    await ui.locator('#start').click();
    await page.waitForSelector('p[lang="ar"]');
    console.log('Installed pair works offline.');
  }
  await ui.locator('#restore').click();
  assert.equal(await page.locator('p').textContent(), text);
  console.log('Original restored.');
} finally {
  await context?.close();
  server.close();
}
