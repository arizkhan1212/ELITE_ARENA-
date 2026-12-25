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

const S = { user: null, admin: false, customSports: [], tournaments: [], players: [], matches: [], tab: 'matches', sportTab: 'tours', filter: 'all', loaded: false, pLoaded: false, mLoaded: false };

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
const titles = (id, sport) => S.tournaments.filter(t => (!sport || t.sport === sport) && t.status === 'completed' && t.championId &&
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

function viewSport(id) {
  const sp = sportOf(id), tours = S.tournaments.filter(t => t.sport === id);
  const done = tours.filter(t => t.status === 'completed').length;
  const liveT = tours.filter(t => t.status !== 'completed' && (t.status === 'live' || tm(t).some(m => m.status === 'live')));
  const liveM = S.matches.filter(m => m.status === 'live' && tours.some(t => t.id === m.tid));
  const tab = S.sportTab || 'tours';
  const tabs = `<div class="tabs">${[['tours', 'Tournaments'], ['players', 'Players & Stats']].map(([k, l]) =>
    `<button class="${tab === k ? 'on' : ''}" data-act="stab" data-id="${k}">${l}</button>`).join('')}</div>`;
  let body = '';
  if (tab === 'tours') {
    body = (S.admin ? `<div class="row" style="margin:0 0 12px"><button class="sm gold" data-act="newTourSport" data-id="${id}">+ New Tournament</button></div>` : '') +
      (tours.map(tourCard).join('') || `<div class="card empty">No ${esc(sp.name)} tournaments yet</div>`);
  } else {
    body = S.players.map(p => ({ p, st: playerStats(p.id, S.matches, tours).tot })).filter(x => x.st.m > 0)
      .sort((x, y) => y.st.w - x.st.w || (y.st.w / y.st.m) - (x.st.w / x.st.m) || y.st.pts - x.st.pts)
      .map((x, i) => `<a class="card lb" href="#/s/${id}/p/${x.p.id}"><span class="rank ${i < 3 ? 'r' + (i + 1) : ''}">${i + 1}</span>${av(x.p, 'av-s')}<span class="lbn">${esc(x.p.name)}</span><span class="lbs">${x.st.w}W · ${x.st.l}L · ${x.st.pts} pts</span></a>`).join('')
      || `<div class="card empty">No ${esc(sp.name)} players yet. Stats appear after matches are played.</div>`;
  }
  const live = liveM.length ? `<h2>🔴 Live now</h2>${liveM.map(m => matchCard(tById(m.tid), m, true)).join('')}`
    : `<h2>Live</h2><div class="card empty">No match is live right now</div>`;
  return `<div class="sporthead"><span class="ic">${sp.icon}</span><div><h2 style="margin:0">${esc(sp.name)}</h2>
    <div class="sub">${tours.length} tournaments · ${done} completed · ${liveT.length} live</div></div></div>
    ${live}${tabs}${body}`;
}

function viewHome() {
  const live = S.matches.filter(m => m.status === 'live').map(m => { const t = tById(m.tid); return t ? matchCard(t, m, true) : ''; }).join('');
  const recent = S.tournaments.slice(0, 5).map(tourCard).join('');
  return `<div class="hero"><h1>ELITE ARENA</h1><p>COMPETE. CONQUER. DOMINATE.</p></div>
  <h2>● Live Matches</h2>${live || '<div class="card empty">No match is live right now</div>'}
  <h2>Sports</h2><div class="sportgrid">${sports().map(s => `<a class="sport" href="#/s/${s.id}"><span class="ic">${s.icon}</span><span>${esc(s.name)}</span><small>${S.tournaments.filter(t => t.sport === s.id).length} tournaments</small></a>`).join('')}</div>
  ${S.admin ? `<div class="row"><button data-act="newSport">+ New Sport</button></div>` : ''}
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
    body = (S.admin ? `<div class="row" style="margin:0 0 12px"><button class="sm gold" data-act="newMatch">+ Match</button><button class="sm" data-act="fixtures">Auto Fixtures</button></div>` : '') + stageButtons(t, ms) +
      (ms.filter(m => !m.bye).map(m => matchCard(t, m)).join('') || '<div class="card empty">No matches yet</div>');
  } else if (S.tab === 'table') {
    const rows = t.status === 'completed' && t.finalStandings ? t.finalStandings : standings(t, leagueOf(t));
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
  return `<div class="bar" style="margin-top:8px"><h2 style="margin:8px 0">👥 Players</h2>${S.admin ? `<button class="gold sm" data-act="newPlayer">+ New Player</button>` : ''}</div>
    <p class="note">Players yahan ek baar add hote hain. Stats har sport ke page par dikhte hain.</p>
    ${S.pLoaded ? (S.players.map(p => `<div class="card trow"><div class="pl">${av(p)}<div class="nm">${esc(p.name)}</div></div>${S.admin ? `<button class="sm" data-act="editPlayer" data-id="${p.id}">Edit</button>` : ''}</div>`).join('') || '<div class="card empty">No players yet</div>') : '<div class="loading">Loading…</div>'}`;
}

function viewProfile(id, sportId) {
  const p = pById(id);
  if (!p) return S.pLoaded ? '<div class="card empty">Player not found</div>' : '<div class="loading">Loading…</div>';
  const scope = sportId ? S.tournaments.filter(t => t.sport === sportId) : S.tournaments;
  const st = playerStats(id, S.matches, scope), tot = st.tot;
  const pct = tot.m ? Math.round(tot.w / tot.m * 100) : 0;
  const recent = S.matches.filter(m => m.status === 'completed' && !m.bye && scope.some(t => t.id === m.tid) && sideOfPid(m, tById(m.tid), id))
    .sort((a, b) => (b.created || 0) - (a.created || 0)).slice(0, 10);
  const formDots = recent.slice(0, 5).reverse().map(m => {
    const side = sideOfPid(m, tById(m.tid), id), won = m.winner === side;
    return `<span class="fd ${won ? 'f-w' : 'f-l'}">${won ? 'W' : 'L'}</span>`;
  }).join('');
  return `${sportId ? `<a class="backlink" href="#/s/${sportId}">← ${esc(sportOf(sportId).name)}</a>` : ''}<div class="pprof">${av(p, 'av av-big')}<h2 style="margin:4px 0">${esc(p.name)}</h2>
    ${S.admin ? `<div class="row"><button class="sm" data-act="editPlayer" data-id="${id}">Edit</button><button class="sm danger" data-act="delPlayer" data-id="${id}">Delete</button></div>` : ''}</div>
    <div class="statgrid">
      <div class="stat"><b>${tot.m}</b><small>Matches</small></div>
      <div class="stat"><b>${tot.w}</b><small>Wins</small></div>
      <div class="stat"><b>${tot.l}</b><small>Losses</small></div>
      <div class="stat"><b>${pct}%</b><small>Win %</small></div>
      <div class="stat"><b>${tot.pts}</b><small>Total Points</small></div>
      <div class="stat"><b>${tot.won}</b><small>Points Won</small></div>
      <div class="stat"><b>${tot.err}</b><small>Error Points</small></div>
      <div class="stat"><b>${titles(id, sportId)}</b><small>Titles 🏆</small></div>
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
  const [, page, id, sub, sid] = (location.hash || '#/').slice(1).split('/');
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === (page === 't' ? 'tournaments' : page === 's' ? 'home' : page || 'home')));
  document.getElementById('navAdmin').innerHTML = `<i>${S.admin ? '⚙' : '🔑'}</i>${S.admin ? 'Admin' : 'Login'}`;
  if (document.querySelector('#modal:not(.hidden)') && document.activeElement?.closest?.('#modal')) return; // modal khula ho to re-render mat karo
  const keep = window.scrollY;
  $app.innerHTML = page === 't' ? viewTournament(id) : page === 's' ? (sub === 'p' ? viewProfile(sid, id) : viewSport(id)) : page === 'players' ? viewPlayers()
    : page === 'tournaments' ? viewList(false) : page === 'history' ? viewList(true) : page === 'admin' ? viewAdmin() : viewHome();
  window.scrollTo(0, keep);
}
window.addEventListener('hashchange', () => { S.tab = 'matches'; S.sportTab = 'tours'; render(); window.scrollTo(0, 0); });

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

