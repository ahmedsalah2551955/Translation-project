import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const files = new Map();
let temp, server, origin, browser, worker, extensionURL;

before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/sample.pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.end('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF');
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(files.get(req.url) || '<!doctype html><html><body></body></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  const base = process.env.TMPDIR || tmpdir();
  await mkdir(base, { recursive: true });
  temp = await mkdtemp(join(base, 'arabic-reader-'));
  const copy = join(temp, 'extension');
  await cp('extension', copy, { recursive: true });
  const manifest = JSON.parse(await readFile(join(copy, 'manifest.json')));
  // A background test tab stands in for the toolbar popup. Grant only the fixture origin.
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(join(copy, 'manifest.json'), JSON.stringify(manifest));
  for (const [file, mock] of [['providers.js', 'native'], ['background.js', 'google'], ['options.js', 'permission']]) {
    const prelude = await readFile(new URL(`./${mock}-mock.js`, import.meta.url), 'utf8');
    await writeFile(join(copy, file), prelude + '\n' + await readFile(join(copy, file), 'utf8'));
  }
  browser = await chromium.launchPersistentContext(join(temp, 'profile'), {
    executablePath: process.env.CHROME_BIN || chromium.executablePath(), headless: true,
    args: [`--disable-extensions-except=${copy}`, `--load-extension=${copy}`, '--disable-background-timer-throttling'],
  });
  worker = browser.serviceWorkers()[0] || await browser.waitForEvent('serviceworker');
  extensionURL = worker.url().slice(0, worker.url().lastIndexOf('/'));
});

after(async () => {
  await browser?.close();
  server?.close();
  if (temp) await rm(temp, { recursive: true, force: true });
});

async function article(t, body, attributes = 'lang="fr"') {
  const path = `/article-${files.size}`;
  files.set(path, `<!doctype html><html ${attributes}><meta charset="utf-8"><body>${body}</body></html>`);
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(origin + path);
  return page;
}

async function popup(t, page) {
  await page.bringToFront();
  const opened = browser.waitForEvent('page', { predicate: p => p.url() === `${extensionURL}/popup.html` });
  await worker.evaluate(url => chrome.tabs.create({ url, active: false }), `${extensionURL}/popup.html`);
  const ui = await opened;
  t.after(() => ui.isClosed() || ui.close());
  await ui.waitForFunction(() => !document.querySelector('#status').textContent.includes('الاتصال'));
  return ui;
}

async function status(ui, condition) {
  await ui.waitForFunction(condition, undefined, { timeout: 12000 });
  return ui.evaluate(() => state);
}

async function fixture(tabId, action, extra) {
  return worker.evaluate(async ({ tabId, action, extra }) => {
    const [result] = await chrome.scripting.executeScript({ target: { tabId }, args: [action, extra ?? null], func: (action, extra) => {
      if (action === 'release') nativeFixture.gates.splice(0).forEach(release => release());
      if (action === 'message') return chrome.runtime.sendMessage({ scope: 'service', ...extra });
      return { checks: nativeFixture.checks, creates: nativeFixture.creates, calls: nativeFixture.calls, destroyed: nativeFixture.destroyed };
    } });
    return result.result;
  }, { tabId, action, extra });
}

async function requests() { return worker.evaluate(() => googleFixture.calls); }

