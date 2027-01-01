import { courseHref, safeExternalUrl } from '../../site/assets/search.mjs';
const root = 'https://twinjades.github.io/USTC_Study_Materials_Navigation/';
const escape = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
const link = (label, url) => '<a href="' + escape(url) + '">' + escape(label) + '</a>';
const time = (day) => day + 'T00:00:00Z';
export function publishingFiles(catalog) {
  const files = new Map(),
    feeds = new Map(),
    urls = [root, root + 'sources.html', root + 'insights.html'];
  const put = (key, title, entry) => {
    if (!feeds.has(key)) feeds.set(key, { title, entries: new Map() });
    feeds.get(key).entries.set(entry.id, entry);
  };
  const tags = new Map(catalog.tags.map((t) => [t.id, t.label]));
  for (const c of catalog.courses) {
    if (!c.resources.length) continue;
    const code = encodeURIComponent(c.code),
      location = 'courses/' + code + '/',
      url = root + location;
    urls.push(url);
    const title = c.code + ' ' + c.name;
    const description =
      title +
      ' · ' +
      c.resources.length +
      ' 条课程资料，含 ' +
      c.resources.filter((r) => r.type === 'exams').length +
      ' 条试题。原站提供文件，部分需要登录。';
    const items = [];
    for (const r of c.resources) {
      const href = courseHref(c.code) + '&rid=' + encodeURIComponent(r.id);
      const entry = {
        id: r.id,
        title: title + ' · ' + r.title,
        date: r.verified_at,
        url: root + href,
      };
      put('all', '全站', entry);
      put('course-' + code, title, entry);
      for (const tag of c.tags) put('tag-' + tag, tags.get(tag), entry);
      if (r.type === 'exams') put('exams', '试题', entry);
      if (r.coverage.has_solutions || r.locations.some((l) => l.role === 'solution'))
        put('solutions', '含解答', entry);
      const loc = r.locations.find((l) => l.access === 'public') ?? r.locations[0];
      const source = safeExternalUrl(loc?.page_url ?? loc?.download_url);
      items.push(
        '<li>' +
          link(r.title, '../../' + href) +
          (source ? ' · ' + link(loc.access === 'login' ? '原帖（需登录）' : '原站', source) : '') +
          '</li>',
      );
    }
    files.set(
      'dist/courses/' + c.code + '/index.html',
      '<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>' +
        escape(title) +
        ' · 也西书架</title><link rel="canonical" href="' +
        escape(url) +
        '"><meta name="description" content="' +
        escape(description) +
        '"><meta property="og:title" content="' +
        escape(title) +
        '"><meta property="og:description" content="' +
        escape(description) +
        '"><meta property="og:image" content="' +
        root +
        'assets/logo.png"><link rel="stylesheet" href="../../assets/style.css"><link rel="alternate" type="application/atom+xml" href="../../feeds/course-' +
        code +
        '.atom"></head><body><main class="wrap"><a href="../../">也西书架</a><h1>' +
        escape(title) +
        '</h1><p>' +
        escape(description) +
        '</p><p>' +
        link('筛选资料与复习', '../../' + courseHref(c.code)) +
        ' · ' +
        link('订阅课程', '../../feeds/course-' + code + '.atom') +
        '</p><ol>' +
        items.join('') +
        '</ol></main></body></html>',
    );
  }
  files.set(
    'dist/sitemap.xml',
    '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      urls.map((u) => '<url><loc>' + escape(u) + '</loc></url>').join('') +
      '</urlset>',
  );
  const list = [];
  for (const [key, { title, entries }] of feeds) {
    const file = 'feeds/' + key + '.atom',
      self = root + file;
    const sorted = [...entries.values()]
      .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
      .slice(0, 60);
    const xml = sorted
      .map(
        (r) =>
          '<entry><title>' +
          escape(r.title) +
          '</title><id>' +
          escape(root + '#resource-' + encodeURIComponent(r.id)) +
          '</id><link href="' +
          escape(r.url) +
          '"/><updated>' +
          time(r.date) +
          '</updated></entry>',
      )
      .join('');
    files.set(
      'dist/' + decodeURIComponent(file),
      '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><id>' +
        escape(self) +
        '</id><title>也西书架 · ' +
        escape(title) +
        ' · 最近核验</title><author><name>也西书架</name></author><updated>' +
        time(sorted[0].date) +
        '</updated><link rel="self" href="' +
        escape(self) +
        '"/>' +
        xml +
        '</feed>',
    );
    list.push('<li>' + link(title, file) + '</li>');
  }
  files.set(
    'dist/feeds.html',
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>更新订阅 · 也西书架</title><link rel="stylesheet" href="assets/style.css"></head><body><main class="wrap"><a href="./">也西书架</a><h1>更新订阅</h1><p>复制链接到 Atom 阅读器，按核验时间列出最近 60 条资料。核验时间不是首次收录时间。</p><ul>' +
      list.join('') +
      '</ul></main></body></html>',
  );
  return files;
}
