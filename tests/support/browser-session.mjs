// Chromium #541310282、#562403601：Windows 新配置下的自动填充初始化可能触发失败登录。
export function browserArgs(args, platform = process.platform) {
  if (platform !== 'win32') return args;
  const prefix = '--disable-features=';
  const disabled = new Set(['AutofillAiWalletPrivatePasses', 'AutofillAmbientAutofill']);
  const rest = [];
  for (const arg of args) {
    if (!arg.startsWith(prefix)) {
      rest.push(arg);
      continue;
    }
    for (const name of arg.slice(prefix.length).split(',')) {
      if (name.trim()) disabled.add(name.trim());
    }
  }
  return [prefix + [...disabled].join(','), ...rest];
}

// 同一轮测试只允许一次启动尝试，失败也复用原来的拒绝结果，不能循环冷启动。
export function browserSuite(start) {
  let instance;
  return async function openContext(t) {
    const browser = await (instance ??= start());
    const { browserContextId } = await browser.send('Target.createBrowserContext', {
      disposeOnDetach: true,
    });
    t.after(() => browser.send('Target.disposeBrowserContext', { browserContextId }));
    return async function openTab(url) {
      const { targetId } = await browser.send('Target.createTarget', { browserContextId, url });
      const { sessionId } = await browser.send('Target.attachToTarget', {
        targetId,
        flatten: true,
      });
      const page = browser.session(sessionId);
      await page.send('Page.enable');
      await page.send('Runtime.enable');
      return page;
    };
  };
}
