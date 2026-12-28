import { renderConfusionHeatmapSvg, renderPaceDonut } from './charts.js';

const TOKEN_KEY = 'classlens_token';
const CLIENT_ID_KEY = 'classlens_client_id';

function ensureClientId() {
  let id = localStorage.getItem(CLIENT_ID_KEY);
  if (!id || !/^[a-zA-Z0-9_-]{8,64}$/.test(id)) {
    const arr = new Uint8Array(8);
    crypto.getRandomValues(arr);
    id = `cl_${Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('')}`;
    localStorage.setItem(CLIENT_ID_KEY, id);
  }
  return id;
}

const state = {
  view: 'lobby',
  token: localStorage.getItem(TOKEN_KEY) || '',
  clientId: ensureClientId(),
  user: null,
  sessions: [],
  activeCode: 'DSA101',
  snapshot: null,
  doubtFilter: 'All',
  sse: null,
};

const appRoot = document.getElementById('appRoot');
const authArea = document.getElementById('authArea');
const modalRoot = document.getElementById('modalRoot');
const toastRoot = document.getElementById('toastRoot');

function esc(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function timeAgo(iso) {
  const sec = Math.max(1, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function toast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  toastRoot.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

async function api(path, options = {}) {
  const headers = {
    'X-Client-Id': state.clientId,
    ...(options.headers || {}),
  };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function setToken(token) {
  state.token = token || '';
  if (state.token) localStorage.setItem(TOKEN_KEY, state.token);
  else localStorage.removeItem(TOKEN_KEY);
}

function closeSse() {
  if (state.sse) {
    state.sse.close();
    state.sse = null;
  }
}

function connectSse(joinCode) {
  closeSse();
  if (!joinCode || typeof EventSource === 'undefined') return;
  const es = new EventSource(`/api/sessions/${encodeURIComponent(joinCode)}/stream`);
  es.addEventListener('update', async () => {
    if (state.view === 'lobby') return;
    try {
      state.snapshot = await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`);
      renderCurrentView();
    } catch {
      // ignore transient reconnect hiccup
    }
  });
  state.sse = es;
}

async function restoreSession() {
  if (!state.token) return;
  try {
    const res = await api('/api/auth/me');
    state.user = res.user;
  } catch {
    setToken('');
    state.user = null;
  }
}

async function loadData() {
  if (state.view === 'lobby') {
    const res = await api('/api/sessions');
    state.sessions = res.sessions;
  } else {
    state.snapshot = await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`);
    const res = await api('/api/sessions');
    state.sessions = res.sessions;
  }
}

function renderAuthArea() {
  if (state.user) {
    const initial = state.user.name.trim().charAt(0).toUpperCase();
    authArea.innerHTML = `
      <div class="user-chip">
        <span class="user-avatar">${esc(initial)}</span>
        <strong>${esc(state.user.name.split(' ')[0])}</strong>
        <span class="role-tag ${state.user.role === 'faculty' ? 'faculty' : ''}">${esc(state.user.role)}</span>
      </div>
      <button class="btn btn-sm" id="logoutBtn" type="button">Sign out</button>
    `;
    document.getElementById('logoutBtn')?.addEventListener('click', handleLogout);
  } else {
    authArea.innerHTML = `
      <button class="btn btn-sm" id="openLoginBtn" type="button">Sign in</button>
      <button class="btn btn-primary btn-sm" id="openRegBtn" type="button">Join</button>
    `;
    document.getElementById('openLoginBtn')?.addEventListener('click', () => openAuthModal('login'));
    document.getElementById('openRegBtn')?.addEventListener('click', () => openAuthModal('register'));
  }
}

function updateNav() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nav === state.view);
  });
}

async function navigate(view, code = null) {
  if (code) state.activeCode = code.toUpperCase();
  state.view = view;
  window.location.hash = view === 'lobby' ? 'lobby' : `${view}/${state.activeCode}`;
  updateNav();
  appRoot.innerHTML = '<div class="loading-state">Loading…</div>';
  try {
    await loadData();
    if (view === 'lobby') closeSse();
    else connectSse(state.activeCode);
    renderCurrentView();
  } catch (err) {
    toast(err.message, 'error');
    if (view !== 'lobby') {
      state.view = 'lobby';
      await loadData();
      renderCurrentView();
    }
  }
}

function renderCurrentView() {
  renderAuthArea();
  updateNav();
  if (state.view === 'lobby') renderLobby();
  else if (state.view === 'live') renderStudentRoom();
  else if (state.view === 'heatmap') renderHeatmapView();
  else if (state.view === 'faculty') renderFacultyView();
}

function renderLobby() {
  const cards = state.sessions
    .map(
      (s) => `
      <article class="session-card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <span class="badge badge-code">${esc(s.joinCode)}</span>
          <span class="badge ${s.status === 'live' ? 'badge-live' : 'badge-ended'}">
            ${s.status === 'live' ? '<span class="live-dot"></span> Live' : 'Ended'}
          </span>
        </div>
        <div>
          <small style="color:var(--primary);font-weight:700;">${esc(s.courseCode)}</small>
          <h3 style="margin:2px 0 4px;font-size:1.06rem;">${esc(s.title)}</h3>
          <small class="field-hint">${esc(s.facultyName)}</small>
        </div>
        <div style="display:flex;gap:14px;font-size:0.8rem;color:var(--text-muted);margin-top:auto;">
          <span>${s.topicCount} topics</span>
          <span>${s.pulseCount} pulses</span>
          <span>${s.openDoubts} open doubts</span>
        </div>
        <div style="display:flex;gap:8px;margin-top:6px;">
          <button class="btn btn-primary btn-sm" style="flex:1;" data-enter-room="${esc(s.joinCode)}" type="button">
            ${s.status === 'live' ? 'Join Live Room' : 'View Doubts'}
          </button>
          <button class="btn btn-sm" data-enter-heatmap="${esc(s.joinCode)}" type="button">Heatmap</button>
        </div>
      </article>
    `
    )
    .join('');

  appRoot.innerHTML = `
    <section class="hero">
      <div>
        <h1>Fix one-way lectures with real-time student feedback.</h1>
        <p>Join anonymously with a class code to flag fast pacing, upvote shared doubts without interrupting class, answer concept-check polls, and generate instant revision heatmaps.</p>
      </div>
      <form class="join-box" id="joinCodeForm">
        <input id="joinCodeInput" maxlength="10" placeholder="DSA101" aria-label="Lecture join code" required />
        <button class="btn btn-hero-light" type="submit">Join Class</button>
      </form>
    </section>

    <div class="section-head">
      <div>
        <h2>Active &amp; Recent Lecture Sessions</h2>
        <p>Pick a demo session below or enter a 6-character code above.</p>
      </div>
      <button class="btn btn-primary btn-sm" id="lobbyFacultyBtn" type="button">Open Faculty Console</button>
    </div>

    <section class="session-grid">${cards || '<div class="empty-state">No sessions yet.</div>'}</section>
  `;

  document.getElementById('joinCodeForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const code = document.getElementById('joinCodeInput').value.trim().toUpperCase();
    if (code.length < 4) return toast('Enter a valid class join code.', 'error');
    navigate('live', code);
  });

  document.getElementById('lobbyFacultyBtn')?.addEventListener('click', () => navigate('faculty'));

  appRoot.querySelectorAll('[data-enter-room]').forEach((b) => {
    b.addEventListener('click', () => navigate('live', b.dataset.enterRoom));
  });
  appRoot.querySelectorAll('[data-enter-heatmap]').forEach((b) => {
    b.addEventListener('click', () => navigate('heatmap', b.dataset.enterHeatmap));
  });
}

