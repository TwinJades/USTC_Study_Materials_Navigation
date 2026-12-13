/**
 * 发布闸门回归：`scripts/lib/monitor-smoke.mjs` 与 `scripts/sync-vlab.sh`。
 *
 * 冒烟检查用进程内静态服务器按真实 URL 约定提供最小 dist；部署脚本用沙箱（假上游仓库、
 * 假 npm / systemctl / curl，真实的脚本、git 与冒烟检查）验证失败时恢复旧版本。
 * 部署脚本依赖 flock、符号链接 current 与 `mv -T`，只在 Linux 上运行。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream, statSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assetReferences, parseSmokeArgs, runSmokeChecks } from '../scripts/lib/monitor-smoke.mjs';
import { courseDataPath } from '../site/assets/search.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUS_CODE = 'PHYS1008B+';
const SMOKE_INDEX_MARKER = '冒烟检查首页';
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

/* ------------------------------------------------------------------ */
/* 最小 dist 与静态服务器                                              */
/* ------------------------------------------------------------------ */

function smokeSiteIndex() {
  return {
    schema_version: 1,
    counts: { courses: 3, with_resources: 1, without_resources: 2, resources: 1 },
    courses: [
      { code: 'MATH1001', name: '数学分析', has_resources: true },
      { code: 'EMPTY1', name: '暂无资料', has_resources: false },
      { code: PLUS_CODE, name: '大学物理实验', has_resources: false },
    ],
  };
}

