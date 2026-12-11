import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getFirestore, collection, doc, onSnapshot, addDoc, setDoc, updateDoc, deleteDoc, getDoc, getDocs, query, where, writeBatch } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const $app = document.getElementById('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 10);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

if (firebaseConfig.apiKey.startsWith('PASTE')) {
  $app.innerHTML = `<div class="setup"><h2 style="margin-top:0">Firebase config baaki hai</h2>
  <p><b>firebase-config.js</b> file kholiye aur Firebase Console se apni web app ki config values paste kijiye. Poore steps <b>SETUP-HINGLISH.md</b> me likhe hain.</p></div>`;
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

const S = { user: null, admin: false, customSports: [], tournaments: [], live: [], matches: [], matchesTid: null, tab: 'matches', filter: 'all', loaded: false };

/* ---------- helpers ---------- */
const sports = () => [...DEFAULT_SPORTS, ...S.customSports.filter(c => !DEFAULT_SPORTS.some(d => d.id === c.id))];
const sportOf = id => sports().find(s => s.id === id) || { id, name: id || 'Sport', icon: '🏅' };
const tById = id => S.tournaments.find(t => t.id === id);
const teamName = (t, id) => (t?.teams || []).find(x => x.id === id)?.name || '—';
const fmtWhen = w => { if (!w) return ''; const d = new Date(w); return isNaN(d) ? esc(w) : d.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); };

function toast(msg, err) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.className = 'toast' + (err ? ' err' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.add('hidden'), 3200);
}
const fail = e => { console.error(e); toast(e.code === 'permission-denied' ? 'Permission nahi hai: sirf admin edit kar sakta hai' : 'Error: ' + (e.message || e), true); };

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

/* ---------- live subscriptions ---------- */
const onErr = e => fail(e);
onSnapshot(collection(db, 'sports'), s => { S.customSports = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); }, onErr);
onSnapshot(collection(db, 'tournaments'), s => {
  S.tournaments = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.created || 0) - (a.created || 0));
  S.loaded = true; render();
}, onErr);
onSnapshot(query(collection(db, 'matches'), where('status', '==', 'live')), s => { S.live = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); }, onErr);

let unsubM = null;
function watchMatches(tid) {
  if (S.matchesTid === tid) return;
  if (unsubM) unsubM();
  S.matchesTid = tid; S.matches = []; unsubM = null;
  if (!tid) return;
  unsubM = onSnapshot(query(collection(db, 'matches'), where('tid', '==', tid)), s => {
    S.matches = s.docs.map(d => ({ id: d.id, ...d.data() })); render();
  }, onErr);
}

onAuthStateChanged(auth, async u => {
  S.user = u; S.admin = false;
  if (u) { try { S.admin = (await getDoc(doc(db, 'admins', u.uid))).exists(); } catch (e) { S.admin = false; } }
  document.getElementById('adminPill').classList.toggle('hidden', !S.admin);
  render();
});

/* ---------- views ---------- */
function matchCard(t, m, showTour) {
  const A = teamName(t, m.aId), B = teamName(t, m.bId), done = m.status === 'completed';
  const ad = S.admin ? `<div class="row">
    ${m.status !== 'completed' ? `<span class="plus">${['a', 'b'].map(sd => `<button data-act="score" data-id="${m.id}" data-side="${sd}" data-d="-1">−</button><button data-act="score" data-id="${m.id}" data-side="${sd}" data-d="1">+</button>`).join('<span style="width:8px"></span>')}</span>` : ''}
    ${m.status === 'scheduled' ? `<button class="sm gold" data-act="mstatus" data-id="${m.id}" data-v="live">▶ Start Live</button>` : ''}
    ${m.status === 'live' ? `<button class="sm gold" data-act="mstatus" data-id="${m.id}" data-v="completed">✔ Finish</button>` : ''}
    ${done ? `<button class="sm" data-act="mstatus" data-id="${m.id}" data-v="live">Reopen</button>` : ''}
    <button class="sm" data-act="editMatch" data-id="${m.id}">Edit</button>
    <button class="sm danger" data-act="delMatch" data-id="${m.id}">Delete</button></div>` : '';
  return `<div class="card match ${m.status}">
    <div class="bar"><span class="sub">${showTour ? esc(t.name) + ' · ' : ''}${esc(m.round || '')}</span><span class="badge ${m.status}">${m.status === 'live' ? '● LIVE' : m.status}</span></div>
    <div class="scoreline"><div class="side ${done && m.winner === 'A' ? 'win' : ''}">${esc(A)}</div><div class="sc">${m.aScore ?? 0} – ${m.bScore ?? 0}</div><div class="side r ${done && m.winner === 'B' ? 'win' : ''}">${esc(B)}</div></div>
    ${m.detail ? `<div class="detail">${esc(m.detail)}</div>` : ''}
    ${m.when ? `<div class="detail">${fmtWhen(m.when)}</div>` : ''}${ad}</div>`;
}

