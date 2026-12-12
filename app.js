import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore, collection, doc, onSnapshot, addDoc, setDoc, updateDoc, deleteDoc, getDoc, getDocs, query, where, writeBatch } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { POINTS_TO_WIN, scoreOf, sideOfPid, applyPoint, playerStats } from "./stats.js";

const $app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

if (firebaseConfig.apiKey.startsWith('PASTE')) {
  $app.innerHTML = `<div class="setup"><h2 style="margin-top:0">Firebase config is missing</h2><p><b>firebase-config.js</b> Please paste your values here. See <b>SETUP-HINGLISH.md</b> for steps.</p></div>`;
  throw new Error('Firebase config missing');
}

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const DEFAULT_SPORTS = [
  { id: 'badminton', name: 'Badminton', icon: '🏸' },
  { id: 'cricket', name: 'Cricket', icon: '🏏' },
  { id: 'volleyball', name: 'Volleyball', icon: '🏐' }
];

const S = { user: null, admin: false, customSports: [], tournaments: [], players: [], matches: [], tab: 'matches', filter: 'all', loaded: false, pLoaded: false, mLoaded: false };

/* ---------- helpers ---------- */
const sports = () => [...DEFAULT_SPORTS, ...S.customSports.filter(c => !DEFAULT_SPORTS.some(d => d.id === c.id))];
const sportOf = id => sports().find(s => s.id === id) || { id, name: id || 'Sport', icon: '🏅' };
const tById = id => S.tournaments.find(t => t.id === id);
const pById = id => S.players.find(p => p.id === id);
const pName = id => pById(id)?.name || '—';
const matchById = id => S.matches.find(m => m.id === id);
const tm = t => S.matches.filter(m => m.tid === t.id).sort((a, b) => (a.roundNo || 0) - (b.roundNo || 0) || (a.created || 0) - (b.created || 0));
const isBad = t => t?.sport === 'badminton';
const usesPoints = t => isBad(t) && (t.teams || []).some(x => (x.playerIds || []).length);
const teamName = (t, id) => (t?.teams || []).find(x => x.id === id)?.name || '—';
const fmtWhen = w => { if (!w) return ''; const d = new Date(w); return isNaN(d) ? esc(w) : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); };
const av = (p, cls = 'av') => p?.photo ? `<img class="${cls}" src="${p.photo}" alt="">` : `<span class="${cls} av-ph">${esc((p?.name || '?').charAt(0).toUpperCase())}</span>`;

function toast(msg, err) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.add('hidden'), 3200);
}
const fail = e => { console.error(e); toast(e.code === 'permission-denied' ? 'Permission denied: only the admin can make changes' : 'Error: ' + (e.message || e), true); };

function roundRobin(ids) {
  const t = [...ids]; if (t.length % 2) t.push(null);
  const n = t.length, rounds = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs = [];
    for (let i = 0; i < n / 2; i++) { const a = t[i], b = t[n - 1 - i]; if (a && b) pairs.push([a, b]); }
    rounds.push(pairs); t.splice(1, 0, t.pop());
  }
  return rounds;
}

function standings(t, ms) {
  const rows = {};
  (t.teams || []).forEach(x => rows[x.id] = { id: x.id, name: x.name, p: 0, w: 0, d: 0, l: 0, f: 0, a: 0, pts: 0 });
  const pw = t.ptsWin ?? 2, pd = t.ptsDraw ?? 1, pl = t.ptsLoss ?? 0;
  ms.filter(m => m.status === 'completed').forEach(m => {
    const A = rows[m.aId], B = rows[m.bId]; if (!A || !B) return;
    A.p++; B.p++; A.f += m.aScore || 0; A.a += m.bScore || 0; B.f += m.bScore || 0; B.a += m.aScore || 0;
    if (m.winner === 'A') { A.w++; B.l++; A.pts += pw; B.pts += pl; }
    else if (m.winner === 'B') { B.w++; A.l++; B.pts += pw; A.pts += pl; }
    else { A.d++; B.d++; A.pts += pd; B.pts += pd; }
  });
  return Object.values(rows).sort((x, y) => y.pts - x.pts || y.w - x.w || (y.f - y.a) - (x.f - x.a) || x.name.localeCompare(y.name));
}
const autoWinner = (a, b) => a > b ? 'A' : b > a ? 'B' : 'D';
const titles = id => S.tournaments.filter(t => t.status === 'completed' && t.championId &&
  (t.teams || []).some(x => x.id === t.championId && (x.playerIds || []).includes(id))).length;
const board = () => S.players.map(p => ({ p, st: playerStats(p.id, S.matches, S.tournaments).tot }))
  .filter(x => x.st.m > 0)
  .sort((a, b) => b.st.w - a.st.w || (b.st.w / b.st.m) - (a.st.w / a.st.m) || b.st.pts - a.st.pts);

function compressImg(file) {
  return new Promise((res, rej) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, 200 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url); res(c.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => rej(new Error('Could not load the photo'));
    img.src = url;
  });
}