test('French round trip preserves nodes, handlers, focus, values, whitespace and exact attributes', async t => {
  const page = await article(t, `<p dir="" id="intro">  Lisez <a href="#fin" title="Le chapitre suivant">la suite</a> ici.\n</p>
    <ol><li id="fin">Dernier chapitre</li></ol><label>Votre nom<input id="draft"></label>
    <button aria-label="Enregistrer">Enregistrer</button><select><option>valeur soumise</option></select>
    <pre>texte de programme</pre><span translate="no">Ne pas traduire</span>`);
  const initial = await page.locator('body').innerHTML();
  await page.locator('#draft').fill('brouillon');
  await page.evaluate(() => {
    window.link = document.querySelector('a');
    link.onclick = e => { e.preventDefault(); window.followed = true; };
  });
  const ui = await popup(t, page);
  assert.equal(await page.locator('body').innerHTML(), initial);
  await browser.setOffline(true);
  t.after(() => browser.setOffline(false));
  await ui.locator('#start').press('Enter');
  await page.waitForSelector('#intro[dir="rtl"][lang="ar"]');
  await page.waitForFunction(() => document.querySelector('button').getAttribute('aria-label').includes('ترجمة'));
  assert.equal(await page.locator('select').inputValue(), 'valeur soumise');
  assert.equal(await page.locator('#draft').inputValue(), 'brouillon');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'draft');
  assert.equal(await page.locator('pre').textContent(), 'texte de programme');
  assert.equal(await page.evaluate(() => { link.click(); return followed && link === document.querySelector('a'); }), true);
  await ui.locator('#restore').press('Enter');
  await page.waitForFunction(() => document.querySelector('#intro').getAttribute('dir') === '');
  assert.equal(await page.locator('body').innerHTML(), initial);
  assert.equal(await page.locator('#draft').inputValue(), 'brouillon');
  assert.equal((await requests()).length, 0);
});

test('mixed page detects passages independently, reuses handles and keeps unsupported passages', async t => {
  const page = await article(t, `<p>This article was written in English and discusses how readers use a library.</p>
    <p>هذا نص عربي يتحدث عن القراءة في المكتبة العامة وعن الكتب المفيدة للأطفال.</p>
    <p lang="ja">日本語の段落です。今日は公園に行って、家族と一緒に時間を過ごしました。</p>
    <p>این یک متن فارسی است که درباره خواندن کتاب در کتابخانه و زندگی روزانه نوشته شده است.</p>
    <button>Read</button><button>Read</button>`, 'lang="en" data-unsupported="ja"');
  const original = await page.locator('p').allTextContents();
  const ui = await popup(t, page);
  await ui.locator('#start').click();
  const result = await status(ui, () => state.scanned && !state.pending && state.translated >= 4);
  assert.deepEqual(result.languages.sort(), ['ar', 'en', 'fa', 'ja']);
  assert.equal(result.arabic, 1);
  assert.equal(result.original, 1);
  assert.match(await ui.locator('#status').innerText(), /لغات متعددة/);
  const after = await page.locator('p').allTextContents();
  assert.deepEqual(after.slice(1, 3), original.slice(1, 3));
  assert.match(after[3], /ترجمة/);
  const native = await fixture(await ui.evaluate(() => target.tabId), 'inspect');
  assert.equal(native.creates.filter(pair => pair.sourceLanguage === 'en').length, 1);
  assert.equal(native.calls.filter(c => c.text === 'Read').length, 1);
  assert.ok(native.checks.every(pair => pair.targetLanguage === 'ar'));
});

test('visible runs go first, and direction changes stay local and respect later author edits', async t => {
  const page = await article(t, `<p style="position:absolute;top:200vh">Hors écran</p>
    <div style="display:grid" id="grid"><p dir="" id="visible">Texte à lire</p></div>
    <table><tbody><tr><td>Une cellule</td></tr></tbody></table><label>Courriel<input value="draft"></label>`);
  const ui = await popup(t, page);
  await ui.locator('#start').click();
  await status(ui, () => state.translated === 4);
  const native = await fixture(await ui.evaluate(() => target.tabId), 'inspect');
  assert.equal(native.calls.at(-1).text, 'Hors écran');
  assert.equal(await page.locator('td').getAttribute('dir'), 'rtl');
  assert.equal(await page.locator('html[dir], #grid[dir], table[dir], input[dir]').count(), 0);
  await page.evaluate(() => {
    const p = document.getElementById('visible');
    p.dir = 'ltr';
    document.querySelector('td').firstChild.data = 'Prix actualisé';
  });
  await page.waitForFunction(() => document.querySelector('td').textContent === 'ترجمة Prix actualisé');
  await ui.locator('#restore').click();
  assert.equal(await page.locator('td').textContent(), 'Prix actualisé');
  assert.equal(await page.locator('#visible').getAttribute('dir'), 'ltr');
  assert.equal(await page.locator('#visible').getAttribute('lang'), null);
});