function tourCard(t) {
  const sp = sportOf(t.sport);
  return `<a href="#/t/${t.id}" class="card trow"><div><div class="nm">${sp.icon} ${esc(t.name)}</div>
    <div class="sub">${esc(sp.name)} · ${(t.teams || []).length} teams${t.status === 'completed' ? ' · 🏆 ' + esc(t.championName || '') : ''}</div></div>
    <span class="badge ${t.status}">${t.status}</span></a>`;
}

function viewHome() {
  const live = S.live.map(m => { const t = tById(m.tid); return t ? matchCard(t, m, true) : ''; }).join('');
  const recent = S.tournaments.slice(0, 5).map(tourCard).join('');
  return `<div class="hero"><h1>ELITE ARENA</h1><p>COMPETE. CONQUER. DOMINATE.</p></div>
  <h2>● Live Matches</h2>${live || '<div class="card empty">Abhi koi match live nahi hai</div>'}
  <h2>Sports</h2><div class="sportgrid">${sports().map(s => `<a class="sport" href="#/tournaments" data-act="pickSport" data-id="${s.id}"><span class="ic">${s.icon}</span><span>${esc(s.name)}</span><small>${S.tournaments.filter(t => t.sport === s.id).length} tournaments</small></a>`).join('')}</div>
  ${S.admin ? `<div class="row"><button data-act="newSport">+ Naya Sport</button></div>` : ''}
  <h2>Recent Tournaments</h2>${S.loaded ? (recent || '<div class="card empty">Abhi koi tournament nahi hai</div>') : '<div class="loading">Loading…</div>'}`;
}

function chipsHtml() {
  return `<div class="chips"><button class="chip ${S.filter === 'all' ? 'on' : ''}" data-act="filter" data-id="all">All</button>${sports().map(s => `<button class="chip ${S.filter === s.id ? 'on' : ''}" data-act="filter" data-id="${s.id}">${s.icon} ${esc(s.name)}</button>`).join('')}</div>`;
}

function viewList(completed) {
  const list = S.tournaments.filter(t => (completed ? t.status === 'completed' : t.status !== 'completed') && (S.filter === 'all' || t.sport === S.filter));
  return `<div class="bar" style="margin-top:8px"><h2 style="margin:8px 0">${completed ? 'History' : 'Tournaments'}</h2>
    ${S.admin && !completed ? `<button class="gold sm" data-act="newTour">+ Naya Tournament</button>` : ''}${S.admin && completed ? `<button class="sm" data-act="backup">⬇ Backup</button>` : ''}</div>
    ${chipsHtml()}<div style="height:12px"></div>
    ${S.loaded ? (list.map(tourCard).join('') || `<div class="card empty">${completed ? 'Abhi koi completed tournament nahi' : 'Koi tournament nahi mila'}</div>`) : '<div class="loading">Loading…</div>'}`;
}