/* ---------- live subscriptions ---------- */
const onErr = e => fail(e);
onSnapshot(collection(db, 'sports'), s => { S.customSports = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); }, onErr);
onSnapshot(collection(db, 'tournaments'), s => {
  S.tournaments = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.created || 0) - (a.created || 0));
  S.loaded = true; render();
}, onErr);
onSnapshot(collection(db, 'players'), s => {
  S.players = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  S.pLoaded = true; render();
}, onErr);
onSnapshot(collection(db, 'matches'), s => {
  S.matches = s.docs.map(d => ({ id: d.id, ...d.data() })); S.mLoaded = true; render();
  // admin jab match live kare, to upcoming tournament apne aap live ho jaye
  if (S.admin) S.matches.filter(m => m.status === 'live').forEach(m => {
    const t = tById(m.tid); if (t && t.status === 'upcoming') updateDoc(doc(db, 'tournaments', t.id), { status: 'live' }).catch(() => {});
  });
}, onErr);

onAuthStateChanged(auth, async u => {
  S.user = u; S.admin = false;
  if (u) { try { S.admin = (await getDoc(doc(db, 'admins', u.uid))).exists(); } catch (e) { S.admin = false; } }
  document.getElementById('adminPill').classList.toggle('hidden', !S.admin);
  render();
});

/* ---------- views ---------- */
function pointPad(t, m) {
  const side = tid => {
    const team = (t.teams || []).find(x => x.id === tid);
    return `<div class="sd-h">${esc(team?.name || '—')}</div>` + (team?.playerIds || []).map(pid =>
      `<div class="prow"><span class="pname">${av(pById(pid), 'av-s')}${esc(pName(pid))}</span>
       <span class="pbtns"><button class="sm gold" data-act="pt" data-id="${m.id}" data-pid="${pid}" data-kind="won">✚ Point won</button>
       <button class="sm danger" data-act="pt" data-id="${m.id}" data-pid="${pid}" data-kind="err">✖ Error</button></span></div>`).join('');
  };
  return `<div class="pad"><div class="hint">Tap ✚ for the player who won the point. Tap ✖ for the player who made the error.</div>
    ${side(m.aId)}${side(m.bId)}
    <div class="row"><button class="sm" data-act="undo" data-id="${m.id}">↶ Last point undo</button></div></div>`;
}

function matchCard(t, m, showTour) {
  const A = teamName(t, m.aId), B = teamName(t, m.bId), done = m.status === 'completed', bad = usesPoints(t);
  const plus = !bad && !done ? `<span class="plus">${['a', 'b'].map(sd => `<button data-act="score" data-id="${m.id}" data-side="${sd}" data-d="-1">−</button><button data-act="score" data-id="${m.id}" data-side="${sd}" data-d="1">+</button>`).join('<span style="width:8px"></span>')}</span>` : '';
  const pad = S.admin && bad && !done ? pointPad(t, m) : '';
  const ad = S.admin ? `<div class="row">${plus}
    ${!bad && m.status === 'scheduled' ? `<button class="sm gold" data-act="mstatus" data-id="${m.id}" data-v="live">▶ Start Live</button>` : ''}
    ${m.status === 'live' ? `<button class="sm gold" data-act="mstatus" data-id="${m.id}" data-v="completed">✔ Finish</button>` : ''}
    ${done ? `<button class="sm" data-act="mstatus" data-id="${m.id}" data-v="live">Reopen</button>` : ''}
    <button class="sm" data-act="editMatch" data-id="${m.id}">Edit</button>
    <button class="sm danger" data-act="delMatch" data-id="${m.id}">Delete</button></div>` : '';
  return `<div class="card match ${m.status}">
    <div class="bar"><span class="sub">${showTour ? esc(t.name) + ' · ' : ''}${esc(m.round || '')}</span><span class="badge ${m.status}">${m.status === 'live' ? '● LIVE' : m.status}</span></div>
    <div class="scoreline"><div class="side ${done && m.winner === 'A' ? 'win' : ''}">${esc(A)}</div><div class="sc">${m.aScore ?? 0} – ${m.bScore ?? 0}</div><div class="side r ${done && m.winner === 'B' ? 'win' : ''}">${esc(B)}</div></div>
    ${m.detail ? `<div class="detail">${esc(m.detail)}</div>` : ''}
    ${m.when ? `<div class="detail">${fmtWhen(m.when)}</div>` : ''}${pad}${ad}</div>`;
}

function tourCard(t) {
  const sp = sportOf(t.sport);
  return `<a href="#/t/${t.id}" class="card trow"><div><div class="nm">${sp.icon} ${esc(t.name)}</div>
    <div class="sub">${esc(sp.name)} · ${(t.teams || []).length} teams${t.status === 'completed' ? ' · 🏆 ' + esc(t.championName || '') : ''}</div></div>
    <span class="badge ${t.status}">${t.status}</span></a>`;
}

function viewLeaderboard() {
  const rows = board().slice(0, 5);
  if (!rows.length) return '<div class="card empty">Play a match to see the leaderboard</div>';
  return rows.map((x, i) => `<a class="card lb" href="#/p/${x.p.id}"><span class="rank r${i + 1}">${i + 1}</span>${av(x.p, 'av-s')}<span class="lbn">${esc(x.p.name)}</span><span class="lbs">${x.st.w}W · ${x.st.l}L · ${x.st.pts} pts</span></a>`).join('');
}

