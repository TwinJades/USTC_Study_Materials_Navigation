#!/usr/bin/env node
/**
 * #24 可追溯数据重整的对账脚本。
 *
 * 做两件事，都只读正式数据：
 *   1. 全量对账：用全部旧条目与旧入口核对重整结果，每条都必须恰有一条处置。
 *   2. 汇总案底：把脚本处置与 data/review/batches/*.jsonl 的各批尝试合并成一份可查询 JSONL，
 *      相同事件只算一次，相同 ID 内容不同报冲突，已有定案后出现新定案则重开并保留旧记录。
 *
 * 脚本对账与实际核查分开：这里只核对「有没有处置、记录是否自洽」，
 * 正文是否读过、结论是否定案，以 data/review 里的手工证据为准。
 *
 * 用法：
 *   node scripts/migration-audit.mjs [--json] [--case-log <路径>] [--strict]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { loadRepository, ROOT } from './lib/data.mjs';
import { withEvidence, readEvidence } from './lib/evidence.mjs';
import { consolidateEvents, loadReview, migrate, reconcileLedger } from './lib/migration.mjs';

function parseArgs(argv) {
  const options = { json: false, caseLog: null, strict: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--strict') options.strict = true;
    else if (arg === '--case-log') {
      options.caseLog = argv[index + 1] ?? null;
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else throw new Error(`未知参数：${arg}`);
    if (arg === '--case-log' && !options.caseLog) throw new Error('--case-log 需要路径');
  }
  return options;
}

function ledgerToCaseEvents(ledger) {
  return ledger.map((event) => ({
    id: event.id,
    at: null,
    round: 0,
    actor: event.actor,
    stage: 'disposition',
    subject:
      event.kind === 'resource'
        ? { resource_id: event.legacy_id, location_index: null }
        : { resource_id: event.legacy_id, location_index: event.index },
    result: event.action,
    target_id: event.target_id,
    entry_id: event.entry_id ?? null,
    file_id: event.file_id ?? null,
    evidence_refs: event.evidence_refs ?? [],
    issue_ids: event.issue_ids ?? [],
    next: event.next ?? null,
  }));
}

/**
 * data/evidence 的记录接入后，按证据范围统计：入口级只到入口，卷内页码与原件取样才记正文。
 */
function evidenceSummary(migration) {
  const rows = migration.resources.flatMap((resource) => resource.evidence ?? []);
  return {
    records: rows.length,
    resources: migration.resources.filter((resource) => resource.evidence.length).length,
    entry: rows.filter((item) => item.level === 'entry').length,
    body: rows.filter((item) => item.level === 'body').length,
  };
}

function buildReport(dataset, review) {
  const migration = migrate({ ...dataset, review });
  const reconciliation = reconcileLedger(dataset.resources, migration);
  const casebook = consolidateEvents([
    { origin: 'scripts/lib/migration.mjs', events: ledgerToCaseEvents(migration.ledger) },
    ...review.batches,
  ]);
  const escalations = migration.issues.filter((issue) => issue.severity === 'escalate');
  const reviewQueue = migration.issues.filter((issue) => issue.severity === 'review');
  const byState = {};
  for (const resource of migration.resources) {
    byState[resource.review.state] = (byState[resource.review.state] ?? 0) + 1;
  }
  const actions = {};
  for (const event of migration.ledger) {
    const key = `${event.kind}:${event.action}`;
    actions[key] = (actions[key] ?? 0) + 1;
  }
  return {
    events: casebook.events,
    report: {
      schema_version: 1,
      counts: reconciliation.counts,
      reconciliation: { ok: reconciliation.ok, problems: reconciliation.problems },
      dispositions: actions,
      review_states: byState,
      escalations: escalations.map((issue) => ({
        id: issue.id,
        code: issue.code,
        refs: issue.refs,
        next: issue.next,
        message: issue.message,
      })),
      review_queue: reviewQueue.length,
      pending: reviewQueue.map(({ id, code, refs, next, message }) => ({
        id,
        code,
        refs,
        next,
        message,
      })),
      evidence: evidenceSummary(migration),
      casebook: {
        events: casebook.events.length,
        batches: review.batches.map((batch) => ({
          origin: batch.origin,
          events: batch.events.length,
        })),
        conflicts: casebook.conflicts,
        reopened: casebook.reopened,
      },
    },
  };
}

function printText(report) {
  const { counts, reconciliation, dispositions, review_states } = report;
  console.log('也西书架 · 数据重整对账');
  console.log(
    `  旧条目 ${counts.legacy_resources}，旧入口 ${counts.legacy_locations}；` +
      `重整后条目 ${counts.resources}，入口 ${counts.entries}，文件 ${counts.files}`,
  );
  console.log(`  处置事件 ${counts.ledger_events}：${JSON.stringify(dispositions)}`);
  console.log(`  复核状态：${JSON.stringify(review_states)}`);
  console.log(
    `  对账：${reconciliation.ok ? '通过' : `未通过（${reconciliation.problems.length} 处）`}`,
  );
  for (const problem of reconciliation.problems)
    console.log(`    - ${problem.code} ${problem.ref ?? ''}：${problem.message}`);
  console.log(
    `  证据记录 ${report.evidence.records} 条（入口 ${report.evidence.entry}，正文 ${report.evidence.body}），` +
      `覆盖条目 ${report.evidence.resources} 个`,
  );
  console.log(`  升审队列 ${report.escalations.length} 条，待复核 ${report.review_queue} 条`);
  for (const issue of [...report.escalations, ...report.pending]) {
    console.log(`    - [${issue.code}] ${issue.refs.join('、')}：${issue.message}`);
  }
  console.log(
    `  案底事件 ${report.casebook.events} 条；冲突 ${report.casebook.conflicts.length}；重开 ${report.casebook.reopened.length}`,
  );
  for (const conflict of report.casebook.conflicts)
    console.log(`    - 冲突 ${conflict.id ?? ''}：${conflict.message}`);
  for (const item of report.casebook.reopened) {
    console.log(`    - 重开 ${JSON.stringify(item.subject)}：${item.previous} → ${item.current}`);
  }
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}
if (options.help) {
  console.log('用法：node scripts/migration-audit.mjs [--json] [--case-log <路径>] [--strict]');
  process.exit(0);
}

const dataset = loadRepository();
dataset.resources = withEvidence(dataset.resources, await readEvidence(ROOT));
const review = loadReview();
const { events, report } = buildReport(dataset, review);

if (options.caseLog) {
  const lines = [...events]
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
    .map((event) => JSON.stringify(event));
  mkdirSync(path.dirname(path.resolve(options.caseLog)), { recursive: true });
  writeFileSync(options.caseLog, `${lines.join('\n')}\n`, 'utf8');
}

if (options.json) console.log(JSON.stringify(report, null, 2));
else printText(report);

const failed =
  !report.reconciliation.ok ||
  report.casebook.conflicts.length > 0 ||
  (options.strict && report.escalations.length > 0);
process.exitCode = failed ? 1 : 0;
