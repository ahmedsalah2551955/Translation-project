'use strict';
const enabled = document.getElementById('enabled');
const key = document.getElementById('key');
const feedback = document.getElementById('feedback');
const config = message => chrome.runtime.sendMessage({ scope: 'service', ...message });
let configured = false;
document.getElementById('firefoxNote').hidden = !navigator.userAgent.includes('Firefox/');

function show(saved) {
  configured = enabled.checked = saved.configured;
  key.value = '';
  key.placeholder = configured ? 'اترك الحقل فارغًا للاحتفاظ بالمفتاح الحالي' : '';
}

async function save(turnOn) {
  if (turnOn && !configured && !key.value.trim()) {
    feedback.textContent = 'أدخل مفتاح واجهة البرمجة أولًا.';
    key.focus();
    return;
  }
  try {
    // Request optional host access directly in the submit gesture.
    if (turnOn && !await chrome.permissions.request({ origins: ['https://translation.googleapis.com/*'] })) {
      feedback.textContent = 'لم يُمنح إذن الوصول إلى Google. لم تُفعّل الخدمة.';
      return;
    }
    const result = await config({ action: 'configure', enabled: turnOn, key: turnOn ? key.value.trim() : '' });
    if (result.error) throw new Error();
    show(result);
    feedback.textContent = configured ? 'حُفظ المفتاح لهذه الجلسة. ستُطلب موافقتك لكل مستند.' : 'مُسح المفتاح وأُلغيت أذونات الترجمة لجميع المستندات.';
  } catch { feedback.textContent = 'تعذّر حفظ الإعدادات. تحقّق من المفتاح وإذن الوصول وحاول مجددًا.'; }
}

document.getElementById('config').onsubmit = e => { e.preventDefault(); save(enabled.checked); };
document.getElementById('clear').onclick = () => save(false);
config({ action: 'settings' }).then(show);