function viewTournament(id) {
  const t = tById(id);
  if (!t) return S.loaded ? '<div class="card empty">Tournament nahi mila</div>' : '<div class="loading">Loading…</div>';
  watchMatches(id);
  const sp = sportOf(t.sport);
  const ms = [...S.matches].sort((a, b) => (a.roundNo || 0) - (b.roundNo || 0) || (a.created || 0) - (b.created || 0));
  const head = `<div class="bar" style="margin-top:8px"><div><h2 style="margin:6px 0">${sp.icon} ${esc(t.name)}</h2><div class="sub">${esc(sp.name)} · Win ${t.ptsWin ?? 2} / Draw ${t.ptsDraw ?? 1} / Loss ${t.ptsLoss ?? 0} pts</div></div><span class="badge ${t.status}">${t.status}</span></div>
  ${t.status === 'completed' ? `<div class="card gold champ"><div class="tr">🏆</div><div class="sub">CHAMPION</div><h3>${esc(t.championName || '')}</h3></div>` : ''}
  ${S.admin ? `<div class="row">${t.status !== 'completed' ? `<button class="sm gold" data-act="finishTour">🏆 Tournament Complete</button>` : `<button class="sm" data-act="reopenTour">Reopen</button>`}<button class="sm" data-act="editTour">Edit Info</button><button class="sm danger" data-act="delTour">Delete</button></div>` : ''}
  <div class="tabs">${['matches', 'table', 'teams'].map(k => `<button class="${S.tab === k ? 'on' : ''}" data-act="tab" data-id="${k}">${{ matches: 'Matches', table: 'Points Table', teams: 'Teams' }[k]}</button>`).join('')}</div>`;
  let body = '';
  if (S.tab === 'matches') {
    body = (S.admin ? `<div class="row" style="margin:0 0 12px"><button class="sm gold" data-act="newMatch">+ Match</button><button class="sm" data-act="fixtures">Auto Fixtures</button></div>` : '') +
      (ms.map(m => matchCard(t, m)).join('') || '<div class="card empty">Abhi koi match nahi</div>');
  } else if (S.tab === 'table') {
    const rows = t.status === 'completed' && t.finalStandings ? t.finalStandings : standings(t, ms);
    body = `<div class="card"><table><tr><th class="l">#  TEAM</th><th>P</th><th>W</th><th>D</th><th>L</th><th>+/−</th><th>PTS</th></tr>
      ${rows.map((r, i) => `<tr class="${i === 0 ? 'first' : ''}"><td class="l">${i + 1}. ${esc(r.name)}</td><td>${r.p}</td><td>${r.w}</td><td>${r.d}</td><td>${r.l}</td><td>${r.f - r.a}</td><td class="pts">${r.pts}</td></tr>`).join('') || '<tr><td colspan="7">Teams add kijiye</td></tr>'}</table></div>
      <div class="note">Table sirf completed matches se bana hai. Sab kuch automatic calculate hota hai.</div>`;
  } else {
    body = (S.admin ? `<div class="row" style="margin:0 0 12px"><button class="sm gold" data-act="newTeam">+ Team / Player</button></div>` : '') +
      ((t.teams || []).map(x => `<div class="card trow"><div><div class="nm">${esc(x.name)}</div><div class="sub">${esc(x.players || '')}</div></div>${S.admin ? `<span class="row" style="margin:0"><button class="sm" data-act="editTeam" data-id="${x.id}">Edit</button><button class="sm danger" data-act="delTeam" data-id="${x.id}">✕</button></span>` : ''}</div>`).join('') || '<div class="card empty">Koi team nahi</div>');
  }
  return head + body;
}

function viewAdmin() {
  if (S.admin) return `<div class="card gold" style="margin-top:14px"><h3>Admin Mode ON</h3><p class="note">${esc(S.user?.email || '')}<br>Aap tournaments create, scores update aur history manage kar sakte hain.</p><button data-act="logout">Logout</button></div>`;
  if (S.user) return `<div class="card" style="margin-top:14px"><h3>Admin nahi hai</h3><p class="note">${esc(S.user.email)} login hai, par Firestore me <b>admins</b> collection me iska UID nahi hai. SETUP guide ka step 3 dekhiye.</p><button data-act="logout">Logout</button></div>`;
  return `<div class="card" style="margin-top:14px"><h3>Admin Login</h3><form data-form="login"><label>Email</label><input name="email" type="email" required autocomplete="username"><label>Password</label><input name="password" type="password" required autocomplete="current-password"><div class="row"><button class="gold">Login</button></div></form></div>`;
}