test('live site edits, slow replies, Restore and a second tab stay independent', async t => {
  const page = await article(t, '<h1>Retard ancien</h1><p>Texte fixe</p>', 'lang="fr" data-delay="Retard"');
  let ui = await popup(t, page);
  await ui.locator('#start').click();
  const tabId = await ui.evaluate(() => target.tabId);
  await page.waitForSelector('p[dir="rtl"]');
  await ui.close();
  await page.evaluate(() => {
    document.querySelector('h1').firstChild.data = 'Nouveau titre';
    const p = document.createElement('p'); p.textContent = 'Nouveau paragraphe'; document.body.append(p);
  });
  await page.waitForFunction(() => document.querySelector('h1').lang === 'ar' && document.body.lastChild.lang === 'ar');
  await fixture(tabId, 'release');
  ui = await popup(t, page);
  await status(ui, () => state.translated === 3);
  assert.match(await page.locator('h1').textContent(), /Nouveau titre/);
  await page.evaluate(() => { document.querySelector('h1').firstChild.data = 'Retard du site'; });
  await status(ui, () => state.pending === 1 && state.translated === 2);
  await ui.locator('#restore').click();
  await page.evaluate(() => { delete document.documentElement.dataset.delay; });
  await ui.locator('#start').click();
  await status(ui, () => state.translated === 3);
  await fixture(tabId, 'release');
  const other = await browser.newPage(); t.after(() => other.close());
  await other.goto(page.url());
  const second = await popup(t, other);
  assert.equal(await second.locator('#restore').isDisabled(), true);
  await second.locator('#start').click();
  await other.waitForSelector('p[lang="ar"]');
  await ui.locator('#restore').click();
  assert.equal(await page.locator('h1').textContent(), 'Retard du site');
  assert.match(await other.locator('p').textContent(), /ترجمة/);
  await page.evaluate(() => { document.body.lastChild.firstChild.data = 'Après la restauration'; });
  assert.equal(await page.locator('p').last().getAttribute('lang'), null);
});

test('open shadow roots, readable frames and newly revealed content; excluded regions stay untouched', async t => {
  const page = await article(t, `<div id="open"></div><div id="closed"></div><div id="late"></div>
    <iframe srcdoc="<html lang='fr'><p>Dans le cadre</p></html>"></iframe>
    <iframe id="foreign" src="${origin.replace('127.0.0.1', 'localhost')}/foreign"></iframe>
    <p id="reveal" style="display:none">Caché puis visible</p><img alt="Une montagne" width="40" height="30">
    <div contenteditable>Un brouillon</div><p class="notranslate">Ignoré</p><p>https://example.org/test</p>
    <p style="white-space:pre-wrap">Du code</p><textarea>Valeur initiale</textarea><span hidden title="Privé">Privé</span>`);
  await page.evaluate(() => {
    for (const mode of ['open', 'closed']) {
      const root = document.getElementById(mode).attachShadow({ mode });
      root.innerHTML = '<p lang="fr">Au jardin</p>';
      if (mode === 'closed') window.closedTree = root;
    }
  });
  const ui = await popup(t, page);
  await ui.locator('#start').click();
  await status(ui, () => state.translated === 3 && !state.pending);
  assert.equal(await page.evaluate(() => closedTree.textContent), 'Au jardin');
  assert.equal(await page.frameLocator('iframe').first().locator('p').getAttribute('lang'), 'ar');
  await page.evaluate(() => {
    document.getElementById('reveal').style.display = '';
    document.getElementById('late').attachShadow({ mode: 'open' }).innerHTML = '<p>Ombre tardive</p>';
    document.getElementById('open').shadowRoot.querySelector('p').firstChild.data = 'Texte modifié';
  });
  await status(ui, () => state.translated === 5 && !state.pending);
  assert.equal(await page.locator('#reveal').getAttribute('dir'), 'rtl');
  assert.match(await page.locator('#open p').textContent(), /Texte modifié/);
  await ui.locator('#restore').click();
  assert.equal(await page.locator('#open p').textContent(), 'Texte modifié');
  assert.equal(await page.locator('img').getAttribute('alt'), 'Une montagne');
});

