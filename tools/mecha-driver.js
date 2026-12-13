// Flies our own mecha along a shot's path while the recorder films it (the mecha film, tools/mecha-film.mjs).
// Evaluated in the game page after it has loaded: `node tools/record.mjs --film shots/mecha/film.json`
// does it (the film names this file as its "inject"; or --inject tools/mecha-driver.js). A shot without
// "mecha" records as before.
//
// For a shot with { mecha: { keys, yaw?, unfold? } } (src/mecha-path.js), while it records:
//  - player.update() is replaced: the player flies (mode 'fly'), at the path's position, velocity and heading
//    for the shot time the recorder's camera is at (env.uTime - 1/fps, src/mecha-path.js shotTime);
//  - mp.selfInShots is true (our mount is in the shot's picture) once the path says it is shown;
//  - our mecha is a fresh MechaRig in the film's colour, seed and phase (FILM_MECHA), so every take and the
//    node bake for Blender (tools/mecha-film.mjs bake) move alike;
//  - mp.update runs once per step, fine steps included, with that step's dt: main.js's tick() skips it on the
//    fine steps of a motion-blurred frame (and gives the last one only a fine step's dt), which would leave
//    the mecha still within each exposure and running slow. Here main's own call does nothing, and
//    people.draw() (called on every step, just before it) makes the call instead.
// And the film's own look (shot.fx; none of it is the game's look, all of it is put back afterwards):
//  - the wing-tip trails: thin, tapered ribbons of the last fraction of a second, cyan-white, fading (the
//    game's own ribbons keep their oldest point while the steps are shorter than its 0.5 m spacing, which a
//    motion-blurred recording's are, and stretch back to where they began);
//  - a key and a rim light on the armour, placed from the camera (fx.key, fx.rim: colours; fx.keyFrom:
//    [right, up, back] of the camera the key comes from);
//  - fx.traffic: the traffic's density while it records (src/traffic.js; 1 is the game's);
//  - fx.wake: { y: the water's height }: spray and mist thrown up from the water under the thrusters, and
//    their glow on it, while it flies low.
//  - fx.flashes: [[shot time, [r, g, b]], ...] (x fx.flashGain): fireworks bursting behind it light its rim;
//  - fx.screens: the big screens' brightness at night (x; src/signs.js), so they do not outshine it;
//  - fx.crowns: 'white': the glow on tall towers' crowns all warm white (src/shaders.js gives some a colour);
//  - fx.trails: { life, width, bright, points, near }: the wing-tip trails (points: how many segments draw them);
//  - fx.tower: { id: 'skytree', glow: 2, tint: [r, g, b] }: a tower's own night light (its per-vertex aGlow,
//    src/towers.js) times glow and tint, so it stands out from the night sky as a lit landmark (its brightest
//    lights, the deck glass and the beacons, are left as they are).
// Everything is put back afterwards.
(async () => {
  const game = window.__game;
  if (!game || game.__mechaFilm) return 'mecha driver: already in place';
  const { mechaPath, shotTime, FILM_MECHA, applyRoll } = await import('/src/mecha-path.js');
  const { player, mp, people, env, THREE, scene, camera } = game;
  if (!mp) throw new Error('mecha driver: the game has no multiplayer.js (mp), which draws our mecha');
  const original = game.record;

  // our flying mount as the mecha, in the film's colour, with a rig whose random parts are the film's
  function filmRig() {
    const own = mp.kit.own();
    own.setColour(FILM_MECHA.colour, own.rig.key, 'mecha'); // (a new Avatar, without a mecha yet)
    const av = own.avatar, M = mp.kit.mecha;
    if (av.mecha) av.mecha.trail.parent?.remove(av.mecha.trail);
    av.mecha = new M.MechaRig(FILM_MECHA.colour);
    av.mecha.seed = FILM_MECHA.seed;
    av.mecha.t = FILM_MECHA.t;
    // the path's extra roll (a barrel roll, a knife edge), applied to the rig as soon as it is posed
    const update = av.mecha.update;
    av.mecha.update = function (dt, s) {
      if (s.flying) { s.facing = rollNow.facing; s.reach = rollNow.reach || 0; } // (the shot's choreographed facing and pose, if any)
      update.call(this, dt, s);
      if (s.flying && rollNow.flame !== 1) { this.flame.len *= rollNow.flame; this.flame.bright *= Math.sqrt(rollNow.flame); } // (fx.flame: longer, brighter thrusters)
      if (s.flying && rollNow.roll) applyRoll(this, rollNow.roll, rollNow);
      // (a jet pointing at the lens, within about 30 degrees, blooms into a white ball: it is held to a glow)
      if (s.flying && this.nozzleDir?.length) {
        let at = -1;
        for (let k = 0; k < this.nozzleDir.length; k++) { _toCam.subVectors(camera.position, this.nozzleAt[k]).normalize(); at = Math.max(at, this.nozzleDir[k].dot(_toCam)); }
        const k = Math.min(1, Math.max(0, (at - 0.75) / 0.15)); // (0 beyond about 41 degrees, 1 within about 25)
        this.flame.bright *= 1 - 0.7 * k * k * (3 - 2 * k);
      }
      return;
    };
    av.mechaSys ||= M.mechaSystem(av.root.parent || av.root);
    av.root.add(av.mecha.trail);
    own.hide();
    return av;
  }

  // ---------------------------------------------------------------- the film's trails
  const rnd = (seed) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  function filmTrails(opts = {}) {
    const local = !!opts.camera, from = opts.from ?? -Infinity, life = opts.life ?? 0.12, width = opts.width ?? 0.045, bright = opts.bright ?? 1.0, N = opts.points ?? 40, near = opts.near ?? 0; // near: beyond this many metres the trail widens with distance (it reads far off)
    const pos = new Float32Array(2 * N * 2 * 3), col = new Float32Array(2 * N * 2 * 3), idx = [];
    for (let r = 0; r < 2; r++) for (let i = 0; i < N - 1; i++) { const o = r * N * 2; idx.push(o + 2 * i, o + 2 * i + 1, o + 2 * i + 2, o + 2 * i + 1, o + 2 * i + 3, o + 2 * i + 2); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    mesh.name = 'film trails';
    scene.add(mesh);
    const hist = [[], []]; // per wing tip: [{ t, x, y, z, f }], newest last
    let stNow = Infinity; // (the shot time of the last step: the trail fades in over 0.35 s from fx.trails.from)
    const a = new THREE.Vector3(), b = new THREE.Vector3(), w = new THREE.Vector3();
    return {
      mesh,
      step(rig, clock, st = Infinity) { // (st: the shot time; fx.trails.from: none laid before it)
        stNow = st;
        const on = rig.visible && (rig.trailF || 0) > 0.05 && st >= from;
        for (let r = 0; r < 2; r++) {
          const h = hist[r];
          // (fx.trails.camera: the trail is kept in the camera's frame, so it draws the path the mecha makes in the
          // picture, a spiral where it spirals, however fast the camera itself travels; the camera is already
          // placed for this frame when this runs)
          if (on) { const p = local ? w.copy(rig.tipAt[r]).applyMatrix4(camera.matrixWorldInverse) : rig.tipAt[r]; h.push({ t: clock, x: p.x, y: p.y, z: p.z, f: rig.trailF }); }
          while (h.length && clock - h[0].t > life) h.shift();
          if (!on && h.length && clock - h[h.length - 1].t > life) h.length = 0;
        }
      },
      draw(clock) {
        const eye = camera.position, fadeIn = from > -Infinity ? Math.min(1, Math.max(0, (stNow - from) / 0.35)) : 1;
        let any = false;
        for (let r = 0; r < 2; r++) {
          const h = hist[r], n = h.length;
          for (let i = 0; i < N; i++) {
            // N samples evenly in age, newest (i = 0) to oldest
            const q = n ? h[Math.max(0, n - 1 - Math.round((i / (N - 1)) * (n - 1)))] : null;
            const q2 = n ? h[Math.max(0, n - 1 - Math.round((Math.min(i + 1, N - 1) / (N - 1)) * (n - 1)))] : null;
            const age = q ? Math.min(1, (clock - q.t) / life) : 1, k = q ? (1 - age) : 0;
            if (q) {
              a.set(q.x, q.y, q.z);
              b.set(q2.x, q2.y, q2.z);
              if (local) { a.applyMatrix4(camera.matrixWorld); b.applyMatrix4(camera.matrixWorld); }
              b.sub(a);
              w.subVectors(eye, a).cross(b);
              if (w.lengthSq() > 1e-10) w.normalize(); else w.set(0, 1, 0);
              any = any || (n > 2 && k > 0.02);
            }
            // tapered to a point, white at the tip cooling to cyan, fading
            const wd = width * k * (0.35 + 0.65 * k) * (q ? q.f : 0) * (q && near ? Math.max(1, a.distanceTo(eye) / near) : 1), lum = bright * fadeIn * k * k * (q ? q.f : 0);
            for (let e = 0; e < 2; e++) {
              const o = (r * N * 2 + 2 * i + e) * 3, sg = e ? 1 : -1;
              pos[o] = (q ? a.x : 0) + w.x * wd * sg;
              pos[o + 1] = (q ? a.y : -1e4) + w.y * wd * sg;
              pos[o + 2] = (q ? a.z : 0) + w.z * wd * sg;
              col[o] = lum * (0.45 + 0.55 * k);
              col[o + 1] = lum * (0.85 + 0.15 * k);
              col[o + 2] = lum;
            }
          }
        }
        g.attributes.position.needsUpdate = g.attributes.color.needsUpdate = true;
        mesh.visible = any;
      },
      dispose() { scene.remove(mesh); g.dispose(); mesh.material.dispose(); },
    };
  }

  // ---------------------------------------------------------------- the film's light on the armour
  const ANCHOR = 'col += vec3(0.09, 0.16, 0.22) * avRim + vGlow * 0.24 * (1.0 - uNight);';
  function filmLight(sys, fx) {
    const mat = sys.mesh.material, before = { compile: mat.onBeforeCompile, key: mat.customProgramCacheKey };
    const U = { uFilmRim: { value: new THREE.Vector3(...(fx.rim || [0.55, 0.75, 1.0])) }, uFilmKey: { value: new THREE.Vector3(...(fx.key || [0.55, 0.5, 0.45])) }, uFilmKeyDir: { value: new THREE.Vector3(0, 1, 0) }, uFilmKnee: { value: fx.knee ?? 0.55 }, uFilmTop: { value: fx.top ?? 1.0 } };
    Object.assign(mat.uniforms, U);
    mat.onBeforeCompile = (shader, renderer) => {
      before.compile.call(mat, shader, renderer);
      if (!shader.fragmentShader.includes(ANCHOR)) throw new Error('mecha driver: the armour shader changed (src/avatars.js); the film light cannot be applied');
      shader.fragmentShader = 'uniform vec3 uFilmRim, uFilmKey, uFilmKeyDir; uniform float uFilmKnee, uFilmTop;\n' + shader.fragmentShader.replace(ANCHOR, ANCHOR +
        '\n col += uFilmRim * pow(avRim, 1.4) * (0.6 + 0.4 * max(dot(n, -uFilmKeyDir), 0.0)) + base * uFilmKey * pow(max(dot(n, uFilmKeyDir), 0.0), 1.2);' +
        // a soft shoulder: the brightest plates roll off towards uFilmTop instead of clipping flat (hue kept)
        '\n { float pk = max(max(col.r, col.g), col.b); if (pk > uFilmKnee) { float sp = uFilmTop - uFilmKnee; col *= (uFilmKnee + sp * (1.0 - exp(-(pk - uFilmKnee) / sp))) / pk; } }');
    };
    mat.customProgramCacheKey = () => 'avatars-film';
    mat.needsUpdate = true;
    const from = fx.keyFrom || [-0.7, 0.6, -0.5];
    const r = new THREE.Vector3(), u = new THREE.Vector3(), bk = new THREE.Vector3();
    const rim0 = U.uFilmRim.value.clone(), flashes = fx.flashes || [], gain = fx.flashGain ?? 1.5;
    return {
      step(t) {
        // fx.flashes: [[shot time, [r, g, b]], ...]: a burst behind it lights its rim, a fast rise and a 0.6 s fall
        if (flashes.length && t != null) {
          U.uFilmRim.value.copy(rim0);
          for (const [tb, c] of flashes) {
            const d = t - tb;
            if (d < -0.04 || d > 3) continue;
            const k = gain * (d < 0 ? (d + 0.04) / 0.04 : Math.exp(-d / 0.6));
            U.uFilmRim.value.x += c[0] * k; U.uFilmRim.value.y += c[1] * k; U.uFilmRim.value.z += c[2] * k;
          }
        }
        // the key from the camera's left, above and a little behind the subject (Rembrandt-ish)
        camera.matrixWorld.extractBasis(r, u, bk);
        U.uFilmKeyDir.value.set(0, 0, 0).addScaledVector(r, from[0]).addScaledVector(u, from[1]).addScaledVector(bk, -from[2]).normalize();
      },
      dispose() {
        for (const k of Object.keys(U)) delete mat.uniforms[k];
        mat.onBeforeCompile = before.compile;
        mat.customProgramCacheKey = before.key;
        mat.needsUpdate = true;
      },
    };
  }

  // ---------------------------------------------------------------- the wake on the water
  function spriteTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d'), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.35, 'rgba(255,255,255,0.45)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = gr;
    x.fillRect(0, 0, 64, 64);
    const t = new THREE.CanvasTexture(c);
    return t;
  }
  function filmWake(opts) {
    const water = opts.y ?? 0, MAXP = 1400, MAXG = 240, rand = rnd(opts.seed ?? 11);
    const pos = new Float32Array((MAXP + MAXG) * 3), col = new Float32Array((MAXP + MAXG) * 3), size = new Float32Array(MAXP + MAXG);
    const glints = []; // flickering points of light on the open water near it (the city's lights on the ripples)
    const parts = [];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('size', new THREE.BufferAttribute(size, 1));
    const tex = spriteTexture();
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTex: { value: tex }, uScale: { value: 1 } },
      vertexShader: 'attribute float size; attribute vec3 color; varying vec3 vC; uniform float uScale; void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = size * uScale / max(-mv.z, 0.5); gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'uniform sampler2D uTex; varying vec3 vC; void main(){ float a = texture2D(uTex, gl_PointCoord).a; gl_FragColor = vec4(vC, a); }',
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const pts = new THREE.Points(g, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 5;
    pts.name = 'film wake';
    // the thrusters' glow on the water: a soft disc under it
    const disc = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, color: 0x66ccff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    disc.rotation.x = -Math.PI / 2;
    disc.renderOrder = 4;
    disc.name = 'film wake glow';
    // the thrusters in the water: a cyan streak on the surface under it, drawn out towards the camera
    const streak = new THREE.Group(), sheet = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex, color: 0x7fdcff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    sheet.rotation.x = -Math.PI / 2;
    sheet.renderOrder = 4;
    streak.add(sheet);
    streak.name = 'film wake streak';
    scene.add(pts, disc, streak);
    // spray only over open water: inside the city's water areas, 1.2 m or more from their banks and not under a
    // road (a canal runs on under its road bridges); the areas and roads near where it flies, refreshed as it goes
    const water_ = (game.city?.areas || []).filter((a) => /water|river/.test(a.k)), roads_ = game.city?.roads || [];
    const segD = (ax, az, bx, bz, x, z) => { const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz; const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0; return Math.hypot(x - ax - dx * u, z - az - dz * u); };
    const near = { x: Infinity, z: Infinity, water: [], roads: [] };
    const refresh = (x, z) => {
      if (Math.hypot(x - near.x, z - near.z) < 25) return;
      const R = 80, hit = (p) => { for (let i = 0; i < p.length; i += 2) if (Math.abs(p[i] - x) < R + 400 && Math.abs(p[i + 1] - z) < R + 400) return true; return false; };
      near.x = x; near.z = z;
      near.water = water_.filter((a) => hit(a.p));
      near.roads = roads_.filter((r) => { for (let i = 0; i < r.p.length; i += 2) if (Math.abs(r.p[i] - x) < R + 200 && Math.abs(r.p[i + 1] - z) < R + 200) return true; return false; });
    };
    const onWater = (x, z, margin = 1.2) => {
      let inside = null;
      for (const a of near.water) {
        const p = a.p;
        let k = false;
        for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
          const xi = p[i], zi = p[i + 1], xj = p[j], zj = p[j + 1];
          if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) k = !k;
        }
        if (k) { inside = p; break; }
      }
      if (!inside) return false;
      for (let i = 0, j = inside.length - 2; i < inside.length; j = i, i += 2) if (segD(inside[j], inside[j + 1], inside[i], inside[i + 1], x, z) < margin) return false;
      for (const r of near.roads) for (let i = 0; i + 3 < r.p.length; i += 2) if (segD(r.p[i], r.p[i + 1], r.p[i + 2], r.p[i + 3], x, z) < r.w / 2 + 1) return false;
      return true;
    };
    let carry = 0;
    return {
      step(rig, dt, p) {
        const h = rig.centre.y - water, on = rig.visible && h < 14;
        if (on && water_.length) refresh(rig.centre.x, rig.centre.z);
        const k = on ? Math.max(0, 1 - h / 14) ** 1.5 * Math.min(1, rig.speed / 25) : 0;
        carry += k * 900 * dt;
        while (carry >= 1 && parts.length < MAXP) {
          carry -= 1;
          // thrown up behind it from the water under the jets: a rooster tail of spray and a wider low mist
          const mist = rand() < 0.45, back = 1.5 + rand() * 4, side = (rand() - 0.5) * (mist ? 6 : 2.2);
          const hx = Math.sin(rig.yaw), hz = -Math.cos(rig.yaw);
          const sx = rig.centre.x - hx * back + hz * -side, sz = rig.centre.z - hz * back + hx * side;
          if (water_.length && !onWater(sx, sz, mist ? 2 : 1.2)) continue;
          parts.push({
            x: rig.centre.x - hx * back + hz * -side, y: water + 0.2, z: rig.centre.z - hz * back + hx * side,
            vx: p.vx * (mist ? 0.08 : 0.12) + (rand() - 0.5) * 3, vy: mist ? 1.5 + rand() * 2.5 : 6 + rand() * 10 * (0.5 + k), vz: p.vz * (mist ? 0.08 : 0.12) + (rand() - 0.5) * 3,
            age: 0, life: mist ? 1.1 + rand() * 0.8 : 0.5 + rand() * 0.5, mist, s: mist ? 700 + rand() * 600 : 160 + rand() * 180,
          });
        }
        for (let i = parts.length - 1; i >= 0; i--) {
          const q = parts[i];
          q.age += dt;
          if (q.age > q.life) { parts.splice(i, 1); continue; }
          q.vy -= (q.mist ? 0.8 : 9.8) * dt;
          const drag = Math.exp(-(q.mist ? 2.2 : 0.8) * dt);
          q.vx *= drag; q.vz *= drag;
          q.x += q.vx * dt; q.y = Math.max(water, q.y + q.vy * dt); q.z += q.vz * dt;
        }
        disc.visible = k > 0.01 && (!water_.length || onWater(rig.centre.x, rig.centre.z, 0.5));
        disc.position.set(rig.centre.x, water + 0.05, rig.centre.z);
        disc.scale.setScalar(5 + 6 * k);
        disc.material.opacity = 0.55 * k;
        // the streak: from under it towards the camera, on the water
        const cam = game.camera.position, dx = cam.x - rig.centre.x, dz = cam.z - rig.centre.z, dl = Math.hypot(dx, dz) || 1;
        const L = 4 + 5 * k;
        streak.visible = disc.visible;
        streak.position.set(rig.centre.x + (dx / dl) * L * 0.35, water + 0.06, rig.centre.z + (dz / dl) * L * 0.35);
        streak.rotation.y = Math.atan2(-dx, -dz);
        sheet.scale.set(1.3 + 0.6 * k, L, 1);
        sheet.material.opacity = 0.7 * k;
        // the glints: kept within 55 m, new ones sown round it and ahead, only on open water
        for (let i = glints.length - 1; i >= 0; i--) if (!on || Math.hypot(glints[i].x - rig.centre.x, glints[i].z - rig.centre.z) > 55) glints.splice(i, 1);
        if (on && water_.length) {
          const hx = Math.sin(rig.yaw), hz = -Math.cos(rig.yaw);
          for (let tries = 0; tries < 30 && glints.length < MAXG; tries++) {
            const a = -15 + rand() * 60, b = (rand() - 0.5) * 30, x = rig.centre.x + hx * a - hz * b, z = rig.centre.z + hz * a + hx * b;
            if (onWater(x, z, 0.6)) glints.push({ x, z, f: 6 + rand() * 14, ph: rand() * 6.28, warm: rand() < 0.6, s: 50 + rand() * 70 });
          }
        }
      },
      draw() {
        const n = parts.length;
        for (let i = 0; i < n; i++) {
          const q = parts[i], a = q.age / q.life, fade = (1 - a) * Math.min(1, a * 8);
          pos.set([q.x, q.y, q.z], i * 3);
          const l = (q.mist ? 0.13 : 0.9) * fade;
          col.set([l * 0.75, l * 0.9, l], i * 3);
          size[i] = q.s * (q.mist ? 0.6 + a : 0.7 + 0.6 * a);
        }
        const clock = env.uTime.value;
        for (let j = 0; j < glints.length; j++) {
          const q = glints[j], i = n + j, fl = Math.max(0, Math.sin(clock * q.f + q.ph)) ** 6 * 0.8;
          pos.set([q.x, water + 0.04, q.z], i * 3);
          col.set(q.warm ? [fl, fl * 0.8, fl * 0.55] : [fl * 0.55, fl * 0.8, fl], i * 3);
          size[i] = q.s;
        }
        g.setDrawRange(0, n + glints.length);
        g.attributes.position.needsUpdate = g.attributes.color.needsUpdate = g.attributes.size.needsUpdate = true;
        mat.uniforms.uScale.value = game.renderer.domElement.height / 540;
      },
      dispose() { scene.remove(pts, disc, streak); sheet.geometry.dispose(); sheet.material.dispose(); g.dispose(); mat.dispose(); tex.dispose(); disc.geometry.dispose(); disc.material.dispose(); },
    };
  }

  // ---------------------------------------------------------------- more lit windows (fx.windows: added to the
  // share of rooms lit at night, src/shaders.js), in every city material whose shader has the line; restored after
  const WINDOWS = 'float frac = 0.16 + 0.4 * fract(seed * 13.7);';
  function filmWindows(more) {
    const changed = [];
    scene.traverse((o) => {
      for (const m of [].concat(o.material || [])) {
        if (!m || changed.some((c) => c.m === m) || typeof m.fragmentShader !== 'string' || !m.fragmentShader.includes(WINDOWS)) continue;
        changed.push({ m, src: m.fragmentShader });
        m.fragmentShader = m.fragmentShader.replace(WINDOWS, `float frac = min(0.16 + 0.4 * fract(seed * 13.7) + ${more.toFixed(3)}, 0.95);`);
        m.needsUpdate = true;
      }
    });
    if (!changed.length) throw new Error('mecha driver: no city shader with the window line (src/shaders.js); fx.windows cannot be applied');
    return { dispose() { for (const c of changed) { c.m.fragmentShader = c.src; c.m.needsUpdate = true; } } };
  }

  // ---------------------------------------------------------------- a tower's light (fx.tower), restored after
  function filmTower({ id = 'skytree', glow = 2, tint = [1, 1, 1] } = {}) {
    const changed = [];
    scene.traverse((o) => {
      if (o.userData?.id !== id) return;
      o.traverse((m) => {
        const a = m.geometry?.getAttribute?.('aGlow');
        if (!a || changed.some((c) => c.a === a)) return;
        changed.push({ a, src: a.array.slice() });
        // (the lattice and the core; lights already near white, the deck glass and the beacons, stay as they are,
        // so they do not burn out)
        for (let i = 0; i + 2 < a.array.length; i += 3) {
          const top = Math.max(a.array[i], a.array[i + 1], a.array[i + 2]), k = top < 0.9 ? glow : 1;
          for (let c = 0; c < 3; c++) a.array[i + c] *= k === 1 ? 1 : k * tint[c];
        }
        a.needsUpdate = true;
      });
    });
    if (!changed.length) console.warn(`mecha driver: no ${id} in the scene; fx.tower not applied`);
    return { dispose() { for (const c of changed) { c.a.array.set(c.src); c.a.needsUpdate = true; } } };
  }

  // ---------------------------------------------------------------- the big screens dimmed (fx.screens), restored after
  const SCREEN = 'vec3 lit = mix(ad * 0.74 + light * 0.03, ad * 1.0, uNight);';
  function filmScreens(k) {
    const changed = [];
    scene.traverse((o) => {
      for (const m of [].concat(o.material || [])) {
        if (!m || changed.some((c) => c.m === m) || typeof m.fragmentShader !== 'string' || !m.fragmentShader.includes(SCREEN)) continue;
        changed.push({ m, src: m.fragmentShader });
        m.fragmentShader = m.fragmentShader.replace(SCREEN, `vec3 lit = mix(ad * 0.74 + light * 0.03, ad * ${k.toFixed(3)}, uNight);`);
        m.needsUpdate = true;
      }
    });
    if (!changed.length) throw new Error('mecha driver: no sign shader with the screen line (src/signs.js); fx.screens cannot be applied');
    return { dispose() { for (const c of changed) { c.m.fragmentShader = c.src; c.m.needsUpdate = true; } } };
  }

  // ---------------------------------------------------------------- crowns warm white (fx.crowns), restored after
  const CROWN = 'step(0.7, fract(seed * 17.0)));';
  function filmCrowns() {
    const changed = [];
    scene.traverse((o) => {
      for (const m of [].concat(o.material || [])) {
        if (!m || changed.some((c) => c.m === m) || typeof m.fragmentShader !== 'string' || !m.fragmentShader.includes('vec3 crownCol') || !m.fragmentShader.includes(CROWN)) continue;
        changed.push({ m, src: m.fragmentShader });
        m.fragmentShader = m.fragmentShader.replace(CROWN, '0.0);');
        m.needsUpdate = true;
      }
    });
    if (!changed.length) throw new Error('mecha driver: no city shader with the crown line (src/shaders.js); fx.crowns cannot be applied');
    return { dispose() { for (const c of changed) { c.m.fragmentShader = c.src; c.m.needsUpdate = true; } } };
  }

  const rollNow = { roll: 0, vx: 0, vy: 0, vz: 0, flame: 1 };
  const _toCam = new THREE.Vector3();
  async function record(source, index, options = {}) {
    const shot = source?.shots?.[index];
    if (!shot?.mecha) return original(source, index, options);
    const fps = options.fps || 60, fx = shot.fx || {};
    const path = mechaPath(shot.mecha), at = {};
    const saved = {
      update: player.update, ownUpdate: Object.hasOwn(player, 'update'), mode: player.mode, vehicle: player.vehicle, pos: player.pos.clone(), vel: player.vel.clone(),
      yaw: player.yaw, pitch: player.pitch, onGround: player.onGround,
      mpUpdate: mp.update, draw: people.draw, chase: mp.chaseView, inShots: mp.selfInShots,
    };
    const av = filmRig(), rig = () => av.mecha;
    const trails = fx.trails === false ? null : filmTrails(fx.trails || {});
    const light = filmLight(av.mechaSys, fx);
    const wake = fx.wake ? filmWake(fx.wake) : null;
    rollNow.flame = fx.flame ?? 1;
    const density = game.traffic?.density;
    // the evening's lights whatever the hour of the recording: offices and homes lit, the towers lit, every shop
    // open (sky.js turns them off late at night by the clock in Japan); fx.lights: false keeps the hour's
    const lights = fx.lights === false ? null : env.uLights.value.clone();
    const windows = fx.windows ? filmWindows(fx.windows) : null;
    const tower = fx.tower ? filmTower(fx.tower) : null;
    const screens = fx.screens ? filmScreens(fx.screens) : null;
    const crowns = fx.crowns ? filmCrowns() : null;
    if (fx.traffic && game.traffic) game.traffic.density = fx.traffic; // (busier streets for the film)
    let cars = null;
    player.update = function () {
      path.at(shotTime(env.uTime.value, fps), at);
      this.mode = 'fly';
      this.vehicle = null;
      this.onGround = false;
      this.pos.set(at.x, at.y, at.z);
      this.vel.set(at.vx, at.vy, at.vz);
      this.yaw = at.yaw;
      this.pitch = Math.atan2(at.vy, Math.hypot(at.vx, at.vz)) * 0.5;
      mp.chaseView = true;
      mp.selfInShots = at.shown && !window.__filmPlate; // (__filmPlate: a background plate, for measuring)
      Object.assign(rollNow, { roll: at.roll || 0, vx: at.vx, vy: at.vy, vz: at.vz, facing: at.facing, reach: at.reach });
    };
    mp.update = (dt, traffic) => {
      cars = traffic; // (main's call: nothing else; people.draw below makes the call on every step)
    };
    people.draw = function (crowd, dt, ...rest) {
      const out = saved.draw.call(this, crowd, dt, ...rest);
      saved.mpUpdate(dt, cars, true);
      const m = rig(), clock = env.uTime.value;
      if (m) {
        m.trail.visible = false; // (the film's own, below)
        trails?.step(m, clock, shotTime(env.uTime.value, fps));
        trails?.draw(clock);
        light.step(shotTime(env.uTime.value, fps));
        if (lights) env.uLights.value.set(0, 1, -1, 1);
        wake?.step(m, dt, at);
        wake?.draw();
      }
      return out;
    };
    try {
      return await original(source, index, options);
    } finally {
      rollNow.flame = 1;
      if (saved.ownUpdate) player.update = saved.update;
      else delete player.update;
      mp.update = saved.mpUpdate;
      people.draw = saved.draw;
      mp.chaseView = saved.chase;
      mp.selfInShots = saved.inShots;
      Object.assign(player, { mode: saved.mode, vehicle: saved.vehicle, yaw: saved.yaw, pitch: saved.pitch, onGround: saved.onGround });
      player.pos.copy(saved.pos);
      player.vel.copy(saved.vel);
      if (game.traffic) game.traffic.density = density;
      if (lights) env.uLights.value.copy(lights);
      windows?.dispose();
      tower?.dispose();
      screens?.dispose();
      crowns?.dispose();
      trails?.dispose();
      light.dispose();
      wake?.dispose();
      mp.kit.own().hide();
    }
  }
  game.record = record;
  game.__mechaFilm = { original };
  return 'mecha driver: in place';
})();