function viewHome() {
  const live = S.matches.filter(m => m.status === 'live').map(m => { const t = tById(m.tid); return t ? matchCard(t, m, true) : ''; }).join('');
  const recent = S.tournaments.slice(0, 5).map(tourCard).join('');
  return `<div class="hero"><h1>ELITE ARENA</h1><p>COMPETE. CONQUER. DOMINATE.</p></div>
  <h2>● Live Matches</h2>${live || '<div class="card empty">No match is live right now</div>'}
  <h2>Sports</h2><div class="sportgrid">${sports().map(s => `<a class="sport" href="#/tournaments" data-act="pickSport" data-id="${s.id}"><span class="ic">${s.icon}</span><span>${esc(s.name)}</span><small>${S.tournaments.filter(t => t.sport === s.id).length} tournaments</small></a>`).join('')}</div>
  ${S.admin ? `<div class="row"><button data-act="newSport">+ New Sport</button></div>` : ''}
  <h2>🏆 Leaderboard</h2>${viewLeaderboard()}
  <h2>Players</h2><a class="card trow" href="#/players"><div><div class="nm">👥 Players & Profiles</div><div class="sub">Player stats, photos and tournament-wise records</div></div></a>
  <h2>Recent Tournaments</h2>${S.loaded ? (recent || '<div class="card empty">No tournaments yet</div>') : '<div class="loading">Loading…</div>'}`;
}

function chipsHtml() {
  return `<div class="chips"><button class="chip ${S.filter === 'all' ? 'on' : ''}" data-act="filter" data-id="all">All</button>${sports().map(s => `<button class="chip ${S.filter === s.id ? 'on' : ''}" data-act="filter" data-id="${s.id}">${s.icon} ${esc(s.name)}</button>`).join('')}</div>`;
}

function viewList(completed) {
  const list = S.tournaments.filter(t => (completed ? t.status === 'completed' : t.status !== 'completed') && (S.filter === 'all' || t.sport === S.filter));
  return `<div class="bar" style="margin-top:8px"><h2 style="margin:8px 0">${completed ? 'History' : 'Tournaments'}</h2>
    ${S.admin && !completed ? `<button class="gold sm" data-act="newTour">+ New Tournament</button>` : ''}${S.admin && completed ? `<button class="sm" data-act="backup">⬇ Backup</button>` : ''}</div>
    ${chipsHtml()}<div style="height:12px"></div>
    ${S.loaded ? (list.map(tourCard).join('') || `<div class="card empty">${completed ? 'No completed tournaments yet' : 'No tournaments found'}</div>`) : '<div class="loading">Loading…</div>'}`;
}

function viewTournament(id) {
  const t = tById(id);
  if (!t) return S.loaded ? '<div class="card empty">Tournament not found</div>' : '<div class="loading">Loading…</div>';
  const sp = sportOf(t.sport), ms = tm(t), bad = usesPoints(t);
  const head = `<div class="bar" style="margin-top:8px"><div><h2 style="margin:6px 0">${sp.icon} ${esc(t.name)}</h2><div class="sub">${esc(sp.name)} · Win ${t.ptsWin ?? 2} / Draw ${t.ptsDraw ?? 1} / Loss ${t.ptsLoss ?? 0} pts</div></div><span class="badge ${t.status}">${t.status}</span></div>
  ${t.status === 'completed' ? `<div class="card gold champ pop"><div class="tr">🏆</div><div class="sub">CHAMPION</div><h3>${esc(t.championName || '')}</h3></div>` : ''}
  ${S.admin ? `<div class="row">${t.status !== 'completed' ? `<button class="sm gold" data-act="finishTour">🏆 Tournament Complete</button>` : `<button class="sm" data-act="reopenTour">Reopen</button>`}<button class="sm" data-act="editTour">Edit Info</button><button class="sm danger" data-act="delTour">Delete</button></div>` : ''}
  <div class="tabs">${['matches', 'table', 'teams'].map(k => `<button class="${S.tab === k ? 'on' : ''}" data-act="tab" data-id="${k}">${{ matches: 'Matches', table: 'Points Table', teams: 'Teams' }[k]}</button>`).join('')}</div>`;
  let body = '';
  if (S.tab === 'matches') {
    body = (S.admin ? `<div class="row" style="margin:0 0 12px"><button class="sm gold" data-act="newMatch">+ Match</button><button class="sm" data-act="fixtures">Auto Fixtures</button></div>` : '') +
      (ms.map(m => matchCard(t, m)).join('') || '<div class="card empty">No matches yet</div>');
  } else if (S.tab === 'table') {
    const rows = t.status === 'completed' && t.finalStandings ? t.finalStandings : standings(t, ms);
    body = `<div class="card"><table><tr><th class="l">#  TEAM</th><th>P</th><th>W</th><th>D</th><th>L</th><th>+/−</th><th>PTS</th></tr>
      ${rows.map((r, i) => `<tr class="${i === 0 ? 'first' : ''}"><td class="l">${i + 1}. ${esc(r.name)}</td><td>${r.p}</td><td>${r.w}</td><td>${r.d}</td><td>${r.l}</td><td>${r.f - r.a}</td><td class="pts">${r.pts}</td></tr>`).join('') || '<tr><td colspan="7">Add teams</td></tr>'}</table></div>
      <div class="note">The table is built only from completed matches. Everything is calculated automatically.</div>`;
  } else {
    body = (S.admin && !bad ? `<div class="row" style="margin:0 0 12px"><button class="sm gold" data-act="newTeam">+ Team / Player</button></div>` : '') +
      (bad ? '<div class="note">Badminton teams are made from registered players (👥 Players).</div>' : '') +
      ((t.teams || []).map(x => `<div class="card trow"><div><div class="nm">${esc(x.name)}</div><div class="sub">${esc(x.players || '')}</div></div>${S.admin && !bad ? `<span class="row" style="margin:0"><button class="sm" data-act="editTeam" data-id="${x.id}">Edit</button><button class="sm danger" data-act="delTeam" data-id="${x.id}">✕</button></span>` : ''}</div>`).join('') || '<div class="card empty">No teams yet</div>');
  }
  return head + body;
}

