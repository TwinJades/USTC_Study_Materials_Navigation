import assert from 'node:assert/strict';
import { test } from 'node:test';
import { publishReviewGate, resolveHeadShas } from '../scripts/review-gate.mjs';

const HEAD = 'a'.repeat(40);
const NEW_HEAD = 'b'.repeat(40);
const RUN = 'https://github.com/owner/repo/actions/runs/10';
const makeReview = (id, state = 'APPROVED', sha = HEAD, type = 'User') => ({
  user: { id, login: `user${id}`, type },
  state,
  commit_id: sha,
});

function fixture() {
  const pr = {
    number: 28,
    user: { id: 1 },
    state: 'open',
    base: { ref: 'main' },
    head: { sha: HEAD },
    labels: [{ name: 'high-risk' }],
  };
  const other = { ...structuredClone(pr), number: 29, labels: [] };
  const reviews = [];
  const writes = [];
  const api = {
    async get(path) {
      if (path === '/pulls/28') return structuredClone(pr);
      if (path === '/collaborators/user2/permission') return { permission: 'admin' };
      if (path === '/collaborators/user3/permission') return { permission: 'write' };
      if (path === '/collaborators/user4/permission') return { permission: 'read' };
      assert.fail(`Unexpected GET ${path}`);
    },
    async *list(path) {
      if (path === '/pulls?state=open&base=main') {
        yield* structuredClone([pr, other].filter((item) => item.state === 'open'));
        return;
      }
      assert.equal(path, '/pulls/28/reviews');
      yield* reviews;
    },
    async post(path, payload) {
      writes.push({ path, ...payload });
    },
  };
  return { api, pr, other, reviews, writes };
}

test('high-risk gate passes on two distinct qualified approvals and fails after dismissal or a new head', async () => {
  const { api, pr, reviews, writes } = fixture();
  reviews.push(
    makeReview(1),
    makeReview(2),
    makeReview(2),
    makeReview(4),
    makeReview(5, 'APPROVED', HEAD, 'Bot'),
  );
  await publishReviewGate(api, HEAD, RUN);
  assert.equal(writes.at(-1).state, 'failure');
  assert.match(writes.at(-1).description, /1\/2/);

  const second = makeReview(3);
  reviews.push(second, makeReview(3, 'COMMENTED', NEW_HEAD));
  await publishReviewGate(api, HEAD, RUN);
  assert.deepEqual(writes.at(-1), {
    path: `/statuses/${HEAD}`,
    context: 'Review gate',
    state: 'success',
    description: 'All high-risk PRs at this head have two valid approvals',
    target_url: RUN,
  });

  second.state = 'DISMISSED';
  await publishReviewGate(api, HEAD, RUN);
  assert.equal(writes.at(-1).state, 'failure');
  assert.match(writes.at(-1).description, /1\/2/);

  pr.head.sha = NEW_HEAD;
  await publishReviewGate(api, NEW_HEAD, RUN);
  assert.equal(writes.at(-1).path, `/statuses/${NEW_HEAD}`);
  assert.match(writes.at(-1).description, /0\/2/);
});

test('standard risk delegates approval enforcement to GitHub and does not read reviews', async () => {
  const { api, pr, writes } = fixture();
  pr.labels = [];
  await publishReviewGate(api, HEAD, RUN);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].state, 'success');
});