test('first-use pack needs a trusted page click and continues after popup closes', async t => {
  const page = await article(t, '<p>Dans la bibliothèque</p>', 'lang="fr" data-native="downloadable" data-fail-pack="1"');
  const ui = await popup(t, page);
  await ui.locator('#start').click();
  await status(ui, () => state.packs?.some(p => p.state === 'pack'));
  const tabId = await ui.evaluate(() => target.tabId);
  assert.equal((await fixture(tabId, 'inspect')).creates.length, 0);
  const prompt = page.locator('html > div[translate="no"]');
  await prompt.click();
  await status(ui, () => state.reasons.includes('download-error'));
  await page.evaluate(() => { delete document.documentElement.dataset.failPack; });
  await prompt.click();
  await status(ui, () => state.packs[0]?.progress === 50);
  assert.match(await ui.locator('#packStatus').innerText(), /٪/);
  await ui.close();
  const native = await fixture(tabId, 'release');
  assert.ok(native.creates.every(pair => pair.activation));
  await page.waitForSelector('p[lang="ar"]');
  assert.equal(await prompt.count(), 0);
});

test('blocked, already Arabic and no eligible text have distinct statuses', async t => {
  for (const [body, lang, expected] of [['<p>هذا نص عربي واضح للقراءة.</p>', 'ar', 'بالعربية بالفعل'], ['<img width="20" height="20">', 'fr', 'لا يوجد نص']]) {
    const page = await article(t, body, `lang="${lang}"`);
    const ui = await popup(t, page);
    await ui.locator('#start').click();
    await status(ui, () => state.scanned && !state.pending);
    assert.ok((await ui.locator('#status').innerText()).includes(expected));
  }
  const restricted = await browser.newPage(); t.after(() => restricted.close());
  for (const url of ['chrome://version', `${origin}/sample.pdf`]) {
    await restricted.goto(url);
    const ui = await popup(t, restricted);
    assert.equal(await ui.locator('#start').isDisabled(), true);
    assert.match(await ui.locator('#status').innerText(), /لا يمكن ترجمة/);
    await ui.close();
  }
  assert.equal((await requests()).length, 0);
});

async function cloudSettings(t, testDenial = false) {
  const options = await browser.newPage();
  t.after(async () => {
    await options.locator('#clear').click();
    await options.waitForFunction(() => !document.querySelector('#enabled').checked);
    await options.close();
  });
  await worker.evaluate(() => { googleFixture.calls = []; googleFixture.mode = 'success'; googleFixture.acceptPermission = true; });
  await options.goto(`${extensionURL}/options.html`);
  await options.locator('#enabled').check();
  await options.locator('#key').fill('fixture-key');
  if (testDenial) {
    await worker.evaluate(() => { googleFixture.acceptPermission = false; });
    await options.locator('#save').click();
    await options.waitForFunction(() => document.querySelector('#feedback').textContent.includes('لم يُمنح'));
    assert.deepEqual(await worker.evaluate(() => chrome.storage.session.get('googleKey')), {});
    await worker.evaluate(() => { googleFixture.acceptPermission = true; });
  }
  await options.locator('#save').click();
  await options.waitForFunction(() => document.querySelector('#feedback').textContent.includes('حُفظ'));
  assert.equal(await options.locator('#key').inputValue(), '');
  return options;
}