/** 写一份结构与正式构建一致的最小 dist；mutate 可按需破坏其中一项。 */
async function writeSmokeDist(dist, { mutate = async () => {} } = {}) {
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  await mkdir(path.join(dist, 'assets'), { recursive: true });
  await mkdir(path.join(dist, 'data', 'site', 'courses'), { recursive: true });
  await mkdir(path.join(dist, 'data', 'agent', 'courses'), { recursive: true });
  await writeFile(
    path.join(dist, 'index.html'),
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${SMOKE_INDEX_MARKER}</title>` +
      '<link rel="stylesheet" href="assets/style.css" />' +
      '<script type="module" src="assets/app.mjs"></script>' +
      '<img src="assets/logo.png" alt="" /><a href="https://example.org/x.mjs">外站</a>' +
      `<p>${SMOKE_INDEX_MARKER}</p></html>`,
  );
  await writeFile(
    path.join(dist, 'course.html'),
    '<!doctype html><html lang="zh-CN"><title>课程</title><script type="module" src="assets/app.mjs"></script></html>',
  );
  await writeFile(path.join(dist, 'assets', 'style.css'), 'body{color:#111}\n');
  await writeFile(path.join(dist, 'assets', 'app.mjs'), 'export const ready = true;\n');
  await writeFile(path.join(dist, 'data', 'site', 'index.json'), json(smokeSiteIndex()));

  const siteCourse = (code, hasResources) =>
    json({
      schema_version: 1,
      course: { code, has_resources: hasResources, resources: hasResources ? [{ id: 'r1' }] : [] },
    });
  // 站点详情文件名走正式约定，避免测试把改名误判为缺失。
  for (const course of smokeSiteIndex().courses) {
    await writeFile(
      path.join(dist, courseDataPath(course.code)),
      siteCourse(course.code, course.has_resources),
    );
  }
  await writeFile(
    path.join(dist, 'data', 'agent', 'index.json'),
    json({ schema_version: 1, courses: smokeSiteIndex().courses }),
  );
  await writeFile(
    path.join(dist, 'data', 'agent', 'course-counts.json'),
    json({ schema_version: 1, counts: { MATH1001: 1 } }),
  );
  await writeFile(
    path.join(dist, 'data', 'agent', 'courses', 'MATH1001.json'),
    json({ schema_version: 1, code: 'MATH1001', has_resources: true, resources: [{ id: 'r1' }] }),
  );
  await writeFile(
    path.join(dist, 'data', 'agent', 'courses', `${encodeURIComponent(PLUS_CODE)}.json`),
    json({ schema_version: 1, code: PLUS_CODE, has_resources: false, resources: [] }),
  );
  await mutate(dist);
}

async function startStaticServer(dist) {
  const server = http.createServer((request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent((request.url ?? '/').split('?')[0]);
    } catch {
      response.writeHead(400).end();
      return;
    }
    const file = path.join(dist, pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, ''));
    if (file !== dist && !file.startsWith(dist + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    try {
      const info = statSync(file);
      if (!info.isFile()) throw new Error('not a file');
      response.writeHead(200, {
        'content-type': CONTENT_TYPES[path.extname(file)] ?? 'application/octet-stream',
        'content-length': info.size,
      });
      createReadStream(file).pipe(response);
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('未找到');
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function smokeHarness(t, options = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'yexi-smoke-')));
  const dist = path.join(root, 'dist');
  await writeSmokeDist(dist, options);
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));
  const server = await startStaticServer(dist);
  t.after(() => server.close());
  return { root, dist, origin: server.origin };
}

function smokeOptions(origin, dist, extra = {}) {
  return { origin, dist, wait: async () => {}, retryDelayMs: 0, attempts: 3, ...extra };
}

async function freePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/* ------------------------------------------------------------------ */
/* 冒烟检查                                                            */
/* ------------------------------------------------------------------ */

test('smoke: 覆盖首页、核心资源、课程索引、带 + 课号与 Agent 接口', async (t) => {
  const { dist, origin } = await smokeHarness(t);

  const result = await runSmokeChecks(smokeOptions(origin, dist));
  assert.equal(result.ok, true, JSON.stringify(result.checks));
  assert.deepEqual(
    result.checks.map(({ name }) => name),
    [
      '首页',
      '核心资源',
      '首页课程索引',
      '已收录课程详情',
      '未收录课程详情',
      '带 + 课号',
      'Agent 课程目录',
      '课程计数接口',
      '数据版本一致',
      '数量没有大幅下降',
    ],
  );
  const detail = Object.fromEntries(result.checks.map(({ name, detail: text }) => [name, text]));
  assert.match(detail['核心资源'], /2 个脚本与样式/u);
  assert.equal(detail['已收录课程详情'], 'MATH1001（1 条资料）');
  assert.equal(detail['未收录课程详情'], 'EMPTY1（暂未收录）');
  assert.equal(detail['带 + 课号'], `${PLUS_CODE}（暂未收录）`);
  assert.equal(detail['数据版本一致'], 'schema_version 1');
  assert.match(detail['数量没有大幅下降'], /无上一版可比/u);

  assert.deepEqual(assetReferences('<script src="assets/app.mjs"></script><link href="./a.css">'), [
    '/a.css',
    '/assets/app.mjs',
  ]);
  assert.deepEqual(
    assetReferences('<script src="https://x.test/a.mjs"></script><script src="//y/a.js"></script>'),
    [],
  );
  assert.deepEqual(parseSmokeArgs(['--origin', 'http://x/', '--dist', 'd']), {
    origin: 'http://x/',
    dist: 'd',
    previousDist: null,
    maxDropPercent: 10,
    attempts: 15,
    timeoutMs: 8000,
  });
  assert.throws(() => parseSmokeArgs(['--origin']), /需要取值/u);
  assert.throws(() => parseSmokeArgs(['--dist', 'd']), /用法/u);
});

test('smoke: 能发现缺失的核心资源、带 + 课号数据与课程计数接口', async (t) => {
  const variants = [
    ['核心资源', async (dist) => rm(path.join(dist, 'assets', 'style.css'))],
    ['带 + 课号', async (dist) => rm(path.join(dist, courseDataPath(PLUS_CODE)))],
    ['课程计数接口', async (dist) => rm(path.join(dist, 'data', 'agent', 'course-counts.json'))],
  ];
  for (const [name, mutate] of variants) {
    await t.test(name, async (sub) => {
      const { dist, origin } = await smokeHarness(sub, { mutate });
      const result = await runSmokeChecks(smokeOptions(origin, dist));
      assert.equal(result.ok, false);
      const failed = result.checks.filter(({ ok }) => !ok).map((check) => check.name);
      assert.ok(failed.includes(name), `${name} 应失败，实际：${failed.join('、')}`);
    });
  }
});

test('smoke: 阻止课程数或资料数大幅下降的版本', async (t) => {
  const { dist, origin, root } = await smokeHarness(t);
  const previousDist = path.join(root, 'previous');
  await mkdir(path.join(previousDist, 'data', 'agent'), { recursive: true });
  const counts = Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`C${index}`, 20]));
  await writeFile(
    path.join(previousDist, 'data', 'agent', 'course-counts.json'),
    `${JSON.stringify({ schema_version: 1, counts }, null, 2)}\n`,
  );

  const blocked = await runSmokeChecks(smokeOptions(origin, dist, { previousDist }));
  assert.equal(blocked.ok, false);
  const drop = blocked.checks.find(({ name }) => name === '数量没有大幅下降');
  assert.equal(drop.ok, false);
  assert.match(drop.detail, /课程 10 → 1/u);
  assert.match(drop.detail, /资料 200 → 1/u);

  const allowed = await runSmokeChecks(
    smokeOptions(origin, dist, { previousDist, maxDropPercent: 100 }),
  );
  assert.equal(allowed.ok, true, JSON.stringify(allowed.checks));
});

test('smoke: 首页迟迟未就绪时在有限次重试后失败', async () => {
  const port = await freePort();
  let waits = 0;
  const result = await runSmokeChecks({
    origin: `http://127.0.0.1:${port}`,
    dist: path.join(os.tmpdir(), 'yexi-missing-dist'),
    attempts: 3,
    timeoutMs: 500,
    wait: async () => {
      waits += 1;
    },
  });
  assert.equal(result.ok, false);
  assert.equal(waits, 2, '最后一次失败后不再等待');
  const home = result.checks.find(({ name }) => name === '首页');
  assert.equal(home.ok, false);
  assert.match(home.detail, /连续 3 次未取得首页/u);
  assert.equal(result.checks.find(({ name }) => name === '核心资源').ok, false);
});

