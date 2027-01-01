import { test } from 'node:test';
import assert from 'node:assert/strict';
import { publishingFiles } from '../scripts/lib/publishing.mjs';
test('带加号课程的落地页和订阅地址经 HTTP 解码后仍有对应文件', () => {
  const c = {
    code: 'PHYS1008B+',
    name: 'A & B',
    tags: [],
    resources: [
      {
        title: '题<解>',
        verified_at: '2026-11-18',
        type: 'exams',
        locations: [{ access: 'login', page_url: 'https://example.com/page' }],
        coverage: {},
        id: 'a&b',
      },
    ],
  };
  const files = publishingFiles({ courses: [c], tags: [] });
  const html = files.get('dist/courses/PHYS1008B+/index.html');
  assert.match(html, /A &amp; B/);
  assert.match(html, /题&lt;解&gt;/);
  assert.match(html, /course.html[?]code=PHYS1008B%2B&amp;rid=a%26b/);
  assert.match(files.get('dist/feeds/course-PHYS1008B+.atom'), /题&lt;解&gt;/);
});
