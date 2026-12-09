// Toolbar button (or Alt+Shift+V) asks the page to flip Vim on/off for its site.
chrome.action.onClicked.addListener((tab) => {
  if (tab && tab.id != null) {
    chrome.tabs.sendMessage(tab.id, { type: 'toggle' }).catch(() => {});
  }
});

// The page reports its state so the toolbar badge can show "ON".
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg && msg.type === 'state' && sender.tab) {
    chrome.action.setBadgeBackgroundColor({ tabId: sender.tab.id, color: '#2e7d32' });
    chrome.action.setBadgeText({ tabId: sender.tab.id, text: msg.enabled ? 'ON' : '' });
  }
});
