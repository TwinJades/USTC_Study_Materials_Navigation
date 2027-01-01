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
      if (/^\/commits\/[a-f]{40}\/statuses$/u.test(path)) {
        const latest = writes.findLast(
          (write) => `/commits/${write.path.split('/').at(-1)}/statuses` === path,
        );
        if (latest) yield { ...latest, creator: { login: 'github-actions[bot]' } };
        return;
      }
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

test('high-risk gate passes on one qualified approval and fails after dismissal or a new head', async () => {
  const { api, pr, reviews, writes } = fixture();
  reviews.push(
    makeReview(1),
    makeReview(2, 'APPROVED', NEW_HEAD),
    makeReview(4),
    makeReview(5, 'APPROVED', HEAD, 'Bot'),
  );
  await publishReviewGate(api, HEAD, RUN);
  assert.equal(writes.at(-1).state, 'failure');
  assert.match(writes.at(-1).description, /0\/1/);

  const approval = makeReview(3);
  reviews.push(approval, makeReview(3, 'COMMENTED', NEW_HEAD));
  await publishReviewGate(api, HEAD, RUN);
  assert.deepEqual(writes.at(-1), {
    path: `/statuses/${HEAD}`,
    context: 'Review gate',
    state: 'success',
    description: 'All high-risk PRs at this head have a valid approval',
    target_url: RUN,
  });

  approval.state = 'DISMISSED';
  await publishReviewGate(api, HEAD, RUN);
  assert.equal(writes.at(-1).state, 'failure');
  assert.match(writes.at(-1).description, /0\/1/);

  reviews.push(makeReview(2));
  await publishReviewGate(api, HEAD, RUN);
  assert.equal(writes.at(-1).state, 'success');
  reviews.push(makeReview(2, 'CHANGES_REQUESTED'));
  await publishReviewGate(api, HEAD, RUN);
  assert.equal(writes.at(-1).state, 'failure');
  reviews.push(makeReview(3));
  pr.head.sha = NEW_HEAD;
  await publishReviewGate(api, NEW_HEAD, RUN);
  assert.equal(writes.at(-1).path, `/statuses/${NEW_HEAD}`);
  assert.match(writes.at(-1).description, /0\/1/);
});

test('standard risk passes without manual approval', async () => {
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
    if (path.endsWith('/user2/permission')) pr.head.sha = NEW_HEAD;
    return get(path);
  };
  await publishReviewGate(api, HEAD, RUN);
  assert.equal(writes.at(-1).state, 'success');
  assert.match(writes.at(-1).description, /^Standard risk:/);

  await publishReviewGate(api, NEW_HEAD, RUN);
  assert.equal(writes.at(-1).path, `/statuses/${NEW_HEAD}`);
  assert.equal(writes.at(-1).state, 'failure');
  assert.match(writes.at(-1).description, /PR #28 has 0\/1/);
});

test('a new high-risk label blocks a shared head in the same refresh', async () => {
  const { api, pr, writes } = fixture();
  pr.labels = [];
  const list = api.list;
  let snapshots = 0;
  api.list = (path) => {
    if (path.startsWith('/pulls?') && ++snapshots === 2) pr.labels = [{ name: 'high-risk' }];
    return list(path);
  };
  await publishReviewGate(api, HEAD, RUN);
  assert.deepEqual(
    writes.map(({ state }) => state),
    ['failure'],
  );
  assert.match(writes.at(-1).description, /PR #28 has 0\/1/);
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

test('a fork signal with the upstream repository and no PR metadata still recounts current heads', async () => {
  const { api, pr, reviews, writes } = fixture();
  pr.head = { sha: HEAD, ref: 'topic', repo: { id: 7 } };
  reviews.push(makeReview(2), makeReview(3));
  const event = {
    workflow_run: {
      event: 'pull_request_review',
      path: '.github/workflows/review-events.yml',
      conclusion: 'success',
      head_repository: { id: 8 },
      head_branch: 'topic',
      head_sha: NEW_HEAD,
      pull_requests: [],
    },
  };
  const shas = await resolveHeadShas(api, 'workflow_run', event);
  assert.deepEqual(shas, [HEAD]);
  await publishReviewGate(api, shas[0], RUN);
  assert.equal(writes.at(-1).path, `/statuses/${HEAD}`);
  assert.equal(writes.at(-1).state, 'success');
});

test('ordinary PR events and scheduled checks reconcile the current heads without reposting identical statuses', async () => {
  const { api, pr, reviews, writes } = fixture();
  const event = {
    workflow_run: {
      event: 'pull_request',
      path: '.github/workflows/review-events.yml',
      conclusion: 'success',
    },
  };
  for (const sha of await resolveHeadShas(api, 'workflow_run', event))
    await publishReviewGate(api, sha, RUN);
  assert.equal(writes.length, 1);
  assert.match(writes[0].description, /0\/1/);
  for (const sha of await resolveHeadShas(api, 'schedule', {}))
    await publishReviewGate(api, sha, RUN);
  assert.equal(writes.length, 1);
  reviews.push(makeReview(3));
  for (const sha of await resolveHeadShas(api, 'schedule', {}))
    await publishReviewGate(api, sha, RUN);
  assert.deepEqual(
    writes.map(({ state }) => state),
    ['failure', 'success'],
  );
  pr.labels = [];
  for (const sha of await resolveHeadShas(api, 'push', {})) await publishReviewGate(api, sha, RUN);
  assert.match(writes.at(-1).description, /^Standard risk:/);
});

test('unrelated or skipped workflow signals do not recount PRs', async () => {
  const api = {
    list() {
      assert.fail('Unrelated signals must not list PRs');
    },
  };
  const signal = {
    event: 'pull_request',
    path: '.github/workflows/review-events.yml',
    conclusion: 'success',
  };
  for (const override of [
    { conclusion: 'skipped' },
    { path: '.github/workflows/pr-ci.yml' },
    { event: 'push' },
  ]) {
    assert.deepEqual(
      await resolveHeadShas(api, 'workflow_run', { workflow_run: { ...signal, ...override } }),
      [],
    );
  }
});

test('an ordinary PR sharing a head cannot clear the block of a high-risk PR', async () => {
  const { api, pr, writes } = fixture();
  const signal = {
    workflow_run: {
      event: 'pull_request',
      path: '.github/workflows/review-events.yml',
      conclusion: 'success',
    },
  };
  let [sha] = await resolveHeadShas(api, 'workflow_run', signal);
  await publishReviewGate(api, sha, RUN);
  assert.equal(writes.at(-1).state, 'failure');
  assert.match(writes.at(-1).description, /PR #28 has 0\/1/);

  pr.head.sha = NEW_HEAD;
  const shas = await resolveHeadShas(api, 'workflow_run', signal);
  assert.deepEqual(new Set(shas), new Set([NEW_HEAD, HEAD]));
  for (sha of shas) await publishReviewGate(api, sha, RUN);
  assert.equal(
    writes.filter((write) => write.path === `/statuses/${NEW_HEAD}`).at(-1).state,
    'failure',
  );
  assert.equal(
    writes.filter((write) => write.path === `/statuses/${HEAD}`).at(-1).state,
    'success',
  );
});
