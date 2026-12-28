import crypto from 'node:crypto';
import {
  createAuthSession,
  deleteAuthSession,
  extractBearerToken,
  getSessionUser,
  hashPassword,
  verifyPassword,
} from './auth.js';

const VALID_SIGNALS = new Set(['Clear', 'Too Fast', 'Need Example']);
const MAX_JSON_BYTES = 256 * 1024;

// Per-session SSE subscribers keyed by join_code (uppercase)
const sseClients = new Map();

function broadcast(joinCode, eventType, payload = {}) {
  const code = String(joinCode || '').toUpperCase();
  const set = sseClients.get(code);
  if (!set || set.size === 0) return;
  const msg = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    try {
      res.write(msg);
    } catch {
      set.delete(res);
    }
  }
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_JSON_BYTES) {
        const err = new Error('Payload too large.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Invalid JSON body.');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function normalizeText(val, maxLen) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function getClientKey(req, user) {
  if (user) return `user_${user.id}`;
  const raw = normalizeText(req.headers['x-client-id'], 80);
  if (/^[a-zA-Z0-9_-]{4,64}$/.test(raw)) return raw;
  return 'anon_default';
}

function csvCell(val) {
  let str = String(val ?? '');
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function generateJoinCode(db) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 20; attempt++) {
    let code = '';
    const bytes = crypto.randomBytes(6);
    for (let i = 0; i < 6; i++) code += alphabet[bytes[i] % alphabet.length];
    const exists = db.prepare('SELECT 1 FROM lecture_sessions WHERE join_code = ?').get(code);
    if (!exists) return code;
  }
  throw new Error('Could not generate unique join code.');
}

