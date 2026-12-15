import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore, collection, doc, onSnapshot, addDoc, setDoc, updateDoc, deleteDoc, getDoc, getDocs, query, where, writeBatch } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { POINTS_TO_WIN, scoreOf, sideOfPid, applyPoint, playerStats, trainingStats, leadStats, playerCounts } from "./stats.js";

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

const S = { user: null, admin: false, customSports: [], tournaments: [], players: [], matches: [], tab: 'matches', sportTab: 'tours', filter: 'all', loaded: false, pLoaded: false, mLoaded: false,
  training: [], openStat: new Set(), trLoaded: false, trErr: false, trTab: 'matches', trSport: 'all', tstatus: 'all' };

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

onSnapshot(collection(db, 'trainingMatches'), s => {
  S.training = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((x, y) => (y.created || 0) - (x.created || 0));
  S.trLoaded = true; S.trErr = false; render();
}, e => { console.error(e); S.trLoaded = true; S.trErr = true; render(); });

onAuthStateChanged(auth, async u => {
  S.user = u; S.admin = false;
  if (u) { try { S.admin = (await getDoc(doc(db, 'admins', u.uid))).exists(); } catch (e) { S.admin = false; } }
  document.getElementById('adminPill').classList.toggle('hidden', !S.admin);
  render();
});

/* ---------- views ---------- */
function pointPad(t, m) {
  const ta = (t.teams || []).find(x => x.id === m.aId), tb = (t.teams || []).find(x => x.id === m.bId);
  if ((ta?.playerIds || []).length > 1 || (tb?.playerIds || []).length > 1) return teamPad(m, 'matches', teamName(t, m.aId), teamName(t, m.bId));
  const cnt = playerCounts(m.events || []);
  const side = (tid, L) => {
    const team = (t.teams || []).find(x => x.id === tid);
    return `<div class="sd-h">${dotFor(m, L)}${esc(team?.name || '—')}</div>` + (team?.playerIds || []).map(pid => {
      const c = cnt[pid] || { won: 0, err: 0 };
      return `<div class="prow"><span class="pname">${av(pById(pid), 'av-s')}${esc(pName(pid))}<span class="cnt">P ${c.won} · E ${c.err}</span></span>
       <span class="pbtns"><button class="sm gold" data-act="pt" data-id="${m.id}" data-pid="${pid}" data-kind="won">✚ Point won</button>
       <button class="sm danger" data-act="pt" data-id="${m.id}" data-pid="${pid}" data-kind="err">✖ Error</button></span></div>`;
    }).join('');
  };
  return `<div class="pad"><div class="hint">Tap ✚ for the player who won the point. Tap ✖ for the player who made the error. (P = points, E = errors, 🔴 = serve)</div>
    ${serveChooser(m, 'matches', teamName(t, m.aId), teamName(t, m.bId))}${side(m.aId, 'A')}${side(m.bId, 'B')}${leadPanel(m.events || [], teamName(t, m.aId), teamName(t, m.bId))}
    <div class="row"><button class="sm" data-act="undo" data-id="${m.id}">↶ Last point undo</button>${(m.events || []).length ? `<button class="sm" data-act="endmatch" data-col="matches" data-id="${m.id}">✔ End match</button>` : ''}</div></div>`;
}

function matchCard(t, m, showTour) {
  const A = teamName(t, m.aId), B = teamName(t, m.bId), done = m.status === 'completed', bad = usesPoints(t);
  const plus = !bad && !done ? `<span class="plus">${['a', 'b'].map(sd => `<button data-act="score" data-id="${m.id}" data-side="${sd}" data-d="-1">−</button><button data-act="score" data-id="${m.id}" data-side="${sd}" data-d="1">+</button>`).join('<span style="width:8px"></span>')}</span>` : '';
  const pad = S.admin && bad && !done ? pointPad(t, m) : '';
  const ad = S.admin ? `<div class="row">${plus}
    ${!bad && m.status === 'scheduled' ? `<button class="sm gold" data-act="mstatus" data-id="${m.id}" data-v="live">▶ Start Live</button>` : ''}
    ${m.status === 'live' ? (bad ? '' : `<button class="sm gold" data-act="mstatus" data-id="${m.id}" data-v="completed">✔ Finish</button>`) : ''}
    ${done ? `<button class="sm" data-act="mstatus" data-id="${m.id}" data-v="live">Reopen</button>` : ''}
    <button class="sm" data-act="editMatch" data-id="${m.id}">Edit</button>
    <button class="sm danger" data-act="delMatch" data-id="${m.id}">Delete</button></div>` : '';
  const go = bad ? ` data-go="#/m/${m.id}"` : '';
  return `<div class="card match ${m.status}">
    <div class="bar"${go}><span class="sub">${showTour ? esc(t.name) + ' · ' : ''}${esc(m.round || '')}</span><span class="badge ${m.status}">${m.status === 'live' ? '● LIVE' : m.status}</span></div>
    <div class="scoreline"${go}><div class="side ${done && m.winner === 'A' ? 'win' : ''}">${bad ? dotFor(m, 'A') : ''}${esc(A)}</div><div class="sc">${m.aScore ?? 0} – ${m.bScore ?? 0}</div><div class="side r ${done && m.winner === 'B' ? 'win' : ''}">${bad ? dotFor(m, 'B') : ''}${esc(B)}</div></div>
    ${m.detail ? `<div class="detail">${esc(m.detail)}</div>` : ''}
    ${m.when ? `<div class="detail">${fmtWhen(m.when)}</div>` : ''}${metaLine(m, bad, tgt(m, t), mins(m, t), A, B)}${pad}${ad}${bad ? `<div class="tapnote"${go}>Match details ›</div>` : ''}</div>`;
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
    const rows = S.players.map(p => ({ key: p.id, p, name: p.name, href: `#/s/${id}/p/${p.id}`, ...playerStats(p.id, S.matches, tours).tot })).filter(r => r.m > 0).sort(byBest);
    body = rows.length ? statsList(rows, { prefix: 's' + id }) : `<div class="card empty">No ${esc(sp.name)} players yet. Stats appear after matches are played.</div>`;
  }
  const live = liveM.length ? `<h2>🔴 Live now</h2>${liveM.map(m => matchCard(tById(m.tid), m, true)).join('')}`
    : `<h2>Live</h2><div class="card empty">No match is live right now</div>`;
  return `<div class="sporthead"><span class="ic">${sp.icon}</span><div><h2 style="margin:0">${esc(sp.name)}</h2>
    <div class="sub">${tours.length} tournaments · ${done} completed · ${liveT.length} live</div></div></div>
    ${live}${tabs}${body}`;
}

