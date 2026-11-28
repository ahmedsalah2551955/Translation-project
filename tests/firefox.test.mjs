// Real Firefox run. Needs FIREFOX_BIN (Firefox 153+) and geckodriver on PATH or in GECKODRIVER_BIN.
// Without FIREFOX_BIN the whole file is skipped, so `npm test` still works on Chrome-only machines.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Builder } from 'selenium-webdriver';
import firefox from 'selenium-webdriver/firefox.js';

const enabled = !!process.env.FIREFOX_BIN;
const UUID = '11111111-2222-3333-4444-555555555555';
const GECKO_ID = 'arabic-page-translator@project2.local';
const extensionURL = `moz-extension://${UUID}`;
const files = new Map();
let temp, server, origin, driver;
let currentPage = null;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

before(async () => {
  if (!enabled) return;
  server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(files.get(req.url) || '<!doctype html><html><body></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  temp = await mkdtemp(join(process.env.TMPDIR || tmpdir(), 'arabic-reader-ff-'));
  const copy = join(temp, 'extension');
  await cp('extension', copy, { recursive: true });
  const manifest = JSON.parse(await readFile(join(copy, 'manifest.json')));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(join(copy, 'manifest.json'), JSON.stringify(manifest));
  for (const [file, mock] of [['providers.js', 'native'], ['background.js', 'google'], ['options.js', 'permission']]) {
    const prelude = await readFile(new URL(`./${mock}-mock.js`, import.meta.url), 'utf8');
    await writeFile(join(copy, file), prelude + '\n' + await readFile(join(copy, file), 'utf8'));
  }
  // The popup keeps its state in script-level `let` bindings. Expose them to the test (test copy only).
  await writeFile(join(copy, 'popup.js'), await readFile(join(copy, 'popup.js'), 'utf8') +
    '\nwindow.hook = { state: () => state, target: () => target, connect };\n');
  const options = new firefox.Options().addArguments('-headless').setBinary(process.env.FIREFOX_BIN)
    .setPreference('extensions.webextensions.uuids', JSON.stringify({ [GECKO_ID]: UUID }));
  const service = new firefox.ServiceBuilder(process.env.GECKODRIVER_BIN).addArguments('--allow-system-access');
  driver = await new Builder().forBrowser('firefox').setFirefoxOptions(options).setFirefoxService(service).build();
  await driver.installAddon(copy, true);
});

after(async () => {
  await driver?.quit();
  server?.close();
  if (temp) await rm(temp, { recursive: true, force: true });
});

// WebDriver cannot navigate to moz-extension: URLs, so the browser chrome opens them in a new tab.
async function openExtensionTab(path) {
  const known = new Set(await driver.getAllWindowHandles());
  await driver.setContext(firefox.Context.CHROME);
  await driver.executeScript('gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });', `${extensionURL}/${path}`);
  await driver.setContext(firefox.Context.CONTENT);
  await driver.wait(async () => (await driver.getAllWindowHandles()).length > known.size, 5000);
  const handle = (await driver.getAllWindowHandles()).find(h => !known.has(h));
  await driver.switchTo().window(handle);
  await driver.wait(async () => (await driver.getCurrentUrl()).startsWith(extensionURL) &&
    await driver.executeScript('return document.readyState === "complete" && typeof chrome !== "undefined"'), 8000);
  return handle;
}

// Hidden tabs do not run layout or observers, so keep the fixture page selected while the popup (a tab) is driven.
async function front() {
  await driver.setContext(firefox.Context.CHROME);
  await driver.executeScript('const tab = gBrowser.tabs.find(t => t.linkedBrowser.currentURI.spec === arguments[0]); if (tab) gBrowser.selectedTab = tab;', currentPage);
  await driver.setContext(firefox.Context.CONTENT);
}

async function closeTab(handle) {
  await driver.switchTo().window(handle);
  await driver.close();
  await driver.switchTo().window((await driver.getAllWindowHandles())[0]);
}

async function article(t, body, attributes = 'lang="fr"') {
  const path = `/article-${files.size}`;
  files.set(path, `<!doctype html><html ${attributes}><meta charset="utf-8"><body>${body}</body></html>`);
  await driver.switchTo().newWindow('tab');
  const handle = await driver.getWindowHandle();
  await driver.get(origin + path);
  currentPage = origin + path;
  t.after(() => closeTab(handle));
  return handle;
}

async function popup(t) {
  const ui = await openExtensionTab('popup.html');
  t.after(() => closeTab(ui));
  // The toolbar popup targets the active tab. This popup is a tab, so point it at the fixture page.
  // First let the popup's own automatic connection settle (it sees only its own tab and reports "blocked").
  await driver.wait(async () => !(await text('#status')).includes('الاتصال'), 8000).catch(() => {});
  const failure = await driver.executeAsyncScript(`const done = arguments[arguments.length - 1];
    chrome.tabs.query({ url: 'http://127.0.0.1/*' }).then(tabs => { window.hook.connect(tabs[0].id); done(); }, error => done(String(error)));`);
  assert.ok(!failure, failure);
  await front();
  await driver.wait(async () => { const status = await text('#status'); return !status.includes('الاتصال') && !status.includes('لا يمكن'); }, 8000);
  return ui;
}

const text = selector => driver.executeScript('return document.querySelector(arguments[0]).textContent', selector);
const click = selector => driver.executeScript('document.querySelector(arguments[0]).click()', selector);
const hidden = selector => driver.executeScript('return document.querySelector(arguments[0]).hidden', selector);
// Polls a condition over the popup state, evaluated inside the popup page.
async function until(condition, timeout = 12000) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await driver.executeScript(`return (${condition})(window.hook.state(), window.hook.target())`)) return;
    assert.ok(Date.now() < end, `timed out waiting for ${condition}`);
    await sleep(100);
  }
}
async function inPage(handle, script, ...args) {
  const current = await driver.getWindowHandle();
  await driver.switchTo().window(handle);
  try { return await driver.executeScript(script, ...args); } finally { await driver.switchTo().window(current); }
}
const message = payload => driver.executeAsyncScript('const done = arguments[arguments.length - 1]; chrome.runtime.sendMessage(arguments[0]).then(done);', payload);

