function showConnectivity() {
  const caption = document.getElementById('offline-status') ?? document.createElement('p');
  caption.id = 'offline-status';
  caption.setAttribute('role', 'status');
  caption.className = 'wrap source-note';
  caption.hidden = navigator.onLine;
  caption.textContent = '当前离线，显示本机缓存的索引。原站资料需要联网。';
  if (!caption.isConnected) document.querySelector('main')?.prepend(caption);
}
window.addEventListener('offline', showConnectivity);
window.addEventListener('online', showConnectivity);
showConnectivity();
const controls = document.querySelector('[data-offline]');
if (controls && 'serviceWorker' in navigator && 'caches' in window) {
  const scope = new URL('./', location.href);
  const sw = new URL('sw.js', scope);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  const text = document.createElement('span');
  text.setAttribute('role', 'status');
  controls.append(button, ' ', text);
  const current = async () => {
    const reg = await navigator.serviceWorker.getRegistration(scope.href);
    return reg?.scope === scope.href &&
      [reg.active, reg.waiting, reg.installing].some((w) => w?.scriptURL === sw.href)
      ? reg
      : null;
  };
  async function refresh() {
    const reg = await current();
    button.textContent = reg ? '关闭并清除离线缓存' : '启用离线书架';
    text.textContent = reg
      ? '将保留本站目录和浏览过的课程，原站文件仍需联网。'
      : '仅缓存本站资料索引，不下载第三方原件。';
  }
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const reg = await current();
      if (reg) {
        reg.active?.postMessage('disable');
        await reg.unregister();
        for (const key of await caches.keys())
          if (key.startsWith('yexi-' + scope.pathname + '-')) await caches.delete(key);
      } else {
        text.textContent = '正在准备离线目录…';
        const installed = await navigator.serviceWorker.register(sw.href, { scope: scope.href });
        const worker = installed.installing;
        if (worker)
          await new Promise((resolve, reject) =>
            worker.addEventListener('statechange', () => {
              if (worker.state === 'activated') resolve();
              else if (worker.state === 'redundant') reject(new Error('安装失败'));
            }),
          );
      }
      await refresh();
    } catch {
      text.textContent = '离线缓存操作失败，请检查浏览器权限和网络。';
    } finally {
      button.disabled = false;
    }
  });
  refresh().catch(() => (controls.hidden = true));
}
