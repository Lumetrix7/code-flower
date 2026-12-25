(() => {
  'use strict';

  const TAU = Math.PI * 2;
  const MAX_POINTS = 68000;
  const DEPTH_BANDS = 40;
  const CELL_SIZE = 20;
  const SHADE_STEPS = 8;
  const GLYPH_VARIANTS = 4;
  const ASSEMBLE_WAVE_SEC = 3.4;
  const ASSEMBLE_DUR_SEC = 1.65;
  const ASSEMBLE_END_SEC = ASSEMBLE_WAVE_SEC + ASSEMBLE_DUR_SEC + 0.65;

  // ---------------------------------------------------------------------------
  // Deterministic PRNG
  // ---------------------------------------------------------------------------
  let rngSeed = 91473;
  function rand() {
    rngSeed = (Math.imul(rngSeed, 1664525) + 1013904223) >>> 0;
    return rngSeed / 4294967296;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(t) {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    return t * t * (3 - 2 * t);
  }

  // ---------------------------------------------------------------------------
  // Color Palettes & Code/Botanical Glyph Atlas
  // ---------------------------------------------------------------------------
  // 0: Vibrant hot-pink spray rose
  // 1: Classic bright pink spray rose
  // 2: Soft pastel-pink spray rose
  // 3: Deep rose-magenta spray rose
  // 4: Foliage & stems
  // 5: Gold satin ribbon
  // 6: Subtle pearl highlights
  // 7: Emerald-teal butterfly
  // 8: Ambient code motes
  // 9: Silvery-sage eucalyptus
  const PALETTES = [
    ['#4a0721', '#730d35', '#9e174b', '#c92463', '#eb387d', '#ff5c9b', '#ff8fbc', '#ffc4dc'],
    ['#590d2a', '#821740', '#ab2457', '#d43570', '#f24e8a', '#ff73a6', '#ffa3c6', '#ffd4e6'],
    ['#661835', '#8c264b', '#b33864', '#d64f7f', '#f06c9b', '#ff8fb7', '#ffb8d2', '#ffe0ec'],
    ['#3d051a', '#630a2b', '#8c123f', '#b51c55', '#d92b6c', '#f54989', '#ff7aad', '#ffb8d3'],
    ['#132b19', '#1d3d23', '#2a522c', '#386b35', '#4b8543', '#64a354', '#86bf6b', '#b0db8c'],
    ['#4d2a12', '#6e3f1d', '#915626', '#b57630', '#d99843', '#f0ba5e', '#ffd687', '#ffebb3'],
    ['#3c434d', '#555f6b', '#727e8c', '#919fad', '#b2c0cf', '#d0dce8', '#e8f0f7', '#ffffff'],
    ['#0b3630', '#114f46', '#186b5e', '#218a79', '#2fab96', '#48ccb5', '#73ebd4', '#b8fff0'],
    ['#273830', '#385245', '#4e705f', '#668f7a', '#82b097', '#a3cfb7', '#c8ebd7', '#ebfff3'],
    ['#183029', '#224239', '#2e574b', '#3c6e5f', '#4e8776', '#68a391', '#8ec2b2', '#bee6da']
  ];

  // Characters per shade level (from subtle dots in shadow to crisp code letters & sparkles)
  const GLYPH_SETS = [
    ['.', '·', ',', ':'],
    [':', ';', '·', 'r'],
    ['r', 'o', 's', 'e'],
    ['b', 'l', 'o', 'm'],
    ['f', 'a', 'r', 'g'],
    ['*', '+', 'o', 'e'],
    ['✦', '*', 'a', 's'],
    ['✧', '✦', '*', 'o']
  ];

  function createGlyphAtlas() {
    const atlas = document.createElement('canvas');
    atlas.width = SHADE_STEPS * GLYPH_VARIANTS * CELL_SIZE;
    atlas.height = PALETTES.length * CELL_SIZE;
    const actx = atlas.getContext('2d');
    actx.textAlign = 'center';
    actx.textBaseline = 'middle';
    actx.font = 'bold 13px "Cascadia Mono", "Consolas", monospace';

    for (let c = 0; c < PALETTES.length; c++) {
      for (let s = 0; s < SHADE_STEPS; s++) {
        actx.fillStyle = PALETTES[c][s];
        const chars = GLYPH_SETS[s];
        for (let v = 0; v < GLYPH_VARIANTS; v++) {
          const col = s * GLYPH_VARIANTS + v;
          actx.fillText(
            chars[v],
            col * CELL_SIZE + CELL_SIZE * 0.5,
            c * CELL_SIZE + CELL_SIZE * 0.5
          );
        }
      }
    }
    return atlas;
  }

  // ---------------------------------------------------------------------------
  // Structure-of-Arrays (SoA) Point Cloud
  // ---------------------------------------------------------------------------
  const px = new Float32Array(MAX_POINTS);
  const py = new Float32Array(MAX_POINTS);
  const pz = new Float32Array(MAX_POINTS);
  const pLevel = new Float32Array(MAX_POINTS);
  const pDelay = new Float32Array(MAX_POINTS);
  const pColor = new Uint8Array(MAX_POINTS);
  const pShade = new Uint8Array(MAX_POINTS);
  const pGlyph = new Uint8Array(MAX_POINTS);
  let pointCount = 0;

  function addPoint(x, y, z, color, shade01, glyphOverride) {
    if (pointCount >= MAX_POINTS) return;
    const idx = pointCount++;
    px[idx] = x;
    py[idx] = y;
    pz[idx] = z;
    pColor[idx] = color;
    const s = clamp(Math.floor(shade01 * SHADE_STEPS), 0, SHADE_STEPS - 1);
    pShade[idx] = s;
    pGlyph[idx] = glyphOverride !== undefined
      ? glyphOverride
      : Math.floor(rand() * GLYPH_VARIANTS);
    pLevel[idx] = clamp((232 - y) / 440, 0, 1);
    pDelay[idx] = rand() * 0.65;
  }

  // ---------------------------------------------------------------------------
  // 3D Math Helpers
  // ---------------------------------------------------------------------------
  function buildBasis(nx, ny, nz) {
    const len = Math.hypot(nx, ny, nz) || 1;
    const fx = nx / len;
    const fy = ny / len;
    const fz = nz / len;

    // Right vector = normalize(cross(up(0,1,0), forward))
    let rx = fz;
    let ry = 0;
    let rz = -fx;
    let rlen = Math.hypot(rx, ry, rz);
    if (rlen < 1e-4) {
      rx = 1;
      ry = 0;
      rz = 0;
      rlen = 1;
    } else {
      rx /= rlen;
      rz /= rlen;
    }

    // True up = cross(forward, right)
    const ux = fy * rz - fz * ry;
    const uy = fz * rx - fx * rz;
    const uz = fx * ry - fy * rx;

    return { fx, fy, fz, rx, ry, rz, ux, uy, uz };
  }

  function toWorld(b, lx, ly, lz) {
    return [
      b.rx * lx + b.ux * ly + b.fx * lz,
      b.ry * lx + b.uy * ly + b.fy * lz,
      b.rz * lx + b.uz * ly + b.fz * lz
    ];
  }

  // ---------------------------------------------------------------------------
  // Spray Rose Geometry Builders
  // ---------------------------------------------------------------------------
  /**
   * Builds a compact, deeply-cupped globular spray rose (like Misty Bubbles / Bombastic):
   * rounded outer bowl curving inward at the rim, with tightly-packed spiral petals inside.
   */
  function addSprayRoseBloom(cx, cy, cz, r, nx, ny, nz, color, openness) {
    const basis = buildBasis(nx, ny, nz);

    // 1. Rounded green calyx & 5 small sepals hugging the base
    const calyxRows = 6;
    for (let i = 0; i <= calyxRows; i++) {
      const u = i / calyxRows;
      const rad = r * (0.18 + 0.50 * Math.sin(u * Math.PI * 0.5));
      const cols = 16;
      for (let j = 0; j < cols; j++) {
        const a = (j * TAU) / cols;
        const w = toWorld(basis, rad * Math.cos(a), rad * Math.sin(a), -r * 0.25 + r * 0.34 * u);
        addPoint(cx + w[0], cy + w[1], cz + w[2], u > 0.78 ? color : 4, 0.30 + 0.20 * u);
      }
    }

    // 2. Deeply-cupped globular petal layers (outer bowl -> tight spiral center)
    const layers = 4;
    const petalCounts = [6, 5, 4, 3];

    for (let layer = 0; layer < layers; layer++) {
      const layerFrac = layer / (layers - 1); // 0 = outer cup, 1 = inner cup
      const R = r * (1 - layerFrac * 0.58) * (0.90 + 0.10 * openness);
      const count = petalCounts[layer];

      for (let j = 0; j < count; j++) {
        const angle = (TAU * j) / count + layer * 1.05 + (rand() - 0.5) * 0.10;
        const rows = Math.max(4, Math.round(R / 2.3));

        for (let k = 1; k <= rows; k++) {
          const u = k / rows; // 0 = base, 1 = top rim of cup
          const width = (0.34 + 0.72 * Math.sin(Math.PI * u * 0.85)) * (Math.PI / count) * 1.24;
          const cols = Math.max(3, Math.round((R * width * u) / 1.9));

          for (let m = 0; m <= cols; m++) {
            const v = (2 * m) / cols - 1;
            const t = angle + v * width + u * 0.26;

            // Globular cup: swells in the middle and tucks slightly inward at the top rim
            const cupProfile = Math.sin(u * Math.PI * 0.68);
            const rad = R * (0.26 + 0.74 * cupProfile) * (1 - 0.12 * v * v);

            const lx = rad * Math.cos(t);
            const ly = rad * Math.sin(t);
            const lz = r * (0.05 + layerFrac * 0.22) + R * 0.96 * Math.sin(u * Math.PI * 0.52);

            const w = toWorld(basis, lx, ly, lz);

            // Deep shadow inside the cup, bright pink highlight along the top curled rim
            const rimGlow = Math.pow(u, 2.8) * 0.56;
            const light = 0.10 + layerFrac * 0.08 + rimGlow + (1 - Math.abs(v)) * 0.06 + (rand() - 0.5) * 0.06;

            addPoint(cx + w[0], cy + w[1], cz + w[2], color, light);
          }
        }
      }
    }

    // 3. Tightly-wound spiral rose heart inside the cup
    const corePoints = Math.round(r * 4.8);
    for (let i = 0; i < corePoints; i++) {
      const t = i / (corePoints - 1);
      const a = t * TAU * 3.1;
      const rad = r * (0.02 + 0.24 * t);
      const lz = r * (0.78 - 0.14 * t);
      const w = toWorld(basis, rad * Math.cos(a), rad * Math.sin(a), lz);
      addPoint(cx + w[0], cy + w[1], cz + w[2], color, 0.24 + 0.64 * t);
    }
  }

  /**
   * Builds a closed or half-open spray rosebud oriented along (nx, ny, nz).
   */
  function addRoseBud(cx, cy, cz, r, nx, ny, nz, color) {
    const basis = buildBasis(nx, ny, nz);
    const rows = 11;
    for (let i = 0; i <= rows; i++) {
      const u = i / rows;
      const rad = r * 0.56 * Math.sin(Math.PI * Math.pow(u, 0.72)) * (0.8 + 0.35 * (1 - u));
      const cols = 14;
      for (let j = 0; j < cols; j++) {
        const a = (j * TAU) / cols + u * 1.4;
        const w = toWorld(basis, rad * Math.cos(a), rad * Math.sin(a), r * 1.45 * u);
        const isSepal = u < 0.28 || (u < 0.52 && j % 3 === 0);
        addPoint(
          cx + w[0],
          cy + w[1],
          cz + w[2],
          isSepal ? 4 : color,
          0.32 + 0.45 * u + 0.12 * Math.cos(a * 3)
        );
      }
    }
  }

  /**
   * Draws a curved green stem segment between two 3D points, optionally with a compound rose leaf.
   */
  function addStemSegment(x0, y0, z0, x1, y1, z1, steps, bend, addLeaves) {
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const arch = Math.sin(t * Math.PI) * bend;
      const x = x0 + (x1 - x0) * t + arch;
      const y = y0 + (y1 - y0) * t;
      const z = z0 + (z1 - z0) * t + arch * 0.4;
      addPoint(x, y, z, 4, 0.36 + 0.22 * t + rand() * 0.15);
      if (i % 2 === 0) {
        addPoint(x + 1.2, y, z + 0.9, 4, 0.48 + rand() * 0.2);
      }

      if (addLeaves && (i === Math.floor(steps * 0.42) || i === Math.floor(steps * 0.68))) {
        const side = i < steps * 0.55 ? -1 : 1;
        addRoseLeafCluster(x, y, z, side);
      }
    }
  }

  /**
   * Adds a 3-leaflet rose leaf sprig at (ox, oy, oz).
   */
  function addRoseLeafCluster(ox, oy, oz, side) {
    const baseAngle = side > 0 ? -0.45 : Math.PI + 0.45;
    const leaflets = [
      { ang: baseAngle, len: 24, wide: 7.5, dx: 0, dy: 0 },
      { ang: baseAngle + side * 0.55, len: 16, wide: 5.5, dx: side * 8, dy: -4 },
      { ang: baseAngle - side * 0.55, len: 16, wide: 5.5, dx: side * 8, dy: 4 }
    ];

    for (const lf of leaflets) {
      const ca = Math.cos(lf.ang);
      const sa = Math.sin(lf.ang);
      const rows = 9;
      for (let n = 1; n <= rows; n++) {
        const u = n / rows;
        const w = lf.wide * Math.sin(Math.PI * Math.pow(u, 0.78));
        for (let m = -2; m <= 2; m++) {
          const v = m / 2;
          const lx = lf.len * u;
          const ly = w * v;
          const x = ox + lf.dx + lx * ca - ly * sa;
          const y = oy + lf.dy + lx * sa + ly * ca;
          const z = oz + 4.5 * Math.sin(Math.PI * u) * (1 - v * v);
          const shade = 0.34 + 0.24 * (1 - Math.abs(v)) + 0.20 * u;
          addPoint(x, y, z, 4, shade);
        }
      }
    }
  }

  /**
   * Builds a multi-headed spray rose branch:
   * 1 main stem rising to a fork, then 3-4 pedicels with clustered blooms & buds.
   */
  function addSprayBranch(forkX, forkY, forkZ, dirX, dirY, dirZ, color, scale) {
    const baseX = (rand() - 0.5) * 20;
    const baseY = 204 + rand() * 10;
    const baseZ = (rand() - 0.5) * 18;

    addStemSegment(baseX, baseY, baseZ, forkX, forkY, forkZ, 52, (rand() - 0.5) * 10, true);

    // 3 compact cupped blooms + 1 bud tightly clustered around the fork
    const heads = [
      { ox: 0, oy: -18 * scale, oz: 0, r: 20 * scale, open: 0.95, isBud: false },
      { ox: -17 * scale, oy: -9 * scale, oz: 12 * scale, r: 17 * scale, open: 0.80, isBud: false },
      { ox: 17 * scale, oy: -8 * scale, oz: -11 * scale, r: 16 * scale, open: 0.72, isBud: false },
      { ox: (rand() - 0.5) * 18, oy: -23 * scale, oz: (rand() > 0.5 ? 12 : -12), r: 9 * scale, open: 0.3, isBud: true }
    ];

    for (const h of heads) {
      const hx = forkX + h.ox;
      const hy = forkY + h.oy;
      const hz = forkZ + h.oz;
      addStemSegment(forkX, forkY, forkZ, hx, hy, hz, 14, 2.5, false);

      // Normal points gently outward from bouquet center & upward
      const nx = dirX + h.ox * 0.015;
      const ny = dirY - 0.25;
      const nz = dirZ + h.oz * 0.015;

      if (h.isBud) {
        addRoseBud(hx, hy, hz, h.r, nx, ny, nz, color);
      } else {
        addSprayRoseBloom(hx, hy, hz, h.r, nx, ny, nz, color, h.open);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Silvery-Sage Eucalyptus Stems (Stacked Coin-Shaped Leaves from Photo)
  // ---------------------------------------------------------------------------
  function addEucalyptusStem(x0, y0, z0, x1, y1, z1, leafPairs) {
    for (let i = 0; i <= leafPairs; i++) {
      const t = i / leafPairs;
      const x = x0 + (x1 - x0) * t;
      const y = y0 + (y1 - y0) * t;
      const z = z0 + (z1 - z0) * t;
      addPoint(x, y, z, 9, 0.32 + 0.25 * t);

      if (i > 1) {
        const pairAngle = i * 1.1;
        const ca = Math.cos(pairAngle);
        const sa = Math.sin(pairAngle);
        const leafR = 5.5 + 2.2 * Math.sin(t * Math.PI);
        for (const side of [-1, 1]) {
          const lxCenter = x + side * leafR * 0.85 * ca;
          const lyCenter = y - 1.5;
          const lzCenter = z + side * leafR * 0.85 * sa;
          for (let r = 0.35; r <= 1; r += 0.32) {
            const rad = leafR * r;
            for (let a = 0; a < 8; a++) {
              const ang = (a * TAU) / 8;
              addPoint(
                lxCenter + rad * Math.cos(ang) * 0.9,
                lyCenter + rad * Math.sin(ang) * 0.55,
                lzCenter + rad * Math.sin(ang) * 0.65,
                9,
                0.38 + 0.42 * r
              );
            }
          }
        }
      }
    }
  }

  function addFoliageHalo() {
    // Tall silvery-sage eucalyptus stems poking between and around the spray roses
    const outerSprigs = 14;
    for (let i = 0; i < outerSprigs; i++) {
      const a = (TAU * i) / outerSprigs + 0.2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      addEucalyptusStem(
        62 * ca,
        20,
        54 * sa,
        (124 + (i % 2) * 16) * ca,
        -68 - (i % 3) * 24,
        (106 + (i % 2) * 14) * sa,
        12
      );
    }

    // Inner eucalyptus sprigs rising through the middle of the dome
    for (let i = 0; i < 6; i++) {
      const a = (TAU * i) / 6 + 0.52;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      addEucalyptusStem(
        20 * ca,
        -25,
        18 * sa,
        (68 + (i % 2) * 12) * ca,
        -138 - (i % 2) * 16,
        (58 + (i % 2) * 10) * sa,
        10
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Bouquet Wrap / Gathered Stems & Golden Satin Bow
  // ---------------------------------------------------------------------------
  function addBouquetWrapAndBow() {
    const waistY = 148;

    // Flared stem/wrap bundle from upper stems down through the waist to the cut ends
    const strands = 46;
    for (let s = 0; s < strands; s++) {
      const a = (TAU * s) / strands;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      for (let i = 0; i <= 42; i++) {
        const t = i / 42; // 0 = top under blooms, 1 = bottom flared ends
        const y = 62 + t * 165;
        // Narrowest at waistY (t ≈ 0.52), wider at top and flared at bottom
        const waistDist = (y - waistY) / 85;
        const radius = 17 + 44 * waistDist * waistDist + (t > 0.52 ? 12 * (t - 0.52) : 0);
        const jitter = (rand() - 0.5) * 3;
        const x = (radius + jitter) * ca;
        const z = (radius + jitter) * sa * 0.85;
        const isWrapHighlight = s % 3 === 0;
        addPoint(x, y, z, isWrapHighlight ? 5 : 4, 0.25 + 0.35 * (1 - Math.abs(sa)) + rand() * 0.15);
      }
    }

    // Golden Satin Bow at waistY
    const knotY = waistY;
    for (const side of [-1, 1]) {
      // Sculpted bow loops
      for (let i = 0; i <= 110; i++) {
        const t = (i / 110) * TAU;
        const x = side * (6 + 54 * (1 - Math.cos(t)) * 0.5);
        const y = knotY - 14 * Math.sin(t) - 6 * (1 - Math.cos(t)) * 0.5;
        const z = 19 + 13 * Math.sin(t);
        for (let j = -4; j <= 4; j++) {
          const v = j / 4;
          addPoint(
            x,
            y + v * 6.5,
            z + v * 2.2,
            5,
            0.46 + 0.24 * Math.sin(t) + 0.18 * (1 - Math.abs(v))
          );
        }
      }

      // Flowing ribbon tails with V-notched ends
      for (let i = 0; i <= 62; i++) {
        const t = i / 62;
        const x = side * (4 + 25 * t + 7 * Math.sin(t * Math.PI));
        const y = knotY + 72 * t;
        const z = 20 + 9 * Math.sin(t * Math.PI);
        for (let j = -4; j <= 4; j++) {
          const v = j / 4;
          if (t > 0.90 && Math.abs(v) < (t - 0.90) * 6.5) continue;
          addPoint(
            x + v * 6.5,
            y,
            z + v * 2,
            5,
            0.45 + 0.24 * (1 - v * v) + 0.12 * Math.cos(t * 10)
          );
        }
      }
    }

    // Central bow knot
    for (let i = 0; i < 180; i++) {
      const a = rand() * TAU;
      const b = Math.acos(2 * rand() - 1);
      addPoint(
        11 * Math.sin(b) * Math.cos(a),
        knotY + 8 * Math.cos(b),
        26 + 8 * Math.sin(b) * Math.sin(a),
        5,
        0.52 + rand() * 0.42
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Animated Emerald-Teal Butterfly (Flapping Wings & Flight Path)
  // ---------------------------------------------------------------------------
  const BUTTERFLY_MAX = 1100;
  const bLx = new Float32Array(BUTTERFLY_MAX);
  const bLy = new Float32Array(BUTTERFLY_MAX);
  const bLz = new Float32Array(BUTTERFLY_MAX);
  const bSide = new Int8Array(BUTTERFLY_MAX);
  let butterflyCount = 0;

  function addButterflyPoint(lx, ly, lz, side, shade01) {
    if (butterflyCount >= BUTTERFLY_MAX || pointCount + butterflyCount >= MAX_POINTS) return;
    const bi = butterflyCount++;
    bLx[bi] = lx;
    bLy[bi] = ly;
    bLz[bi] = lz;
    bSide[bi] = side;

    // Store shared atlas attributes right after static bouquet points later
    bShadeTemp[bi] = clamp(Math.floor(shade01 * SHADE_STEPS), 0, SHADE_STEPS - 1);
    bGlyphTemp[bi] = Math.floor(rand() * GLYPH_VARIANTS);
  }

  const bShadeTemp = new Uint8Array(BUTTERFLY_MAX);
  const bGlyphTemp = new Uint8Array(BUTTERFLY_MAX);

  function buildButterfly() {
    for (const side of [-1, 1]) {
      // Forewing (upper) + Hindwing (lower)
      for (let r = 1; r <= 18; r++) {
        const u = r / 18;
        for (let aStep = -12; aStep <= 10; aStep++) {
          const ang = (aStep / 12) * 1.15;
          const isUpper = ang > -0.25;
          const maxLen = isUpper ? 34 : 24;
          const wingShape = isUpper
            ? 0.55 + 0.45 * Math.cos((ang - 0.45) * 1.5)
            : 0.50 + 0.40 * Math.cos((ang + 0.7) * 1.8);
          const dist = u * maxLen * wingShape;

          const lx = side * (2.5 + dist * Math.cos(ang));
          const ly = -dist * Math.sin(ang);
          const lz = dist * 0.14;
          const rim = u > 0.84 ? 0.35 : 0;
          addButterflyPoint(lx, ly, lz, side, 0.28 + 0.42 * u + rim);
        }
      }
    }

    // Body & antennae
    for (let i = -8; i <= 8; i++) {
      addButterflyPoint(0, i * 1.8, 0, 0, 0.65);
    }
    for (const side of [-1, 1]) {
      for (let k = 1; k <= 6; k++) {
        const t = k / 6;
        addButterflyPoint(side * (2 + 7 * t), -14 - 11 * t, 3 * t, 0, 0.75);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Ambient Floating Words & Sparkles
  // ---------------------------------------------------------------------------
  function addAmbientMotes() {
    const words = ['bloom', 'flora', 'rose', 'gold', 'love'];
    for (let i = 0; i < 18; i++) {
      const a = (TAU * i) / 18 + rand() * 0.3;
      const dist = 165 + rand() * 75;
      const wx = dist * Math.cos(a);
      const wy = (rand() - 0.52) * 340;
      const wz = dist * Math.sin(a);
      const word = words[i % words.length];
      for (let c = 0; c < word.length; c++) {
        addPoint(wx + c * 6, wy, wz, 8, 0.45 + rand() * 0.45, undefined);
      }
    }
    for (let i = 0; i < 70; i++) {
      const a = rand() * TAU;
      const dist = 155 + rand() * 95;
      addPoint(
        dist * Math.cos(a),
        (rand() - 0.5) * 390,
        dist * Math.sin(a),
        8,
        0.3 + rand() * 0.65,
        0
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Assemble Full Spray Rose Bouquet
  // ---------------------------------------------------------------------------
  function buildBouquet() {
    // Center crown spray
    addSprayBranch(0, -126, 4, 0, -1, 0.25, 1, 1.05);

    // Upper dome ring (4 sprays)
    for (let i = 0; i < 4; i++) {
      const a = (TAU * i) / 4 + 0.42;
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      addSprayBranch(56 * dx, -88 + 8 * Math.cos(a * 2), 48 * dz, dx * 0.7, -0.85, dz * 0.7, (i + 1) % 4, 0.96);
    }

    // Main outer dome ring (5 lush sprays)
    for (let i = 0; i < 5; i++) {
      const a = (TAU * i) / 5 + 0.12;
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      addSprayBranch(88 * dx, -28 + 10 * Math.sin(a * 2), 74 * dz, dx, -0.35, dz, i % 4, 0.94);
    }

    // Lower front & side accent sprays (3 sprays)
    for (let i = 0; i < 3; i++) {
      const a = (TAU * i) / 3 + 0.85;
      const dx = Math.cos(a);
      const dz = Math.sin(a);
      addSprayBranch(66 * dx, 24, 58 * dz, dx, -0.1, dz, (i + 2) % 4, 0.86);
    }

    addFoliageHalo();
    addBouquetWrapAndBow();
    buildButterfly();
    addAmbientMotes();
  }

  // ---------------------------------------------------------------------------
  // Renderer (Zero-Allocation Depth Buckets & Fast Post-Assembly Path)
  // ---------------------------------------------------------------------------
  const canvas = document.getElementById('bouquet-canvas');
  const ctx = canvas.getContext('2d', { alpha: true });
  const stage = canvas.parentElement;
  const replayBtn = document.getElementById('replay-btn');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  const atlas = createGlyphAtlas();
  buildBouquet();

  // Copy butterfly atlas attributes into the tail of pColor/pShade/pGlyph
  const totalCount = pointCount + butterflyCount;
  for (let j = 0; j < butterflyCount; j++) {
    const idx = pointCount + j;
    pColor[idx] = 7;
    pShade[idx] = bShadeTemp[j];
    pGlyph[idx] = bGlyphTemp[j];
  }

  // Preallocated per-frame projection buffers
  const screenX = new Float32Array(totalCount);
  const screenY = new Float32Array(totalCount);
  const screenSize = new Float32Array(totalCount);
  const screenAlphaStep = new Uint8Array(totalCount);
  const bandHead = new Int32Array(DEPTH_BANDS);
  const nextInBand = new Int32Array(totalCount);

  let width = 0;
  let height = 0;
  let dpr = 1;
  let scale = 1;
  let animStart = performance.now();
  let rafId = 0;

  // Gentle interactive pointer tilt
  let targetTiltX = 0;
  let targetTiltY = 0;
  let tiltX = 0;
  let tiltY = 0;

  stage.addEventListener('pointermove', (e) => {
    if (!width || !height) return;
    const rect = stage.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    targetTiltY = clamp(nx * 0.45, -0.45, 0.45);
    targetTiltX = clamp(-ny * 0.25, -0.25, 0.25);
  });

  stage.addEventListener('pointerleave', () => {
    targetTiltX = 0;
    targetTiltY = 0;
  });

  function resize() {
    const rect = stage.getBoundingClientRect();
    width = rect.width;
    height = rect.height;
    dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    scale = Math.min(width / 460, height / 490);
    if (reducedMotion.matches) render(performance.now());
  }

  function render(now) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!width || !height) return;

    // Smoothly interpolate interactive tilt
    tiltX += (targetTiltX - tiltX) * 0.08;
    tiltY += (targetTiltY - tiltY) * 0.08;

    const elapsed = (now - animStart) * 0.001;
    const isAssembled = reducedMotion.matches || elapsed >= ASSEMBLE_END_SEC;

    const autoYaw = reducedMotion.matches ? 0 : Math.max(0, elapsed - 5.2) * 0.24;
    const yaw = autoYaw + tiltY;
    const pitch = (reducedMotion.matches ? 0 : 0.16 * Math.sin(autoYaw * 0.8)) + tiltX;

    const ca = Math.cos(yaw);
    const sa = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    const unit = scale * 1.12;
    const baseSize = clamp(8.5 * unit, 5.2, 12.5);
    const halfW = width * 0.5;
    const halfH = height * 0.5;

    bandHead.fill(-1);

    for (let i = 0; i < pointCount; i++) {
      let x = px[i];
      let y = py[i];
      let z = pz[i];
      let alphaStep = 20;

      if (!isAssembled) {
        const t = smoothstep((elapsed - pLevel[i] * ASSEMBLE_WAVE_SEC - pDelay[i]) / ASSEMBLE_DUR_SEC);
        if (t <= 0) continue;

        const invT = 1 - t;
        const turn = invT * Math.PI * 1.5;
        const ct = Math.cos(turn);
        const st = Math.sin(turn);
        const nx = x * ct - z * st;
        const nz = x * st + z * ct;
        x = nx;
        z = nz;
        y = y + invT * clamp(215 - y, 0, 16);
        alphaStep = Math.min(20, Math.max(1, Math.round(t * 60)));
      }

      const ry = y * cp - z * sp;
      const zz = y * sp + z * cp;
      const rx = x * ca + zz * sa;
      const rz = -x * sa + zz * ca;

      const persp = 860 / (860 + (rz < -550 ? -550 : rz));
      const sx = halfW + rx * unit * persp;
      const sy = halfH + (ry - 16) * unit * persp;

      if (sx < -16 || sx > width + 16 || sy < -16 || sy > height + 16) continue;

      screenX[i] = sx;
      screenY[i] = sy;
      screenSize[i] = baseSize * persp;
      screenAlphaStep[i] = alphaStep;

      const band = clamp(Math.floor(((rz + 245) / 490) * DEPTH_BANDS), 0, DEPTH_BANDS - 1);
      nextInBand[i] = bandHead[band];
      bandHead[band] = i;
    }

    // Animated butterfly orbiting 360 degrees around the entire bouquet
    const bAlphaT = reducedMotion.matches ? 1 : smoothstep((elapsed - 2.4) / 1.4);
    if (bAlphaT > 0) {
      const flyT = reducedMotion.matches ? 0 : Math.max(0, elapsed - 2.4);
      const orbitAngle = flyT * 0.92 + 2.1;
      const orbitRadius = 154 + Math.sin(flyT * 1.8) * 14;
      const bx = Math.cos(orbitAngle) * orbitRadius;
      const bz = Math.sin(orbitAngle) * orbitRadius;
      const by = -68 + Math.sin(flyT * 1.6) * 52;

      const wingAngle = reducedMotion.matches ? 0.35 : 0.25 + Math.sin(flyT * 11.0) * 0.74;
      const cWing = Math.cos(wingAngle);
      const sWing = Math.sin(wingAngle);

      const bankYaw = -orbitAngle;
      const bankPitch = -Math.PI * 0.36 + Math.sin(flyT * 1.6) * 0.14;
      const cby = Math.cos(bankYaw);
      const sby = Math.sin(bankYaw);
      const cbp = Math.cos(bankPitch);
      const sbp = Math.sin(bankPitch);
      const bAlphaStep = bAlphaT >= 1 ? 20 : Math.min(20, Math.max(1, Math.round(bAlphaT * 20)));

      for (let j = 0; j < butterflyCount; j++) {
        let lx = bLx[j];
        const ly = bLy[j];
        let lz = bLz[j];
        const side = bSide[j];

        if (side !== 0) {
          const sf = side * sWing;
          const wx = lx * cWing - lz * sf;
          const wz = lx * sf + lz * cWing;
          lx = wx;
          lz = wz;
        }

        // Orient butterfly along its flight heading & pitch
        const by1 = ly * cbp - lz * sbp;
        const bz1 = ly * sbp + lz * cbp;
        const bx2 = bx + lx * cby + bz1 * sby;
        const bz2 = bz - lx * sby + bz1 * cby;
        const by2 = by + by1;

        // Apply camera rotation
        const ry = by2 * cp - bz2 * sp;
        const zz = by2 * sp + bz2 * cp;
        const rx = bx2 * ca + zz * sa;
        const rz = -bx2 * sa + zz * ca;

        const persp = 860 / (860 + (rz < -550 ? -550 : rz));
        const sx = halfW + rx * unit * persp;
        const sy = halfH + (ry - 16) * unit * persp;
        if (sx < -16 || sx > width + 16 || sy < -16 || sy > height + 16) continue;

        const idx = pointCount + j;
        screenX[idx] = sx;
        screenY[idx] = sy;
        screenSize[idx] = baseSize * persp;
        screenAlphaStep[idx] = bAlphaStep;

        const band = clamp(Math.floor(((rz + 245) / 490) * DEPTH_BANDS), 0, DEPTH_BANDS - 1);
        nextInBand[idx] = bandHead[band];
        bandHead[band] = idx;
      }
    }

    let lastAlphaStep = -1;
    for (let b = DEPTH_BANDS - 1; b >= 0; b--) {
      let idx = bandHead[b];
      while (idx !== -1) {
        const aStep = screenAlphaStep[idx];
        if (aStep !== lastAlphaStep) {
          ctx.globalAlpha = aStep * 0.05;
          lastAlphaStep = aStep;
        }
        const s = screenSize[idx];
        const halfS = s * 0.5;
        const col = pShade[idx] * GLYPH_VARIANTS + pGlyph[idx];
        ctx.drawImage(
          atlas,
          col * CELL_SIZE,
          pColor[idx] * CELL_SIZE,
          CELL_SIZE,
          CELL_SIZE,
          screenX[idx] - halfS,
          screenY[idx] - halfS,
          s,
          s
        );
        idx = nextInBand[idx];
      }
    }
    ctx.globalAlpha = 1;
  }

  function tick(now) {
    render(now);
    if (!reducedMotion.matches) {
      rafId = requestAnimationFrame(tick);
    }
  }

  replayBtn.addEventListener('click', () => {
    animStart = performance.now();
    if (reducedMotion.matches) render(animStart);
  });

  const cardBtn = document.getElementById('card-btn');
  const cardModal = document.getElementById('card-modal');
  const cardClose = document.getElementById('card-close');

  function setCardOpen(open) {
    cardModal.hidden = !open;
    cardModal.setAttribute('aria-hidden', String(!open));
    if (open) cardClose.focus();
  }

  if (cardBtn && cardModal && cardClose) {
    cardBtn.addEventListener('click', () => setCardOpen(true));
    cardClose.addEventListener('click', () => setCardOpen(false));
    cardModal.addEventListener('click', (e) => {
      if (e.target === cardModal) setCardOpen(false);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !cardModal.hidden) setCardOpen(false);
    });
  }

  new ResizeObserver(resize).observe(stage);
  reducedMotion.addEventListener('change', () => {
    cancelAnimationFrame(rafId);
    animStart = performance.now();
    if (reducedMotion.matches) {
      render(animStart);
    } else {
      rafId = requestAnimationFrame(tick);
    }
  });

  resize();
  if (!reducedMotion.matches) {
    rafId = requestAnimationFrame(tick);
  }
})();