test('cloud requires document consent, groups eligible plain text and respects both Unicode batch limits', async t => {
  await cloudSettings(t, true);
  const items = Array.from({ length: 180 }, (_, i) => `<li>Chapitre ${i}</li>`).join('');
  const long = 'Première phrase. ' + '🐋'.repeat(6000) + ' Fin.';
  const page = await article(t, `<ol>${items}</ol><p>${long}</p><button lang="de">Lesen</button>
    <iframe srcdoc="<p>xy</p>"></iframe><input value="SECRET"><textarea>SECRET</textarea>
    <span hidden title="SECRET">SECRET</span><div translate="no">SECRET</div><pre>SECRET</pre><select><option>SECRET</option></select>`,
    'data-native="absent" lang="fr"');
  const ui = await popup(t, page);
  assert.equal((await requests()).length, 0);
  await ui.locator('#start').click();
  await status(ui, () => state.original === 183 && !state.pending);
  assert.match(await ui.locator('#status').innerText(), /الترجمة المحلية متاحة للإنجليزية فقط/);
  await ui.locator('#decline').click();
  await status(ui, () => state.declined);
  assert.equal((await requests()).length, 0);
  await ui.locator('#allow').click();
  await status(ui, () => state.translated === 183);
  const calls = await requests();
  assert.ok(calls.some(c => c.body.q.length === 128));
  assert.ok(calls.some(c => !('source' in c.body) && c.body.q.includes('xy')));
  assert.ok(calls.some(c => c.body.source === 'de' && c.body.q.includes('Lesen')));
  for (const c of calls) {
    assert.equal(c.url, 'https://translation.googleapis.com/language/translate/v2');
    assert.deepEqual([c.method, c.credentials, c.referrerPolicy, c.redirect], ['POST', 'omit', 'no-referrer', 'error']);
    assert.deepEqual(c.headers, { 'Content-Type': 'application/json', 'X-Goog-Api-Key': 'fixture-key' });
    assert.deepEqual(Object.keys(c.body).sort(), (c.body.source ? ['format', 'q', 'source', 'target'] : ['format', 'q', 'target']));
    assert.equal(c.body.format, 'text'); assert.equal(c.body.target, 'ar');
    assert.ok(c.body.q.length <= 128 && c.body.q.reduce((n, s) => n + [...s].length, 0) <= 5000);
    assert.ok(c.body.q.every(s => s.isWellFormed() && !s.includes('SECRET')));
  }
  assert.equal(await page.locator('li').nth(90).textContent(), 'سحابي Chapitre 90');
  assert.equal((await page.locator('p').textContent()).replaceAll('سحابي ', ''), long);
  const tabId = await ui.evaluate(() => target.tabId), run = await ui.evaluate(() => state.run);
  assert.equal((await fixture(tabId, 'message', { action: 'batch', run, q: ['x'.repeat(5001)] })).error, 'request');
  assert.equal((await fixture(tabId, 'message', { action: 'batch', run: run + 'old', q: ['unused'] })).error, 'permission');
  assert.equal((await fixture(tabId, 'message', { action: 'settings' })).error, 'permission');
  const before = calls.length;
  await ui.close();
  await page.evaluate(() => { const p = document.createElement('p'); p.textContent = 'Une autre page'; document.body.append(p); });
  await page.waitForFunction(() => document.body.lastChild.textContent === 'سحابي Une autre page');
  assert.equal((await requests()).length, before + 1);
  await page.reload();
  const fresh = await popup(t, page);
  assert.equal(await fresh.locator('#restore').isDisabled(), true);
  await fresh.locator('#start').click();
  await status(fresh, () => state.original === 183 && !state.pending);
  assert.equal(await fresh.evaluate(() => state.allowed), false);
  assert.equal((await requests()).length, before + 1);
});

test('cloud errors pause requests, preserve completed text and retry only unfinished passages', async t => {
  await cloudSettings(t);
  const page = await article(t, '<p>Un premier passage</p>', 'data-native="absent" lang="fr"');
  const ui = await popup(t, page);
  await ui.locator('#start').click();
  await ui.locator('#allow').click();
  await status(ui, () => state.translated === 1);
  await worker.evaluate(() => { googleFixture.mode = 'quota'; });
  await page.evaluate(() => { const p = document.createElement('p'); p.textContent = 'Un autre passage'; document.body.append(p); });
  for (const [code, next] of [['quota', 'key'], ['key', 'network'], ['network', 'count'], ['response', 'success']]) {
    await status(ui, () => !!state.error);
    assert.equal(await ui.evaluate(() => state.error), code);
    assert.equal(await page.locator('p').last().textContent(), 'Un autre passage');
    assert.equal(await ui.evaluate(() => state.translated), 1);
    await worker.evaluate(mode => { googleFixture.mode = mode; }, next);
    await ui.locator('#retry').click();
    if (next !== 'success') await ui.waitForFunction(previous => state.error && state.error !== previous, code);
  }
  await status(ui, () => state.translated === 2);
  const calls = await requests();
  assert.equal(calls.length, 6);
  assert.ok(calls.slice(1).every(c => JSON.stringify(c.body.q) === '["Un autre passage"]'));
});