test('a moved high-risk PR leaves the old head standard without carrying approvals to the new head', async () => {
  const { api, pr, reviews, writes } = fixture();
  reviews.push(makeReview(2), makeReview(3));
  const get = api.get;
  api.get = async (path) => {
    if (path.endsWith('/user3/permission')) pr.head.sha = NEW_HEAD;
    return get(path);
  };
  await publishReviewGate(api, HEAD, RUN);
  assert.equal(writes.at(-1).state, 'success');
  assert.match(writes.at(-1).description, /^Standard risk:/);

  await publishReviewGate(api, NEW_HEAD, RUN);
  assert.equal(writes.at(-1).path, `/statuses/${NEW_HEAD}`);
  assert.equal(writes.at(-1).state, 'failure');
  assert.match(writes.at(-1).description, /PR #28 has 0\/2/);
});

test('a new high-risk label blocks a shared head in the same refresh', async () => {
  const { api, pr, reviews, writes } = fixture();
  pr.labels = [];
  reviews.push(makeReview(2));
  const list = api.list;
  let snapshots = 0;
  api.list = (path) => {
    if (path.startsWith('/pulls?') && ++snapshots === 2) pr.labels = [{ name: 'high-risk' }];
    return list(path);
  };
  await publishReviewGate(api, HEAD, RUN);
  assert.deepEqual(
    writes.map(({ state }) => state),
    ['pending', 'failure'],
  );
  assert.match(writes.at(-1).description, /PR #28 has 1\/2/);
});

test('a high-risk set that changes again during the recount does not publish a verdict', async () => {
  const { api, pr, reviews, writes } = fixture();
  pr.labels = [];
  reviews.push(makeReview(2), makeReview(3));
  const list = api.list;
  let snapshots = 0;
  api.list = (path) => {
    if (path.startsWith('/pulls?')) {
      if (++snapshots === 2) pr.labels = [{ name: 'high-risk' }];
      if (snapshots === 3) pr.labels = [];
    }
    return list(path);
  };
  await publishReviewGate(api, HEAD, RUN);
  assert.deepEqual(
    writes.map(({ state }) => state),
    ['pending'],
  );
});

test('fork review run with an empty PR list resolves via repository ID and source branch', async () => {
  const event = {
    workflow_run: {
      event: 'pull_request_review',
      path: '.github/workflows/review-events.yml',
      head_repository: { id: 7 },
      head_branch: 'topic',
      pull_requests: [],
    },
  };
  const api = {
    async *list(path) {
      assert.equal(path, '/pulls?state=open&base=main');
      yield { number: 42, head: { repo: { id: 8 }, ref: 'topic', sha: NEW_HEAD } };
      yield { number: 43, head: { repo: { id: 7 }, ref: 'other', sha: NEW_HEAD } };
      yield { number: 44, head: { repo: { id: 7 }, ref: 'topic', sha: HEAD } };
    },
  };
  assert.deepEqual(await resolveHeadShas(api, 'workflow_run', event), [HEAD]);
});

test('review run without a source repository or branch resolves no heads', async () => {
  const api = {
    list() {
      assert.fail('No source to look up');
    },
  };
  for (const source of [
    { head_repository: null, head_branch: 'topic' },
    { head_repository: { id: 7 } },
  ]) {
    const event = {
      workflow_run: {
        event: 'pull_request_review',
        path: '.github/workflows/review-events.yml',
        ...source,
      },
    };
    assert.deepEqual(await resolveHeadShas(api, 'workflow_run', event), []);
  }
});

test('an ordinary PR sharing a head cannot clear the block of a high-risk PR', async () => {
  const { api, pr, other, reviews, writes } = fixture();
  reviews.push(makeReview(2));
  const resolveOrdinary = () =>
    resolveHeadShas(api, 'pull_request_target', { action: 'opened', pull_request: other });
  let [sha] = await resolveOrdinary();
  await publishReviewGate(api, sha, RUN);
  assert.equal(writes.at(-1).state, 'failure');
  assert.match(writes.at(-1).description, /PR #28 has 1\/2/);

  pr.head.sha = NEW_HEAD;
  const shas = await resolveHeadShas(api, 'pull_request_target', {
    action: 'synchronize',
    before: HEAD,
    pull_request: pr,
  });
  assert.deepEqual(shas, [NEW_HEAD, HEAD]);
  for (sha of shas) await publishReviewGate(api, sha, RUN);
  assert.equal(
    writes.filter((write) => write.path === `/statuses/${NEW_HEAD}`).at(-1).state,
    'failure',
  );
  assert.equal(writes.at(-1).path, `/statuses/${HEAD}`);
  assert.equal(writes.at(-1).state, 'success');
});