function getSessionSnapshot(db, joinCode, viewerKey) {
  const session = db
    .prepare(
      `SELECT ls.*, u.name AS faculty_name
       FROM lecture_sessions ls
       JOIN users u ON u.id = ls.faculty_id
       WHERE ls.join_code = ? COLLATE NOCASE`
    )
    .get(joinCode);

  if (!session) return null;

  const topics = db
    .prepare('SELECT * FROM topics WHERE session_id = ? ORDER BY order_idx ASC, id ASC')
    .all(session.id);

  const pulseCounts = db
    .prepare(
      `SELECT topic_id, signal, COUNT(*) AS count
       FROM pace_pulses
       WHERE session_id = ?
       GROUP BY topic_id, signal`
    )
    .all(session.id);

  const doubtRows = db
    .prepare(
      `SELECT d.*,
              t.title AS topic_title,
              (SELECT COUNT(*) FROM doubt_upvotes du WHERE du.doubt_id = d.id) AS upvotes,
              EXISTS(
                SELECT 1 FROM doubt_upvotes du2 WHERE du2.doubt_id = d.id AND du2.voter_key = ?
              ) AS user_upvoted
       FROM doubts d
       LEFT JOIN topics t ON t.id = d.topic_id
       WHERE d.session_id = ?
       ORDER BY (CASE WHEN d.status = 'Open' THEN 0 ELSE 1 END) ASC, upvotes DESC, d.created_at DESC`
    )
    .all(viewerKey, session.id);

  const doubts = doubtRows.map((d) => ({
    id: d.id,
    topicId: d.topic_id,
    topicTitle: d.topic_title || 'General',
    authorName: d.is_anonymous ? 'Anonymous Student' : d.author_name,
    isAnonymous: Boolean(d.is_anonymous),
    question: d.question,
    status: d.status,
    facultyAnswer: d.faculty_answer || '',
    answeredBy: d.answered_by || '',
    upvotes: Number(d.upvotes || 0),
    userUpvoted: Boolean(d.user_upvoted),
    createdAt: d.created_at,
    answeredAt: d.answered_at,
  }));

  // Build per-topic confusion heatmap metrics
  const topicStats = topics.map((t) => {
    let clear = 0;
    let tooFast = 0;
    let needExample = 0;
    for (const p of pulseCounts) {
      if (p.topic_id !== t.id) continue;
      if (p.signal === 'Clear') clear = Number(p.count);
      else if (p.signal === 'Too Fast') tooFast = Number(p.count);
      else if (p.signal === 'Need Example') needExample = Number(p.count);
    }
    const openDoubts = doubts.filter((d) => d.topicId === t.id && d.status === 'Open').length;
    const totalDoubts = doubts.filter((d) => d.topicId === t.id).length;
    const totalPulses = clear + tooFast + needExample;
    const confused = tooFast + needExample;
    const confusionPct = totalPulses > 0 ? Math.round((confused / totalPulses) * 100) : 0;
    const confusionScore = confused * 2 + openDoubts * 3;
    const priority =
      confusionPct >= 55 || openDoubts >= 2 ? 'Re-explain' : confusionPct >= 25 || openDoubts >= 1 ? 'Review' : 'Understood';

    return {
      id: t.id,
      orderIdx: t.order_idx,
      title: t.title,
      summaryNote: t.summary_note,
      clear,
      tooFast,
      needExample,
      totalPulses,
      openDoubts,
      totalDoubts,
      confusionPct,
      confusionScore,
      priority,
    };
  });

  // Polls with vote counts & caller vote
  const pollRows = db
    .prepare('SELECT * FROM polls WHERE session_id = ? ORDER BY is_active DESC, created_at DESC')
    .all(session.id);

  const polls = pollRows.map((p) => {
    const options = JSON.parse(p.options_json);
    const votes = db
      .prepare('SELECT selected_idx, COUNT(*) AS count FROM poll_votes WHERE poll_id = ? GROUP BY selected_idx')
      .all(p.id);
    const counts = options.map(() => 0);
    let totalVotes = 0;
    for (const v of votes) {
      if (v.selected_idx >= 0 && v.selected_idx < counts.length) {
        counts[v.selected_idx] = Number(v.count);
        totalVotes += Number(v.count);
      }
    }
    const myVote = db
      .prepare('SELECT selected_idx FROM poll_votes WHERE poll_id = ? AND voter_key = ?')
      .get(p.id, viewerKey);
    const correctVotes = counts[p.correct_idx] || 0;
    return {
      id: p.id,
      topicId: p.topic_id,
      question: p.question,
      options,
      correctIdx: p.correct_idx,
      isActive: Boolean(p.is_active),
      counts,
      totalVotes,
      accuracyPct: totalVotes > 0 ? Math.round((correctVotes / totalVotes) * 100) : 0,
      userSelectedIdx: myVote ? Number(myVote.selected_idx) : null,
      createdAt: p.created_at,
    };
  });

  const totals = topicStats.reduce(
    (acc, t) => {
      acc.clear += t.clear;
      acc.tooFast += t.tooFast;
      acc.needExample += t.needExample;
      return acc;
    },
    { clear: 0, tooFast: 0, needExample: 0 }
  );

  return {
    session: {
      id: session.id,
      joinCode: session.join_code,
      title: session.title,
      courseCode: session.course_code,
      facultyName: session.faculty_name,
      activeTopicId: session.active_topic_id,
      status: session.status,
      createdAt: session.created_at,
    },
    totals: {
      ...totals,
      totalPulses: totals.clear + totals.tooFast + totals.needExample,
      totalDoubts: doubts.length,
      openDoubts: doubts.filter((d) => d.status === 'Open').length,
      answeredDoubts: doubts.filter((d) => d.status === 'Answered').length,
    },
    topics: topicStats,
    doubts,
    polls,
  };
}

