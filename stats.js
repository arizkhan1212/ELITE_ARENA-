// Pure helpers (koi Firebase nahi). Badminton ke rules yahin hain.
export const POINTS_TO_WIN = 21;

// events: [{ side: 'A'|'B', pid, kind: 'won'|'err' }]
export function scoreOf(events = []) {
  let A = 0, B = 0;
  for (const e of events) { if (e.side === 'A') A++; else B++; }
  return { A, B };
}

// Khiladi kis side (A ya B) me hai
export function sideOfPid(m, t, pid) {
  if (!t || !pid) return null;
  const ta = (t.teams || []).find(x => x.id === m.aId);
  const tb = (t.teams || []).find(x => x.id === m.bId);
  if ((ta?.playerIds || []).includes(pid)) return 'A';
  if ((tb?.playerIds || []).includes(pid)) return 'B';
  return null;
}

// 'won' = khiladi ne khud point jeeta (uski side ko point)
// 'err' = khiladi se galti hui (point ulte side ko, lekin credit khiladi ko)
export function applyPoint(events, side, pid, kind) {
  const evSide = kind === 'won' ? side : (side === 'A' ? 'B' : 'A');
  return [...events, { side: evSide, pid, kind }];
}

export function playerStats(pid, matches, tours) {
  const tot = { m: 0, w: 0, l: 0, pts: 0, won: 0, err: 0 };
  const rows = {};
  const byId = {};
  for (const t of tours) byId[t.id] = t;
  for (const m of matches) {
    if (m.status !== 'completed' || !Array.isArray(m.events) || m.bye) continue;
    const t = byId[m.tid];
    if (!t) continue;
    const side = sideOfPid(m, t, pid);
    if (!side) continue;
    const r = rows[m.tid] || (rows[m.tid] = { tid: m.tid, name: t.name, m: 0, w: 0, l: 0, pts: 0, won: 0, err: 0 });
    r.m++; tot.m++;
    if (m.winner === side) { r.w++; tot.w++; } else if (m.winner === 'A' || m.winner === 'B') { r.l++; tot.l++; }
    for (const e of m.events) {
      if (e.pid !== pid) continue;
      r.pts++; tot.pts++;
      if (e.kind === 'won') { r.won++; tot.won++; } else { r.err++; tot.err++; }
    }
  }
  return { tot, rows: Object.values(rows) };
}

// Training matches ke stats (main stats se bilkul alag).
// match: { aIds:[pid], bIds:[pid], events:[{side,pid,kind}], winner:'A'|'B'|'D'|'', status }
export function trainingStats(matches) {
  const rows = {};
  const row = pid => rows[pid] || (rows[pid] = { pid, m: 0, w: 0, l: 0, pts: 0, won: 0, err: 0 });
  for (const m of matches) {
    if (m.status !== 'completed') continue;
    for (const [ids, side] of [[m.aIds || [], 'A'], [m.bIds || [], 'B']]) {
      for (const pid of ids) {
        const r = row(pid); r.m++;
        if (m.winner === side) r.w++; else if (m.winner === 'A' || m.winner === 'B') r.l++;
      }
    }
    for (const e of m.events || []) {
      if (!e.pid) continue;
      const r = row(e.pid); r.pts++;
      if (e.kind === 'won') r.won++; else r.err++;
    }
  }
  return Object.values(rows);
}

// Live match me kaun aage hai: lead kitni baar jeeta / haara / sabse bada lead
export function leadStats(events = []) {
  let A = 0, B = 0, leader = null;
  const s = { wonA: 0, wonB: 0, lostA: 0, lostB: 0, maxA: 0, maxB: 0 };
  for (const e of events) {
    if (e.side === 'A') A++; else B++;
    const now = A > B ? 'A' : B > A ? 'B' : null;
    if (now !== leader) {
      if (leader) s['lost' + leader]++;
      if (now) s['won' + now]++;
      leader = now;
    }
    s.maxA = Math.max(s.maxA, A - B);
    s.maxB = Math.max(s.maxB, B - A);
  }
  return { ...s, A, B, leader, diff: Math.abs(A - B) };
}

// Har khiladi ke is match me points (won) aur errors (fouls)
export function playerCounts(events = []) {
  const c = {};
  for (const e of events) {
    if (!e.pid) continue;
    const r = c[e.pid] || (c[e.pid] = { won: 0, err: 0 });
    if (e.kind === 'won') r.won++; else r.err++;
  }
  return c;
}
