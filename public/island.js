// Isometric voxel island for the hero, drawn on a canvas.
(function () {
  const canvas = document.getElementById('island');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  function rng(seed) {
    return function () {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // [top, left (+y side), right (+x side)]
  const PAL = {
    grass: ['#9cbf7e', '#7a9a62', '#66844f'],
    grass2: ['#91b673', '#71925a', '#5f7d49'],
    stone: ['#7d87a6', '#636d8c', '#535c78'],
    stone2: ['#727c9c', '#5a6483', '#4b5470'],
    deep: ['#5f6989', '#4b5474', '#3f4764'],
    wood: ['#c79a6a', '#a3784b', '#8a633c'],
    roof: ['#454e68', '#353d55', '#2b3247'],
    chimney: ['#8b93ab', '#6f7791', '#5d657d'],
    log: ['#7a5636', '#6b4a2e', '#5a3e26'],
    leaf: ['#4f8059', '#3f6a49', '#34593d'],
    leaf2: ['#5b8e63', '#4a7852', '#3c6443'],
    water: ['#86bbff', '#669deb', '#5288d6'],
    fall: ['#b4d8ff', '#8fc0f8', '#76aaec'],
    path: ['#b8ad93', '#958b73', '#7f765f'],
  };

  function buildIsland() {
    const r = rng(7);
    const list = [];
    const add = (x, y, z, type, faces) => list.push({ x, y, z, type, faces: faces || {} });
    const layers = [[0, 5.3], [-1, 5.0], [-2, 4.3], [-3, 3.4], [-4, 2.4], [-5, 1.4]];
    const water = new Set(['7,6', '8,6', '9,6', '10,6', '8,5']);
    for (const [z, rad] of layers) {
      for (let x = 0; x <= 10; x++) {
        for (let y = 0; y <= 10; y++) {
          const d = Math.hypot(x - 5, y - 5) + (r() - 0.5) * 0.6;
          if (d > rad) continue;
          if (z === 0) add(x, y, z, water.has(x + ',' + y) ? 'water' : (r() < 0.3 ? 'grass2' : 'grass'));
          else add(x, y, z, z <= -3 ? 'deep' : (r() < 0.35 ? 'stone2' : 'stone'));
        }
      }
    }
    // Waterfall pouring off the +x edge
    for (let z = 0; z >= -7; z--) add(11, 6, z, 'fall');
    // Path from the door
    add(6, 5, 0, 'path');
    add(7, 4, 0, 'path');

    // House: 3x3 walls, two high, with a gable roof
    for (let x = 3; x <= 5; x++) {
      for (let y = 4; y <= 6; y++) {
        for (let z = 1; z <= 2; z++) add(x, y, z, 'wood');
        add(x, y, 3, 'roof');
      }
      add(x, 5, 4, 'roof');
    }
    add(3, 4, 4, 'chimney');
    add(3, 4, 5, 'chimney');
    const lit = '#f6cf73';
    const setFace = (x, y, z, face, color) => {
      const b = list.find((k) => k.x === x && k.y === y && k.z === z);
      if (b) b.faces[face] = color;
    };
    setFace(4, 6, 2, 'left', lit);
    setFace(3, 6, 1, 'left', lit);
    setFace(5, 5, 1, 'right', '#4a3220');
    setFace(5, 5, 2, 'right', '#5a3e26');
    setFace(5, 4, 2, 'right', lit);

    // Trees
    for (const [tx, ty, h] of [[2, 2, 2], [7, 2, 3], [1, 7, 2], [8, 8, 2], [6, 9, 1]]) {
      for (let z = 1; z <= h; z++) add(tx, ty, z, 'log');
      const top = h + 1;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (dx && dy && r() < 0.6) continue;
          add(tx + dx, ty + dy, top, r() < 0.5 ? 'leaf' : 'leaf2');
        }
      }
      add(tx, ty, top + 1, 'leaf2');
      add(tx + 1, ty, top + 1, 'leaf');
      add(tx, ty + 1, top + 1, 'leaf');
      add(tx, ty, top + 2, 'leaf2');
    }
    return dedupe(list);
  }

  function buildIslet(seed) {
    const r = rng(seed);
    const list = [];
    for (let x = 0; x <= 2; x++) {
      for (let y = 0; y <= 2; y++) {
        if ((x === 2 || y === 2) && r() < 0.5) continue;
        list.push({ x, y, z: 0, type: 'grass', faces: {} });
        if (x < 2 && y < 2) list.push({ x, y, z: -1, type: 'stone', faces: {} });
      }
    }
    list.push({ x: 0, y: 0, z: -2, type: 'deep', faces: {} });
    return dedupe(list);
  }

  // Later blocks win when two share a cell, then sort back-to-front.
  function dedupe(list) {
    const map = new Map();
    for (const b of list) map.set(b.x + ',' + b.y + ',' + b.z, b);
    return [...map.values()].sort((a, b) => (a.x + a.y + a.z) - (b.x + b.y + b.z) || a.z - b.z);
  }

  const island = buildIsland();
  const islets = [buildIslet(3), buildIslet(11)];

  function poly(points, color) {
    ctx.beginPath();
    ctx.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.6;
    ctx.fill();
    ctx.stroke();
  }

  function drawBlocks(list, ox, oy, T) {
    const hw = T / 2, hh = T / 4, H = T / 2;
    for (const b of list) {
      const pal = PAL[b.type];
      const sx = ox + (b.x - b.y) * hw;
      const sy = oy + (b.x + b.y) * hh - (b.z + 1) * H;
      ctx.globalAlpha = b.type === 'fall' ? 0.9 : 1;
      poly([sx, sy, sx + hw, sy + hh, sx, sy + 2 * hh, sx - hw, sy + hh], b.faces.top || pal[0]);
      poly([sx - hw, sy + hh, sx, sy + 2 * hh, sx, sy + 2 * hh + H, sx - hw, sy + hh + H], b.faces.left || pal[1]);
      poly([sx, sy + 2 * hh, sx + hw, sy + hh, sx + hw, sy + hh + H, sx, sy + 2 * hh + H], b.faces.right || pal[2]);
      // Grass blocks get a green lip over the stone below
      if (b.type === 'grass' || b.type === 'grass2') {
        const lip = H * 0.28;
        poly([sx - hw, sy + hh, sx, sy + 2 * hh, sx, sy + 2 * hh + lip, sx - hw, sy + hh + lip], pal[1]);
        poly([sx, sy + 2 * hh, sx + hw, sy + hh, sx + hw, sy + hh + lip, sx, sy + 2 * hh + lip], pal[2]);
      }
    }
    ctx.globalAlpha = 1;
  }

  const clouds = [
    { x: 0.12, y: 0.12, w: 9, speed: 0.006 },
    { x: 0.55, y: 0.07, w: 6, speed: 0.004 },
    { x: 0.78, y: 0.2, w: 7, speed: 0.005 },
    { x: 0.3, y: 0.26, w: 4, speed: 0.008 },
  ];
  const stars = Array.from({ length: 14 }, (_, i) => {
    const r = rng(100 + i);
    return [r(), r() * 0.3];
  });

  function draw(t) {
    const w = canvas.width, h = canvas.height;
    const px = Math.max(2, Math.round(w / 140)); // background pixel size

    // Sky
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#7f97ea');
    sky.addColorStop(0.55, '#6884e2');
    sky.addColorStop(1, '#4762c4');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    ctx.fillStyle = 'rgba(255,255,255,.75)';
    for (const [sx, sy] of stars) ctx.fillRect(Math.round(sx * w / px) * px, Math.round(sy * h / px) * px, px, px);

    // Moon
    const mx = Math.round(w * 0.86 / px) * px, my = Math.round(h * 0.09 / px) * px;
    ctx.fillStyle = '#eef1fc';
    ctx.fillRect(mx, my, px * 6, px * 6);
    ctx.fillStyle = '#cfd6f2';
    ctx.fillRect(mx + px, my + px * 3, px * 2, px);
    ctx.fillRect(mx + px * 4, my + px, px, px * 2);

    // Far mountains and sea
    const horizon = Math.round(h * 0.6 / px) * px;
    ctx.fillStyle = '#7189df';
    for (let x = 0, i = 0; x < w; x += px * 4, i++) {
      const hgt = (Math.sin(i * 0.55) + Math.sin(i * 0.23 + 1) + 2.2) * px * 3;
      ctx.fillRect(x, horizon - Math.round(hgt / px) * px, px * 4, Math.round(hgt / px) * px);
    }
    ctx.fillStyle = '#4d69cc';
    ctx.fillRect(0, horizon, w, h - horizon);
    ctx.fillStyle = '#5a76d6';
    for (let y = horizon + px * 3, i = 0; y < h; y += px * 5, i++) {
      const off = ((t / 90 + i * 37) % (w / 3));
      for (let x = -w / 3 + off; x < w; x += w / 3) ctx.fillRect(Math.round(x / px) * px, y, px * (8 + (i % 3) * 4), px);
    }

    // Clouds
    ctx.fillStyle = 'rgba(244,247,255,.92)';
    for (const c of clouds) {
      const cw = c.w * px * 2;
      let x = ((c.x + (t / 1000) * c.speed) % 1.2) * w - w * 0.1;
      x = Math.round(x / px) * px;
      const y = Math.round(c.y * h / px) * px;
      ctx.fillRect(x, y, cw, px * 2);
      ctx.fillRect(x + px * 2, y - px * 2, cw - px * 5, px * 2);
      ctx.fillRect(x - px * 2, y + px * 2, cw + px * 3, px * 2);
    }

    // Small islets
    const T = w / 16.5;
    const bob = reduceMotion ? 0 : Math.sin(t / 1300) * T * 0.12;
    drawBlocks(islets[0], w * 0.07, h * 0.72 - bob * 0.6, T * 0.55);
    drawBlocks(islets[1], w * 0.9, h * 0.86 + bob * 0.4, T * 0.6);

    // Main island
    drawBlocks(island, w / 2 - T * 0.3, h / 2 - T * 2.6 + bob, T);
  }

  let running = false, visible = true, raf = 0;
  function frame(t) {
    draw(t);
    if (running) raf = requestAnimationFrame(frame);
  }
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    draw(performance.now());
  }
  function update() {
    const shouldRun = visible && !reduceMotion && canvas.offsetParent !== null;
    if (shouldRun && !running) { running = true; raf = requestAnimationFrame(frame); }
    if (!shouldRun) { running = false; cancelAnimationFrame(raf); }
  }

  new ResizeObserver(resize).observe(canvas);
  new IntersectionObserver((entries) => { visible = entries[0].isIntersecting; update(); }).observe(canvas);
  window.addEventListener('hashchange', () => setTimeout(update, 0));
  resize();
  update();
})();