/* ------------------------------------------------------------------ */
/* 部署脚本                                                            */
/* ------------------------------------------------------------------ */

function syncToolsAvailable() {
  if (process.platform !== 'linux') return false;
  try {
    execFileSync('bash', ['-c', 'command -v flock curl git tar realpath readlink mktemp'], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

const SYNC_SKIP = syncToolsAvailable() ? false : '需要 Linux 与 flock / curl / git / tar';

const GIT_STUB = `#!/usr/bin/env bash
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  if [[ \${args[$i]} == fetch ]]; then
    for ((j = i + 1; j < \${#args[@]}; j++)); do
      if [[ \${args[$j]} == http*://* ]]; then args[$j]=$FIXTURE_UPSTREAM; break; fi
    done
  fi
done
exec "$REAL_GIT" "\${args[@]}"
`;

const NPM_STUB = `#!/usr/bin/env bash
printf 'npm %s\\n' "$*" >>"$STUB_LOG"
if [[ -n \${FIXTURE_NPM_FAIL:-} && $* == *"$FIXTURE_NPM_FAIL"* ]]; then exit 1; fi
if [[ $* == *"run build"* ]]; then cp -R "$SMOKE_DIST/." "$PWD/dist/"; fi
exit 0
`;

const NODE_STUB = `#!/usr/bin/env bash
exec "$REAL_NODE" "$@"
`;

const SYSTEMCTL_STUB = `#!/usr/bin/env bash
printf 'systemctl %s\\n' "$*" >>"$STUB_LOG"
if [[ \${2:-} == restart ]]; then
  if [[ -f $STUB_PID_FILE ]]; then kill "$(<"$STUB_PID_FILE")" 2>/dev/null || true; rm -f "$STUB_PID_FILE"; fi
  root=$(readlink -f -- "$HOME/.local/share/yexi-bookshelf/current")
  "$REAL_NODE" "$STUB_SERVER" "$root/dist" "$YEXI_VLAB_PORT" 9>&- >/dev/null 2>&1 &
  echo $! >"$STUB_PID_FILE"
elif [[ \${2:-} == stop ]]; then
  if [[ -f $STUB_PID_FILE ]]; then kill "$(<"$STUB_PID_FILE")" 2>/dev/null || true; rm -f "$STUB_PID_FILE"; fi
fi
exit 0
`;

const CURL_STUB = `#!/usr/bin/env bash
out=
url=
while (($#)); do
  case $1 in
    --output) out=$2; shift 2 ;;
    http://*|https://*) url=$1; shift ;;
    *) shift ;;
  esac
done
if [[ $url == https://* ]]; then
  if [[ -n \${FIXTURE_TRAFFIC:-} && -f $FIXTURE_TRAFFIC ]]; then cat "$FIXTURE_TRAFFIC" >"$out"; exit 0; fi
  exit 22
fi
exec "$REAL_CURL" "$@"
`;

const STATIC_SERVER = `import { createReadStream, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const [root, port] = process.argv.slice(2);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};
const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(request.url.split('?')[0]);
  const file = path.join(root, pathname === '/' ? 'index.html' : pathname);
  if (!file.startsWith(root)) {
    response.writeHead(403).end();
    return;
  }
  try {
    const stat = statSync(file);
    if (!stat.isFile()) throw new Error('not a file');
    response.writeHead(200, {
      'content-type': types[path.extname(file)] ?? 'application/octet-stream',
      'content-length': stat.size,
    });
    createReadStream(file).pipe(response);
  } catch {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('未找到');
  }
});
// 上一个服务进程被终止后端口可能尚未释放：绑定失败时稍后重试。
let attempts = 0;
server.on('error', (error) => {
  if (error.code === 'EADDRINUSE' && attempts < 50) {
    attempts += 1;
    setTimeout(() => server.listen(Number(port), '127.0.0.1'), 100);
    return;
  }
  process.exit(1);
});
server.listen(Number(port), '127.0.0.1');
`;

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    stdio: 'pipe',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'sync test',
      GIT_AUTHOR_EMAIL: 'sync@example.test',
      GIT_COMMITTER_NAME: 'sync test',
      GIT_COMMITTER_EMAIL: 'sync@example.test',
    },
  });
}

