'use strict';
const byId = id => document.getElementById(id);
const names = new Intl.DisplayNames(['ar'], { type: 'language' });
const number = new Intl.NumberFormat('ar');
const languageName = lang => lang === 'und' ? 'غير معروفة' : names.of(lang);
let target, state, polling, configured = false, revision = 0;
const isFirefox = navigator.userAgent.includes('Firefox/');
const service = (action, extra) => chrome.runtime.sendMessage({ scope: 'service', action, ...extra });

function setText(id, text) {
  if (byId(id).textContent !== text) byId(id).textContent = text;
}

const explanations = {
  absent: isFirefox ? 'Firefox لا يوفّر مترجمًا محليًا لهذه الإضافة، فلا تُترجم الصفحة داخل الجهاز.'
    : 'المترجم المحلي غير متاح في هذا المتصفح أو السياق.',
  unsupported: 'لا يدعم المتصفح ترجمة بعض اللغات إلى العربية.',
  unknown: 'تعذّر تحديد لغة بعض المقاطع.',
  'local-error': 'تعذّرت ترجمة بعض المقاطع محليًا.',
  'download-error': 'فشل تنزيل حزمة اللغة. يمكنك إعادة المحاولة من الصفحة.',
  key: 'رفضت Google المفتاح أو إعدادات المشروع. تحقّق من المفتاح والفوترة وتفعيل الخدمة.',
  quota: 'نفدت حصة الترجمة أو بَلغتَ حدّ الطلبات لدى Google.',
  network: 'تعذّر الاتصال بخدمة Google. تحقق من الشبكة ثم أعد المحاولة.',
  response: 'لم تُرجع Google ترجمة صالحة لكل المقاطع في الدفعة.',
  provider: 'رفضت Google طلب الترجمة.',
  permission: 'لا يوجد إذن صالح لإرسال النص إلى Google. تحقّق من الإعدادات.'
};

function render(next) {
  state = next;
  byId('start').disabled = !!next.run || !!next.blocked;
  byId('restore').disabled = !next.run;
  const lines = [];
  if (next.blocked) lines.push('لا يمكن ترجمة هذه الصفحة. افتح صفحة ويب عادية خارج المتجر أو عارض PDF.');
  else if (!next.run) lines.push('ابدأ الترجمة لقراءة هذه الصفحة بالعربية.');
  else {
    const known = next.languages.filter(lang => lang !== 'und');
    if (next.languages.length) lines.push('لغة النص: ' + (known.length > 1 ? 'لغات متعددة' : languageName(known[0] || 'und')));
    if (!next.scanned && !next.translated) lines.push('جارٍ فحص النص الظاهر…');
    else if (!next.pending && !next.translated && !next.original) {
      lines.push(next.arabic ? 'النص المتاح بالعربية بالفعل.' : 'لا يوجد نص ظاهر مؤهل للترجمة.');
    } else {
      lines.push(`تمت ترجمة ${number.format(next.translated)} مقطع. قيد المعالجة: ${number.format(next.pending)}. بقي بالنص الأصلي: ${number.format(next.original)}.`);
    }
    for (const reason of next.reasons) if (explanations[reason]) lines.push(explanations[reason]);
    if (next.error) lines.push(explanations[next.error] || 'تعذّرت ترجمة الدفعة.');
    else if (next.declined) lines.push('لم تسمح بإرسال النص إلى Google لهذا المستند.');
    else if (next.allowed) lines.push('الترجمة الاحتياطية مسموحة لهذا المستند.');
  }
  setText('status', lines.join('\n'));
  const packs = (next.packs || []).map(p => `${languageName(p.lang)}: ` + (p.state === 'pack' ? 'اختر زر تنزيل الحزمة داخل الصفحة.' :
    p.state === 'download-error' ? 'تعذّر التنزيل.' : `جارٍ التنزيل${p.progress == null ? '…' : ' — ' + number.format(p.progress) + '٪'}`));
  byId('downloads').hidden = !packs.length;
  setText('packStatus', packs.join('\n'));
  byId('cloud').hidden = !(configured && next.fallback && !next.allowed);
  // With no local translator the only route is Google. Point to the settings instead of a dead end.
  byId('setup').hidden = !(next.run && !configured && next.fallback && next.reasons?.includes('absent'));
  byId('decline').hidden = !!next.declined;
  byId('retry').hidden = !(next.error && next.allowed || next.reasons?.includes('local-error'));
}

function send(action, extra) {
  return chrome.tabs.sendMessage(target.tabId, { scope: 'reader', action, ...extra }, { documentId: target.documentId });
}

async function command(action) {
  revision++;
  setText('notice', '');
  try {
    const next = await send(action, { run: state.run });
    if (!next.stale) render(next);
  } catch { connect(target.tabId); }
}

function disconnected() {
  revision++;
  clearInterval(polling);
  render({ blocked: true });
}

async function connect(tabId) {
  clearInterval(polling);
  const connecting = ++revision;
  try {
    const tab = tabId == null ? (await chrome.tabs.query({ active: true, currentWindow: true }))[0] : await chrome.tabs.get(tabId);
    const url = new URL(tab.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.hostname === 'chromewebstore.google.com' || url.hostname === 'addons.mozilla.org' ||
        (url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore')) ||
        (url.hostname === 'microsoftedge.microsoft.com' && url.pathname.startsWith('/addons'))) return disconnected();
    const [injection] = await chrome.scripting.executeScript({ target: { tabId: tab.id, frameIds: [0] },
      files: ['dom.js', 'providers.js', 'cloud.js', 'content.js'] });
    if (connecting !== revision) return;
    target = { tabId: tab.id, documentId: injection.documentId };
    configured = (await service('settings')).configured;
    render(await send('status'));
    polling = setInterval(async () => {
      const seen = revision;
      try {
        const [next, settings] = await Promise.all([send('status'), service('settings')]);
        if (seen === revision) { configured = settings.configured; render(next); }
      } catch { if (seen === revision) connect(tab.id); }
    }, 650);
  } catch { disconnected(); }
}

byId('start').onclick = () => command('start');
byId('restore').onclick = () => command('restore');
byId('retry').onclick = () => command('retry');
byId('decline').onclick = () => command('decline');
byId('allow').onclick = async () => {
  const run = state.run;
  try {
    const result = await service('grant', { ...target, run });
    if (state.run === run) {
      setText('notice', result.granted ? '' : explanations.permission);
      render(await send('status'));
    }
  } catch { disconnected(); }
};
byId('settings').onclick = e => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
byId('setupLink').onclick = byId('settings').onclick;
connect();
