/* Shared TRON game rules: used by the Node server (online) and the browser (bot practice). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TronCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const SIZES = { tiny: [50, 36], small: [80, 56], medium: [120, 84], large: [160, 110], huge: [240, 165], massive: [360, 250], stadium: [500, 500] };
  const NITRO_START = 50, NITRO_MAX = 100, NITRO_DRAIN = 1.7, NITRO_REGEN = 0.05, NITRO_PICKUP = 45;
  const CUTTER_PICKUP = 3, CUTTER_MAX = 6, CUT_RADIUS = 2;
  // Item drop amounts: cells per item on the field, fewest allowed, ticks between spawns.
  const DROPS = { low: { area: 6600, min: 1, every: 120 }, medium: { area: 2200, min: 2, every: 40 } };
  const KEYW = 1024;
  const key = (x, y) => y * KEYW + x; // numeric keys: far cheaper than building strings in the bot/flood-fill hot paths

  function createGame(sizeKey, dropKey) {
    const drop = DROPS[dropKey] || DROPS.medium;
    const g = {
      drops: DROPS[dropKey] ? dropKey : 'medium',
      SIZES, W: 160, H: 110, sizeKey: 'large',
      players: new Map(), scores: new Map(), trails: new Map(), pickups: [],
      running: false, roundOver: false, roundId: 0, tickNo: 0, nextPickupId: 1, lastSpawnTick: 0,
      // Trail changes since the last delta was taken, so networks only carry what changed.
      dirtyAdd: [], dirtyDel: new Set(), dirtyGone: new Set()
    };
    g.clearDirty = () => { g.dirtyAdd = []; g.dirtyDel = new Set(); g.dirtyGone = new Set(); };
    const setTrail = (k, rec) => { g.trails.set(k, rec); g.dirtyAdd.push(k); };
    const delTrail = k => { if (g.trails.delete(k)) g.dirtyDel.add(k); };

    g.setSize = k => {
      if (!SIZES[k]) return false;
      g.sizeKey = k; g.W = SIZES[k][0]; g.H = SIZES[k][1];
      g.trails = new Map(); g.pickups = []; g.running = false; g.roundOver = false; g.clearDirty();
      for (const p of g.players.values()) p.alive = false;
      return true;
    };
    g.blocked = (x, y) => x < 1 || y < 1 || x >= g.W - 1 || y >= g.H - 1 || g.trails.has(key(x, y));
    g.maxPickups = () => Math.min(48, Math.max(drop.min, Math.round(g.W * g.H / drop.area)));

    g.addPlayer = (id, name, color, opts) => {
      const p = Object.assign({
        id, name, color, x: 0, y: 0, dx: 1, dy: 0, ldx: 1, ldy: 0, alive: false,
        nitro: NITRO_START, cutter: 0, boosting: false, wantBoost: false, isBot: false
      }, opts || {});
      g.players.set(id, p);
      if (!g.scores.has(id)) g.scores.set(id, 0);
      return p;
    };
    g.removePlayer = id => {
      g.players.delete(id); g.scores.delete(id); g.removeTrailsOf(id);
    };
    g.removeTrailsOf = id => {
      let any = false;
      for (const [k, t] of g.trails) if (t.id === id) { g.trails.delete(k); any = true; }
      if (any) g.dirtyGone.add(id); // one id instead of thousands of cells
    };

    function randomSpawn() {
      const { W, H } = g;
      const edges = [
        () => ({ x: 3, y: 3 + Math.floor(Math.random() * (H - 6)), dx: 1, dy: 0 }),
        () => ({ x: W - 4, y: 3 + Math.floor(Math.random() * (H - 6)), dx: -1, dy: 0 }),
        () => ({ x: 3 + Math.floor(Math.random() * (W - 6)), y: 3, dx: 0, dy: 1 }),
        () => ({ x: 3 + Math.floor(Math.random() * (W - 6)), y: H - 4, dx: 0, dy: -1 })
      ];
      for (let i = 0; i < 500; i++) {
        const p = edges[Math.floor(Math.random() * edges.length)]();
        let clear = true;
        for (let n = 0; n < 7; n++) {
          const x = p.x + p.dx * n, y = p.y + p.dy * n;
          if (g.blocked(x, y)) { clear = false; break; }
        }
        if (clear) return p;
      }
      for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          let clear = true;
          for (let n = 0; n < 5; n++) if (g.blocked(x + dx * n, y + dy * n)) clear = false;
          if (clear) return { x, y, dx, dy };
        }
      }
      return null;
    }
    g.placePlayer = p => {
      const spawn = randomSpawn();
      if (!spawn) return false;
      Object.assign(p, spawn, { ldx: spawn.dx, ldy: spawn.dy, alive: true, nitro: NITRO_START, cutter: 0, boosting: false, wantBoost: false });
      setTrail(key(p.x, p.y), { id: p.id, x: p.x, y: p.y, color: p.color, dx: p.dx, dy: p.dy });
      return true;
    };

    function spawnPickup() {
      const type = Math.random() < 0.6 ? 'nitro' : 'cutter';
      for (let i = 0; i < 60; i++) {
        const x = 3 + Math.floor(Math.random() * (g.W - 6)), y = 3 + Math.floor(Math.random() * (g.H - 6));
        if (g.trails.has(key(x, y)) || g.pickups.some(q => q.x === x && q.y === y)) continue;
        let nearHead = false;
        for (const p of g.players.values()) if (p.alive && Math.abs(p.x - x) + Math.abs(p.y - y) < 6) nearHead = true;
        if (nearHead) continue;
        g.pickups.push({ id: g.nextPickupId++, type, x, y });
        return;
      }
    }

    g.reset = () => {
      g.trails = new Map(); g.pickups = []; g.roundOver = false; g.clearDirty(); g.roundId++; g.tickNo = 0; g.lastSpawnTick = 0;
      const list = [...g.players.values()];
      list.forEach(p => { p.alive = false; });
      for (const p of [...list].sort(() => Math.random() - 0.5)) g.placePlayer(p);
      g.running = list.filter(p => p.alive).length >= 2;
      if (g.running) for (let i = 0; i < Math.floor(g.maxPickups() / 2); i++) spawnPickup();
      return g.running;
    };

    g.turn = (id, dir) => {
      const p = g.players.get(id);
      if (!p || !p.alive || !g.running) return;
      const dirs = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
      const d = dirs[dir];
      if (!d || (d[0] === -p.ldx && d[1] === -p.ldy)) return;
      p.dx = d[0]; p.dy = d[1];
    };
    g.setBoost = (id, on) => {
      const p = g.players.get(id);
      if (p) p.wantBoost = !!on;
    };

    function cutAround(cx, cy) {
      for (let y = cy - CUT_RADIUS; y <= cy + CUT_RADIUS; y++)
        for (let x = cx - CUT_RADIUS; x <= cx + CUT_RADIUS; x++) delTrail(key(x, y));
    }

    function stepSet(list) {
      const moves = new Map(), crashed = new Set(), cutting = new Set();
      for (const p of list) { p.ldx = p.dx; p.ldy = p.dy; moves.set(p.id, { x: p.x + p.dx, y: p.y + p.dy }); }
      for (const p of list) {
        const m = moves.get(p.id);
        if (m.x < 1 || m.y < 1 || m.x >= g.W - 1 || m.y >= g.H - 1) crashed.add(p.id);
        else if (g.trails.has(key(m.x, m.y))) { if (p.cutter > 0) cutting.add(p.id); else crashed.add(p.id); }
      }
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j], ma = moves.get(a.id), mb = moves.get(b.id);
        if ((ma.x === mb.x && ma.y === mb.y) || (ma.x === b.x && ma.y === b.y && mb.x === a.x && mb.y === a.y)) {
          crashed.add(a.id); crashed.add(b.id); cutting.delete(a.id); cutting.delete(b.id);
        }
      }
      for (const p of list) {
        const m = moves.get(p.id);
        p.x = m.x; p.y = m.y;
        if (crashed.has(p.id)) { p.alive = false; p.boosting = false; continue; }
        if (cutting.has(p.id)) { p.cutter--; cutAround(m.x, m.y); }
        setTrail(key(p.x, p.y), { id: p.id, x: p.x, y: p.y, color: p.color, dx: p.dx, dy: p.dy });
        const pi = g.pickups.findIndex(q => q.x === p.x && q.y === p.y);
        if (pi >= 0) {
          const q = g.pickups.splice(pi, 1)[0];
          if (q.type === 'nitro') p.nitro = Math.min(NITRO_MAX, p.nitro + NITRO_PICKUP);
          else p.cutter = Math.min(CUTTER_MAX, p.cutter + CUTTER_PICKUP);
        }
      }
      for (const id of crashed) g.removeTrailsOf(id);
    }

    g.finish = winner => {
      if (!g.running) return;
      g.running = false; g.roundOver = true;
      if (winner) g.scores.set(winner.id, (g.scores.get(winner.id) || 0) + 1);
    };

    g.tick = beforeBoostStep => {
      if (!g.running) return null;
      g.tickNo++;
      const alive = [...g.players.values()].filter(p => p.alive);
      for (const p of alive) {
        if (p.wantBoost && p.nitro > 0) { p.boosting = true; p.nitro = Math.max(0, p.nitro - NITRO_DRAIN); if (p.nitro <= 0) { p.boosting = false; p.wantBoost = false; } }
        else { p.boosting = false; if (!p.wantBoost) p.nitro = Math.min(NITRO_MAX, p.nitro + NITRO_REGEN); }
      }
      stepSet(alive);
      const second = alive.filter(p => p.alive && p.boosting);
      if (second.length) { if (beforeBoostStep) beforeBoostStep(second); stepSet(second); }
      if (g.pickups.length < g.maxPickups() && g.tickNo - g.lastSpawnTick >= drop.every) { spawnPickup(); g.lastSpawnTick = g.tickNo; }
      const survivors = [...g.players.values()].filter(p => p.alive);
      if (survivors.length <= 1) { const w = survivors[0] || null; g.finish(w); return { over: true, winner: w }; }
      return null;
    };

    // Full: trails = { riderId: [x, y, x, y, ...] } in drawing order.
    // Delta: ta = same shape for new cells, td = [x, y, ...] for cells cut away, tg = riders whose trail vanished.
    g.snapshot = delta => {
      const s = {
        width: g.W, height: g.H, sizeKey: g.sizeKey, running: g.running, roundOver: g.roundOver, roundId: g.roundId,
        players: [...g.players.values()].map(p => ({
          id: p.id, name: p.name, x: p.x, y: p.y, dx: p.dx, dy: p.dy, alive: p.alive, color: p.color,
          score: g.scores.get(p.id) || 0, nitro: Math.round(p.nitro), boost: p.boosting, cutter: p.cutter, isBot: p.isBot
        })),
        pickups: g.pickups.map(q => ({ id: q.id, type: q.type, x: q.x, y: q.y }))
      };
      if (delta) {
        const ta = {}, td = [];
        for (const k of g.dirtyAdd) { const t = g.trails.get(k); if (t) (ta[t.id] || (ta[t.id] = [])).push(t.x, t.y); }
        for (const k of g.dirtyDel) if (!g.trails.has(k)) td.push(k % KEYW, (k / KEYW) | 0);
        s.delta = true; s.ta = ta; s.td = td; s.tg = [...g.dirtyGone];
        g.clearDirty();
      } else {
        const trails = {};
        for (const t of g.trails.values()) (trails[t.id] || (trails[t.id] = [])).push(t.x, t.y);
        s.trails = trails;
      }
      return s;
    };

    if (sizeKey) g.setSize(sizeKey); else g.setSize('large');
    return g;
  }
  return { createGame, SIZES, DROPS };
});
