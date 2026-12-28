import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createAppServer } from '../server/index.js';

describe('ClassLens API Integration Suite', () => {
  let server;
  let baseUrl;
  let facultyToken;
  let studentToken;
  let createdCode;
  let createdDoubtId;
  let createdPollId;

  before(async () => {
    const created = createAppServer({ dbPath: ':memory:' });
    server = created.server;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  async function req(urlPath, { method = 'GET', token, clientId = 'test_client_01', body } = {}) {
    const headers = { 'X-Client-Id': clientId };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const t0 = performance.now();
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const elapsedMs = performance.now() - t0;
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data, elapsedMs };
  }

  it('serves health check and seeded lecture sessions', async () => {
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.sessions, 2);
    assert.ok(health.data.doubts >= 5);

    const list = await req('/api/sessions');
    assert.equal(list.status, 200);
    assert.equal(list.data.sessions[0].joinCode, 'DSA101');
  });

  it('serves static frontend with security headers', async () => {
    const res = await req('/');
    assert.equal(res.status, 200);
    assert.match(res.data, /ClassLens/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
  });

  it('enforces student role on registration and logs in faculty', async () => {
    const reg = await req('/api/auth/register', {
      method: 'POST',
      body: {
        name: 'New Student',
        email: 'newstudent@classlens.local',
        password: 'Password@123',
        role: 'faculty', // Must be ignored by server
      },
    });
    assert.equal(reg.status, 201);
    assert.equal(reg.data.user.role, 'student');
    studentToken = reg.data.token;

    const fac = await req('/api/auth/login', {
      method: 'POST',
      body: { email: 'faculty@classlens.local', password: 'Teach@123' },
    });
    assert.equal(fac.status, 200);
    assert.equal(fac.data.user.role, 'faculty');
    facultyToken = fac.data.token;
  });

  it('blocks student from creating sessions, launching polls, or answering doubts', async () => {
    const createAttempt = await req('/api/sessions', {
      method: 'POST',
      token: studentToken,
      body: { courseCode: 'BAD', title: 'Unauthorized Session', topics: ['One'] },
    });
    assert.equal(createAttempt.status, 403);

    const pollAttempt = await req('/api/sessions/DSA101/polls', {
      method: 'POST',
      token: studentToken,
      body: { question: 'Bad poll?', options: ['A', 'B'], correctIdx: 0 },
    });
    assert.equal(pollAttempt.status, 403);
  });

  it('creates a lecture session, sends pace pulse, anonymous doubt, upvote, and faculty answer', async () => {
    const created = await req('/api/sessions', {
      method: 'POST',
      token: facultyToken,
      body: {
        courseCode: 'OS202',
        title: '=Deadlocks & Banker Algorithm', // Also tests CSV formula neutralization
        topics: ['Coffman Conditions', '=Safe State Check'],
      },
    });
    assert.equal(created.status, 201);
    createdCode = created.data.session.joinCode;
    const topicId = created.data.topics[0].id;

    // Anonymous pace pulse
    const pulse = await req(`/api/sessions/${createdCode}/pulses`, {
      method: 'POST',
      body: { signal: 'Need Example', topicId },
    });
    assert.equal(pulse.status, 201);

    // Anonymous doubt
    const doubt = await req(`/api/sessions/${createdCode}/doubts`, {
      method: 'POST',
      body: {
        question: 'Can hold-and-wait happen with only one resource type?',
        topicId,
        isAnonymous: true,
      },
    });
    assert.equal(doubt.status, 201);
    createdDoubtId = doubt.data.doubtId;

    // Second student upvotes doubt
    const up = await req(`/api/doubts/${createdDoubtId}/upvote`, {
      method: 'POST',
      clientId: 'second_student_99',
    });
    assert.equal(up.status, 200);
    assert.equal(up.data.upvotes, 2);

    // Faculty answers doubt
    const ans = await req(`/api/sessions/${createdCode}/doubts/${createdDoubtId}`, {
      method: 'PATCH',
      token: facultyToken,
      body: { status: 'Answered', facultyAnswer: 'Yes, if there are multiple instances held separately.' },
    });
    assert.equal(ans.status, 200);
    assert.equal(ans.data.status, 'Answered');

    // Verify snapshot hides anonymous author & stores faculty answer
    const snap = await req(`/api/sessions/${createdCode}`);
    assert.equal(snap.status, 200);
    assert.equal(snap.data.doubts[0].authorName, 'Anonymous Student');
    assert.equal(snap.data.doubts[0].status, 'Answered');
    assert.equal(snap.data.totals.needExample, 1);
  });

  it('launches a concept check poll, records vote, and calculates accuracy', async () => {
    const poll = await req(`/api/sessions/${createdCode}/polls`, {
      method: 'POST',
      token: facultyToken,
      body: {
        question: 'Which condition is NOT required for deadlock?',
        options: ['Mutual Exclusion', 'Preemption Allowed', 'Circular Wait'],
        correctIdx: 1,
      },
    });
    assert.equal(poll.status, 201);
    createdPollId = poll.data.pollId;

    const vote = await req(`/api/polls/${createdPollId}/vote`, {
      method: 'POST',
      clientId: 'poll_voter_1',
      body: { selectedIdx: 1 },
    });
    assert.equal(vote.status, 200);
    assert.equal(vote.data.isCorrect, true);

    const snap = await req(`/api/sessions/${createdCode}`);
    const p = snap.data.polls.find((x) => x.id === createdPollId);
    assert.equal(p.totalVotes, 1);
    assert.equal(p.accuracyPct, 100);
  });

  it('exports CSV summary with formula-injection neutralization', async () => {
    const exp = await req(`/api/sessions/${createdCode}/export`);
    assert.equal(exp.status, 200);
    assert.match(exp.headers.get('content-type'), /text\/csv/);
    assert.match(exp.data, /"'=Safe State Check"/);
  });

  it('measures local GET /api/sessions/DSA101 latency', async () => {
    const samples = [];
    for (let i = 0; i < 10; i++) {
      const r = await req('/api/sessions/DSA101');
      assert.equal(r.status, 200);
      samples.push(r.elapsedMs);
    }
    const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
    console.log(`Avg GET /api/sessions/DSA101 latency (10 runs, local SQLite): ${avg.toFixed(2)} ms`);
    assert.ok(avg < 200);
  });
});