/* ---------- v3 helpers: format (points/minutes), timer, lead ---------- */
const clampN = (x, lo, hi, d) => { const n = Math.round(Number(x)); return Number.isFinite(n) && n >= lo ? Math.min(n, hi) : d; };
const tgt = (m, t) => +m?.target || +t?.target || POINTS_TO_WIN;
const mins = (m, t) => m?.minutes != null ? +m.minutes : (+t?.minutes || 0);
const fmtLeft = ms => { const s = Math.ceil(Math.max(0, ms) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const timerHtml = (m, mn) => {
  const end = m.startedAt + mn * 60000, left = end - Date.now();
  return `<span class="timer ${left <= 0 ? 'up' : ''}" data-end="${end}">${left > 0 ? '⏱ ' + fmtLeft(left) : '⏱ Time up'}</span>`;
};

function formatFields(target, minutes) {
  const chips = (field, vals) => `<div class="chips" style="margin-bottom:6px">${vals.map(n => `<button type="button" class="chip" data-act="setval" data-field="${field}" data-v="${n}">${n}</button>`).join('')}</div>`;
  return `<label>Points per game (1–50)</label>${chips('target', [7, 15, 21])}<input name="target" type="number" min="1" max="50" value="${target}">
    <label>Time limit in minutes (1–30, blank = no limit)</label>${chips('minutes', [5, 10, 15, 20, 30])}<input name="minutes" type="number" min="1" max="30" value="${minutes || ''}" placeholder="No time limit">`;
}

function leadPanel(events, aName, bName) {
  const ls = leadStats(events);
  const who = !events.length ? 'Not started' : ls.leader ? `${esc(ls.leader === 'A' ? aName : bName)} leads by ${ls.diff}` : 'Scores level';
  return `<div class="lp"><div class="lph">🔥 Lead: <b>${who}</b></div>
    <table><tr><th class="l"></th><th>${esc(aName)}</th><th>${esc(bName)}</th></tr>
    <tr><td class="l">Lead won (times)</td><td>${ls.wonA}</td><td>${ls.wonB}</td></tr>
    <tr><td class="l">Lead lost (times)</td><td>${ls.lostA}</td><td>${ls.lostB}</td></tr>
    <tr><td class="l">Biggest lead</td><td>${ls.maxA}</td><td>${ls.maxB}</td></tr></table></div>`;
}

function metaLine(m, bad, target, mn, aName, bName) {
  const parts = [];
  if (bad) parts.push(`🎯 First to ${target}`);
  if (bad && mn) parts.push(m.status === 'live' && m.startedAt ? timerHtml(m, mn) : `⏱ ${mn} min`);
  if (m.venue) parts.push('📍 ' + esc(m.venue));
  let h = parts.length ? `<div class="detail">${parts.join(' · ')}</div>` : '';
  if (bad && m.status === 'live' && (m.events || []).length) {
    const ls = leadStats(m.events);
    h += `<div class="detail lead">${ls.leader ? `🔥 ${esc(ls.leader === 'A' ? aName : bName)} leading by ${ls.diff}` : '⚖ Scores level'}</div>`;
  }
  return h;
}

// Time limit khatam: admin ke phone se match apne aap complete ho jata hai (jo aage hai wo jeeta, barabar ho to draw)
const finishing = new Set();
function checkTimeUps(now) {
  const jobs = [];
  S.matches.forEach(m => { const t = tById(m.tid); if (m.status === 'live' && t && usesPoints(t)) jobs.push(['matches', m, mins(m, t)]); });
  S.training.forEach(m => { if (m.status === 'live' && m.sport === 'badminton') jobs.push(['trainingMatches', m, mins(m)]); });
  jobs.forEach(([col, m, mn]) => {
    if (!mn || !m.startedAt || now < m.startedAt + mn * 60000 || finishing.has(m.id)) return;
    finishing.add(m.id);
    const sc = scoreOf(m.events || []);
    updateDoc(doc(db, col, m.id), { status: 'completed', aScore: sc.A, bScore: sc.B, winner: sc.A > sc.B ? 'A' : sc.B > sc.A ? 'B' : 'D', endedAt: now, endReason: 'time' })
      .catch(err => { finishing.delete(m.id); fail(err); });
  });
}
setInterval(() => {
  const now = Date.now();
  document.querySelectorAll('.timer[data-end]').forEach(el => {
    const left = +el.dataset.end - now;
    el.textContent = left > 0 ? '⏱ ' + fmtLeft(left) : '⏱ Time up';
    el.classList.toggle('up', left <= 0);
  });
  if (S.admin) checkTimeUps(now);
}, 1000);

// Serve: jo point jeeta wahi agli serve karta hai. Pehle point se pehle admin "pehli serve" chunta hai.
const SDOT = '<span class="sdot" title="Serve"></span>';
const serverOf = m => (m.events || []).length ? m.events[m.events.length - 1].side : (m.firstServer || null);
const dotFor = (m, L) => (m.status !== 'completed' && serverOf(m) === L) ? SDOT : '';
const serveChooser = (m, col, aName, bName) => (m.events || []).length ? '' :
  `<div class="srv"><span class="hint">Pehli serve kiski?</span>${[['A', aName], ['B', bName]].map(([L, n]) =>
    `<button type="button" class="sm ${m.firstServer === L ? 'gold' : ''}" data-act="setserve" data-col="${col}" data-id="${m.id}" data-side="${L}">${m.firstServer === L ? SDOT.replace('sdot', 'sdot" style="background:#fff') : ''}${esc(n)}</button>`).join('')}</div>`;

// 1 se zyada players wali team ho to player-wise button nahi, sirf team ke + / - aur Undo
function teamPad(m, col, aName, bName) {
  const ev = m.events || [], sc = scoreOf(ev);
  const row = (L, name, score) => `<div class="trw"><span class="tn">${dotFor(m, L)}${esc(name)}</span>
    <span class="tbtns"><button class="sm" data-act="tpt" data-col="${col}" data-id="${m.id}" data-side="${L}" data-d="-1">−</button><b class="tsc">${score}</b><button class="sm gold" data-act="tpt" data-col="${col}" data-id="${m.id}" data-side="${L}" data-d="1">+</button></span></div>`;
  return `<div class="pad"><div class="hint">Team ke + / − se score badhao ya ghatao. Galti ho to Undo dabao. (🔴 = serve)</div>
    ${serveChooser(m, col, aName, bName)}${row('A', aName, sc.A)}${row('B', bName, sc.B)}${leadPanel(ev, aName, bName)}
    <div class="row"><button class="sm" data-act="${col === 'matches' ? 'undo' : 'trundo'}" data-id="${m.id}">↶ Undo (galat hua)</button>
    <button class="sm" data-act="setscore" data-col="${col}" data-id="${m.id}">✎ Set score</button>${ev.length ? `<button class="sm" data-act="endmatch" data-col="${col}" data-id="${m.id}">✔ End match</button>` : ''}</div></div>`;
}

// Player stats: sirf naam, naam par tap karo to Win / Loss (/ Draw) / Win % khulta hai
function statsList(rows, o = {}) {
  return rows.map((r, i) => {
    const k = (o.prefix || 's') + ':' + r.key, open = S.openStat.has(k), pct = r.m ? Math.round(r.w / r.m * 100) : 0;
    const cells = [[r.w, 'Win'], [r.l, 'Loss'], ...(o.draw ? [[Math.max(0, r.m - r.w - r.l), 'Draw']] : []), [pct + '%', 'Win %']];
    return `<div class="card srow"><div class="srow-h" data-act="statopen" data-id="${k}">${o.rank ? `<span class="rank ${i < 3 ? 'r' + (i + 1) : ''}">${i + 1}</span>` : ''}${av(r.p, 'av-s')}<span class="lbn">${esc(r.name)}</span><span class="chev">${open ? '⌄' : '›'}</span></div>
      ${open ? `<div class="statgrid">${cells.map(([v, l]) => `<div class="stat"><b>${v}</b><small>${l}</small></div>`).join('')}</div>${r.href ? `<a class="more" href="${r.href}">Full profile ›</a>` : ''}` : ''}</div>`;
  }).join('');
}

// Player stats table (Home, sport page, training: sab jagah same)
function statsTable(rows) {
  return `<div class="card"><table class="stt"><tr><th class="l">#  PLAYER</th><th>M</th><th>W</th><th>L</th><th>WIN%</th><th>PTS</th><th>ERR</th></tr>
    ${rows.map((r, i) => `<tr><td class="l">${i + 1}. ${r.href ? `<a class="plink" href="${r.href}">${esc(r.name)}</a>` : esc(r.name)}</td><td>${r.m}</td><td>${r.w}</td><td>${r.l}</td><td>${r.m ? Math.round(r.w / r.m * 100) + '%' : '—'}</td><td class="pts">${r.won}</td><td>${r.err}</td></tr>`).join('')}</table></div>
    <div class="note">PTS = points won, ERR = errors (fouls). Training stats is me nahi judte.</div>`;
}
const byBest = (x, y) => y.w - x.w || (y.m ? y.w / y.m : 0) - (x.m ? x.w / x.m : 0) || y.won - x.won || (x.name || '').localeCompare(y.name || '');

/* ---------- v2 helpers ---------- */
const tStat = t => t.status === 'completed' ? 'completed' : (t.status === 'live' || tm(t).some(m => m.status === 'live')) ? 'live' : 'upcoming';
const ymd = d => { const z = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
const dayOf = w => { if (!w) return ''; if (/^\d{4}-\d{2}-\d{2}/.test(w)) return w.slice(0, 10); const d = new Date(w); return isNaN(d) ? '' : ymd(d); };
const fmtDay = k => new Date(k + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const secHead = (title, link) => `<div class="sechead"><h2>${title}</h2>${link || ''}</div>`;
const LOADING = '<div class="loading">Loading…</div>';

function viewHome() {
  const ready = S.mLoaded && S.trLoaded && S.loaded;
  const all = [
    ...S.matches.filter(m => !m.bye).map(m => ({ m, t: tById(m.tid) })).filter(x => x.t),
    ...S.training.map(m => ({ m, tr: true }))
  ];
  const card = x => x.tr ? trCard(x.m) : matchCard(x.t, x.m, true);
  const stampM = m => m.endedAt || (m.when ? Date.parse(m.when) : 0) || (m.date ? Date.parse(m.date) : 0) || m.created || 0;
  // Box 1: Live -> nahi to Recent -> nahi to Upcoming (har tournament ka pehla/next match)
  let mTitle = 'Live Matches', mList = all.filter(x => x.m.status === 'live');
  if (!mList.length) {
    mTitle = 'Recent Matches';
    mList = all.filter(x => x.m.status === 'completed').sort((x, y) => stampM(y.m) - stampM(x.m)).slice(0, 3);
  }
  if (!mList.length) {
    mTitle = 'Upcoming Matches';
    const firsts = S.tournaments.filter(t => t.status !== 'completed').map(t => { const m = tm(t).find(z => z.status === 'scheduled' && !z.bye); return m ? { m, t } : null; }).filter(Boolean);
    const trs = S.training.filter(m => m.status === 'scheduled').map(m => ({ m, tr: true }));
    mList = [...firsts, ...trs].sort((x, y) => (x.m.when || x.m.date || '9999').localeCompare(y.m.when || y.m.date || '9999')).slice(0, 4);
  }
  // Box 2: Live tournament -> nahi to Recent -> nahi to Upcoming
  const stampT = t => t.completedAt || t.created || 0;
  let tTitle = 'Live Tournaments', tList = S.tournaments.filter(t => tStat(t) === 'live');
  if (!tList.length) { tTitle = 'Recent Tournaments'; tList = S.tournaments.filter(t => tStat(t) === 'completed').sort((x, y) => stampT(y) - stampT(x)); }
  if (!tList.length) { tTitle = 'Upcoming Tournaments'; tList = S.tournaments.filter(t => tStat(t) === 'upcoming'); }
  const rows = S.players.map(p => ({ key: p.id, p, name: p.name, href: '#/p/' + p.id, ...playerStats(p.id, S.matches, S.tournaments).tot })).sort(byBest);
  return `<div class="hero"><h1>ELITE ARENA</h1><p>COMPETE. CONQUER. DOMINATE.</p></div>
  ${secHead((mTitle === 'Live Matches' ? '● ' : '') + (mList.length ? mTitle : 'Matches'), '<a class="more" href="#/tournaments">See all →</a>')}
  ${ready ? (mList.map(card).join('') || '<div class="card empty">No Matches</div>') : LOADING}
  ${secHead(tList.length ? tTitle : 'Tournaments', '<a class="more" href="#/tournaments">See all →</a>')}
  ${ready ? (tList.slice(0, 2).map(tourCard).join('') || '<div class="card empty">No Tournaments</div>') : LOADING}
  ${secHead('Player Stats', '<a class="more" href="#/players">All players →</a>')}
  ${S.pLoaded && S.mLoaded ? (rows.length ? statsList(rows, { prefix: 'h' }) : '<div class="card empty">No players yet</div>') : LOADING}`;
}

function chipsHtml() {
  return `<div class="chips"><button class="chip ${S.filter === 'all' ? 'on' : ''}" data-act="filter" data-id="all">All</button>${sports().map(s => `<button class="chip ${S.filter === s.id ? 'on' : ''}" data-act="filter" data-id="${s.id}">${s.icon} ${esc(s.name)}</button>`).join('')}</div>`;
}

function viewTournaments() {
  const list = S.tournaments.filter(t => (S.filter === 'all' || t.sport === S.filter) && (S.tstatus === 'all' || tStat(t) === S.tstatus));
  const days = {};
  list.forEach(t => {
    const by = {};
    tm(t).filter(m => !m.bye).forEach(m => { const d = dayOf(m.when); if (d) (by[d] = by[d] || []).push(m); });
    const keys = Object.keys(by);
    if (!keys.length) keys.push(ymd(new Date(t.created || Date.now())));
    keys.forEach(d => (days[d] = days[d] || []).push({ t, ms: (by[d] || []).sort((x, y) => (x.when || '').localeCompare(y.when || '')) }));
  });
  const card = ({ t, ms }) => {
    const sp = sportOf(t.sport), s = tStat(t);
    return `<div class="card tcard"><a href="#/t/${t.id}" class="trow"><div><div class="nm">${sp.icon} ${esc(t.name)}</div>
      <div class="sub">${esc(sp.name)} · ${(t.teams || []).length} teams${t.status === 'completed' ? ' · 🏆 ' + esc(t.championName || '') : ''}</div></div><span class="badge ${s}">${s}</span></a>
      ${ms.map(m => `<a href="#/t/${t.id}" class="mini"><span>${esc(teamName(t, m.aId))} vs ${esc(teamName(t, m.bId))}</span><b>${m.status === 'scheduled' ? '—' : `${m.aScore ?? 0}–${m.bScore ?? 0}`}</b><span class="badge ${m.status}">${m.status === 'live' ? '● LIVE' : m.status}</span></a>`).join('')}</div>`;
  };
  const statusChips = `<div class="chips">${[['all', 'All'], ['upcoming', 'Upcoming'], ['live', 'Live'], ['completed', 'Completed']].map(([k, l]) =>
    `<button class="chip ${S.tstatus === k ? 'on' : ''}" data-act="tstatus" data-id="${k}">${l}</button>`).join('')}</div>`;
  const sp = S.filter !== 'all' ? sportOf(S.filter) : null;
  const body = Object.keys(days).sort().reverse().map(d => `<div class="dayh">${fmtDay(d)}</div>${days[d].map(card).join('')}`).join('');
  return `<div class="bar" style="margin-top:8px"><h2 style="margin:8px 0">Tournaments</h2>
    ${S.admin ? `<button class="gold sm" data-act="newTour">+ New Tournament</button>` : ''}</div>
    ${chipsHtml()}${statusChips}
    ${sp ? `<a class="backlink" href="#/s/${sp.id}">${sp.icon} ${esc(sp.name)}: players & stats →</a>` : ''}
    ${S.loaded ? (body || '<div class="card empty" style="margin-top:12px">No tournaments found</div>') : LOADING}`;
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
    const side = sideOfPid(m, tById(m.tid), id), won = m.winner === side, dr = m.winner === 'D';
    return `<span class="fd ${dr ? 'f-d' : won ? 'f-w' : 'f-l'}">${dr ? 'D' : won ? 'W' : 'L'}</span>`;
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
      return `<div class="card trow"><div><div class="nm">vs ${esc(teamName(t, opp))}</div><div class="sub">${esc(t.name)} · ${mine} – ${theirs}</div></div><span class="badge ${m.winner === side ? 'completed' : 'upcoming'}">${m.winner === 'D' ? 'Draw' : m.winner === side ? 'Win' : 'Loss'}</span></div>`;
    }).join('') || ''}`;
}

/* ---------- training (main stats se alag) ---------- */
const trById = id => S.training.find(m => m.id === id);
const trSide = (m, pid) => (m.aIds || []).includes(pid) ? 'A' : (m.bIds || []).includes(pid) ? 'B' : null;
const trNames = ids => (ids || []).map(pName).join(' + ') || '—';
const trTeam = (m, L) => (L === 'A' ? m.aName : m.bName) || trNames(L === 'A' ? m.aIds : m.bIds);

async function saveTrPoints(m, ev) {
  const target = tgt(m), sc = scoreOf(ev), over = sc.A >= target || sc.B >= target;
  const upd = { events: ev, aScore: sc.A, bScore: sc.B, status: over ? 'completed' : ev.length ? 'live' : 'scheduled', winner: over ? (sc.A > sc.B ? 'A' : 'B') : '', endedAt: over ? Date.now() : null };
  if (over) upd.endReason = 'points';
  if (!ev.length) upd.startedAt = null; else if (!m.startedAt) upd.startedAt = Date.now(); else if (m.status === 'completed' && !over) upd.startedAt = Date.now();
  if (!over) finishing.delete(m.id);
  await updateDoc(doc(db, 'trainingMatches', m.id), upd);
  if (over) toast(`🏆 Training match over: ${sc.A} – ${sc.B}`);
}

function trCard(m) {
  const sp = sportOf(m.sport), bad = m.sport === 'badminton', done = m.status === 'completed';
  const target = tgt(m), mn = mins(m), A = trTeam(m, 'A'), B = trTeam(m, 'B'), cnt = playerCounts(m.events || []);
  const side = (ids, label) => `<div class="sd-h">${label}</div>` + (ids || []).map(pid => {
    const c = cnt[pid] || { won: 0, err: 0 };
    return `<div class="prow"><span class="pname">${av(pById(pid), 'av-s')}${esc(pName(pid))}<span class="cnt">P ${c.won} · E ${c.err}</span></span>
     <span class="pbtns"><button class="sm gold" data-act="trpt" data-id="${m.id}" data-pid="${pid}" data-kind="won">✚ Point won</button>
     <button class="sm danger" data-act="trpt" data-id="${m.id}" data-pid="${pid}" data-kind="err">✖ Error</button></span></div>`;
  }).join('');
  const tmode = (m.aIds || []).length > 1 || (m.bIds || []).length > 1;
  const padSingles = S.admin && bad && !done ? `<div class="pad"><div class="hint">Tap ✚ for the player who won the point. Tap ✖ for the player who made the error. (P = points, E = errors, 🔴 = serve)</div>
    ${serveChooser(m, 'trainingMatches', A, B)}${side(m.aIds, dotFor(m, 'A') + esc(A))}${side(m.bIds, dotFor(m, 'B') + esc(B))}${leadPanel(m.events || [], A, B)}
    <div class="row"><button class="sm" data-act="trundo" data-id="${m.id}">↶ Last point undo</button>${(m.events || []).length ? `<button class="sm" data-act="endmatch" data-col="trainingMatches" data-id="${m.id}">✔ End match</button>` : ''}</div></div>` : '';
  const pad = (S.admin && bad && !done && tmode) ? teamPad(m, 'trainingMatches', A, B) : padSingles;
  const plus = S.admin && !bad && !done ? `<span class="plus">${['a', 'b'].map(sd => `<button data-act="trscore" data-id="${m.id}" data-side="${sd}" data-d="-1">−</button><button data-act="trscore" data-id="${m.id}" data-side="${sd}" data-d="1">+</button>`).join('<span style="width:8px"></span>')}</span>` : '';
  const ad = S.admin ? `<div class="row">${plus}
    ${!bad && m.status === 'scheduled' ? `<button class="sm gold" data-act="trstatus" data-id="${m.id}" data-v="live">▶ Start Live</button>` : ''}
    ${!bad && m.status === 'live' ? `<button class="sm gold" data-act="trstatus" data-id="${m.id}" data-v="completed">✔ Finish</button>` : ''}
    ${done ? `<button class="sm" data-act="trstatus" data-id="${m.id}" data-v="live">Reopen</button>` : ''}
    <button class="sm danger" data-act="trdel" data-id="${m.id}">Delete</button></div>` : '';
  const go = ` data-go="#/tr/${m.id}"`;
  return `<div class="card match ${m.status}">
    <div class="bar"${go}><span class="sub">${sp.icon} ${esc(sp.name)} · <span class="tag">TRAINING</span></span><span class="badge ${m.status}">${m.status === 'live' ? '● LIVE' : m.status}</span></div>
    <div class="scoreline"${go}><div class="side ${done && m.winner === 'A' ? 'win' : ''}">${bad ? dotFor(m, 'A') : ''}${esc(A)}</div><div class="sc">${m.aScore ?? 0} – ${m.bScore ?? 0}</div><div class="side r ${done && m.winner === 'B' ? 'win' : ''}">${bad ? dotFor(m, 'B') : ''}${esc(B)}</div></div>
    ${metaLine(m, bad, target, mn, A, B)}${pad}${ad}<div class="tapnote"${go}>Match details ›</div></div>`;
}

// Match detail page: #/tr/ID (training) aur #/m/ID (tournament badminton match)
function viewMatchDetail(kind, id) {
  const m = kind === 'tr' ? trById(id) : matchById(id);
  const loaded = kind === 'tr' ? S.trLoaded : (S.mLoaded && S.loaded);
  if (!m) return loaded ? '<div class="card empty">Match not found</div>' : LOADING;
  const t = kind === 'tr' ? null : tById(m.tid);
  if (kind !== 'tr' && !t) return LOADING;
  const team = x => (t.teams || []).find(z => z.id === x);
  const aIds = kind === 'tr' ? (m.aIds || []) : (team(m.aId)?.playerIds || []);
  const bIds = kind === 'tr' ? (m.bIds || []) : (team(m.bId)?.playerIds || []);
  const aName = kind === 'tr' ? trTeam(m, 'A') : teamName(t, m.aId), bName = kind === 'tr' ? trTeam(m, 'B') : teamName(t, m.bId);
  const sp = sportOf(kind === 'tr' ? m.sport : t.sport), bad = kind === 'tr' ? m.sport === 'badminton' : usesPoints(t);
  const target = tgt(m, t), mn = mins(m, t), ev = m.events || [], done = m.status === 'completed', cnt = playerCounts(ev);
  const result = !done ? '' : m.winner === 'D' ? 'Match drawn' : `${m.winner === 'A' ? aName : bName} won`;
  const info = [['📅 Date', kind === 'tr' ? (m.date ? fmtDay(m.date) : '—') : (m.when ? fmtWhen(m.when) : '—')], ['📍 Venue', m.venue ? esc(m.venue) : '—']];
  if (bad) { info.push(['🎯 Format', `First to ${target} points`]); info.push(['⏱ Time limit', mn ? `${mn} min` : 'No limit']); }
  if (m.startedAt && m.endedAt) info.push(['⏳ Played for', `${Math.max(1, Math.round((m.endedAt - m.startedAt) / 60000))} min${m.endReason === 'time' ? ' (ended by time)' : ''}`]);
  let A = 0, B = 0;
  const tl = ev.map((e, i) => {
    if (e.side === 'A') A++; else B++;
    const who = esc(pName(e.pid));
    if (!e.pid) return `<div class="tlr"><span class="tln">${i + 1}</span><span class="tlt">${esc(e.side === 'A' ? aName : bName)} won the point</span><b>${A}–${B}</b></div>`;
    return `<div class="tlr"><span class="tln">${i + 1}</span><span class="tlt">${e.kind === 'won' ? `${who} won the point` : `${who} error · point to ${esc(e.side === 'A' ? aName : bName)}`}</span><b>${A}–${B}</b></div>`;
  }).join('');
  const prow = (pid, tag) => { const c = cnt[pid] || { won: 0, err: 0 }; return `<tr><td class="l">${av(pById(pid), 'av-s')}${esc(pName(pid))}</td><td>${tag}</td><td class="pts">${c.won}</td><td>${c.err}</td></tr>`; };
  const hasPid = ev.some(e => e.pid);
  const memb = ids => ids.map(pName).join(', ') || '—';
  const playersBlock = hasPid
    ? `<h2>Players</h2><div class="card"><table><tr><th class="l">PLAYER</th><th>TEAM</th><th>POINTS</th><th>ERRORS</th></tr>${aIds.map(x => prow(x, 'A')).join('')}${bQ(bIds, prow)}</table></div>
      <div class="note">POINTS = jitne point is khiladi ne jeete, ERRORS = jitni galtiyan (fouls).</div>`
    : `<h2>Teams</h2><div class="card"><div class="nm">${esc(aName)}</div><div class="sub">${esc(memb(aIds))}</div></div><div class="card"><div class="nm">${esc(bName)}</div><div class="sub">${esc(memb(bIds))}</div></div>`;
  return `<a class="backlink" href="${kind === 'tr' ? '#/training' : '#/t/' + m.tid}">← ${kind === 'tr' ? 'Training' : esc(t.name)}</a>
    <div class="card match ${m.status}"><div class="bar"><span class="sub">${sp.icon} ${esc(sp.name)} · ${kind === 'tr' ? '<span class="tag">TRAINING</span>' : esc(t.name) + (m.round ? ' · ' + esc(m.round) : '')}</span><span class="badge ${m.status}">${m.status === 'live' ? '● LIVE' : m.status}</span></div>
      <div class="scoreline"><div class="side ${done && m.winner === 'A' ? 'win' : ''}">${bad ? dotFor(m, 'A') : ''}${esc(aName)}</div><div class="sc">${m.aScore ?? 0} – ${m.bScore ?? 0}</div><div class="side r ${done && m.winner === 'B' ? 'win' : ''}">${bad ? dotFor(m, 'B') : ''}${esc(bName)}</div></div>
      ${result ? `<div class="detail"><b>${esc(result)}</b></div>` : ''}
      ${m.status === 'live' && bad && mn && m.startedAt ? `<div class="detail">${timerHtml(m, mn)}</div>` : ''}</div>
    <h2>Match info</h2><div class="card"><table class="kv">${info.map(([k, v]) => `<tr><td class="l">${k}</td><td>${v}</td></tr>`).join('')}</table></div>
    ${bad ? (ev.length ? `${playersBlock}
      <h2>Lead</h2>${leadPanel(ev, aName, bName)}
      <h2>Point by point</h2><div class="card tl">${tl}</div>` : '<div class="card empty">No points recorded yet</div>') : ''}`;
}
const bQ = (ids, prow) => ids.map(x => prow(x, 'B')).join('');

function viewTraining() {
  const head = `<div class="bar" style="margin-top:8px"><h2 style="margin:8px 0">🏋 Training</h2>${S.admin ? `<button class="gold sm" data-act="newTr">+ Training Match</button>` : ''}</div>
    <p class="note">Training ke matches aur stats alag hain. Ye main stats aur tournaments me nahi judte.</p>`;
  if (S.trErr) return head + `<div class="card empty">Training data load nahi ho paya. Firestore rules me <b>trainingMatches</b> publish karna baaki hai.</div>`;
  const list = S.training.filter(m => S.trSport === 'all' || m.sport === S.trSport);
  const tabs = `<div class="tabs">${[['matches', 'Matches'], ['stats', 'Player Stats']].map(([k, l]) => `<button class="${S.trTab === k ? 'on' : ''}" data-act="trtab" data-id="${k}">${l}</button>`).join('')}</div>`;
  const chips = `<div class="chips">${[{ id: 'all', name: 'All', icon: '' }, ...sports()].map(s => `<button class="chip ${S.trSport === s.id ? 'on' : ''}" data-act="trsport" data-id="${s.id}">${s.icon} ${esc(s.name)}</button>`).join('')}</div>`;
  let body;
  if (!S.trLoaded) body = LOADING;
  else if (S.trTab === 'matches') {
    const days = {}; list.forEach(m => (days[m.date || ymd(new Date(m.created || Date.now()))] ||= []).push(m));
    body = Object.keys(days).sort().reverse().map(d => `<div class="dayh">${fmtDay(d)}</div>${days[d].map(trCard).join('')}`).join('')
      || '<div class="card empty" style="margin-top:12px">No training matches yet</div>';
  } else {
    const rows = trainingStats(list).filter(r => r.m > 0).map(r => ({ key: r.pid, p: pById(r.pid), name: pName(r.pid), ...r })).sort(byBest);
    body = rows.length ? `<div style="height:12px"></div>${statsList(rows, { prefix: 't', rank: true, draw: true })}`
      : '<div class="card empty" style="margin-top:12px">No training stats yet. Stats appear after training matches are completed.</div>';
  }
  return `${head}${tabs}${chips}${body}`;
}

// Har toss ek dum random: phone ka secure random generator, na chale to Math.random
const coinBit = () => { try { return crypto.getRandomValues(new Uint8Array(1))[0] & 1; } catch (e) { return Math.random() < 0.5 ? 1 : 0; } };
const TOSS = { call: null, result: null, flipping: false, history: [] };
function viewToss() {
  const T = TOSS;
  const face = T.flipping ? '?' : T.result === 'HEAD' ? '♛<br>HEAD' : T.result === 'TAIL' ? 'TAIL' : 'TOSS';
  const msg = (!T.flipping && T.result) ? (T.call ? (T.call === T.result ? `Aapne <b>${T.call}</b> bola, toss <b>aap jeete 🎉</b>` : `Aapne <b>${T.call}</b> bola, toss <b>haar gaye</b>`) : `Result: <b>${T.result}</b>`) : '';
  const pick = [['HEAD', 'Head'], ['TAIL', 'Tail']].map(([k, l]) => `<button type="button" class="${T.call === k ? 'on' : ''}" data-act="tosscall" data-id="${k}">${l}</button>`).join('');
  return `<h2 style="margin-top:14px">🪙 Toss</h2>
    <p class="note">Pehle Head ya Tail bolo, phir coin ghumao. Toss jeetne wala pehli serve ya side chunega.</p>
    <div class="seg">${pick}</div>
    <div class="coinwrap"><div class="coin ${T.flipping ? 'flip' : ''}">${face}</div></div>
    ${msg ? `<div class="card tossres">${msg}</div>` : ''}
    <div class="row" style="justify-content:center"><button class="gold" data-act="tossflip" ${T.flipping ? 'disabled' : ''}>🪙 Flip coin</button></div>
    ${T.history.length ? `<h2>Last tosses</h2><div class="card">${T.history.map(h => `<div class="tlr"><span class="tlt">${h.result}${h.call ? ` · bola ${h.call}` : ''}</span><b>${h.call ? (h.call === h.result ? 'Jeete' : 'Haare') : ''}</b></div>`).join('')}</div>` : ''}`;
}


/* ---------- v6: Team Pick (random captain/player draw) ---------- */
// Secret plan sirf admin ke phone ke localStorage me rehta hai (Firestore me nahi), isliye dusron ko kabhi nahi dikhta.
const PICK = { sel: null, run: false, res: [], spinning: false, cfg: false, last: null };
const planGet = () => { try { return JSON.parse(localStorage.getItem('ea_pickplan') || '[]'); } catch (e) { return []; } };
const planSet = a => { try { localStorage.setItem('ea_pickplan', JSON.stringify(a)); } catch (e) {} };
const randInt = n => { try { const u = new Uint32Array(1); crypto.getRandomValues(u); return u[0] % n; } catch (e) { return Math.floor(Math.random() * n); } };
const pickPool = () => S.players.filter(p => !PICK.sel || PICK.sel.has(p.id));
const pickLabel = i => i === 0 ? '👑 Captain 1' : i === 1 ? '👑 Captain 2' : `Team ${(i - 2) % 2 + 1} ka player`;
function pickNext() { // is spin me kaun aayega
  const pool = pickPool().map(p => p.id), used = new Set(PICK.res.map(r => r.pid)), i = PICK.res.length;
  const left = pool.filter(x => !used.has(x));
  if (!left.length) return null;
  if (S.admin) {
    const plan = planGet(), want = plan[i];
    if (want && left.includes(want)) return want;
    const reserved = new Set(plan.slice(i + 1, pool.length).filter(x => x && left.includes(x)));
    const free = left.filter(x => !reserved.has(x));
    if (free.length) return free[randInt(free.length)];
  }
  return left[randInt(left.length)];
}
function viewPick() {
  const pool = pickPool(), n = pool.length;
  const head = `<div class="bar" style="margin-top:8px"><h2 style="margin:8px 0">🎯 Team Pick</h2>${S.admin ? `<button class="kebab" data-act="pickcfg" aria-label="more">⋮</button>` : ''}</div>`;
  let cfg = '';
  if (S.admin && PICK.cfg) {
    const plan = planGet();
    cfg = `<div class="card gold"><h3>Spin setting</h3><p class="note">Har spin me kaun aayega yahan set karo. "Random" chhodo to asli random chalega. Ye sirf aapko dikhta hai.</p>` +
      Array.from({ length: n }, (_, i) => `<label>Spin ${i + 1} · ${pickLabel(i)}</label><select data-pickplan="${i}"><option value="">🎲 Random</option>${pool.map(p => `<option value="${p.id}" ${plan[i] === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select>`).join('') +
      `<div class="row"><button class="sm" data-act="pickclear">Sab Random karo</button><button class="sm gold" data-act="pickcfg">Done</button></div></div>`;
  }
  if (!PICK.run) {
    if (!S.pLoaded) return head + '<div class="loading">Loading…</div>';
    if (!S.players.length) return head + '<div class="card empty">Pehle Players add kijiye</div>';
    return head + cfg + `<div class="card"><h3>Kaun kaun khel raha hai?</h3><div class="chkwrap">${S.players.map(p => `<label class="chk"><input type="checkbox" data-pickchk="${p.id}" ${!PICK.sel || PICK.sel.has(p.id) ? 'checked' : ''}>${esc(p.name)}</label>`).join('')}</div>
      <p class="note">${n} players · 2 captain chunenge, phir baari baari se players.</p>
      <div class="row"><button class="gold" data-act="pickstart" ${n < 2 ? 'disabled' : ''}>Start</button></div></div>`;
  }
  const done = PICK.res.length >= n, k = PICK.res.length;
  const team = t => PICK.res.map((r, i) => ({ r, i })).filter(x => (x.i === 0 ? 1 : x.i === 1 ? 2 : (x.i - 2) % 2 + 1) === t)
    .map(({ r, i }) => `<div class="pkp">${i < 2 ? '👑 ' : ''}${esc(pById(r.pid)?.name || '?')}</div>`).join('') || '<div class="pkp mute">—</div>';
  const last = PICK.last ? pById(PICK.last.pid) : null;
  const box = PICK.spinning ? '<span id="pkbox">…</span>' : last ? `<span id="pkbox">${esc(last.name)}</span>` : '<span id="pkbox">?</span>';
  return head + cfg + `<div class="card pkstage"><div class="note">${done ? 'Teams ready ✅' : `Spin ${k + 1} / ${n} — ${pickLabel(k)}`}</div><div class="pkbox ${PICK.spinning ? 'sp' : ''}">${box}</div>
    <div class="row" style="justify-content:center">${done ? '' : `<button class="gold" data-act="pickspin" ${PICK.spinning ? 'disabled' : ''}>🎯 Spin</button>`}<button class="sm" data-act="pickreset">Reset</button></div></div>
    <div class="pkteams"><div class="card"><h3>Team 1</h3>${team(1)}</div><div class="card"><h3>Team 2</h3>${team(2)}</div></div>`;
}

function viewAdmin() {
  if (S.admin) return `<div class="card gold" style="margin-top:14px"><h3>Admin Mode ON</h3><p class="note">${esc(S.user?.email || '')}<br>You can manage tournaments, training, players, scores and history.</p><button data-act="logout">Logout</button></div>
    <h2>Admin Tools</h2>
    <div class="row" style="margin:0 0 12px"><button class="sm gold" data-act="newTour">+ Tournament</button><button class="sm gold" data-act="newTr">+ Training Match</button><button class="sm" data-act="newSport">+ New Sport</button><button class="sm" data-act="backup">⬇ Backup</button></div>
    <a class="card trow" href="#/players"><div><div class="nm">👥 Players & Profiles</div><div class="sub">Add or edit players and photos</div></div></a>`;
  if (S.user) return `<div class="card" style="margin-top:14px"><h3>Not an admin</h3><p class="note">${esc(S.user.email)} is logged in, but its UID is not in the <b>admins</b> collection in Firestore. See step 3 of the SETUP guide.</p><button data-act="logout">Logout</button></div>`;
  return `<div class="card" style="margin-top:14px"><h3>Admin Login</h3><form data-form="login"><label>Email</label><input name="email" type="email" required autocomplete="username"><label>Password</label><input name="password" type="password" required autocomplete="current-password"><div class="row"><button class="gold">Login</button></div></form></div>`;
}

function render() {
  const [, page, id, sub, sid] = (location.hash || '#/').slice(1).split('/');
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === ({ t: 'tournaments', s: 'tournaments', m: 'tournaments', history: 'tournaments', tr: 'training', p: 'home', players: 'home' }[page] || page || 'home')));
  document.getElementById('navAdmin').innerHTML = `<i>${S.admin ? '⚙' : '🔑'}</i>${S.admin ? 'Admin' : 'Login'}`;
  if (document.querySelector('#modal:not(.hidden)') && document.activeElement?.closest?.('#modal')) return; // modal khula ho to re-render mat karo
  const keep = window.scrollY;
  $app.innerHTML = page === 't' ? viewTournament(id) : page === 's' ? (sub === 'p' ? viewProfile(sid, id) : viewSport(id)) : page === 'p' ? viewProfile(id) : page === 'm' ? viewMatchDetail('t', id) : page === 'tr' ? viewMatchDetail('tr', id) : page === 'players' ? viewPlayers()
    : (page === 'tournaments' || page === 'history') ? viewTournaments() : page === 'training' ? viewTraining() : page === 'toss' ? viewToss() : page === 'pick' ? viewPick() : page === 'admin' ? viewAdmin() : viewHome();
  window.scrollTo(0, keep);
}
window.addEventListener('hashchange', () => { PICK.cfg = false; S.tab = 'matches'; S.sportTab = 'tours'; render(); window.scrollTo(0, 0); });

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
    <div class="f-bad ${bad ? '' : 'hidden'}">${formatFields(t?.target ?? POINTS_TO_WIN, t?.minutes ?? 0)}</div>
    <label>Points: Win / Draw / Loss</label><div style="display:flex;gap:8px"><input name="pw" type="number" value="${t?.ptsWin ?? 2}"><input name="pd" type="number" value="${t?.ptsDraw ?? 1}"><input name="plo" type="number" value="${t?.ptsLoss ?? 0}"></div>
    <div class="row"><button class="gold">Next</button>${cancelBtn}</div></form>`);
}

function formMatch(t, m) {
  const bad = usesPoints(t);
  openModal(`<h3>${m ? 'Match Edit' : 'New Match'}</h3><form data-form="match" data-id="${m?.id || ''}" data-tid="${t.id}">
    <label>Team A</label><select name="aId">${teamOpts(t, m?.aId)}</select><label>Team B</label><select name="bId">${teamOpts(t, m?.bId || (t.teams?.[1]?.id))}</select>
    <label>Round / Naam</label><input name="round" value="${esc(m?.round || '')}" placeholder="Round 1, Semi Final…">
    <label>Date & Time</label><input name="when" type="datetime-local" value="${esc(m?.when || '')}">
    <label>Venue (optional)</label><input name="venue" value="${esc(m?.venue || '')}" placeholder="e.g. Main Court">
    ${bad ? formatFields(m?.target ?? t.target ?? POINTS_TO_WIN, m?.minutes ?? t.minutes ?? 0) + '<p class="hint">Badminton ka score point-by-point match page se banega.</p>' : `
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

function formTraining() {
  if (!S.players.length) return toast('Pehle 👥 Players se players add kijiye', true);
  const pk = n => `<div class="chkwrap">${S.players.map(p => `<label class="chk"><input type="checkbox" name="${n}" value="${p.id}">${esc(p.name)}</label>`).join('')}</div>`;
  openModal(`<h3>New Training Match</h3><form data-form="training">
    <label>Sport</label><select name="sport">${sports().map(s => `<option value="${s.id}">${s.icon} ${esc(s.name)}</option>`).join('')}</select>
    <label>Date</label><input name="date" type="date" required value="${ymd(new Date())}">
    <label>Venue (optional)</label><input name="venue" placeholder="e.g. Main Court">
    <div class="f-bad ${sports()[0]?.id === 'badminton' ? '' : 'hidden'}">${formatFields(POINTS_TO_WIN, 0)}</div>
    <label>Team A players</label>${pk('a')}<input name="aName" placeholder="Team A name (2 players ho to zaroori)">
    <label>Team B players</label>${pk('b')}<input name="bName" placeholder="Team B name (2 players ho to zaroori)">
    <div class="row"><button class="gold">Create</button>${cancelBtn}</div></form>`);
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
    <div class="seg wrap">${[1, 2, 3, 4, 5, 6].map(n => `<button type="button" class="${tm.size === n ? 'on' : ''}" data-act="wzsize" data-v="${n}">${n === 1 ? 'Singles (1)' : n === 2 ? 'Doubles (2)' : n + ' players'}</button>`).join('')}</div>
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
  const tt = tById(m.tid), target = tgt(m, tt), sc = scoreOf(ev), over = sc.A >= target || sc.B >= target;
  const upd = { events: ev, aScore: sc.A, bScore: sc.B, status: over ? 'completed' : ev.length ? 'live' : 'scheduled', winner: over ? (sc.A > sc.B ? 'A' : 'B') : '', endedAt: over ? Date.now() : null };
  if (over) upd.endReason = 'points';
  if (!ev.length) upd.startedAt = null; else if (!m.startedAt) upd.startedAt = Date.now(); else if (m.status === 'completed' && !over) upd.startedAt = Date.now();
  if (!over) finishing.delete(m.id);
  await updateDoc(doc(db, 'matches', m.id), upd);
  if (over) toast(`🏆 Match over: ${sc.A} – ${sc.B}`);
}


document.addEventListener('change', e => {
  const c = e.target.closest('[data-pickchk]');
  if (c) { if (!PICK.sel) PICK.sel = new Set(S.players.map(p => p.id)); c.checked ? PICK.sel.add(c.dataset.pickchk) : PICK.sel.delete(c.dataset.pickchk); render(); return; }
  const s = e.target.closest('[data-pickplan]');
  if (s && S.admin) { const pl = planGet(); pl[+s.dataset.pickplan] = s.value; for (let i = 0; i < pl.length; i++) if (pl[i] === undefined) pl[i] = ''; planSet(pl); }
});

document.addEventListener('click', async e => {
  const go = e.target.closest('[data-go]');
  if (go && !e.target.closest('button, a, input, select, textarea, label')) { location.hash = go.dataset.go; return; }
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act, id = el.dataset.id, t = curT();
  try {
    switch (act) {
      case 'closeModal': closeModal(); break;
      case 'setval': { const inp = el.closest('form')?.querySelector(`[name="${el.dataset.field}"]`); if (inp) inp.value = el.dataset.v; break; }
      case 'pickcfg': PICK.cfg = !PICK.cfg; render(); break;
      case 'pickclear': planSet([]); render(); toast('Sab random'); break;
      case 'pickstart': PICK.run = true; PICK.res = []; PICK.last = null; render(); break;
      case 'pickreset': PICK.run = false; PICK.res = []; PICK.last = null; PICK.spinning = false; render(); break;
      case 'pickspin': {
        if (PICK.spinning) return;
        const pid = pickNext(); if (!pid) return;
        const used = new Set(PICK.res.map(r => r.pid)), names = pickPool().filter(p => !used.has(p.id)).map(p => p.name);
        PICK.spinning = true; render();
        const iv = setInterval(() => { const b = document.getElementById('pkbox'); if (b) b.textContent = names[randInt(names.length)]; }, 90);
        setTimeout(() => { clearInterval(iv); PICK.res.push({ pid }); PICK.last = { pid }; PICK.spinning = false; navigator.vibrate?.(40); render(); }, 1800);
        break;
      }
      case 'tosscall': TOSS.call = TOSS.call === id ? null : id; render(); break;
      case 'tossflip': {
        if (TOSS.flipping) return;
        TOSS.flipping = true; TOSS.result = null; render();
        setTimeout(() => {
          TOSS.result = coinBit() ? 'HEAD' : 'TAIL';
          TOSS.flipping = false;
          TOSS.history = [{ call: TOSS.call, result: TOSS.result }, ...TOSS.history].slice(0, 5);
          render();
        }, 1200);
        break;
      }
      case 'statopen': S.openStat.has(id) ? S.openStat.delete(id) : S.openStat.add(id); render(); break;
      case 'tpt': {
        const col = el.dataset.col, m = col === 'matches' ? matchById(id) : trById(id), L = el.dataset.side, d = +el.dataset.d;
        if (m.status === 'completed') return toast('Match is complete. Reopen it first', true);
        const ev = [...(m.events || [])];
        if (d > 0) ev.push({ side: L, kind: 'won' });
        else { const i = ev.map(x => x.side).lastIndexOf(L); if (i < 0) return toast('Score pehle se 0 hai', true); ev.splice(i, 1); }
        navigator.vibrate?.(25);
        await (col === 'matches' ? savePoints(m, ev) : saveTrPoints(m, ev)); break;
      }
      case 'setscore': {
        const col = el.dataset.col, m = col === 'matches' ? matchById(id) : trById(id), cur = scoreOf(m.events || []);
        const sa = prompt('Team A ka score?', cur.A); if (sa === null) return;
        const sb = prompt('Team B ka score?', cur.B); if (sb === null) return;
        let x = clampN(sa, 0, 999, cur.A), y = clampN(sb, 0, 999, cur.B);
        const ev = []; while (x > 0 || y > 0) { if (x > 0) { ev.push({ side: 'A', kind: 'won' }); x--; } if (y > 0) { ev.push({ side: 'B', kind: 'won' }); y--; } }
        await (col === 'matches' ? savePoints(m, ev) : saveTrPoints(m, ev)); break;
      }
      case 'setserve': {
        const m = el.dataset.col === 'matches' ? matchById(id) : trById(id);
        if ((m?.events || []).length) return toast('Match shuru ho chuka hai', true);
        await updateDoc(doc(db, el.dataset.col, id), { firstServer: el.dataset.side }); break;
      }
      case 'endmatch': {
        const col = el.dataset.col, m = col === 'matches' ? matchById(id) : trById(id), sc = scoreOf(m?.events || []);
        if (!(m?.events || []).length) return toast('Pehle kam se kam ek point daliye', true);
        if (!confirm('End this match now? The player/team who is ahead wins.')) return;
        await updateDoc(doc(db, col, id), { status: 'completed', aScore: sc.A, bScore: sc.B, winner: sc.A > sc.B ? 'A' : sc.B > sc.A ? 'B' : 'D', endedAt: Date.now(), endReason: 'manual' });
        toast('Match ended'); break;
      }
      case 'filter': S.filter = id; render(); break;
      case 'tstatus': S.tstatus = id; render(); break;
      case 'trsport': S.trSport = id; render(); break;
      case 'trtab': S.trTab = id; render(); break;
      case 'newTr': formTraining(); break;
      case 'trpt': {
        const m = trById(id);
        if (m.status === 'completed') return toast('Match is complete. Reopen it first', true);
        const side = trSide(m, el.dataset.pid);
        if (!side) return toast('This player is not in this match', true);
        navigator.vibrate?.(25);
        await saveTrPoints(m, applyPoint(m.events || [], side, el.dataset.pid, el.dataset.kind)); break;
      }
      case 'trundo': {
        const m = trById(id);
        if (!m.events?.length) return toast('There is no point to undo', true);
        await saveTrPoints(m, m.events.slice(0, -1)); break;
      }
      case 'trscore': {
        const m = trById(id), f = el.dataset.side === 'a' ? 'aScore' : 'bScore';
        await updateDoc(doc(db, 'trainingMatches', id), { [f]: Math.max(0, (m[f] || 0) + Number(el.dataset.d)) }); break;
      }
      case 'trstatus': {
        const m = trById(id), v = el.dataset.v;
        if (v === 'completed') {
          if ((m.aScore || 0) + (m.bScore || 0) === 0) return toast('Enter the score first', true);
          await updateDoc(doc(db, 'trainingMatches', id), { status: 'completed', winner: autoWinner(m.aScore || 0, m.bScore || 0), endedAt: Date.now() });
          toast('Training match complete');
        } else {
          finishing.delete(id); await updateDoc(doc(db, 'trainingMatches', id), { status: v, winner: '', startedAt: Date.now(), endedAt: null });
          toast(v === 'live' ? 'Match is live' : 'Match reopened');
        }
        break;
      }
      case 'trdel': if (confirm('Delete this training match?')) await deleteDoc(doc(db, 'trainingMatches', id)); break;
      case 'pickSport': S.filter = id; break;
      case 'tab': S.tab = id; render(); break;
      case 'logout': await signOut(auth); break;
      case 'newTour': formTournament(undefined, S.filter !== 'all' ? S.filter : undefined); break;
      case 'editTour': formTournament(t); break;
      case 'newMatch': if ((t.teams || []).length < 2) return toast('You need at least 2 teams/players first', true); formMatch(t); break;
      case 'editMatch': { const m = matchById(id); formMatch(tById(m.tid), m); break; }
      case 'newTeam': formTeam(t); break;
      case 'editTeam': formTeam(t, t.teams.find(x => x.id === id)); break;
      case 'newPlayer': formPlayer(); break;
      case 'editPlayer': formPlayer(pById(id)); break;
      case 'delPlayer': {
        if (S.tournaments.some(tt => (tt.teams || []).some(x => (x.playerIds || []).includes(id))) ||
            S.training.some(m => (m.aIds || []).includes(id) || (m.bIds || []).includes(id)))
          return toast('This player is in a tournament or training match, so it cannot be deleted', true);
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
        if (W.teams[W.i].size > 1 && !W.teams[W.i].name.trim()) return toast('Team ka naam likhiye (1 se zyada players hain)', true);
        W.i++; renderWizard(); break;
      case 'wzback': W.i--; renderWizard(); break;
      case 'wzcreate': {
        if (!W.teams.every(x => x.players.length === x.size)) return toast('Every team needs its players', true);
        if (W.teams.some(x => x.size > 1 && !x.name.trim())) return toast('Team ka naam likhiye (1 se zyada players hain)', true);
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
          await updateDoc(doc(db, 'matches', id), { status: 'completed', winner: autoWinner(m.aScore || 0, m.bScore || 0), endedAt: Date.now() });
          toast('Match complete');
        } else {
          finishing.delete(id); await updateDoc(doc(db, 'matches', id), { status: v, winner: '', startedAt: Date.now(), endedAt: null });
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
        const [a, b, c, d, tr] = await Promise.all(['tournaments', 'matches', 'sports', 'players', 'trainingMatches'].map(n => getDocs(collection(db, n)).catch(() => ({ docs: [] }))));
        const data = { exportedAt: new Date().toISOString(), tournaments: a.docs.map(x => ({ id: x.id, ...x.data() })), matches: b.docs.map(x => ({ id: x.id, ...x.data() })), sports: c.docs.map(x => ({ id: x.id, ...x.data() })), players: d.docs.map(x => ({ id: x.id, ...x.data() })), trainingMatches: tr.docs.map(x => ({ id: x.id, ...x.data() })) };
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
        const bsport = (id ? tById(id)?.sport : v.sport) === 'badminton';
        const pts = { ptsWin: +v.pw, ptsDraw: +v.pd, ptsLoss: +v.plo, ...(bsport ? { target: clampN(v.target, 1, 50, POINTS_TO_WIN), minutes: v.minutes ? clampN(v.minutes, 1, 30, 0) : 0 } : {}) };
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
          const data = { tid: t.id, aId: v.aId, bId: v.bId, round: v.round.trim(), when: v.when, venue: (v.venue || '').trim(), target: clampN(v.target, 1, 50, tgt(null, t)), minutes: v.minutes ? clampN(v.minutes, 1, 30, 0) : 0 };
          if (id) await updateDoc(doc(db, 'matches', id), data);
          else await addDoc(collection(db, 'matches'), { ...data, aScore: 0, bScore: 0, events: [], status: 'scheduled', winner: '', detail: '', roundNo: 99, created: Date.now() });
          closeModal(); break;
        }
        const aScore = +v.aScore || 0, bScore = +v.bScore || 0;
        const data = { tid: t.id, aId: v.aId, bId: v.bId, round: v.round.trim(), when: v.when, venue: (v.venue || '').trim(), aScore, bScore, detail: v.detail.trim(), status: v.status, winner: v.status === 'completed' ? (v.winner || autoWinner(aScore, bScore)) : '' };
        if (id) await updateDoc(doc(db, 'matches', id), data); else await addDoc(collection(db, 'matches'), { ...data, roundNo: 99, created: Date.now() });
        closeModal(); break;
      }
      case 'training': {
        const fd = new FormData(f), aIds = fd.getAll('a'), bIds = fd.getAll('b');
        if (!aIds.length || !bIds.length) return toast('Dono teams me kam se kam 1 player chuniye', true);
        if (aIds.some(x => bIds.includes(x))) return toast('Ek player dono teams me nahi ho sakta', true);
        if (aIds.length > 1 && !(v.aName || '').trim()) return toast('Team A me 2 players hain, team ka naam likhiye', true);
        if (bIds.length > 1 && !(v.bName || '').trim()) return toast('Team B me 2 players hain, team ka naam likhiye', true);
        const isBad = v.sport === 'badminton';
        await addDoc(collection(db, 'trainingMatches'), { sport: v.sport, date: v.date, venue: (v.venue || '').trim(), aIds, bIds, aName: aIds.length > 1 ? v.aName.trim() : '', bName: bIds.length > 1 ? v.bName.trim() : '', aScore: 0, bScore: 0, events: [], status: 'scheduled', winner: '', created: Date.now(),
          ...(isBad ? { target: clampN(v.target, 1, 50, POINTS_TO_WIN), minutes: v.minutes ? clampN(v.minutes, 1, 30, 0) : 0 } : {}) });
        closeModal(); toast('Training match created'); break;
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