test('Restore and disabling Google invalidate grants and in-flight answers', async t => {
  const options = await cloudSettings(t);
  const page = await article(t, '<p>Une phrase privée</p>', 'data-native="absent" lang="fr"');
  const ui = await popup(t, page);
  await ui.locator('#start').click();
  await worker.evaluate(() => { googleFixture.mode = 'slow'; });
  await ui.locator('#allow').click();
  await status(ui, () => state.allowed);
  // A repeated approval must not abort and resubmit an already billable request.
  assert.equal((await ui.evaluate(() => service('grant', { ...target, run: state.run }))).granted, true);
  const other = await article(t, '<p>Autre document</p>', 'data-native="absent" lang="fr"');
  const otherUI = await popup(t, other);
  await otherUI.locator('#start').click();
  await status(otherUI, () => state.original === 1);
  const run = await ui.evaluate(() => state.run);
  assert.equal((await fixture(await otherUI.evaluate(() => target.tabId), 'message', { action: 'batch', run, q: ['other'] })).error, 'permission');
  await ui.locator('#restore').click();
  await ui.locator('#start').click();
  await status(ui, () => state.original === 1 && !state.allowed);
  await worker.evaluate(() => { googleFixture.gates.splice(0).forEach(done => done()); });
  assert.equal(await page.locator('p').textContent(), 'Une phrase privée');
  await ui.locator('#allow').click();
  await status(ui, () => state.allowed);
  await options.locator('#clear').click();
  await status(ui, () => !state.allowed && !configured);
  await worker.evaluate(() => { googleFixture.gates.splice(0).forEach(done => done()); });
  assert.equal(await page.locator('p').textContent(), 'Une phrase privée');
  assert.equal((await requests()).length, 2);
  const saved = await worker.evaluate(() => chrome.storage.session.get(null));
  assert.equal(Object.keys(saved).some(key => key === 'googleKey' || key.startsWith('grant:')), false);
});

test('a suspended service worker can resume an existing grant without reopening the popup', async t => {
  await cloudSettings(t);
  const page = await article(t, '<p>Avant la suspension</p>', 'data-native="absent" lang="fr"');
  const ui = await popup(t, page);
  await ui.locator('#start').click();
  await ui.locator('#allow').click();
  await status(ui, () => state.translated === 1);
  await ui.close();
  const remote = await browser.browser().newBrowserCDPSession();
  const { targetInfos } = await remote.send('Target.getTargets');
  const target = targetInfos.find(info => info.type === 'service_worker' && info.url === worker.url());
  await remote.send('Target.closeTarget', { targetId: target.targetId });
  await remote.detach();
  await page.evaluate(() => { const p = document.createElement('p'); p.textContent = 'Après la suspension'; document.body.append(p); });
  await page.waitForFunction(() => document.body.lastChild.textContent === 'سحابي Après la suspension');
  worker = browser.serviceWorkers().find(w => w.url().startsWith(extensionURL));
  assert.ok(worker);
  assert.deepEqual((await requests()).map(call => call.body.q), [['Après la suspension']]);
});

test('English is translated by the bundled engine when the browser has no translator', async t => {
  const page = await article(t, '<p id="a">The library will be closed on Friday because of the holiday.</p><p id="b">Please read the instructions carefully before you start the exam.</p>',
    'data-native="absent" lang="en"');
  const ui = await popup(t, page);
  await ui.locator('#start').click();
  await page.waitForFunction(() => document.querySelector('#a').lang === 'ar', null, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelector('#b').lang === 'ar', null, { timeout: 60000 });
  assert.equal(await page.locator('#a').textContent(), 'وسيتم إغلاق المكتبة يوم الجمعة بسبب العطلة.');
  assert.equal(await page.locator('#b').textContent(), 'يرجى قراءة التعليمات بعناية قبل بدء الامتحان.');
});
