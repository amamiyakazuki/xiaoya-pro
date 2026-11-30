(() => {
  'use strict';
  async function open(url) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const run = (await chrome.storage.session.get('xiaoyaRun')).xiaoyaRun;
    if (!globalThis.XiaoyaPanelAnswer?.busy() && !globalThis.XiaoyaPanelVideo?.busy() && globalThis.XiaoyaPanelModel.openTarget(tab, run) === 'same') await chrome.tabs.update(tab.id, { url });
    else await chrome.tabs.create({ url });
  }
  function row({ tag = 'li', className, buttonClass = '', checkbox, content, url, onError }) {
    const node = document.createElement(tag); node.className = `row ${className}`;
    const button = document.createElement('button'); button.type = 'button'; button.className = `open ${buttonClass}`;
    button.title = '在小雅平台查看';
    button.append(...content);
    button.addEventListener('click', () => { void open(url).catch(onError); });
    node.append(checkbox, button);
    return node;
  }
  globalThis.XiaoyaPanelItems = { open, row };
})();