test('the event page starts and the popup connects to a page', { skip: !enabled }, async t => {
  await article(t, '<p>Lisez cet article sur la bibliothèque municipale de la ville.</p>');
  await popup(t);
  assert.match(await text('#status'), /ابدأ الترجمة/);
  assert.equal(await driver.executeScript('return document.querySelector("#start").disabled'), false);
  assert.deepEqual(await message({ scope: 'service', action: 'settings' }), { configured: false });
});

test('local translator round trip restores the exact original HTML', { skip: !enabled }, async t => {
  const page = await article(t, '<p id="intro">  Lisez <a href="#fin">la suite</a> ici.\n</p><button>Enregistrer</button><pre>code</pre>');
  const initial = await inPage(page, 'return document.body.innerHTML');
  await popup(t);
  await click('#start');
  await until('s => s.translated > 0 && !s.pending');
  assert.match(await inPage(page, 'return document.querySelector("#intro").textContent'), /ترجمة/);
  assert.equal(await inPage(page, 'return document.querySelector("pre").textContent'), 'code');
  await click('#restore');
  await until('s => !s.run');
  assert.equal(await inPage(page, 'return document.body.innerHTML'), initial);
});

test('without a local translator the popup says so and points to the settings', { skip: !enabled }, async t => {
  const page = await article(t, '<p>Lisez cet article sur la bibliothèque municipale de la ville.</p>', 'data-native="absent" lang="fr"');
  const ui = await popup(t);
  await message({ fixtureGoogle: { reset: true } });
  await click('#start');
  await until('s => s.original > 0 && !s.pending');
  assert.match(await text('#status'), /الترجمة المحلية متاحة للإنجليزية فقط/);
  assert.equal(await hidden('#setup'), false);
  assert.equal(await hidden('#cloud'), true);
  assert.equal(await inPage(page, 'return document.querySelector("p").textContent.includes("ترجمة")'), false);
  assert.equal((await message({ fixtureGoogle: {} })).length, 0);
  const known = new Set(await driver.getAllWindowHandles());
  await click('#setupLink');
  await driver.wait(async () => (await driver.getAllWindowHandles()).length > known.size, 5000);
  const options = (await driver.getAllWindowHandles()).find(h => !known.has(h));
  t.after(() => closeTab(options));
  await driver.switchTo().window(options);
  await driver.wait(async () => (await driver.getCurrentUrl()) === `${extensionURL}/options.html`, 5000);
  assert.equal(await hidden('#firefoxNote'), false);
  await driver.switchTo().window(ui);
});

test('Google fallback works only after settings and per-document consent', { skip: !enabled }, async t => {
  const options = await openExtensionTab('options.html');
  t.after(() => closeTab(options));
  await message({ fixtureGoogle: { reset: true, mode: 'success', acceptPermission: true } });
  await driver.executeScript(`document.querySelector('#enabled').checked = true; document.querySelector('#key').value = 'fixture-key';`);
  await click('#save');
  await driver.wait(async () => (await text('#feedback')).includes('حُفظ'), 8000);
  const page = await article(t, '<p>Lisez cet article sur la bibliothèque municipale de la ville.</p>', 'data-native="absent" lang="fr"');
  await popup(t);
  await click('#start');
  await until('s => s.original > 0 && !s.pending');
  assert.equal(await hidden('#cloud'), false);
  assert.equal(await hidden('#setup'), true);
  assert.equal((await message({ fixtureGoogle: {} })).length, 0);
  await click('#allow');
  await until('s => s.translated > 0 && !s.pending');
  assert.match(await inPage(page, 'return document.querySelector("p").textContent'), /^سحابي /);
  const [call, ...rest] = await message({ fixtureGoogle: {} });
  assert.equal(rest.length, 0);
  assert.deepEqual([call.method, call.credentials, call.referrerPolicy, call.redirect], ['POST', 'omit', 'no-referrer', 'error']);
  assert.deepEqual(call.headers, { 'Content-Type': 'application/json', 'X-Goog-Api-Key': 'fixture-key' });
  assert.deepEqual(Object.keys(call.body).sort(), ['format', 'q', 'source', 'target']);
  assert.equal(call.body.source, 'fr');
  // A content script must not reach the key: session storage is not exposed to it.
  const reach = await driver.executeAsyncScript(`const done = arguments[arguments.length - 1];
    chrome.scripting.executeScript({ target: { tabId: window.hook.target().tabId }, func: () => typeof chrome.storage.session })
      .then(r => done(r[0].result));`);
  assert.equal(reach, 'undefined');
  await click('#restore');
  await until('s => !s.run');
  await driver.switchTo().window(options);
  await click('#clear');
  await driver.wait(async () => (await text('#feedback')).includes('مُسح'), 8000);
});

test('English is translated by the bundled engine in Firefox', { skip: !enabled }, async t => {
  const page = await article(t, '<p id="a">The library will be closed on Friday because of the holiday.</p>', 'data-native="absent" lang="en"');
  await popup(t);
  await click('#start');
  await driver.wait(async () => (await inPage(page, 'return document.querySelector("#a").lang')) === 'ar', 60000);
  assert.equal(await inPage(page, 'return document.querySelector("#a").textContent'), 'وسيتم إغلاق المكتبة يوم الجمعة بسبب العطلة.');
});