async function writeStub(bin, name, content) {
  await writeFile(path.join(bin, name), content, { mode: 0o755 });
}

/** 部署脚本沙箱：假的上游仓库、假的服务管理与构建，真实的脚本、git 与冒烟检查。 */
async function syncSandbox(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'yexi-sync-')));
  const home = path.join(root, 'home');
  const bin = path.join(root, 'bin');
  const upstream = path.join(root, 'upstream');
  const base = path.join(home, '.local', 'share', 'yexi-bookshelf');
  const log = path.join(root, 'stub.log');
  const pidFile = path.join(root, 'server.pid');
  await mkdir(home, { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(log, '');
  await writeStub(bin, 'git', GIT_STUB);
  await writeStub(bin, 'npm', NPM_STUB);
  await writeStub(bin, 'node', NODE_STUB);
  await writeStub(bin, 'systemctl', SYSTEMCTL_STUB);
  await writeStub(bin, 'curl', CURL_STUB);
  const serverScript = path.join(root, 'static-server.mjs');
  await writeFile(serverScript, STATIC_SERVER);

  const goodDist = path.join(root, 'dist-good');
  const brokenDist = path.join(root, 'dist-broken');
  await writeSmokeDist(goodDist);
  await writeSmokeDist(brokenDist, {
    mutate: (dist) => rm(path.join(dist, 'data', 'agent', 'course-counts.json')),
  });

  // 上游：main 含冒烟检查脚本，monitoring-data 只含监控快照。
  await mkdir(path.join(upstream, 'data'), { recursive: true });
  await mkdir(path.join(upstream, 'scripts', 'lib'), { recursive: true });
  await writeFile(path.join(upstream, 'package.json'), '{"name":"fixture","private":true}\n');
  await writeFile(path.join(upstream, 'data', '.keep'), '');
  await cp(
    path.join(ROOT, 'scripts', 'lib', 'monitor-smoke.mjs'),
    path.join(upstream, 'scripts', 'lib', 'monitor-smoke.mjs'),
  );
  git(['init', '-q', '-b', 'main'], upstream);
  git(['add', '-A'], upstream);
  git(['commit', '-q', '-m', 'fixture'], upstream);
  const firstMain = git(['rev-parse', 'HEAD'], upstream).toString().trim();
  git(['checkout', '-q', '--orphan', 'monitoring-data'], upstream);
  git(['rm', '-q', '-rf', '.'], upstream);
  await mkdir(path.join(upstream, 'data'), { recursive: true });
  await writeFile(
    path.join(upstream, 'data', 'monitoring.json'),
    '{"schema_version":1,"checked_at":null,"links":[],"repositories":{},"issue_number":null}\n',
  );
  git(['add', '-A'], upstream);
  git(['commit', '-q', '-m', 'monitoring'], upstream);
  git(['checkout', '-q', 'main'], upstream);

  t.after(async () => {
    try {
      const pid = (await readFile(pidFile, 'utf8')).trim();
      if (pid) process.kill(Number(pid), 'SIGKILL');
    } catch {
      // 没有残留的服务进程。
    }
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  const port = await freePort();
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    YEXI_VLAB_PORT: String(port),
    REAL_GIT: execFileSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(),
    REAL_NODE: process.execPath,
    REAL_CURL: execFileSync('bash', ['-c', 'command -v curl'], { encoding: 'utf8' }).trim(),
    FIXTURE_UPSTREAM: upstream,
    SMOKE_DIST: goodDist,
    STUB_LOG: log,
    STUB_PID_FILE: pidFile,
    STUB_SERVER: serverScript,
  };
  delete env.GITHUB_TOKEN;

  return {
    root,
    base,
    upstream,
    port,
    goodDist,
    brokenDist,
    firstMain,
    async run(overrides = {}) {
      const child = spawn('bash', [path.join(ROOT, 'scripts', 'sync-vlab.sh')], {
        cwd: root,
        env: { ...env, ...overrides },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', (chunk) => {
        output += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        output += chunk.toString('utf8');
      });
      const timer = setTimeout(() => child.kill('SIGKILL'), 120000);
      const [code] = await once(child, 'exit');
      clearTimeout(timer);
      return { code, output };
    },
    async bumpUpstream(label) {
      await writeFile(path.join(upstream, 'VERSION'), `${label}\n`);
      git(['add', '-A'], upstream);
      git(['commit', '-q', '-m', label], upstream);
      return git(['rev-parse', 'HEAD'], upstream).toString().trim();
    },
    async current() {
      try {
        return await realpath(path.join(base, 'current'));
      } catch {
        return null;
      }
    },
    async stubLog() {
      return readFile(log, 'utf8');
    },
    async fetch(pathname, { retries = 50 } = {}) {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await new Promise((resolve, reject) => {
            const req = http.request(
              { hostname: '127.0.0.1', port, path: pathname, method: 'GET', agent: false },
              (res) => {
                const chunks = [];
                res.on('data', (chunk) => chunks.push(chunk));
                res.on('end', () =>
                  resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }),
                );
              },
            );
            req.on('error', reject);
            req.end();
          });
        } catch (error) {
          // 服务由假 systemctl 异步重启：连接被拒时等待，retries 为 0 表示期望不可用。
          if (attempt >= retries) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
    },
  };
}