function formTournament(t, preset) {
  const sel = t ? t.sport : (preset || 'badminton');
  const bad = sel === 'badminton';
  openModal(`<h3>${t ? 'Tournament Edit' : 'New Tournament'}</h3><form data-form="tour" data-id="${t?.id || ''}">
    <label>Tournament name</label><input name="name" required value="${esc(t?.name || '')}" placeholder="e.g. Winter Cup 2026">
    <label>Sport</label><select name="sport" ${t ? 'disabled' : ''}>${sports().map(s => `<option value="${s.id}" ${sel === s.id ? 'selected' : ''}>${s.icon} ${esc(s.name)}</option>`).join('')}</select>
    ${t ? '' : `<div class="f-bad ${bad ? '' : 'hidden'}">
        <label>Number of teams</label><select name="nteams">${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<option value="${n}" ${n === 2 ? 'selected' : ''}>${n} team${n > 1 ? 's' : ''}</option>`).join('')}</select>
        <label>Tournament format</label><select name="fmt"><option value="league" selected>League only</option><option value="league+sf">League + Semi-finals + Final</option><option value="league+final">League + Final (top 2) + 3rd-place match (bottom 2)</option><option value="ko">Knockout (Semi-finals + Final)</option><option value="ko68">Knockout for 6–8 players (single elimination)</option></select>
        <p class="hint">Next, you will name each team and tap its players. Semi-finals need exactly 4 teams.</p>
      </div>
      <div class="f-gen ${bad ? 'hidden' : ''}"><label>Teams (one per line). Format: Team name | player1, player2</label><textarea name="teams" placeholder="Royal Kings | Rahul, Amit&#10;Gold Eagles | Sam, Vikas"></textarea></div>
      <label class="check"><input type="checkbox" name="fixtures" checked> Create automatic fixtures (round robin) between all teams</label>`}
    <label>Points: Win / Draw / Loss</label><div style="display:flex;gap:8px"><input name="pw" type="number" value="${t?.ptsWin ?? 2}"><input name="pd" type="number" value="${t?.ptsDraw ?? 1}"><input name="plo" type="number" value="${t?.ptsLoss ?? 0}"></div>
    <div class="row"><button class="gold">Next</button>${cancelBtn}</div></form>`);
}

const MATCH_TYPES = { league: 'League', ko: 'Knockout', quarter: 'Quarter Final', semi: 'Semi Final', final: 'Final' };

function formMatch(t, m) {
  const bad = usesPoints(t);
  openModal(`<h3>${m ? 'Match Edit' : 'New Match'}</h3><form data-form="match" data-id="${m?.id || ''}" data-tid="${t.id}">
    <label>Team A</label><select name="aId">${teamOpts(t, m?.aId)}</select><label>Team B</label><select name="bId">${teamOpts(t, m?.bId || (t.teams?.[1]?.id))}</select>
    <label>Match Type</label><select name="stage">${Object.entries(MATCH_TYPES).map(([k, n]) => `<option value="${k}" ${(m?.stage || 'league') === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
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
  if ((v.fmt === 'league+sf' || v.fmt === 'league+final' || v.fmt === 'ko') && +v.nteams !== 4) return toast('Semi-finals ke liye exactly 4 teams chahiye', true);
  if (v.fmt === 'ko68' && (+v.nteams < 6 || +v.nteams > 8)) return toast('Is format ke liye 6 se 8 players/teams chahiye', true);
  W = { name: v.name.trim(), pts, format: v.fmt || 'league', fixtures: !!v.fixtures, i: 0,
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
        const ref = await addDoc(collection(db, 'tournaments'), { name: W.name, sport: 'badminton', status: 'upcoming', teams, created: Date.now(), format: W.format, ...W.pts });
        const ids = teams.map(x => x.id);
        if (W.format === 'ko68') await createKo68(ref.id, ids);
        else if (W.fixtures && ids.length > 1) {
          if (W.format === 'ko') {
            await addMatch(ref.id, ids[0], ids[3], 'semi', 'Semi Final 1', 100);
            await addMatch(ref.id, ids[1], ids[2], 'semi', 'Semi Final 2', 101);
          } else await createFixtures(ref.id, ids, 0);
        }
        W = null; closeModal(); location.hash = '#/t/' + ref.id; toast('Tournament created'); break;
      }
      case 'mkSemi': {
        const r = t.format === 'ko' ? (t.teams || []).map(x => x.id) : standings(t, leagueOf(t)).map(x => x.id);
        if (r.length < 4) return toast('Semi-finals ke liye 4 teams chahiye', true);
        await addMatch(t.id, r[0], r[3], 'semi', 'Semi Final 1', 100);
        await addMatch(t.id, r[1], r[2], 'semi', 'Semi Final 2', 101);
        toast('Semi-finals ban gaye'); break;
      }
      case 'mkKoNext': {
        const ko = tm(t).filter(m => m.stage === 'ko' || m.stage === 'final');
        const last = Math.max(...ko.map(m => m.roundNo));
        const cur = ko.filter(m => m.roundNo === last).sort((a, b) => (a.slot || 0) - (b.slot || 0));
        if (!cur.every(m => m.status === 'completed')) return toast('Is round ki saari matches complete honi chahiye', true);
        const w = cur.map(m => m.winner === 'A' ? m.aId : m.bId);
        if (w.length < 2) return toast('Tournament already khatam hai', true);
        const count = w.length / 2;
        for (let i = 0; i < w.length; i += 2) {
          await addDoc(collection(db, 'matches'), { tid: t.id, aId: w[i], bId: w[i + 1], stage: count === 1 ? 'final' : 'ko',
            round: count === 1 ? 'Final' : count === 2 ? 'Semi-final' : 'Quarter-final', roundNo: last + 1, slot: i / 2,
            aScore: 0, bScore: 0, winner: '', events: [], detail: '', when: '', status: 'scheduled', created: Date.now() + i });
        }
        toast('Next round ban gaya'); break;
      }
      case 'mkTop': {
        const r = standings(t, leagueOf(t)).map(x => x.id);
        if (r.length < 4) return toast('4 teams chahiye', true);
        await addMatch(t.id, r[0], r[1], 'final', 'Final', 102);
        await addMatch(t.id, r[2], r[3], 'third', '3rd Place Match', 103);
        toast('Final aur 3rd-place match ban gaye'); break;
      }
      case 'mkFinal': {
        const semis = tm(t).filter(m => m.stage === 'semi');
        if (semis.length !== 2 || !semis.every(m => m.status === 'completed')) return toast('Dono semi-finals complete hone chahiye', true);
        const win = m => m.winner === 'A' ? m.aId : m.bId;
        await addMatch(t.id, win(semis[0]), win(semis[1]), 'final', 'Final', 102);
        toast('Final ban gaya'); break;
      }
      case 'stab': S.sportTab = id; render(); break;
      case 'newTourSport': formTournament(undefined, id); break;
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
        const rows = standings(t, leagueOf(t));
        const fin = tm(t).find(m => m.stage === 'final' && m.status === 'completed');
        const champId = fin ? (fin.winner === 'A' ? fin.aId : fin.bId) : rows[0]?.id;
        openModal(`<h3>Tournament Complete</h3><form data-form="finish"><p class="note">The top team in the table will be the champion. You can change it if you like.</p><label>Champion</label><select name="champ">${rows.map(r => `<option value="${r.id}" ${r.id === champId ? 'selected' : ''}>${esc(r.name)} (${r.pts} pts)</option>`).join('')}</select><div class="row"><button class="gold">Complete & save to history</button>${cancelBtn}</div></form>`); break;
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

const addMatch = (tid, aId, bId, stage, round, roundNo) => addDoc(collection(db, 'matches'),
  { tid, aId, bId, stage, round, roundNo, aScore: 0, bScore: 0, status: 'scheduled', winner: '', events: [], detail: '', when: '', created: Date.now() });
const leagueOf = t => tm(t).filter(m => (m.stage || 'league') === 'league');

function stageButtons(t, ms) {
  if (!S.admin || !t.format || t.format === 'league') return '';
  const league = ms.filter(m => (m.stage || 'league') === 'league');
  const semis = ms.filter(m => m.stage === 'semi'), fin = ms.filter(m => m.stage === 'final');
  if (t.format === 'ko68') {
    const ko = ms.filter(m => m.stage === 'ko' || m.stage === 'final');
    if (!ko.length) return '';
    const last = Math.max(...ko.map(m => m.roundNo));
    const cur = ko.filter(m => m.roundNo === last);
    return cur.length > 1 && cur.every(m => m.status === 'completed')
      ? `<div class="row" style="margin:0 0 12px"><button class="sm gold" data-act="mkKoNext">Next round</button></div>` : '';
  }
  let h = '';
  if (!semis.length && (t.format === 'ko' || (league.length && league.every(m => m.status === 'completed'))))
    h += `<button class="sm gold" data-act="mkSemi">Create Semi-finals</button>`;
  if (t.format === 'league+final' && league.length && league.every(m => m.status === 'completed') && !fin.length)
    return `<div class="row" style="margin:0 0 12px"><button class="sm gold" data-act="mkTop">Create Final (1st vs 2nd) + 3rd-place match (3rd vs 4th)</button></div>`;
  if (semis.length === 2 && semis.every(m => m.status === 'completed') && !fin.length)
    h += `<button class="sm gold" data-act="mkFinal">Create Final</button>`;
  return h ? `<div class="row" style="margin:0 0 12px">${h}</div>` : '';
}

// 6-8 teams: 8 seed bracket, seeds above team count get a bye (auto-win)
async function createKo68(tid, ids) {
  const seeds = [[1, 8], [4, 5], [2, 7], [3, 6]], n = ids.length;
  for (let i = 0; i < seeds.length; i++) {
    const [x, y] = seeds[i];
    const a = ids[x - 1], b = y <= n ? ids[y - 1] : null;
    const base = { tid, aId: a, bId: b, stage: 'ko', round: 'Quarter-final', roundNo: 200, slot: i,
      aScore: 0, bScore: 0, winner: '', events: [], detail: '', when: '', created: Date.now() + i };
    if (b) await addDoc(collection(db, 'matches'), { ...base, status: 'scheduled' });
    else await addDoc(collection(db, 'matches'), { ...base, bye: true, round: 'Bye', status: 'completed', winner: 'A' });
  }
}

async function createFixtures(tid, ids, offset) {
  const b = writeBatch(db); let n = 0;
  roundRobin(ids).forEach((pairs, r) => pairs.forEach(([a, bb]) => {
    b.set(doc(collection(db, 'matches')), { tid, aId: a, bId: bb, aScore: 0, bScore: 0, status: 'scheduled', winner: '', events: [], stage: 'league', round: `League R${r + 1}`, roundNo: offset + r + 1, detail: '', when: '', created: Date.now() + n++ });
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
        // Round name khali ho (ya sirf purana type ho) to selected type ka naam lagao
        const typed = v.round.trim(), round = !typed || Object.values(MATCH_TYPES).includes(typed) ? MATCH_TYPES[v.stage] : typed;
        if (usesPoints(t)) {
          const data = { tid: t.id, aId: v.aId, bId: v.bId, stage: v.stage, round, when: v.when };
          if (id) await updateDoc(doc(db, 'matches', id), data);
          else await addDoc(collection(db, 'matches'), { ...data, aScore: 0, bScore: 0, events: [], status: 'scheduled', winner: '', detail: '', roundNo: 99, created: Date.now() });
          closeModal(); break;
        }
        const aScore = +v.aScore || 0, bScore = +v.bScore || 0;
        const data = { tid: t.id, aId: v.aId, bId: v.bId, stage: v.stage, round, when: v.when, aScore, bScore, detail: v.detail.trim(), status: v.status, winner: v.status === 'completed' ? (v.winner || autoWinner(aScore, bScore)) : '' };
        if (id) await updateDoc(doc(db, 'matches', id), data); else await addDoc(collection(db, 'matches'), { ...data, roundNo: 99, created: Date.now() });
        closeModal(); break;
      }
      case 'finish': {
        const rows = standings(t, leagueOf(t)), champ = rows.find(r => r.id === v.champ) || rows[0];
        await updateDoc(doc(db, 'tournaments', t.id), { status: 'completed', championId: champ.id, championName: champ.name, finalStandings: rows, completedAt: Date.now() });
        closeModal(); toast('🏆 Saved to history'); break;
      }
    }
  } catch (err) { fail(err); }
});

render();
