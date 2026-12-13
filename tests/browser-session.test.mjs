import test from 'node:test';
import assert from 'node:assert/strict';
import { browserArgs, browserSuite } from './support/browser-session.mjs';

test('Windows 启动保护合并已有禁用项，其他平台保持原参数', () => {
  const flags = [
    '--headless=new',
    '--disable-features=Existing,AutofillAmbientAutofill',
    '--disable-features=Other,Existing',
    'about:blank',
  ];
  const required = '--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill';
  assert.deepEqual(browserArgs([], 'win32'), [required]);
  assert.deepEqual(browserArgs(flags, 'win32'), [
    required + ',Existing,Other',
    '--headless=new',
    'about:blank',
  ]);
  assert.equal(browserArgs(flags, 'linux'), flags);
  assert.equal(browserArgs(flags, 'darwin'), flags);
});

test('共享进程启动失败，后续用例不得冷启动重试', async (t) => {
  let launches = 0;
  const open = browserSuite(async () => {
    launches++;
    throw new Error('启动失败');
  });
  await assert.rejects(open(t), /启动失败/);
  await assert.rejects(open(t), /启动失败/);
  assert.equal(launches, 1);
});

test('标签初始化失败也销毁所属上下文，不重启主实例', async (t) => {
  let launches = 0;
  let contexts = 0;
  const disposed = [];
  const open = browserSuite(async () => {
    launches++;
    return {
      async send(method, params) {
        if (method === 'Target.createBrowserContext') return { browserContextId: ++contexts };
        if (method === 'Target.disposeBrowserContext')
          return disposed.push(params.browserContextId);
        throw new Error(`无法打开上下文 ${params.browserContextId}`);
      },
    };
  });
  for (const id of [1, 2]) {
    await t.test(`上下文 ${id}`, async (child) => {
      const tab = await open(child);
      await assert.rejects(tab('about:blank'), new RegExp(`无法打开上下文 ${id}`));
    });
    assert.equal(disposed.at(-1), id);
  }
  assert.equal(launches, 1);
});
