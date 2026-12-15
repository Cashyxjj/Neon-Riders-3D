/* Bot AI shared by the browser (casual practice) and the server (ranked bot matches). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TronBots = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // area = how far the bot counts open space. smart = chamber-aware space estimate (avoids self-traps).
  const BOT_CFG = {
    easy: { area: 28, err: .10, think: 3, headOn: false, pick: 0, nitro: false, smart: false },
    normal: { area: 900, err: .006, think: 1, headOn: true, pick: 24, nitro: true, smart: true },
    hard: { area: 3000, err: 0, think: 1, headOn: true, pick: 40, nitro: true, smart: true, territory: 1.5, reach: 900 },
    // Looks much further, and the bots work as a team against human riders.
    impossible: { area: 3500, err: 0, think: 1, headOn: true, pick: 80, nitro: true, smart: true, territory: 3, reach: 1800, hunt: 14 }
  };
  const DX = [1, -1, 0, 0], DY = [0, 0, 1, -1];
  let N = 0, stamp = 0, seen, queue, disc, low, size, best, next, parent;

  function prepare(n) {
    if (n === N) return;
    N = n; stamp = 0;
    seen = new Uint32Array(n); queue = new Int32Array(n); disc = new Int32Array(n); low = new Int32Array(n);
    size = new Int32Array(n); best = new Int32Array(n); next = new Uint8Array(n); parent = new Int32Array(n);
  }

  // Plain flood fill, stopping at cap. Leaves the visited cells in queue[0..count).
  function floodArea(gm, sx, sy, cap) {
    prepare(gm.W * gm.H); stamp++;
    let head = 0, tail = 0;
    const start = sy * gm.W + sx; seen[start] = stamp; queue[tail++] = start;
    while (head < tail && tail < cap) {
      const c = queue[head++], x = c % gm.W, y = (c / gm.W) | 0;
      for (let k = 0; k < 4; k++) {
        const nx = x + DX[k], ny = y + DY[k];
        if (gm.blocked(nx, ny)) continue;
        const ni = ny * gm.W + nx;
        if (seen[ni] === stamp) continue;
        seen[ni] = stamp; queue[tail++] = ni;
      }
    }
    return Math.min(tail, cap);
  }

  // How much of an enclosed space a cycle can really use. A trail can't double back through a
  // one-cell neck, so of all the pockets behind necks only the biggest one counts.
  function fillable(gm, sx, sy) {
    prepare(gm.W * gm.H); stamp++;
    const W = gm.W, start = sy * W + sx;
    let time = 0, c = start;
    const open = (v, p) => { seen[v] = stamp; disc[v] = low[v] = ++time; size[v] = 1; best[v] = 0; next[v] = 0; parent[v] = p; };
    open(start, -1);
    for (;;) {
      if (next[c] < 4) {
        const k = next[c]++, nx = c % W + DX[k], ny = ((c / W) | 0) + DY[k];
        if (gm.blocked(nx, ny)) continue;
        const v = ny * W + nx;
        if (seen[v] !== stamp) { open(v, c); c = v; }
        else if (v !== parent[c]) low[c] = Math.min(low[c], disc[v]);
        continue;
      }
      const p = parent[c];
      if (p < 0) return size[c] + best[c];
      low[p] = Math.min(low[p], low[c]);
      if (low[c] >= disc[p]) best[p] = Math.max(best[p], size[c] + best[c]); // pocket behind a neck
      else { size[p] += size[c]; best[p] = Math.max(best[p], best[c]); }    // same open chamber
      c = p;
    }
  }

  function space(gm, x, y, cfg) {
    const n = floodArea(gm, x, y, cfg.area);
    return !cfg.smart || n >= cfg.area ? n : fillable(gm, x, y);
  }

  // Cells this move reaches before any opponent can (multi-source race across the open grid).
  let claim, race, preyCells = 0, rivalCells = 0; // preyCells: how much of the grid the hunted riders got
  function territory(gm, sx, sy, enemies, cap) {
    const W = gm.W, n = W * gm.H;
    if (!claim || claim.length !== n) { claim = new Uint8Array(n); race = new Int32Array(n); }
    claim.fill(0);
    let head = 0, tail = 0, mine = 0;
    preyCells = 0;
    for (const q of enemies) { const i = q.y * W + q.x; claim[i] = q.isBot ? 2 : 3; race[tail++] = i; }
    let theirs = tail;
    // Enemies move first from their heads; this move is already one step ahead of them.
    const s = sy * W + sx; claim[s] = 1; race[tail++] = s;
    while (head < tail && mine < cap && tail < cap * 2) { // bounded, so huge maps stay fast
      const c = race[head++], x = c % W, y = (c / W) | 0, who = claim[c];
      for (let k = 0; k < 4; k++) {
        const nx = x + DX[k], ny = y + DY[k];
        if (gm.blocked(nx, ny)) continue;
        const v = ny * W + nx;
        if (claim[v]) continue;
        claim[v] = who; race[tail++] = v;
        if (who === 1) mine++; else { theirs++; if (who === 3) preyCells++; }
      }
    }
    rivalCells = theirs - enemies.length;
    return mine;
  }

  function botThink(gm, p, step, cfg) {
    const dirs = [[p.dx, p.dy], [p.dy, -p.dx], [-p.dy, p.dx]];
    let clearAhead = true;
    for (let n = 1; n <= 4; n++) if (gm.blocked(p.x + p.dx * n, p.y + p.dy * n)) { clearAhead = false; break; }
    if (clearAhead && step % cfg.think !== 0) return;
    const enemies = [...gm.players.values()].filter(q => q.alive && q.id !== p.id);
    const threat = new Set();
    if (cfg.headOn) for (const q of enemies) for (const [dx, dy] of [[q.dx, q.dy], [q.dy, -q.dx], [-q.dy, q.dx]]) {
      threat.add((q.x + dx) + ',' + (q.y + dy));
      if (q.boosting) threat.add((q.x + dx * 2) + ',' + (q.y + dy * 2));
    }
    let tgt = null, td = 1e9;
    if (cfg.pick) for (const k of gm.pickups) {
      const d = Math.abs(k.x - p.x) + Math.abs(k.y - p.y);
      if (d < td && d <= cfg.pick) { td = d; tgt = k; }
    }
    const cands = dirs.map(([dx, dy]) => {
      const nx = p.x + dx, ny = p.y + dy;
      const wall = gm.blocked(nx, ny);
      return { dx, dy, nx, ny, wall, area: wall ? 0 : space(gm, nx, ny, cfg) };
    });
    const most = Math.max(...cands.map(c => c.area));
    const tight = cfg.smart && most < Math.min(cfg.area, 250);
    for (const c of cands) {
      const { dx, dy, nx, ny } = c;
      // Escape hatch: with a cutter, slicing through a trail beats having no move at all.
      if (c.wall) { c.sc = (p.cutter > 0 && nx > 0 && ny > 0 && nx < gm.W - 1 && ny < gm.H - 1) ? -40 : -1e6; continue; }
      let sc = c.area;
      if (cfg.territory && !tight && enemies.length) {
        sc += cfg.territory * territory(gm, nx, ny, enemies, cfg.reach);
        // Squeeze the human's share of the grid, not the other bots'.
        if (cfg.hunt && p.isBot) sc -= cfg.hunt * preyCells;
        if (cfg.deny) sc -= cfg.deny * rivalCells;
      }
      if (threat.has(nx + ',' + ny)) sc -= cfg.area * .7 + 60;
      if (tight) {
        // Boxed in: hug walls so the remaining room is used up slowly and completely.
        for (let k = 0; k < 4; k++) if (gm.blocked(nx + DX[k], ny + DY[k])) sc += 1.5;
      } else {
        let run = 0;
        for (let n = 1; n <= 10; n++) { if (gm.blocked(nx + dx * n, ny + dy * n)) break; run++; }
        sc += run * 2.5;
        if (dx === p.dx && dy === p.dy) sc += 4;
      }
      // Only chase items when that move doesn't give up room.
      if (tgt && c.area > 40 && (!cfg.smart || c.area >= most * .9)) {
        if (Math.abs(tgt.x - nx) + Math.abs(tgt.y - ny) < td) sc += cfg.area > 100 ? 30 : 15;
      }
      c.sc = sc + Math.random() * (tight ? .5 : 2);
    }
    cands.sort((a, b) => b.sc - a.sc);
    let pick = cands[0];
    if (cfg.err && Math.random() < cfg.err) {
      // Smart bots may make a sloppy turn, but never one into a much smaller space.
      const ok = cands.filter(c => c.sc > -1e5 && (!cfg.smart || (!c.wall && c.area >= most * .8)));
      if (ok.length) pick = ok[Math.floor(Math.random() * ok.length)];
    }
    p.dx = pick.dx; p.dy = pick.dy;
    if (cfg.nitro) gm.setBoost(p.id, wantsNitro(gm, p, enemies, cfg));
  }

  // Share of the nearby grid that rider q can reach before rider p does.
  function shareOf(gm, p, q) {
    const mine = territory(gm, p.x, p.y, [q], 1200);
    return rivalCells / Math.max(1, rivalCells + mine);
  }

  // Nitro is saved for attacks: beating a rider to a crossing point, or closing the door on them.
  function wantsNitro(gm, p, enemies, cfg) {
    const REACH = 12;
    if (p.nitro <= 15) return false;
    for (let n = 1; n <= REACH; n++) if (gm.blocked(p.x + p.dx * n, p.y + p.dy * n)) return false;
    if (space(gm, p.x + p.dx * REACH, p.y + p.dy * REACH, cfg) < 150) return false;
    for (const q of enemies) {
      if (p.isBot && cfg.hunt && q.isBot) continue;
      const rx = q.x - p.x, ry = q.y - p.y;
      if (Math.abs(rx) + Math.abs(ry) > 30) continue;
      // Cut off: our paths cross ahead of both riders, and boosting gets us there first.
      if (p.dx * q.dx + p.dy * q.dy === 0) {
        const ours = rx * p.dx + ry * p.dy, theirs = -(rx * q.dx + ry * q.dy);
        if (ours > 0 && theirs > 0 && ours <= 20 && ours >= theirs - 2 && ours / 2 < theirs - 1) return true;
      }
      // Box in: running straight on would take away a large part of their room.
      const ahead = new Set();
      for (let n = 0; n <= REACH; n++) ahead.add((p.x + p.dx * n) + ',' + (p.y + p.dy * n));
      const later = { W: gm.W, H: gm.H, blocked: (x, y) => ahead.has(x + ',' + y) || gm.blocked(x, y) };
      const before = shareOf(gm, p, q);
      const after = shareOf(later, { x: p.x + p.dx * REACH, y: p.y + p.dy * REACH }, q);
      if (before - after > .2 && after < .4) return true;
    }
    return false;
  }
  return { BOT_CFG, botThink };
});
