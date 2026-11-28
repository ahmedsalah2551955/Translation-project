// Headless browsers don't have an interactive optional-host permission dialog.
chrome.permissions.request = details => chrome.runtime.sendMessage({ fixturePermission: details });