export async function handleApiRequest(req, res, url, { db }) {
  const method = req.method || 'GET';
  const pathname = url.pathname;
  const user = getSessionUser(db, req);
  const clientKey = getClientKey(req, user);

  try {
    // Health
    if (method === 'GET' && pathname === '/api/health') {
      const counts = db
        .prepare(
          'SELECT (SELECT COUNT(*) FROM lecture_sessions) AS sessions, (SELECT COUNT(*) FROM doubts) AS doubts'
        )
        .get();
      return sendJson(res, 200, {
        status: 'ok',
        service: 'classlens-api',
        sessions: counts.sessions,
        doubts: counts.doubts,
        timestamp: new Date().toISOString(),
      });
    }

    // Auth
    if (method === 'POST' && pathname === '/api/auth/register') {
      const body = await readJsonBody(req);
      const name = normalizeText(body.name, 80);
      const email = normalizeText(body.email, 120).toLowerCase();
      const password = typeof body.password === 'string' ? body.password : '';
      const department = normalizeText(body.department, 40) || 'CSE';

      if (name.length < 2) return sendJson(res, 400, { error: 'Name must be at least 2 characters.' });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return sendJson(res, 400, { error: 'Enter a valid email address.' });
      if (password.length < 6) return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });

      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) return sendJson(res, 409, { error: 'Email is already registered.' });

      // Public registration always creates 'student' role
      const info = db
        .prepare("INSERT INTO users (name, email, password_hash, role, department) VALUES (?, ?, ?, 'student', ?)")
        .run(name, email, hashPassword(password), department);
      const userId = Number(info.lastInsertRowid);
      const session = createAuthSession(db, userId);

      return sendJson(res, 201, {
        token: session.token,
        expiresAt: session.expiresAt,
        user: { id: userId, name, email, role: 'student', department },
      });
    }

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody(req);
      const email = normalizeText(body.email, 120).toLowerCase();
      const password = typeof body.password === 'string' ? body.password : '';
      const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      if (!row || !verifyPassword(password, row.password_hash)) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }
      const session = createAuthSession(db, row.id);
      return sendJson(res, 200, {
        token: session.token,
        expiresAt: session.expiresAt,
        user: {
          id: row.id,
          name: row.name,
          email: row.email,
          role: row.role,
          department: row.department,
        },
      });
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      deleteAuthSession(db, extractBearerToken(req));
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
      return sendJson(res, 200, { user });
    }

    // List lecture sessions
    if (method === 'GET' && pathname === '/api/sessions') {
      const rows = db
        .prepare(
          `SELECT ls.id, ls.join_code, ls.title, ls.course_code, ls.status, ls.created_at,
                  u.name AS faculty_name,
                  (SELECT COUNT(*) FROM topics t WHERE t.session_id = ls.id) AS topic_count,
                  (SELECT COUNT(*) FROM doubts d WHERE d.session_id = ls.id AND d.status = 'Open') AS open_doubts,
                  (SELECT COUNT(*) FROM pace_pulses p WHERE p.session_id = ls.id) AS pulse_count
           FROM lecture_sessions ls
           JOIN users u ON u.id = ls.faculty_id
           ORDER BY (CASE WHEN ls.status = 'live' THEN 0 ELSE 1 END) ASC, ls.created_at DESC`
        )
        .all()
        .map((r) => ({
          id: r.id,
          joinCode: r.join_code,
          title: r.title,
          courseCode: r.course_code,
          status: r.status,
          facultyName: r.faculty_name,
          topicCount: Number(r.topic_count),
          openDoubts: Number(r.open_doubts),
          pulseCount: Number(r.pulse_count),
          createdAt: r.created_at,
        }));
      return sendJson(res, 200, { sessions: rows });
    }

    // Create lecture session (faculty only)
    if (method === 'POST' && pathname === '/api/sessions') {
      if (!user || user.role !== 'faculty') {
        return sendJson(res, 403, { error: 'Only faculty accounts can create lecture sessions.' });
      }
      const body = await readJsonBody(req);
      const title = normalizeText(body.title, 120);
      const courseCode = normalizeText(body.courseCode, 20).toUpperCase() || 'GEN101';
      const rawTopics = Array.isArray(body.topics)
        ? body.topics.map((t) => normalizeText(t, 90)).filter(Boolean)
        : [];

      if (title.length < 4) return sendJson(res, 400, { error: 'Lecture title must be at least 4 characters.' });
      if (rawTopics.length === 0) return sendJson(res, 400, { error: 'Add at least one lecture topic.' });

      const joinCode = generateJoinCode(db);
      const info = db
        .prepare(
          "INSERT INTO lecture_sessions (join_code, title, course_code, faculty_id, status) VALUES (?, ?, ?, ?, 'live')"
        )
        .run(joinCode, title, courseCode, user.id);
      const sessionId = Number(info.lastInsertRowid);

      const insTopic = db.prepare(
        'INSERT INTO topics (session_id, title, order_idx, summary_note) VALUES (?, ?, ?, ?)'
      );
      let firstTopicId = null;
      rawTopics.slice(0, 12).forEach((tTitle, idx) => {
        const tId = Number(insTopic.run(sessionId, tTitle, idx + 1, '').lastInsertRowid);
        if (idx === 0) firstTopicId = tId;
      });
      db.prepare('UPDATE lecture_sessions SET active_topic_id = ? WHERE id = ?').run(firstTopicId, sessionId);

      return sendJson(res, 201, getSessionSnapshot(db, joinCode, clientKey));
    }

    // Session sub-routes: /api/sessions/:code/...
    const sessMatch = pathname.match(/^\/api\/sessions\/([A-Za-z0-9]{4,10})(?:\/([a-z-]+)(?:\/(\d+))?)?$/);
    if (sessMatch) {
      const joinCode = sessMatch[1].toUpperCase();
      const sub = sessMatch[2] || '';
      const subId = sessMatch[3] ? Number(sessMatch[3]) : null;

      // SSE Live Stream
      if (method === 'GET' && sub === 'stream') {
        const exists = db.prepare('SELECT id FROM lecture_sessions WHERE join_code = ? COLLATE NOCASE').get(joinCode);
        if (!exists) return sendJson(res, 404, { error: 'Session not found.' });

        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ joinCode })}\n\n`);

        if (!sseClients.has(joinCode)) sseClients.set(joinCode, new Set());
        sseClients.get(joinCode).add(res);

        const heartbeat = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            clearInterval(heartbeat);
          }
        }, 25000);

        req.on('close', () => {
          clearInterval(heartbeat);
          sseClients.get(joinCode)?.delete(res);
        });
        return;
      }

      // CSV export (post-class confusion summary)
      if (method === 'GET' && sub === 'export') {
        const snap = getSessionSnapshot(db, joinCode, clientKey);
        if (!snap) return sendJson(res, 404, { error: 'Session not found.' });

        const header = ['Order', 'Topic', 'Clear', 'Too Fast', 'Need Example', 'Open Doubts', 'Confusion %', 'Priority'];
        const lines = [header.map(csvCell).join(',')];
        for (const t of snap.topics) {
          lines.push(
            [t.orderIdx, t.title, t.clear, t.tooFast, t.needExample, t.openDoubts, `${t.confusionPct}%`, t.priority]
              .map(csvCell)
              .join(',')
          );
        }
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="classlens-${joinCode}-summary.csv"`,
          'X-Content-Type-Options': 'nosniff',
        });
        return res.end(lines.join('\r\n'));
      }

      // Full snapshot
      if (method === 'GET' && !sub) {
        const snap = getSessionSnapshot(db, joinCode, clientKey);
        if (!snap) return sendJson(res, 404, { error: 'Lecture session code not found.' });
        return sendJson(res, 200, snap);
      }

      // Lookup session row for mutating routes
      const sessionRow = db
        .prepare('SELECT * FROM lecture_sessions WHERE join_code = ? COLLATE NOCASE')
        .get(joinCode);
      if (!sessionRow) return sendJson(res, 404, { error: 'Lecture session code not found.' });

      // Faculty: update active topic or end/reopen session
      if (method === 'PATCH' && !sub) {
        if (!user || user.role !== 'faculty') {
          return sendJson(res, 403, { error: 'Only faculty can control lecture topics or session status.' });
        }
        const body = await readJsonBody(req);
        if (body.activeTopicId !== undefined) {
          const validTopic = db
            .prepare('SELECT id FROM topics WHERE id = ? AND session_id = ?')
            .get(Number(body.activeTopicId), sessionRow.id);
          if (!validTopic) return sendJson(res, 400, { error: 'Topic does not belong to this session.' });
          db.prepare('UPDATE lecture_sessions SET active_topic_id = ? WHERE id = ?').run(validTopic.id, sessionRow.id);
        }
        if (body.status === 'live' || body.status === 'ended') {
          db.prepare('UPDATE lecture_sessions SET status = ? WHERE id = ?').run(body.status, sessionRow.id);
        }
        broadcast(joinCode, 'update', { reason: 'session' });
        return sendJson(res, 200, getSessionSnapshot(db, joinCode, clientKey));
      }

      // Student pace pulse
      if (method === 'POST' && sub === 'pulses') {
        const body = await readJsonBody(req);
        const signal = normalizeText(body.signal, 30);
        if (!VALID_SIGNALS.has(signal)) {
          return sendJson(res, 400, { error: 'Signal must be Clear, Too Fast, or Need Example.' });
        }
        const topicId = Number(body.topicId || sessionRow.active_topic_id);
        const validTopic = db
          .prepare('SELECT id FROM topics WHERE id = ? AND session_id = ?')
          .get(topicId, sessionRow.id);
        if (!validTopic) return sendJson(res, 400, { error: 'Select a valid topic.' });

        db.prepare('INSERT INTO pace_pulses (session_id, topic_id, signal, client_key) VALUES (?, ?, ?, ?)').run(
          sessionRow.id,
          validTopic.id,
          signal,
          clientKey
        );
        broadcast(joinCode, 'update', { reason: 'pulse' });
        return sendJson(res, 201, { ok: true, signal, topicId: validTopic.id });
      }

      // Post doubt (anonymous by default)
      if (method === 'POST' && sub === 'doubts' && !subId) {
        const body = await readJsonBody(req);
        const question = normalizeText(body.question, 500);
        if (question.length < 5) {
          return sendJson(res, 400, { error: 'Doubt must be at least 5 characters.' });
        }
        const isAnonymous = body.isAnonymous === false ? 0 : 1;
        const customName = normalizeText(body.authorName, 50);
        const authorName = isAnonymous
          ? 'Anonymous Student'
          : (user ? user.name : customName) || 'Student';
        const topicId = body.topicId ? Number(body.topicId) : sessionRow.active_topic_id;

        const info = db
          .prepare(
            `INSERT INTO doubts (session_id, topic_id, author_name, author_user_id, is_anonymous, question, status)
             VALUES (?, ?, ?, ?, ?, ?, 'Open')`
          )
          .run(sessionRow.id, topicId || null, authorName, user ? user.id : null, isAnonymous, question);

        const doubtId = Number(info.lastInsertRowid);
        // Creator automatically upvotes their own doubt
        db.prepare('INSERT OR IGNORE INTO doubt_upvotes (doubt_id, voter_key) VALUES (?, ?)').run(doubtId, clientKey);

        broadcast(joinCode, 'update', { reason: 'doubt' });
        return sendJson(res, 201, { ok: true, doubtId });
      }

      // Faculty: answer/resolve doubt
      if (method === 'PATCH' && sub === 'doubts' && subId) {
        if (!user || user.role !== 'faculty') {
          return sendJson(res, 403, { error: 'Only faculty can answer or resolve doubts.' });
        }
        const doubt = db
          .prepare('SELECT * FROM doubts WHERE id = ? AND session_id = ?')
          .get(subId, sessionRow.id);
        if (!doubt) return sendJson(res, 404, { error: 'Doubt not found.' });

        const body = await readJsonBody(req);
        const answer = normalizeText(body.facultyAnswer, 1000);
        const nextStatus = body.status === 'Open' ? 'Open' : 'Answered';
        const answeredAt = nextStatus === 'Answered' ? new Date().toISOString() : null;

        db.prepare(
          'UPDATE doubts SET status = ?, faculty_answer = ?, answered_by = ?, answered_at = ? WHERE id = ?'
        ).run(nextStatus, answer || doubt.faculty_answer, user.name, answeredAt, doubt.id);

        broadcast(joinCode, 'update', { reason: 'doubt-answer' });
        return sendJson(res, 200, { ok: true, doubtId: doubt.id, status: nextStatus });
      }

      // Create Concept Check Poll (faculty only)
      if (method === 'POST' && sub === 'polls' && !subId) {
        if (!user || user.role !== 'faculty') {
          return sendJson(res, 403, { error: 'Only faculty can launch concept check polls.' });
        }
        const body = await readJsonBody(req);
        const question = normalizeText(body.question, 250);
        const options = Array.isArray(body.options)
          ? body.options.map((o) => normalizeText(o, 120)).filter(Boolean)
          : [];
        const correctIdx = Number(body.correctIdx);
        const topicId = body.topicId ? Number(body.topicId) : sessionRow.active_topic_id;

        if (question.length < 5) return sendJson(res, 400, { error: 'Poll question is too short.' });
        if (options.length < 2 || options.length > 5) {
          return sendJson(res, 400, { error: 'Provide between 2 and 5 answer options.' });
        }
        if (!Number.isInteger(correctIdx) || correctIdx < 0 || correctIdx >= options.length) {
          return sendJson(res, 400, { error: 'Select a valid correct answer option.' });
        }

        // Close any previously active poll in this session
        db.prepare('UPDATE polls SET is_active = 0 WHERE session_id = ?').run(sessionRow.id);
        const info = db
          .prepare(
            'INSERT INTO polls (session_id, topic_id, question, options_json, correct_idx, is_active) VALUES (?, ?, ?, ?, ?, 1)'
          )
          .run(sessionRow.id, topicId || null, question, JSON.stringify(options), correctIdx);

        broadcast(joinCode, 'update', { reason: 'poll' });
        return sendJson(res, 201, { ok: true, pollId: Number(info.lastInsertRowid) });
      }

      // Close poll (faculty only)
      if (method === 'PATCH' && sub === 'polls' && subId) {
        if (!user || user.role !== 'faculty') {
          return sendJson(res, 403, { error: 'Only faculty can close polls.' });
        }
        db.prepare('UPDATE polls SET is_active = 0 WHERE id = ? AND session_id = ?').run(subId, sessionRow.id);
        broadcast(joinCode, 'update', { reason: 'poll-close' });
        return sendJson(res, 200, { ok: true });
      }
    }

    // Doubt upvote toggle: /api/doubts/:id/upvote
    const upvoteMatch = pathname.match(/^\/api\/doubts\/(\d+)\/upvote$/);
    if (method === 'POST' && upvoteMatch) {
      const doubtId = Number(upvoteMatch[1]);
      const doubt = db
        .prepare(
          `SELECT d.id, ls.join_code
           FROM doubts d
           JOIN lecture_sessions ls ON ls.id = d.session_id
           WHERE d.id = ?`
        )
        .get(doubtId);
      if (!doubt) return sendJson(res, 404, { error: 'Doubt not found.' });

      const existing = db
        .prepare('SELECT 1 FROM doubt_upvotes WHERE doubt_id = ? AND voter_key = ?')
        .get(doubtId, clientKey);
      if (existing) {
        db.prepare('DELETE FROM doubt_upvotes WHERE doubt_id = ? AND voter_key = ?').run(doubtId, clientKey);
      } else {
        db.prepare('INSERT INTO doubt_upvotes (doubt_id, voter_key) VALUES (?, ?)').run(doubtId, clientKey);
      }
      const count = db.prepare('SELECT COUNT(*) AS c FROM doubt_upvotes WHERE doubt_id = ?').get(doubtId).c;
      broadcast(doubt.join_code, 'update', { reason: 'upvote' });
      return sendJson(res, 200, { doubtId, upvotes: Number(count), userUpvoted: !existing });
    }

    // Poll vote: /api/polls/:id/vote
    const pollVoteMatch = pathname.match(/^\/api\/polls\/(\d+)\/vote$/);
    if (method === 'POST' && pollVoteMatch) {
      const pollId = Number(pollVoteMatch[1]);
      const poll = db
        .prepare(
          `SELECT p.*, ls.join_code
           FROM polls p
           JOIN lecture_sessions ls ON ls.id = p.session_id
           WHERE p.id = ?`
        )
        .get(pollId);
      if (!poll) return sendJson(res, 404, { error: 'Poll not found.' });
      if (!poll.is_active) return sendJson(res, 400, { error: 'This poll is closed.' });

      const body = await readJsonBody(req);
      const options = JSON.parse(poll.options_json);
      const selectedIdx = Number(body.selectedIdx);
      if (!Number.isInteger(selectedIdx) || selectedIdx < 0 || selectedIdx >= options.length) {
        return sendJson(res, 400, { error: 'Select a valid option.' });
      }

      db.prepare(
        `INSERT INTO poll_votes (poll_id, voter_key, selected_idx)
         VALUES (?, ?, ?)
         ON CONFLICT(poll_id, voter_key) DO UPDATE SET selected_idx = excluded.selected_idx`
      ).run(pollId, clientKey, selectedIdx);

      broadcast(poll.join_code, 'update', { reason: 'poll-vote' });
      return sendJson(res, 200, {
        ok: true,
        pollId,
        selectedIdx,
        isCorrect: selectedIdx === poll.correct_idx,
      });
    }

    return sendJson(res, 404, { error: 'API endpoint not found.' });
  } catch (err) {
    const code = err.statusCode || 500;
    return sendJson(res, code, {
      error: code >= 500 ? 'Internal server error.' : err.message,
    });
  }
}