function render() {
  const [, page, id] = (location.hash || '#/').slice(1).split('/');
  document.querySelectorAll('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === (page === 't' ? 'tournaments' : page || 'home')));
  document.getElementById('navAdmin').innerHTML = `<i>${S.admin ? '⚙' : '🔑'}</i>${S.admin ? 'Admin' : 'Login'}`;
  if (page !== 't') watchMatches(null);
  const keep = window.scrollY;
  if (document.querySelector('#modal:not(.hidden)') && document.activeElement?.closest?.('#modal')) return; // modal khula ho to page re-render mat karo
  $app.innerHTML = page === 't' ? viewTournament(id) : page === 'tournaments' ? viewList(false) : page === 'history' ? viewList(true) : page === 'admin' ? viewAdmin() : viewHome();
  window.scrollTo(0, keep);
}
window.addEventListener('hashchange', () => { S.tab = 'matches'; render(); window.scrollTo(0, 0); });

/* ---------- modals ---------- */
const modal = document.getElementById('modal');
const openModal = html => { modal.innerHTML = `<div class="sheet">${html}</div>`; modal.classList.remove('hidden'); };
const closeModal = () => { modal.classList.add('hidden'); modal.innerHTML = ''; render(); };
modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
const cancelBtn = `<button type="button" data-act="closeModal">Cancel</button>`;
const curT = () => tById(S.matchesTid) || tById((location.hash.split('/')[2]));
const teamOpts = (t, sel) => (t.teams || []).map(x => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');

function formTournament(t) {
  openModal(`<h3>${t ? 'Tournament Edit' : 'Naya Tournament'}</h3><form data-form="tour" data-id="${t?.id || ''}">
    <label>Tournament ka naam</label><input name="name" required value="${esc(t?.name || '')}" placeholder="Jaise: Winter Cup 2026">
    <label>Sport</label><select name="sport" ${t ? 'disabled' : ''}>${sports().map(s => `<option value="${s.id}" ${t?.sport === s.id ? 'selected' : ''}>${s.icon} ${esc(s.name)}</option>`).join('')}</select>
    ${t ? '' : `<label>Teams / Players (har line me ek). Format: Team naam | player1, player2</label><textarea name="teams" placeholder="Royal Kings | Rahul, Amit&#10;Gold Eagles | Sam, Vikas"></textarea>
    <label class="check"><input type="checkbox" name="fixtures" checked> Sabke beech automatic fixtures (round robin) bana do</label>`}
    <label>Points: Win / Draw / Loss</label><div style="display:flex;gap:8px"><input name="pw" type="number" value="${t?.ptsWin ?? 2}"><input name="pd" type="number" value="${t?.ptsDraw ?? 1}"><input name="pl" type="number" value="${t?.ptsLoss ?? 0}"></div>
    <div class="row"><button class="gold">Save</button>${cancelBtn}</div></form>`);
}
function formMatch(t, m) {
  openModal(`<h3>${m ? 'Match Edit' : 'Naya Match'}</h3><form data-form="match" data-id="${m?.id || ''}" data-tid="${t.id}">
    <label>Team A</label><select name="aId">${teamOpts(t, m?.aId)}</select><label>Team B</label><select name="bId">${teamOpts(t, m?.bId || (t.teams?.[1]?.id))}</select>
    <label>Round / Naam</label><input name="round" value="${esc(m?.round || '')}" placeholder="Round 1, Semi Final…">
    <label>Date & Time</label><input name="when" type="datetime-local" value="${esc(m?.when || '')}">
    <label>Score A / Score B</label><div style="display:flex;gap:8px"><input name="aScore" type="number" min="0" value="${m?.aScore ?? 0}"><input name="bScore" type="number" min="0" value="${m?.bScore ?? 0}"></div>
    <label>Detail (optional): jaise 21-15, 18-21, 21-19 ya 145/6 (20 ov)</label><input name="detail" value="${esc(m?.detail || '')}">
    <label>Status</label><select name="status">${['scheduled', 'live', 'completed'].map(s => `<option ${m?.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
    <label>Winner (completed ke liye)</label><select name="winner"><option value="">Auto (score se)</option><option value="A" ${m?.winner === 'A' ? 'selected' : ''}>Team A</option><option value="B" ${m?.winner === 'B' ? 'selected' : ''}>Team B</option><option value="D" ${m?.winner === 'D' ? 'selected' : ''}>Draw / Tie</option></select>
    <div class="row"><button class="gold">Save</button>${cancelBtn}</div></form>`);
}
function formTeam(t, x) {
  openModal(`<h3>${x ? 'Team Edit' : 'Nayi Team / Player'}</h3><form data-form="team" data-id="${x?.id || ''}">
    <label>Naam</label><input name="name" required value="${esc(x?.name || '')}"><label>Players (comma se alag)</label><input name="players" value="${esc(x?.players || '')}">
    <div class="row"><button class="gold">Save</button>${cancelBtn}</div></form>`);
}

/* ---------- actions ---------- */
const matchById = id => S.matches.find(m => m.id === id) || S.live.find(m => m.id === id);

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
      case 'newMatch': if ((t.teams || []).length < 2) return toast('Pehle kam se kam 2 teams add kijiye', true); formMatch(t); break;
      case 'editMatch': formMatch(t || tById(matchById(id).tid), matchById(id)); break;
      case 'newTeam': formTeam(t); break;
      case 'editTeam': formTeam(t, t.teams.find(x => x.id === id)); break;
      case 'newSport': openModal(`<h3>Naya Sport</h3><form data-form="sport"><label>Naam</label><input name="name" required placeholder="Kabaddi"><label>Emoji icon</label><input name="icon" value="🏅" maxlength="4"><div class="row"><button class="gold">Save</button>${cancelBtn}</div></form>`); break;
      case 'score': {
        const m = matchById(id), f = el.dataset.side === 'a' ? 'aScore' : 'bScore';
        await updateDoc(doc(db, 'matches', id), { [f]: Math.max(0, (m[f] || 0) + Number(el.dataset.d)) }); break;
      }
      case 'mstatus': {
        const m = matchById(id), v = el.dataset.v, upd = { status: v };
        if (v === 'completed') upd.winner = autoWinner(m.aScore || 0, m.bScore || 0);
        await updateDoc(doc(db, 'matches', id), upd); toast(v === 'live' ? 'Match live ho gaya' : v === 'completed' ? 'Match complete' : 'Updated'); break;
      }
      case 'delMatch': if (confirm('Ye match delete karna hai?')) await deleteDoc(doc(db, 'matches', id)); break;
      case 'delTeam':
        if (S.matches.some(m => m.aId === id || m.bId === id)) return toast('Is team ke matches hain; pehle woh matches delete kijiye', true);
        if (confirm('Team delete karni hai?')) await updateDoc(doc(db, 'tournaments', t.id), { teams: t.teams.filter(x => x.id !== id) }); break;
      case 'fixtures': {
        if ((t.teams || []).length < 2) return toast('Kam se kam 2 teams chahiye', true);
        if (S.matches.length && !confirm('Pehle se matches hain. Naye fixtures aur add kar du?')) return;
        await createFixtures(t.id, t.teams.map(x => x.id), S.matches.length ? 100 : 0); toast('Fixtures ban gaye'); break;
      }
      case 'finishTour': {
        const rows = standings(t, S.matches);
        openModal(`<h3>Tournament Complete</h3><form data-form="finish"><p class="note">Table ke hisaab se top team champion hogi. Chahein to badal sakte hain.</p><label>Champion</label><select name="champ">${rows.map(r => `<option value="${r.id}">${esc(r.name)} (${r.pts} pts)</option>`).join('')}</select><div class="row"><button class="gold">Complete & History me save</button>${cancelBtn}</div></form>`); break;
      }
      case 'reopenTour': await updateDoc(doc(db, 'tournaments', t.id), { status: 'live', championId: null, championName: null, finalStandings: null }); break;
      case 'delTour':
        if (!confirm('Poora tournament aur uske saare matches delete ho jayenge. Pakka?')) return;
        { const snap = await getDocs(query(collection(db, 'matches'), where('tid', '==', t.id))); const b = writeBatch(db); snap.forEach(d => b.delete(d.ref)); b.delete(doc(db, 'tournaments', t.id)); await b.commit(); location.hash = '#/tournaments'; } break;
      case 'backup': {
        const [a, b, c] = await Promise.all(['tournaments', 'matches', 'sports'].map(n => getDocs(collection(db, n))));
        const data = { exportedAt: new Date().toISOString(), tournaments: a.docs.map(d => ({ id: d.id, ...d.data() })), matches: b.docs.map(d => ({ id: d.id, ...d.data() })), sports: c.docs.map(d => ({ id: d.id, ...d.data() })) };
        const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        link.download = `elite-arena-backup-${new Date().toISOString().slice(0, 10)}.json`; link.click(); toast('Backup download ho gaya'); break;
      }
    }
  } catch (err) { fail(err); }
});

async function createFixtures(tid, ids, offset) {
  const b = writeBatch(db); let n = 0;
  roundRobin(ids).forEach((pairs, r) => pairs.forEach(([a, bb]) => {
    b.set(doc(collection(db, 'matches')), { tid, aId: a, bId: bb, aScore: 0, bScore: 0, status: 'scheduled', winner: '', round: `Round ${r + 1}`, roundNo: offset + r + 1, detail: '', when: '', created: Date.now() + n++ });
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
        try { await signInWithEmailAndPassword(auth, v.email, v.password); toast('Login ho gaya'); }
        catch (er) { toast('Email ya password galat hai', true); } break;
      case 'sport': {
        const name = v.name.trim(); await setDoc(doc(db, 'sports', name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || uid()), { name, icon: v.icon || '🏅' }); closeModal(); break;
      }
      case 'tour': {
        const pts = { ptsWin: +v.pw, ptsDraw: +v.pd, ptsLoss: +v.pl };
        if (id) { await updateDoc(doc(db, 'tournaments', id), { name: v.name.trim(), ...pts }); closeModal(); break; }
        const teams = (v.teams || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => { const [n, p] = l.split('|'); return { id: uid(), name: n.trim(), players: (p || '').trim() }; });
        const ref = await addDoc(collection(db, 'tournaments'), { name: v.name.trim(), sport: v.sport, status: 'upcoming', teams, created: Date.now(), ...pts });
        if (v.fixtures && teams.length > 1) await createFixtures(ref.id, teams.map(x => x.id), 0);
        closeModal(); location.hash = '#/t/' + ref.id; toast('Tournament ban gaya'); break;
      }
      case 'team': {
        const teams = [...(t.teams || [])]; const i = teams.findIndex(x => x.id === id);
        const obj = { id: id || uid(), name: v.name.trim(), players: v.players.trim() };
        i >= 0 ? teams[i] = obj : teams.push(obj);
        await updateDoc(doc(db, 'tournaments', t.id), { teams }); closeModal(); break;
      }
      case 'match': {
        if (v.aId === v.bId) return toast('Dono teams alag chuniye', true);
        const aScore = +v.aScore || 0, bScore = +v.bScore || 0;
        const data = { tid: t.id, aId: v.aId, bId: v.bId, round: v.round.trim(), when: v.when, aScore, bScore, detail: v.detail.trim(), status: v.status, winner: v.status === 'completed' ? (v.winner || autoWinner(aScore, bScore)) : '' };
        if (id) await updateDoc(doc(db, 'matches', id), data); else await addDoc(collection(db, 'matches'), { ...data, roundNo: 99, created: Date.now() });
        closeModal(); break;
      }
      case 'finish': {
        const rows = standings(t, S.matches), champ = rows.find(r => r.id === v.champ);
        await updateDoc(doc(db, 'tournaments', t.id), { status: 'completed', championId: champ.id, championName: champ.name, finalStandings: rows, completedAt: Date.now() });
        closeModal(); toast('🏆 Tournament history me save ho gaya'); break;
      }
    }
  } catch (err) { fail(err); }
});

// tournament khulte hi status "upcoming" -> "live" ho jaye jab pehla match live ho
onSnapshot(query(collection(db, 'matches'), where('status', '==', 'live')), s => {
  if (!S.admin) return;
  s.docs.forEach(d => { const t = tById(d.data().tid); if (t && t.status === 'upcoming') updateDoc(doc(db, 'tournaments', t.id), { status: 'live' }).catch(() => {}); });
});

render();