test(
  'sync-vlab: 新版本通过冒烟检查后切换 current，未变化的版本不再重建',
  { skip: SYNC_SKIP },
  async (t) => {
    const sandbox = await syncSandbox(t);
    const first = await sandbox.run();
    assert.equal(first.code, 0, first.output);
    assert.match(first.output, /✔ 首页/u);
    assert.match(first.output, /已部署 /u);
    const firstRelease = await sandbox.current();
    assert.ok(firstRelease?.startsWith(path.join(sandbox.base, 'releases', sandbox.firstMain)));
    assert.match(await sandbox.stubLog(), /systemctl --user restart yexi-bookshelf\.service/u);
    assert.equal((await sandbox.fetch('/')).status, 200);

    const secondMain = await sandbox.bumpUpstream('v2');
    const second = await sandbox.run();
    assert.equal(second.code, 0, second.output);
    const secondRelease = await sandbox.current();
    assert.ok(secondRelease.startsWith(path.join(sandbox.base, 'releases', secondMain)));

    const unchanged = await sandbox.run();
    assert.equal(unchanged.code, 0, unchanged.output);
    assert.match(unchanged.output, /已部署 /u);
    assert.equal(await sandbox.current(), secondRelease);
  },
);

test(
  'sync-vlab: 冒烟检查失败时恢复旧版本，校验或构建失败时保留旧版本',
  { skip: SYNC_SKIP },
  async (t) => {
    const sandbox = await syncSandbox(t);
    const first = await sandbox.run();
    assert.equal(first.code, 0, first.output);
    const firstRelease = await sandbox.current();

    await sandbox.bumpUpstream('v2');
    const broken = await sandbox.run({ SMOKE_DIST: sandbox.brokenDist });
    assert.equal(broken.code, 1, broken.output);
    assert.match(broken.output, /✖ 课程计数接口/u);
    assert.match(broken.output, /新版本未通过冒烟检查，恢复旧版本/u);
    assert.equal(await sandbox.current(), firstRelease, '异常版本不得继续对外服务');
    assert.equal((await sandbox.fetch('/data/agent/course-counts.json')).status, 200);

    await sandbox.bumpUpstream('v3');
    const invalid = await sandbox.run({ FIXTURE_NPM_FAIL: 'run validate' });
    assert.equal(invalid.code, 1, invalid.output);
    assert.equal(await sandbox.current(), firstRelease);
    const buildFailed = await sandbox.run({ FIXTURE_NPM_FAIL: 'run build' });
    assert.equal(buildFailed.code, 1, buildFailed.output);
    assert.match(buildFailed.output, /校验或构建失败，保留旧版本/u);
    assert.equal(await sandbox.current(), firstRelease);

    await sandbox.bumpUpstream('v4');
    const recovered = await sandbox.run();
    assert.equal(recovered.code, 0, recovered.output);
    assert.notEqual(await sandbox.current(), firstRelease);
  },
);

test(
  'sync-vlab: 首次部署未通过冒烟检查时不留 current 并停止服务',
  { skip: SYNC_SKIP },
  async (t) => {
    const sandbox = await syncSandbox(t);
    const failed = await sandbox.run({ SMOKE_DIST: sandbox.brokenDist });
    assert.equal(failed.code, 1, failed.output);
    assert.match(failed.output, /✖ 课程计数接口/u);
    assert.equal(await sandbox.current(), null);
    assert.match(await sandbox.stubLog(), /systemctl --user stop yexi-bookshelf\.service/u);
    await assert.rejects(sandbox.fetch('/', { retries: 0 }));
  },
);