function viewPlayers() {
  const list = S.players.map(p => {
    const s = playerStats(p.id, S.matches, S.tournaments).tot;
    return `<a class="card trow" href="#/p/${p.id}"><div class="pl">${av(p)}<div><div class="nm">${esc(p.name)}</div><div class="sub">${s.m} matches · ${s.w} wins · ${s.l} losses · ${s.pts} pts</div></div></div></a>`;
  }).join('');
  return `<div class="bar" style="margin-top:8px"><h2 style="margin:8px 0">👥 Players</h2>${S.admin ? `<button class="gold sm" data-act="newPlayer">+ New Player</button>` : ''}</div>
    ${S.pLoaded ? (list || '<div class="card empty">No players yet. Admin can add a new player.</div>') : '<div class="loading">Loading…</div>'}`;
}

function viewProfile(id) {
  const p = pById(id);
  if (!p) return S.pLoaded ? '<div class="card empty">Player not found</div>' : '<div class="loading">Loading…</div>';
  const st = playerStats(id, S.matches, S.tournaments), tot = st.tot;
  const pct = tot.m ? Math.round(tot.w / tot.m * 100) : 0;
  const recent = S.matches.filter(m => m.status === 'completed' && tById(m.tid) && sideOfPid(m, tById(m.tid), id))
    .sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, 10);
  const formDots = recent.slice(0, 5).reverse().map(m => {
    const side = sideOfPid(m, tById(m.tid), id), won = m.winner === side;
    return `<span class="fd ${won ? 'f-w' : 'f-l'}">${won ? 'W' : 'L'}</span>`;
  }).join('');
  return `<div class="pprof">${av(p, 'av av-big')}<h2 style="margin:4px 0">${esc(p.name)}</h2>
    ${S.admin ? `<div class="row"><button class="sm" data-act="editPlayer" data-id="${id}">Edit</button><button class="sm danger" data-act="delPlayer" data-id="${id}">Delete</button></div>` : ''}</div>
    <div class="statgrid">
      <div class="stat"><b>${tot.m}</b><small>Matches</small></div>
      <div class="stat"><b>${tot.w}</b><small>Wins</small></div>
      <div class="stat"><b>${tot.l}</b><small>Losses</small></div>
      <div class="stat"><b>${pct}%</b><small>Win %</small></div>
      <div class="stat"><b>${tot.pts}</b><small>Total Points</small></div>
      <div class="stat"><b>${tot.won}</b><small>Points Won</small></div>
      <div class="stat"><b>${tot.err}</b><small>Error Points</small></div>
      <div class="stat"><b>${titles(id)}</b><small>Titles 🏆</small></div>
    </div>
    <h2>Form (last 5)</h2><div class="form">${formDots || '<span class="note">No matches yet</span>'}</div>
    <h2>Tournament-wise</h2>
    ${st.rows.length ? `<div class="card"><table><tr><th class="l">TOURNAMENT</th><th>M</th><th>W</th><th>L</th><th>PTS</th></tr>
      ${st.rows.map(r => `<tr><td class="l">${esc(r.name)}</td><td>${r.m}</td><td>${r.w}</td><td>${r.l}</td><td class="pts">${r.pts}</td></tr>`).join('')}</table></div>` : '<div class="card empty">No completed matches yet</div>'}
    <h2>Recent Matches</h2>
    ${recent.map(m => {
      const t = tById(m.tid), side = sideOfPid(m, t, id), opp = side === 'A' ? m.bId : m.aId;
      const mine = side === 'A' ? m.aScore : m.bScore, theirs = side === 'A' ? m.bScore : m.aScore;
      return `<div class="card trow"><div><div class="nm">vs ${esc(teamName(t, opp))}</div><div class="sub">${esc(t.name)} · ${mine} – ${theirs}</div></div><span class="badge ${m.winner === side ? 'completed' : 'upcoming'}">${m.winner === side ? 'Win' : 'Loss'}</span></div>`;
    }).join('') || ''}`;
}

function viewAdmin() {
  if (S.admin) return `<div class="card gold" style="margin-top:14px"><h3>Admin Mode ON</h3><p class="note">${esc(S.user?.email || '')}<br>You can manage tournaments, players, scores and history.</p><button data-act="logout">Logout</button></div>`;
  if (S.user) return `<div class="card" style="margin-top:14px"><h3>Not an admin</h3><p class="note">${esc(S.user.email)} is logged in, but its UID is not in the <b>admins</b> collection in Firestore. See step 3 of the SETUP guide.</p><button data-act="logout">Logout</button></div>`;
  return `<div class="card" style="margin-top:14px"><h3>Admin Login</h3><form data-form="login"><label>Email</label><input name="email" type="email" required autocomplete="username"><label>Password</label><input name="password" type="password" required autocomplete="current-password"><div class="row"><button class="gold">Login</button></div></form></div>`;
}

