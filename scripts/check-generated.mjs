// 离线构建后核对公开接口、站内单课路径与内容；发布副本另由 CI 逐文件比较。
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { courseDataPath } from '../site/assets/search.mjs';

function read(file) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(data.schema_version, 1, `${file} 接口版本不符`);
  return data;
}

const { courses } = read('data/agent/index.json');
const site = read('dist/data/site/index.json');
assert.equal(site.courses.length, courses.length);
for (const dir of ['data/agent/courses', 'dist/data/site/courses']) {
  assert.equal(readdirSync(dir).length, courses.length, `${dir} 文件数不符`);
}
const counts = {};
for (const { code, has_resources } of courses) {
  const agent = read(`data/agent/courses/${encodeURIComponent(code)}.json`);
  const { course } = read(`dist/${courseDataPath(code)}`);
  assert.equal(agent.code, code);
  assert.equal(course.code, code);
  assert.equal(agent.resources.length > 0, has_resources, code);
  assert.deepEqual(agent.resources, course.resources, code);
  if (has_resources) counts[code] = agent.resources.length;
}
assert.equal(
  readFileSync('data/agent/course-counts.json', 'utf8'),
  JSON.stringify({ schema_version: 1, counts }, null, 2) + '\n',
  '课程计数或 JSON 格式不符',
);