function renderSessionSwitcher() {
  return `
    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      <select class="select" id="sessionSwitch" style="width:auto;min-width:210px;padding:6px 10px;font-size:0.83rem;">
        ${state.sessions
          .map(
            (s) =>
              `<option value="${esc(s.joinCode)}" ${s.joinCode === state.activeCode ? 'selected' : ''}>${esc(s.joinCode)} · ${esc(s.courseCode)} (${s.status})</option>`
          )
          .join('')}
      </select>
      <a class="btn btn-sm" href="/api/sessions/${encodeURIComponent(state.activeCode)}/export" download>Export CSV</a>
    </div>
  `;
}

function bindSessionSwitch() {
  document.getElementById('sessionSwitch')?.addEventListener('change', (e) => {
    navigate(state.view, e.target.value);
  });
}

function renderStudentRoom() {
  const snap = state.snapshot;
  if (!snap) return;
  const activeTopic = snap.topics.find((t) => t.id === snap.session.activeTopicId) || snap.topics[0];
  const activePoll = snap.polls.find((p) => p.isActive) || snap.polls[0];

  const visibleDoubts = snap.doubts.filter((d) =>
    state.doubtFilter === 'All' ? true : d.status === state.doubtFilter
  );

  const pollHtml = activePoll
    ? `
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
          <strong style="font-size:0.95rem;">Concept Check Poll</strong>
          <span class="badge ${activePoll.isActive ? 'badge-live' : 'badge-ended'}">
            ${activePoll.isActive ? 'Open' : 'Closed'} · ${activePoll.totalVotes} vote${activePoll.totalVotes === 1 ? '' : 's'}
          </span>
        </div>
        <p style="margin:0 0 12px;font-weight:600;font-size:0.92rem;">${esc(activePoll.question)}</p>
        <div>
          ${activePoll.options
            .map((opt, idx) => {
              const count = activePoll.counts[idx] || 0;
              const pct = activePoll.totalVotes > 0 ? Math.round((count / activePoll.totalVotes) * 100) : 0;
              const showResults = activePoll.userSelectedIdx !== null || !activePoll.isActive;
              const isSelected = activePoll.userSelectedIdx === idx;
              const isCorrect = idx === activePoll.correctIdx;
              return `
                <button
                  class="poll-opt ${isSelected ? 'selected' : ''} ${showResults && isCorrect ? 'correct' : ''}"
                  data-vote-poll="${activePoll.id}"
                  data-vote-opt="${idx}"
                  ${!activePoll.isActive ? 'disabled' : ''}
                  type="button"
                >
                  ${showResults ? `<div class="poll-bar-bg" style="width:${pct}%;"></div>` : ''}
                  <span>${esc(opt)} ${showResults && isCorrect ? '✓' : ''}</span>
                  <span>${showResults ? `${pct}%` : ''}</span>
                </button>
              `;
            })
            .join('')}
        </div>
        ${
          activePoll.userSelectedIdx !== null || !activePoll.isActive
            ? `<small class="field-hint">Class accuracy on this concept: <strong>${activePoll.accuracyPct}%</strong></small>`
            : '<small class="field-hint">Pick an option to check your understanding instantly.</small>'
        }
      </div>
    `
    : `<div class="panel"><p class="field-hint" style="margin:0;">No concept check poll launched yet.</p></div>`;

  appRoot.innerHTML = `
    <div class="section-head">
      <div>
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:4px;flex-wrap:wrap;">
          <span class="badge badge-code">${esc(snap.session.joinCode)}</span>
          <span class="badge ${snap.session.status === 'live' ? 'badge-live' : 'badge-ended'}">
            ${snap.session.status === 'live' ? '<span class="live-dot"></span> Live Sync' : 'Ended'}
          </span>
          <small class="field-hint">${esc(snap.session.courseCode)} · ${esc(snap.session.facultyName)}</small>
        </div>
        <h2>${esc(snap.session.title)}</h2>
      </div>
      ${renderSessionSwitcher()}
    </div>

    <div class="room-layout">
      <div class="stack">
        <div class="panel">
          <div class="active-topic-banner">
            <small>Current Lecture Topic</small>
            <h3>${activeTopic ? `${activeTopic.orderIdx}. ${esc(activeTopic.title)}` : 'General Discussion'}</h3>
            <p class="field-hint" style="margin:0;">${activeTopic ? esc(activeTopic.summaryNote || 'Tap how well you followed this topic below.') : ''}</p>
          </div>

          <div class="pulse-grid">
            <button class="pulse-btn pulse-clear" data-pulse="Clear" type="button">
              <span>Got it (Clear)</span>
              <span class="pulse-count">${activeTopic ? activeTopic.clear : 0}</span>
            </button>
            <button class="pulse-btn pulse-example" data-pulse="Need Example" type="button">
              <span>Need Example</span>
              <span class="pulse-count">${activeTopic ? activeTopic.needExample : 0}</span>
            </button>
            <button class="pulse-btn pulse-fast" data-pulse="Too Fast" type="button">
              <span>Too Fast!</span>
              <span class="pulse-count">${activeTopic ? activeTopic.tooFast : 0}</span>
            </button>
          </div>
          <small class="field-hint" style="display:block;margin-top:8px;">Feedback is 100% anonymous and updates the faculty screen live.</small>
        </div>

        <div class="panel">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;flex-wrap:wrap;">
            <strong style="font-size:0.98rem;">Student Doubt Wall (${visibleDoubts.length})</strong>
            <div style="display:flex;gap:6px;">
              ${['All', 'Open', 'Answered']
                .map(
                  (f) => `<button class="btn btn-sm ${state.doubtFilter === f ? 'btn-primary' : ''}" data-doubt-filter="${f}" type="button">${f}</button>`
                )
                .join('')}
            </div>
          </div>

          <div class="stack" style="gap:10px;">
            ${
              visibleDoubts.length > 0
                ? visibleDoubts
                    .map(
                      (d) => `
                <article class="doubt-card ${d.status === 'Answered' ? 'answered' : ''}">
                  <div class="upvote-col">
                    <button class="upvote-btn ${d.userUpvoted ? 'active' : ''}" data-upvote-doubt="${d.id}" type="button" title="I have this same doubt">
                      <span>▲</span>
                      <span>${d.upvotes}</span>
                    </button>
                  </div>
                  <div>
                    <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-bottom:4px;">
                      <span class="badge ${d.status === 'Answered' ? 'badge-answered' : 'badge-open'}">${esc(d.status)}</span>
                      <span class="field-hint">${esc(d.topicTitle)} · ${esc(d.authorName)} · ${timeAgo(d.createdAt)}</span>
                    </div>
                    <p style="margin:0;font-size:0.91rem;font-weight:600;">${esc(d.question)}</p>
                    ${
                      d.facultyAnswer
                        ? `<div class="faculty-answer"><strong>${esc(d.answeredBy || 'Faculty')}:</strong> ${esc(d.facultyAnswer)}</div>`
                        : ''
                    }
                  </div>
                </article>
              `
                    )
                    .join('')
                : '<p class="field-hint">No doubts posted in this filter yet.</p>'
            }
          </div>
        </div>
      </div>

      <div class="stack">
        <form class="panel stack" id="doubtForm" style="gap:11px;">
          <strong style="font-size:0.98rem;">Ask a Doubt Anonymously</strong>
          <div class="field">
            <label for="doubtTopic">Topic</label>
            <select class="select" id="doubtTopic">
              ${snap.topics
                .map((t) => `<option value="${t.id}" ${activeTopic && t.id === activeTopic.id ? 'selected' : ''}>${t.orderIdx}. ${esc(t.title)}</option>`)
                .join('')}
            </select>
          </div>
          <div class="field">
            <label for="doubtText">Your Question</label>
            <textarea class="textarea" id="doubtText" maxlength="500" required placeholder="What step or concept feels unclear? No one sees your identity when Anonymous is checked."></textarea>
          </div>
          <label style="display:flex;align-items:center;gap:8px;font-size:0.84rem;cursor:pointer;">
            <input type="checkbox" id="doubtAnon" checked />
            Post anonymously (recommended)
          </label>
          <button class="btn btn-primary" type="submit">Post to Doubt Wall</button>
        </form>

        ${pollHtml}
      </div>
    </div>
  `;

  bindSessionSwitch();

  appRoot.querySelectorAll('[data-pulse]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/sessions/${encodeURIComponent(state.activeCode)}/pulses`, {
          method: 'POST',
          body: JSON.stringify({
            signal: btn.dataset.pulse,
            topicId: activeTopic?.id,
          }),
        });
        toast(`Sent "${btn.dataset.pulse}" feedback anonymously.`, 'success');
        state.snapshot = await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`);
        renderStudentRoom();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  appRoot.querySelectorAll('[data-doubt-filter]').forEach((b) => {
    b.addEventListener('click', () => {
      state.doubtFilter = b.dataset.doubtFilter;
      renderStudentRoom();
    });
  });

  appRoot.querySelectorAll('[data-upvote-doubt]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        await api(`/api/doubts/${b.dataset.upvoteDoubt}/upvote`, { method: 'POST' });
        state.snapshot = await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`);
        renderStudentRoom();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  appRoot.querySelectorAll('[data-vote-poll]').forEach((b) => {
    b.addEventListener('click', async () => {
      try {
        const res = await api(`/api/polls/${b.dataset.votePoll}/vote`, {
          method: 'POST',
          body: JSON.stringify({ selectedIdx: Number(b.dataset.voteOpt) }),
        });
        toast(res.isCorrect ? 'Correct! Great grasp of this concept.' : 'Response recorded—check the explanation!', res.isCorrect ? 'success' : 'info');
        state.snapshot = await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`);
        renderStudentRoom();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  document.getElementById('doubtForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const question = document.getElementById('doubtText').value.trim();
    const topicId = Number(document.getElementById('doubtTopic').value);
    const isAnonymous = document.getElementById('doubtAnon').checked;
    try {
      await api(`/api/sessions/${encodeURIComponent(state.activeCode)}/doubts`, {
        method: 'POST',
        body: JSON.stringify({ question, topicId, isAnonymous }),
      });
      toast('Doubt posted! Classmates can now upvote it.', 'success');
      state.snapshot = await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`);
      renderStudentRoom();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

function renderHeatmapView() {
  const snap = state.snapshot;
  if (!snap) return;
  const ranked = [...snap.topics].sort((a, b) => b.confusionScore - a.confusionScore);
  const topHard = ranked[0];
  const avgConfusion =
    snap.totals.totalPulses > 0
      ? Math.round(((snap.totals.tooFast + snap.totals.needExample) / snap.totals.totalPulses) * 100)
      : 0;

  appRoot.innerHTML = `
    <div class="section-head">
      <div>
        <h2>Post-Class Confusion Heatmap &amp; Revision List</h2>
        <p>${esc(snap.session.courseCode)} · ${esc(snap.session.title)}</p>
      </div>
      ${renderSessionSwitcher()}
    </div>

    <section class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Pace Signals</div>
        <div class="kpi-value">${snap.totals.totalPulses}</div>
        <div class="kpi-sub">${snap.totals.clear} marked Clear</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Confusion Rate</div>
        <div class="kpi-value" style="color:${avgConfusion >= 45 ? 'var(--fast)' : 'var(--clear)'};">${avgConfusion}%</div>
        <div class="kpi-sub">${snap.totals.tooFast} Too Fast · ${snap.totals.needExample} Need Example</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Doubts Logged</div>
        <div class="kpi-value">${snap.totals.totalDoubts}</div>
        <div class="kpi-sub">${snap.totals.openDoubts} open · ${snap.totals.answeredDoubts} answered</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Top Revisit Topic</div>
        <div class="kpi-value" style="font-size:1.05rem;line-height:1.25;">${topHard ? esc(topHard.title) : '—'}</div>
        <div class="kpi-sub">${topHard ? `${topHard.confusionPct}% flagged confusing` : ''}</div>
      </div>
    </section>

    <div class="room-layout" style="margin-bottom:18px;">
      <div class="panel">
        <h3 style="margin:0 0 12px;font-size:1rem;">Topic-by-Topic Pace Breakdown</h3>
        ${renderConfusionHeatmapSvg(snap.topics)}
      </div>
      <div class="panel">
        <h3 style="margin:0 0 12px;font-size:1rem;">Overall Class Pulse</h3>
        ${renderPaceDonut(snap.totals)}
      </div>
    </div>

    <div class="panel table-wrap">
      <h3 style="margin:0 0 12px;font-size:1rem;">Recommended Revision Priority</h3>
      <table class="data-table">
        <thead>
          <tr>
            <th>Topic</th>
            <th>Clear</th>
            <th>Need Example</th>
            <th>Too Fast</th>
            <th>Open Doubts</th>
            <th>Priority</th>
          </tr>
        </thead>
        <tbody>
          ${ranked
            .map(
              (t) => `
            <tr>
              <td>
                <strong>${t.orderIdx}. ${esc(t.title)}</strong>
                <div class="field-hint">${esc(t.summaryNote || '')}</div>
              </td>
              <td>${t.clear}</td>
              <td>${t.needExample}</td>
              <td>${t.tooFast}</td>
              <td>${t.openDoubts}</td>
              <td><span class="badge badge-prio-${esc(t.priority)}">${esc(t.priority)}</span></td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
  bindSessionSwitch();
}

function renderFacultyView() {
  const snap = state.snapshot;
  if (!snap) return;
  const isFaculty = state.user?.role === 'faculty';

  if (!isFaculty) {
    appRoot.innerHTML = `
      <div class="section-head">
        <div>
          <h2>Faculty Live Console</h2>
          <p>Switch active lecture topics, launch concept check polls, answer top-voted doubts, and create new class sessions.</p>
        </div>
      </div>
      <div class="notice-box" style="margin-bottom:18px;">
        <span><strong>Faculty sign-in required</strong> to modify live sessions, polls, or doubt answers. Demo faculty account is one click inside Sign In.</span>
        <button class="btn btn-primary btn-sm" id="facLoginBtn" type="button">Sign in as Faculty</button>
      </div>
      <div class="panel">
        <p class="field-hint" style="margin:0;">Previewing session <strong>${esc(snap.session.joinCode)}</strong>: ${snap.totals.openDoubts} open doubts and ${snap.totals.totalPulses} pace signals collected.</p>
      </div>
    `;
    document.getElementById('facLoginBtn')?.addEventListener('click', () => openAuthModal('login'));
    return;
  }

  const activePoll = snap.polls.find((p) => p.isActive);

  appRoot.innerHTML = `
    <div class="section-head">
      <div>
        <h2>Faculty Console · ${esc(snap.session.courseCode)} (${esc(snap.session.joinCode)})</h2>
        <p>${esc(snap.session.title)}</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        ${renderSessionSwitcher()}
        <button class="btn btn-sm" id="toggleStatusBtn" type="button">
          ${snap.session.status === 'live' ? 'End Session' : 'Reopen Live'}
        </button>
      </div>
    </div>

    <div class="room-layout" style="margin-bottom:18px;">
      <div class="stack">
        <div class="panel">
          <h3 style="margin:0 0 10px;font-size:1rem;">Active Topic Switcher</h3>
          <div class="stack" style="gap:8px;">
            ${snap.topics
              .map(
                (t) => `
              <div class="topic-row ${t.id === snap.session.activeTopicId ? 'active' : ''}">
                <div>
                  <strong>${t.orderIdx}. ${esc(t.title)}</strong>
                  <div class="field-hint">${t.confusionPct}% confused · ${t.openDoubts} open doubts</div>
                </div>
                <button class="btn btn-sm ${t.id === snap.session.activeTopicId ? 'btn-primary' : ''}" data-set-topic="${t.id}" type="button">
                  ${t.id === snap.session.activeTopicId ? 'Active Now' : 'Set Active'}
                </button>
              </div>
            `
              )
              .join('')}
          </div>
        </div>

        <div class="panel">
          <h3 style="margin:0 0 10px;font-size:1rem;">Unanswered Student Doubts (Top-Voted First)</h3>
          <div class="stack" style="gap:10px;">
            ${
              snap.doubts.filter((d) => d.status === 'Open').length > 0
                ? snap.doubts
                    .filter((d) => d.status === 'Open')
                    .map(
                      (d) => `
                  <form class="doubt-card" data-answer-form="${d.id}" style="grid-template-columns:1fr;gap:8px;">
                    <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                      <span class="badge badge-open">▲ ${d.upvotes} students asking</span>
                      <span class="field-hint">${esc(d.topicTitle)} · ${esc(d.authorName)}</span>
                    </div>
                    <strong style="font-size:0.9rem;">${esc(d.question)}</strong>
                    <div style="display:flex;gap:8px;">
                      <input class="input" name="answer" required placeholder="Type concise explanation for the whole class…" />
                      <button class="btn btn-primary btn-sm" type="submit">Mark Answered</button>
                    </div>
                  </form>
                `
                    )
                    .join('')
                : '<p class="field-hint">All doubts answered!</p>'
            }
          </div>
        </div>
      </div>

      <div class="stack">
        <form class="panel stack" id="newPollForm" style="gap:10px;">
          <div style="display:flex;justify-content:space-between;align-items:center;">
            <strong style="font-size:0.98rem;">Launch Concept Check Poll</strong>
            ${
              activePoll
                ? `<button class="btn btn-sm" id="closeActivePollBtn" data-close-poll="${activePoll.id}" type="button">Close Current Poll</button>`
                : ''
            }
          </div>
          <div class="field">
            <label for="pollQ">Question</label>
            <input class="input" id="pollQ" required placeholder="e.g., What is the space complexity of DFS recursion?" />
          </div>
          <div class="field">
            <label for="pollOpts">Options (one per line, 2–5)</label>
            <textarea class="textarea" id="pollOpts" required placeholder="O(1)&#10;O(log V)&#10;O(V)&#10;O(V^2)"></textarea>
          </div>
          <div class="field">
            <label for="pollCorrect">Correct Option # (starting from 1)</label>
            <input class="input" id="pollCorrect" type="number" min="1" max="5" value="1" required />
          </div>
          <button class="btn btn-primary" type="submit">Launch Live Poll</button>
        </form>

        <form class="panel stack" id="newSessionForm" style="gap:10px;">
          <strong style="font-size:0.98rem;">Create New Lecture Session</strong>
          <div style="display:grid;grid-template-columns:1fr 2fr;gap:8px;">
            <input class="input" id="sessCourse" required placeholder="CS205" />
            <input class="input" id="sessTitle" required placeholder="Lecture title" />
          </div>
          <div class="field">
            <label for="sessTopics">Topics (one per line)</label>
            <textarea class="textarea" id="sessTopics" required placeholder="Intro &amp; Intuition&#10;Worked Example&#10;Edge Cases"></textarea>
          </div>
          <button class="btn" type="submit">Create Session &amp; Join Code</button>
        </form>
      </div>
    </div>
  `;

  bindSessionSwitch();

  document.getElementById('toggleStatusBtn')?.addEventListener('click', async () => {
    const next = snap.session.status === 'live' ? 'ended' : 'live';
    await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: next }),
    });
    toast(`Session marked ${next}.`, 'success');
    await loadData();
    renderFacultyView();
  });

  appRoot.querySelectorAll('[data-set-topic]').forEach((b) => {
    b.addEventListener('click', async () => {
      await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`, {
        method: 'PATCH',
        body: JSON.stringify({ activeTopicId: Number(b.dataset.setTopic) }),
      });
      toast('Active topic updated live for students.', 'success');
      state.snapshot = await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`);
      renderFacultyView();
    });
  });

  appRoot.querySelectorAll('[data-answer-form]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = Number(form.dataset.answerForm);
      const ans = form.querySelector('input[name="answer"]').value.trim();
      await api(`/api/sessions/${encodeURIComponent(state.activeCode)}/doubts/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'Answered', facultyAnswer: ans }),
      });
      toast('Answer published to students.', 'success');
      state.snapshot = await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`);
      renderFacultyView();
    });
  });

  document.getElementById('closeActivePollBtn')?.addEventListener('click', async (e) => {
    const id = e.currentTarget.dataset.closePoll;
    await api(`/api/sessions/${encodeURIComponent(state.activeCode)}/polls/${id}`, { method: 'PATCH' });
    toast('Poll closed.', 'success');
    state.snapshot = await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`);
    renderFacultyView();
  });

  document.getElementById('newPollForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const question = document.getElementById('pollQ').value.trim();
    const options = document.getElementById('pollOpts').value.split('\n').map((s) => s.trim()).filter(Boolean);
    const correctIdx = Number(document.getElementById('pollCorrect').value) - 1;
    try {
      await api(`/api/sessions/${encodeURIComponent(state.activeCode)}/polls`, {
        method: 'POST',
        body: JSON.stringify({ question, options, correctIdx }),
      });
      toast('Concept check poll launched live!', 'success');
      state.snapshot = await api(`/api/sessions/${encodeURIComponent(state.activeCode)}`);
      renderFacultyView();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  document.getElementById('newSessionForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const courseCode = document.getElementById('sessCourse').value.trim();
    const title = document.getElementById('sessTitle').value.trim();
    const topics = document.getElementById('sessTopics').value.split('\n').map((s) => s.trim()).filter(Boolean);
    try {
      const created = await api('/api/sessions', {
        method: 'POST',
        body: JSON.stringify({ courseCode, title, topics }),
      });
      toast(`Created session ${created.session.joinCode}!`, 'success');
      await navigate('faculty', created.session.joinCode);
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

function closeModal() {
  modalRoot.classList.add('hidden');
  modalRoot.innerHTML = '';
}

function openAuthModal(initialTab = 'login') {
  let tab = initialTab;
  const draw = () => {
    modalRoot.innerHTML = `
      <div class="modal-card">
        <div class="modal-header">
          <h3>${tab === 'login' ? 'Sign in to ClassLens' : 'Create Student Account'}</h3>
          <button class="modal-close" type="button" data-close-modal aria-label="Close">×</button>
        </div>
        <div class="modal-body">
          <div class="tabs-inline">
            <button class="tab-btn ${tab === 'login' ? 'active' : ''}" data-auth-tab="login" type="button">Sign in</button>
            <button class="tab-btn ${tab === 'register' ? 'active' : ''}" data-auth-tab="register" type="button">Register</button>
          </div>
          <form id="authForm" class="stack" style="gap:11px;">
            ${
              tab === 'register'
                ? `<div class="field"><label for="aName">Full Name</label><input class="input" id="aName" required minlength="2" /></div>`
                : ''
            }
            <div class="field"><label for="aEmail">Email</label><input class="input" id="aEmail" type="email" required /></div>
            <div class="field"><label for="aPass">Password</label><input class="input" id="aPass" type="password" required minlength="6" /></div>
            <button class="btn btn-primary" type="submit">${tab === 'login' ? 'Sign in' : 'Create Account'}</button>
          </form>
          ${
            tab === 'login'
              ? `
            <div class="demo-box">
              <strong>Seeded demo accounts:</strong>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-sm" id="fillFac" type="button">Fill Faculty</button>
                <button class="btn btn-sm" id="fillStu" type="button">Fill Student</button>
              </div>
            </div>
          `
              : ''
          }
        </div>
      </div>
    `;
    modalRoot.classList.remove('hidden');
    modalRoot.querySelector('[data-close-modal]')?.addEventListener('click', closeModal);
    modalRoot.querySelectorAll('[data-auth-tab]').forEach((b) =>
      b.addEventListener('click', () => {
        tab = b.dataset.authTab;
        draw();
      })
    );
    document.getElementById('fillFac')?.addEventListener('click', () => {
      document.getElementById('aEmail').value = 'faculty@classlens.local';
      document.getElementById('aPass').value = 'Teach@123';
    });
    document.getElementById('fillStu')?.addEventListener('click', () => {
      document.getElementById('aEmail').value = 'student@classlens.local';
      document.getElementById('aPass').value = 'Study@123';
    });
    document.getElementById('authForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const endpoint = tab === 'login' ? '/api/auth/login' : '/api/auth/register';
        const body =
          tab === 'login'
            ? { email: document.getElementById('aEmail').value.trim(), password: document.getElementById('aPass').value }
            : {
                name: document.getElementById('aName').value.trim(),
                email: document.getElementById('aEmail').value.trim(),
                password: document.getElementById('aPass').value,
              };
        const res = await api(endpoint, { method: 'POST', body: JSON.stringify(body) });
        setToken(res.token);
        state.user = res.user;
        closeModal();
        toast(`Welcome, ${res.user.name}!`, 'success');
        await loadData();
        renderCurrentView();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  };
  draw();
}

async function handleLogout() {
  try {
    await api('/api/auth/logout', { method: 'POST' });
  } catch {
    // ignore
  }
  setToken('');
  state.user = null;
  toast('Signed out.');
  renderCurrentView();
}

document.querySelectorAll('[data-nav]').forEach((el) => {
  el.addEventListener('click', (e) => {
    e.preventDefault();
    navigate(el.dataset.nav);
  });
});

modalRoot.addEventListener('click', (e) => {
  if (e.target === modalRoot) closeModal();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !modalRoot.classList.contains('hidden')) closeModal();
});

async function boot() {
  const hash = window.location.hash.replace('#', '');
  const [viewPart, codePart] = hash.split('/');
  const valid = ['lobby', 'live', 'heatmap', 'faculty'];
  const initialView = valid.includes(viewPart) ? viewPart : 'lobby';
  if (codePart) state.activeCode = codePart.toUpperCase();

  await restoreSession();
  await navigate(initialView, state.activeCode);
}

boot();
