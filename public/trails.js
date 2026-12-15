/* Incremental light-trail renderer.
 *
 * The old renderer threw away and rebuilt every trail (geometry, materials, instance buffers) on every
 * server tick, so cost grew with trail length and big arenas became unplayable. This keeps one set of
 * instanced meshes per rider, appends new cells as they arrive, and only touches the few cells near the
 * bike (where the wall "grows" out of the cycle) plus anything that was cut away.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TronTrails = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const KEYW = 1024;               // must match core.js
  const CAP0 = 256;                // starting instance capacity per rider (doubles as needed)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function create(THREE, opts) {
    const { group, ghostGroup, getHead, getLag, getReach, getConfig, getTexture } = opts;
    const riders = new Map();      // rider id -> trail record
    const owner = new Map();       // cell key -> rider record (so cuts find their rider in O(1))
    let glowOn = true;

    // Shared by every rider; never disposed with a trail.
    const segGeo = new THREE.BoxGeometry(.1, 1.3, 1.12), jointGeo = new THREE.CylinderGeometry(.05, .05, 1.3, 8);
    segGeo.userData.shared = jointGeo.userData.shared = true;
    const dummy = new THREE.Object3D();
    const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

    function allocate(r, cap) {
      const mk = (geo, mat) => {
        const m = new THREE.InstancedMesh(geo, mat, cap);
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.frustumCulled = false; m.count = 0;
        return m;
      };
      const next = { gs: mk(segGeo, r.glowMat), gj: mk(jointGeo, r.glowMat), cs: mk(segGeo, r.coreMat), cj: mk(jointGeo, r.coreMat) };
      if (r.meshes) for (const k in next) {
        next[k].instanceMatrix.array.set(r.meshes[k].instanceMatrix.array);
        next[k].count = r.meshes[k].count;
        r.meshes[k].dispose(); r.group.remove(r.meshes[k]);
      }
      next.gs.visible = next.gj.visible = glowOn;
      r.group.add(next.gs, next.gj, next.cs, next.cj);
      r.meshes = next; r.cap = cap; r.fullUpload = true;
    }

    function makeRider(id, color) {
      const cfg = getConfig(), tint = new THREE.Color(color);
      const intensity = Math.max(0, Number(cfg.trailEmissiveIntensity) || 0);
      const glowOpacity = clamp(Number(cfg.trailGlowOpacity) || 0, 0, .18);
      const r = {
        id, color, px: [], py: [], index: new Map(), near: new Set(), pendingFrom: 0, sprites: [], spriteMat: null,
        group: new THREE.Group(), meshes: null, cap: 0, fullUpload: true,
        coreMat: new THREE.MeshStandardMaterial({ color: tint, emissive: tint, emissiveIntensity: intensity, metalness: 0, roughness: .5, transparent: true, opacity: .92 }),
        glowMat: new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity: glowOpacity, blending: THREE.AdditiveBlending, depthWrite: false })
      };
      r.tint = tint;
      allocate(r, CAP0);
      group.add(r.group);
      riders.set(id, r);
      return r;
    }

    function addSprite(r, x, y) {
      const tex = getTexture && getTexture();
      if (!tex) return;
      if (!r.spriteMat) r.spriteMat = new THREE.SpriteMaterial({ map: tex, color: r.tint, transparent: true, opacity: .10, depthWrite: false, blending: THREE.AdditiveBlending });
      const sp = new THREE.Sprite(r.spriteMat);
      sp.position.set(x, .205, y); sp.scale.set(.62, .38, 1);
      r.group.add(sp); r.sprites.push(sp);
    }

    function append(r, x, y) {
      const k = y * KEYW + x;
      const prev = owner.get(k);
      // The cell changed hands, or a cutter re-laid its own old cell: drop the old one so order stays chronological.
      if (prev) removeCells(prev, new Set([k]), prev === r);
      r.index.set(k, r.px.length); r.px.push(x); r.py.push(y);
      owner.set(k, r);
      addSprite(r, x, y);
      return true;
    }

    // Removes cells from the middle of a trail; rare (cutters), so a full re-write of that rider is fine.
    function removeCells(r, keys, keepIfEmpty) {
      const px = [], py = [];
      for (let i = 0; i < r.px.length; i++) {
        const k = r.py[i] * KEYW + r.px[i];
        if (keys.has(k)) { if (owner.get(k) === r) owner.delete(k); continue; }
        px.push(r.px[i]); py.push(r.py[i]);
      }
      r.px = px; r.py = py;
      r.index = new Map();
      for (let i = 0; i < px.length; i++) r.index.set(py[i] * KEYW + px[i], i);
      r.near = new Set(); r.pendingFrom = 0; r.fullUpload = true;
      for (const sp of r.sprites) r.group.remove(sp);
      r.sprites = [];
      for (let i = 0; i < px.length; i++) addSprite(r, px[i], py[i]);
      if (!px.length && !keepIfEmpty) dropRider(r, false);
    }

    function disposeRider(r) {
      for (const k in r.meshes) r.meshes[k].dispose();
      r.coreMat.dispose(); r.glowMat.dispose();
      if (r.spriteMat) r.spriteMat.dispose();
    }

    function dropRider(r, ghost) {
      if (riders.get(r.id) !== r) return;
      riders.delete(r.id);
      for (let i = 0; i < r.px.length; i++) { const k = r.py[i] * KEYW + r.px[i]; if (owner.get(k) === r) owner.delete(k); }
      group.remove(r.group);
      if (ghost && r.px.length > 1 && ghostGroup) {
        r.group.userData.start = (typeof performance !== 'undefined' ? performance : Date).now();
        r.group.userData.trail = r;
        ghostGroup.add(r.group);
      } else disposeRider(r);
    }

    // Matrices for joint i and the wall segment joining cell i-1 to i. sy: 0 hidden, otherwise wall height scale.
    function writeInstance(r, i, sy, syPrev) {
      const m = r.meshes, x = r.px[i], z = r.py[i];
      if (sy <= 0) { m.cj.setMatrixAt(i, ZERO); m.gj.setMatrixAt(i, ZERO); }
      else {
        dummy.rotation.set(0, 0, 0);
        dummy.position.set(x, .65 * sy, z); dummy.scale.set(1, sy, 1); dummy.updateMatrix(); m.cj.setMatrixAt(i, dummy.matrix);
        dummy.scale.set(3.2, sy * 1.06, 3.2); dummy.updateMatrix(); m.gj.setMatrixAt(i, dummy.matrix);
      }
      let ok = false;
      if (i > 0 && sy > 0 && syPrev > 0) {
        const dx = x - r.px[i - 1], dz = z - r.py[i - 1];
        if (Math.abs(dx) + Math.abs(dz) === 1) {
          const sa = (sy + syPrev) / 2;
          dummy.position.set((x + r.px[i - 1]) / 2, .65 * sa, (z + r.py[i - 1]) / 2);
          dummy.rotation.set(0, dx ? Math.PI / 2 : 0, 0);
          dummy.scale.set(1, sa, 1); dummy.updateMatrix(); m.cs.setMatrixAt(i, dummy.matrix);
          dummy.scale.set(3.2, sa * 1.06, 1); dummy.updateMatrix(); m.gs.setMatrixAt(i, dummy.matrix);
          ok = true;
        }
      }
      if (!ok) { m.cs.setMatrixAt(i, ZERO); m.gs.setMatrixAt(i, ZERO); }
    }

    function refreshRider(r) {
      const n = r.px.length;
      if (!n) return;
      if (n > r.cap) { let c = r.cap; while (c < n) c *= 2; allocate(r, c); }
      const from = Math.min(r.pendingFrom, n);
      r.pendingFrom = n;

      const head = getHead(r.id), lag = head ? (getLag(r.id) || 0) : 0, R = head ? (getReach(r.id) || 1.6) : 1.6;
      // Cells near the bike are shorter ("growing" out of it) or hidden; find them via the grid, not a scan.
      const nearSy = new Map();
      if (head) {
        const lim = .99 + lag + R, rad = Math.ceil(lim) + 1, hx = Math.round(head.x), hy = Math.round(head.y);
        for (let y = hy - rad; y <= hy + rad; y++) for (let x = hx - rad; x <= hx + rad; x++) {
          const idx = r.index.get(y * KEYW + x);
          if (idx === undefined) continue;
          const d = Math.hypot(x - head.x, y - head.y);
          if (d >= lim) continue;
          nearSy.set(idx, d < .99 + lag ? 0 : clamp((d - lag - .9) / R, .04, 1));
        }
      }
      const todo = new Set();
      for (let i = from; i < n; i++) todo.add(i);            // newly added cells
      for (const i of r.near) { todo.add(i); todo.add(i + 1); } // were near last time: restore or update
      for (const i of nearSy.keys()) { todo.add(i); todo.add(i + 1); }
      r.near = new Set(nearSy.keys());
      const sy = i => (i < 0 ? 0 : nearSy.has(i) ? nearSy.get(i) : 1);
      const list = [];
      for (const i of todo) if (i < n) list.push(i);
      for (const i of list) writeInstance(r, i, sy(i), sy(i - 1));

      const m = r.meshes;
      for (const k in m) m[k].count = n;
      if (!list.length) return;
      const full = r.fullUpload || list.length > n / 2 || typeof m.cj.instanceMatrix.addUpdateRange !== 'function';
      for (const k in m) {
        const a = m[k].instanceMatrix;
        if (a.clearUpdateRanges) a.clearUpdateRanges();
        if (!full) {
          list.sort((p, q) => p - q);
          let s0 = list[0], prev = s0;
          for (let j = 1; j <= list.length; j++) {
            if (j < list.length && list[j] === prev + 1) { prev = list[j]; continue; }
            a.addUpdateRange(s0 * 16, (prev - s0 + 1) * 16);
            if (j < list.length) { s0 = prev = list[j]; }
          }
        }
        a.needsUpdate = true;
      }
      r.fullUpload = false;
    }

    function finish() { for (const r of [...riders.values()]) refreshRider(r); }

    // ---- public ----
    // Full state: trails = { id: [x, y, x, y, ...] }.
    function applyFull(trails, colorOf) {
      for (const r of [...riders.values()]) if (!trails[r.id]) dropRider(r, true);
      for (const id in trails) {
        const c = trails[id], n = c.length / 2;
        let r = riders.get(id);
        if (r && r.px.length === n && n && r.px[0] === c[0] && r.py[0] === c[1] && r.px[n - 1] === c[2 * n - 2] && r.py[n - 1] === c[2 * n - 1]) continue;
        if (r) dropRider(r, false);
        r = makeRider(id, colorOf(id));
        for (let i = 0; i < c.length; i += 2) append(r, c[i], c[i + 1]);
      }
      finish();
    }

    // Delta: ta = { id: [x, y, ...] } added, td = [x, y, ...] cut away, tg = [id, ...] whole trail gone.
    function applyDelta(ta, td, tg, colorOf) {
      for (const id of tg || []) { const r = riders.get(id); if (r) dropRider(r, true); }
      if (td && td.length) {
        const per = new Map();
        for (let i = 0; i < td.length; i += 2) {
          const k = td[i + 1] * KEYW + td[i], r = owner.get(k);
          if (r) { let s = per.get(r); if (!s) per.set(r, s = new Set()); s.add(k); }
        }
        for (const [r, keys] of per) removeCells(r, keys);
      }
      for (const id in ta || {}) {
        const c = ta[id];
        let r = riders.get(id);
        if (!r) r = makeRider(id, colorOf(id));
        for (let i = 0; i < c.length; i += 2) append(r, c[i], c[i + 1]);
      }
      finish();
    }

    function clear() {
      for (const r of [...riders.values()]) dropRider(r, false);
      owner.clear();
    }
    function setGlow(on) { glowOn = !!on; for (const r of riders.values()) r.meshes.gs.visible = r.meshes.gj.visible = glowOn; }
    function disposeGhost(g) { if (g.userData.trail) disposeRider(g.userData.trail); }
    const stats = () => ({ riders: riders.size, cells: owner.size });

    return { applyFull, applyDelta, clear, setGlow, disposeGhost, stats, _riders: riders };
  }
  return { create };
});