function render() {
  const [, page, id] = (location.hash || '#/').slice(1).split('/');
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === (page === 't' ? 'tournaments' : page || 'home')));
  document.getElementById('navAdmin').innerHTML = `<i>${S.admin ? '⚙' : '🔑'}</i>${S.admin ? 'Admin' : 'Login'}`;
  if (document.querySelector('#modal:not(.hidden)') && document.activeElement?.closest?.('#modal')) return; // modal khula ho to re-render mat karo
  const keep = window.scrollY;
  $app.innerHTML = page === 't' ? viewTournament(id) : page === 'p' ? viewProfile(id) : page === 'players' ? viewPlayers()
    : page === 'tournaments' ? viewList(false) : page === 'history' ? viewList(true) : page === 'admin' ? viewAdmin() : viewHome();
  window.scrollTo(0, keep);
}
window.addEventListener('hashchange', () => { S.tab = 'matches'; render(); window.scrollTo(0, 0); });

/* ---------- modals ---------- */
const modal = document.getElementById('modal');
const openModal = html => { modal.innerHTML = `<div class="sheet">${html}</div>`; modal.classList.remove('hidden'); };
const closeModal = () => { modal.classList.add('hidden'); modal.innerHTML = ''; render(); };
modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
const cancelBtn = `<button type="button" data-act="closeModal">Cancel</button>`;
const curT = () => tById(location.hash.split('/')[2]);
const teamOpts = (t, sel) => (t.teams || []).map(x => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');

// Sport badalne par badminton/normal fields dikhayein
document.addEventListener('change', e => {
  if (e.target.name !== 'sport') return;
  const bad = e.target.value === 'badminton';
  document.querySelectorAll('.f-bad').forEach(x => x.classList.toggle('hidden', !bad));
  document.querySelectorAll('.f-gen').forEach(x => x.classList.toggle('hidden', bad));
});

function formTournament(t) {
  const bad = t ? isBad(t) : true;
  openModal(`<h3>${t ? 'Tournament Edit' : 'New Tournament'}</h3><form data-form="tour" data-id="${t?.id || ''}">
    <label>Tournament name</label><input name="name" required value="${esc(t?.name || '')}" placeholder="e.g. Winter Cup 2026">
    <label>Sport</label><select name="sport" ${t ? 'disabled' : ''}>${sports().map(s => `<option value="${s.id}" ${(t ? t.sport : 'badminton') === s.id ? 'selected' : ''}>${s.icon} ${esc(s.name)}</option>`).join('')}</select>
    ${t ? '' : `<div class="f-bad ${bad ? '' : 'hidden'}">
        <label>Number of teams</label><select name="nteams">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<option value="${n}" ${n === 2 ? 'selected' : ''}>${n} team${n > 1 ? 's' : ''}</option>`).join('')}</select>
        <p class="hint">Next, you will name each team and tap its players.</p>
      </div>
      <div class="f-gen ${bad ? 'hidden' : ''}"><label>Teams (one per line). Format: Team name | player1, player2</label><textarea name="teams" placeholder="Royal Kings | Rahul, Amit&#10;Gold Eagles | Sam, Vikas"></textarea></div>
      <label class="check"><input type="checkbox" name="fixtures" checked> Create automatic fixtures (round robin) between all teams</label>`}
    <label>Points: Win / Draw / Loss</label><div style="display:flex;gap:8px"><input name="pw" type="number" value="${t?.ptsWin ?? 2}"><input name="pd" type="number" value="${t?.ptsDraw ?? 1}"><input name="plo" type="number" value="${t?.ptsLoss ?? 0}"></div>
    <div class="row"><button class="gold">Next</button>${cancelBtn}</div></form>`);
}

function formMatch(t, m) {
  const bad = usesPoints(t);
  openModal(`<h3>${m ? 'Match Edit' : 'New Match'}</h3><form data-form="match" data-id="${m?.id || ''}" data-tid="${t.id}">
    <label>Team A</label><select name="aId">${teamOpts(t, m?.aId)}</select><label>Team B</label><select name="bId">${teamOpts(t, m?.bId || (t.teams?.[1]?.id))}</select>
    <label>Round / Naam</label><input name="round" value="${esc(m?.round || '')}" placeholder="Round 1, Semi Final…">
    <label>Date & Time</label><input name="when" type="datetime-local" value="${esc(m?.when || '')}">
    ${bad ? '<p class="hint">Badminton ka score point-by-point match page se banega.</p>' : `
    <label>Score A / Score B</label><div style="display:flex;gap:8px"><input name="aScore" type="number" min="0" value="${m?.aScore ?? 0}"><input name="bScore" type="number" min="0" value="${m?.bScore ?? 0}"></div>
    <label>Detail (optional): e.g. 145/6 (20 ov)</label><input name="detail" value="${esc(m?.detail || '')}">
    <label>Status</label><select name="status">${['scheduled', 'live', 'completed'].map(s => `<option ${m?.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
    <label>Winner (completed ke liye)</label><select name="winner"><option value="">Auto (score se)</option><option value="A" ${m?.winner === 'A' ? 'selected' : ''}>Team A</option><option value="B" ${m?.winner === 'B' ? 'selected' : ''}>Team B</option><option value="D" ${m?.winner === 'D' ? 'selected' : ''}>Draw / Tie</option></select>`}
    <div class="row"><button class="gold">Save</button>${cancelBtn}</div></form>`);
}
function formTeam(t, x) {
  openModal(`<h3>${x ? 'Team Edit' : 'New Team / Player'}</h3><form data-form="team" data-id="${x?.id || ''}">
    <label>Naam</label><input name="name" required value="${esc(x?.name || '')}"><label>Players (comma se alag)</label><input name="players" value="${esc(x?.players || '')}">
    <div class="row"><button class="gold">Save</button>${cancelBtn}</div></form>`);
}
function formPlayer(p) {
  openModal(`<h3>${p ? 'Player Edit' : 'New Player'}</h3><form data-form="player" data-id="${p?.id || ''}">
    <label>Naam</label><input name="name" required value="${esc(p?.name || '')}" placeholder="Aarij Khan">
    <label>Photo (optional)</label><input name="photo" type="file" accept="image/*">
    ${p?.photo ? '<p class="hint">If you do not pick a new photo, the old one stays.</p>' : ''}
    <div class="row"><button class="gold">Save</button>${cancelBtn}</div></form>`);
}

/* ---------- badminton team wizard ---------- */
let W = null;
function startWizard(v, pts) {
  if (!S.players.length) return toast('Pehle 👥 Players se players add kijiye', true);
  W = { name: v.name.trim(), pts, fixtures: !!v.fixtures, i: 0,
    teams: Array.from({ length: +(v.nteams || 2) }, () => ({ name: '', size: 2, players: [] })) };
  renderWizard();
}
function renderWizard() {
  const n = W.teams.length, tm = W.teams[W.i], owner = {};
  W.teams.forEach((x, ti) => x.players.forEach(pid => owner[pid] = ti));
  const full = tm.players.length === tm.size, last = W.i === n - 1;
  const pool = S.players.map(p => {
    const ti = owner[p.id], mine = ti === W.i, used = ti !== undefined && !mine;
    return `<button type="button" class="pick ${mine ? 'on' : ''}" data-act="wzpick" data-id="${p.id}" ${used ? 'disabled' : ''}>` +
      `${av(p, 'av-s')}<span>${esc(p.name)}${used ? `<small>${esc(W.teams[ti].name || 'Team ' + (ti + 1))}</small>` : ''}</span></button>`;
  }).join('');
  openModal(`<h3>Team ${W.i + 1} of ${n}</h3>
    <label>Team name</label><input data-wz="name" value="${esc(tm.name)}" placeholder="e.g. Chennai Super Kings">
    <label>Formation</label>
    <div class="seg">
      <button type="button" class="${tm.size === 1 ? 'on' : ''}" data-act="wzsize" data-v="1">Singles (1)</button>
      <button type="button" class="${tm.size === 2 ? 'on' : ''}" data-act="wzsize" data-v="2">Doubles (2)</button>
    </div>
    <label>Tap players for this team (${tm.players.length}/${tm.size})</label>
    <div class="pickgrid">${pool}</div>
    <p class="hint">This team: ${tm.players.map(pName).join(' + ') || 'none yet'}</p>
    <div class="row">${W.i > 0 ? '<button type="button" data-act="wzback">← Back</button>' : ''}
      ${last ? `<button class="gold" data-act="wzcreate" ${full ? '' : 'disabled'}>Create Tournament</button>`
             : `<button class="gold" data-act="wznext" ${full ? '' : 'disabled'}>Next team →</button>`}
      ${cancelBtn}</div>`);
}
document.addEventListener('input', e => {
  if (e.target.dataset?.wz === 'name' && W) W.teams[W.i].name = e.target.value;
});

/* ---------- actions ---------- */
async function savePoints(m, ev) {
  const sc = scoreOf(ev), over = sc.A >= POINTS_TO_WIN || sc.B >= POINTS_TO_WIN;
  const status = over ? 'completed' : ev.length ? 'live' : 'scheduled';
  await updateDoc(doc(db, 'matches', m.id), { events: ev, aScore: sc.A, bScore: sc.B, status, winner: over ? (sc.A > sc.B ? 'A' : 'B') : '' });
  if (over) toast(`🏆 Match over: ${sc.A} – ${sc.B}`);
}

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act, id = el.dataset.id, t = curT();
  try {
    switch (act) {
      case 'closeModal': closeModal(); break;
      case 'filter': S.filter = id; render(); break;
      case 'pickSport': S.filter = id; break;
      case 'tab': S.tab = id; render(); break;
      case 'logout': await signOut(auth); break;
      case 'newTour': formTournament(); break;
      case 'editTour': formTournament(t); break;
      case 'newMatch': if ((t.teams || []).length < 2) return toast('You need at least 2 teams/players first', true); formMatch(t); break;
      case 'editMatch': { const m = matchById(id); formMatch(tById(m.tid), m); break; }
      case 'newTeam': formTeam(t); break;
      case 'editTeam': formTeam(t, t.teams.find(x => x.id === id)); break;
      case 'newPlayer': formPlayer(); break;
      case 'editPlayer': formPlayer(pById(id)); break;
      case 'delPlayer': {
        if (S.tournaments.some(tt => (tt.teams || []).some(x => (x.playerIds || []).includes(id))))
          return toast('This player is in a tournament, so it cannot be deleted', true);
        if (confirm('Delete this player?')) { await deleteDoc(doc(db, 'players', id)); location.hash = '#/players'; }
        break;
      }
      case 'wzpick': {
        const tm = W.teams[W.i], pid = el.dataset.id;
        if (tm.players.includes(pid)) tm.players = tm.players.filter(x => x !== pid);
        else if (tm.players.length >= tm.size) return toast(`This team already has ${tm.size}. Remove one first.`, true);
        else tm.players.push(pid);
        renderWizard(); break;
      }
      case 'wzsize': {
        const tm = W.teams[W.i]; tm.size = +el.dataset.v; tm.players = tm.players.slice(0, tm.size);
        renderWizard(); break;
      }
      case 'wznext':
        if (W.teams[W.i].players.length !== W.teams[W.i].size) return toast('Team ke players poore chuniye', true);
        W.i++; renderWizard(); break;
      case 'wzback': W.i--; renderWizard(); break;
      case 'wzcreate': {
        if (!W.teams.every(x => x.players.length === x.size)) return toast('Every team needs its players', true);
        const teams = W.teams.map(x => {
          const players = x.players.map(pName).join(' + ');
          return { id: uid(), name: x.name.trim() || players, players, playerIds: [...x.players] };
        });
        const ref = await addDoc(collection(db, 'tournaments'), { name: W.name, sport: 'badminton', status: 'upcoming', teams, created: Date.now(), ...W.pts });
        if (W.fixtures && teams.length > 1) await createFixtures(ref.id, teams.map(x => x.id), 0);
        W = null; closeModal(); location.hash = '#/t/' + ref.id; toast('Tournament created'); break;
      }
      case 'newSport': openModal(`<h3>New Sport</h3><form data-form="sport"><label>Naam</label><input name="name" required placeholder="Kabaddi"><label>Emoji icon</label><input name="icon" value="🏅" maxlength="4"><div class="row"><button class="gold">Save</button>${cancelBtn}</div></form>`); break;
      case 'score': {
        const m = matchById(id), f = el.dataset.side === 'a' ? 'aScore' : 'bScore';
        await updateDoc(doc(db, 'matches', id), { [f]: Math.max(0, (m[f] || 0) + Number(el.dataset.d)) }); break;
      }
      case 'pt': {
        const m = matchById(id), tt = tById(m.tid);
        if (m.status === 'completed') return toast('Match is complete. Reopen it first', true);
        const side = sideOfPid(m, tt, el.dataset.pid);
        if (!side) return toast('This player is not in this match', true);
        navigator.vibrate?.(25);
        await savePoints(m, applyPoint(m.events || [], side, el.dataset.pid, el.dataset.kind)); break;
      }
      case 'undo': {
        const m = matchById(id);
        if (!m.events?.length) return toast('There is no point to undo', true);
        await savePoints(m, m.events.slice(0, -1)); break;
      }
      case 'mstatus': {
        const m = matchById(id), v = el.dataset.v;
        if (v === 'completed') {
          if ((m.aScore || 0) + (m.bScore || 0) === 0) return toast('Enter the score first', true);
          await updateDoc(doc(db, 'matches', id), { status: 'completed', winner: autoWinner(m.aScore || 0, m.bScore || 0) });
          toast('Match complete');
        } else {
          await updateDoc(doc(db, 'matches', id), { status: v, winner: '' });
          toast(v === 'live' ? 'Match is live' : 'Match reopened');
        }
        break;
      }
      case 'delMatch': if (confirm('Delete this match?')) await deleteDoc(doc(db, 'matches', id)); break;
      case 'delTeam':
        if (S.matches.some(m => m.tid === t.id && (m.aId === id || m.bId === id))) return toast('This team has matches; delete those matches first', true);
        if (confirm('Delete this team?')) await updateDoc(doc(db, 'tournaments', t.id), { teams: t.teams.filter(x => x.id !== id) }); break;
      case 'fixtures': {
        if ((t.teams || []).length < 2) return toast('At least 2 teams are needed', true);
        const ms = tm(t);
        if (ms.length && !confirm('Matches already exist. Add new fixtures too?')) return;
        await createFixtures(t.id, t.teams.map(x => x.id), ms.length ? 100 : 0); toast('Fixtures created'); break;
      }
      case 'finishTour': {
        const rows = standings(t, tm(t));
        openModal(`<h3>Tournament Complete</h3><form data-form="finish"><p class="note">The top team in the table will be the champion. You can change it if you like.</p><label>Champion</label><select name="champ">${rows.map(r => `<option value="${r.id}">${esc(r.name)} (${r.pts} pts)</option>`).join('')}</select><div class="row"><button class="gold">Complete & save to history</button>${cancelBtn}</div></form>`); break;
      }
      case 'reopenTour': await updateDoc(doc(db, 'tournaments', t.id), { status: 'live', championId: null, championName: null, finalStandings: null }); break;
      case 'delTour': {
        if (!confirm('The whole tournament and all its matches will be deleted. Are you sure?')) return;
        const b = writeBatch(db); tm(t).forEach(m => b.delete(doc(db, 'matches', m.id))); b.delete(doc(db, 'tournaments', t.id));
        await b.commit(); location.hash = '#/tournaments'; break;
      }
      case 'backup': {
        const [a, b, c, d] = await Promise.all(['tournaments', 'matches', 'sports', 'players'].map(n => getDocs(collection(db, n))));
        const data = { exportedAt: new Date().toISOString(), tournaments: a.docs.map(x => ({ id: x.id, ...x.data() })), matches: b.docs.map(x => ({ id: x.id, ...x.data() })), sports: c.docs.map(x => ({ id: x.id, ...x.data() })), players: d.docs.map(x => ({ id: x.id, ...x.data() })) };
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        link.download = `elite-arena-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(link); link.click(); link.remove();
        toast('Backup downloaded'); break;
      }
    }
  } catch (err) { fail(err); }
});

async function createFixtures(tid, ids, offset) {
  const b = writeBatch(db); let n = 0;
  roundRobin(ids).forEach((pairs, r) => pairs.forEach(([a, bb]) => {
    b.set(doc(collection(db, 'matches')), { tid, aId: a, bId: bb, aScore: 0, bScore: 0, status: 'scheduled', winner: '', events: [], round: `Round ${r + 1}`, roundNo: offset + r + 1, detail: '', when: '', created: Date.now() + n++ });
  }));
  await b.commit();
}

document.addEventListener('submit', async e => {
  const f = e.target.closest('[data-form]'); if (!f) return;
  e.preventDefault();
  const v = Object.fromEntries(new FormData(f)), t = tById(f.dataset.tid) || curT(), id = f.dataset.id;
  try {
    switch (f.dataset.form) {
      case 'login':
        try { await signInWithEmailAndPassword(auth, v.email, v.password); toast('Logged in'); }
        catch (er) { toast('Wrong email or password', true); } break;
      case 'sport': {
        const name = v.name.trim();
        await setDoc(doc(db, 'sports', name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || uid()), { name, icon: v.icon || '🏅' }); closeModal(); break;
      }
      case 'player': {
        const file = new FormData(f).get('photo');
        let photo = id ? (pById(id)?.photo || '') : '';
        if (file && file.size) photo = await compressImg(file);
        const data = { name: v.name.trim(), photo };
        if (id) await updateDoc(doc(db, 'players', id), data);
        else await addDoc(collection(db, 'players'), { ...data, created: Date.now() });
        closeModal(); toast('Player saved'); break;
      }
      case 'tour': {
        const pts = { ptsWin: +v.pw, ptsDraw: +v.pd, ptsLoss: +v.plo };
        if (id) { await updateDoc(doc(db, 'tournaments', id), { name: v.name.trim(), ...pts }); closeModal(); break; }
        let teams;
        if (v.sport === 'badminton') return startWizard(v, pts);
        {
          teams = (v.teams || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => { const [n, p] = l.split('|'); return { id: uid(), name: n.trim(), players: (p || '').trim() }; });
        }
        const ref = await addDoc(collection(db, 'tournaments'), { name: v.name.trim(), sport: v.sport, status: 'upcoming', teams, created: Date.now(), ...pts });
        if (v.fixtures && teams.length > 1) await createFixtures(ref.id, teams.map(x => x.id), 0);
        closeModal(); location.hash = '#/t/' + ref.id; toast('Tournament created'); break;
      }
      case 'team': {
        const teams = [...(t.teams || [])]; const i = teams.findIndex(x => x.id === id);
        const obj = { id: id || uid(), name: v.name.trim(), players: v.players.trim() };
        i >= 0 ? teams[i] = obj : teams.push(obj);
        await updateDoc(doc(db, 'tournaments', t.id), { teams }); closeModal(); break;
      }
      case 'match': {
        if (v.aId === v.bId) return toast('Choose two different teams', true);
        if (usesPoints(t)) {
          const data = { tid: t.id, aId: v.aId, bId: v.bId, round: v.round.trim(), when: v.when };
          if (id) await updateDoc(doc(db, 'matches', id), data);
          else await addDoc(collection(db, 'matches'), { ...data, aScore: 0, bScore: 0, events: [], status: 'scheduled', winner: '', detail: '', roundNo: 99, created: Date.now() });
          closeModal(); break;
        }
        const aScore = +v.aScore || 0, bScore = +v.bScore || 0;
        const data = { tid: t.id, aId: v.aId, bId: v.bId, round: v.round.trim(), when: v.when, aScore, bScore, detail: v.detail.trim(), status: v.status, winner: v.status === 'completed' ? (v.winner || autoWinner(aScore, bScore)) : '' };
        if (id) await updateDoc(doc(db, 'matches', id), data); else await addDoc(collection(db, 'matches'), { ...data, roundNo: 99, created: Date.now() });
        closeModal(); break;
      }
      case 'finish': {
        const rows = standings(t, tm(t)), champ = rows.find(r => r.id === v.champ);
        await updateDoc(doc(db, 'tournaments', t.id), { status: 'completed', championId: champ.id, championName: champ.name, finalStandings: rows, completedAt: Date.now() });
        closeModal(); toast('🏆 Saved to history'); break;
      }
    }
  } catch (err) { fail(err); }
});

render();
