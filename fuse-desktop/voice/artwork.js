// Each style draws into the same canvas. Time and amplitude come from the live voice surface.
(() => {
  'use strict';
  const { sin, cos, PI, abs, exp, max, min } = Math,
    tau = 2 * PI;
  function seed(i) {
    let a = sin(i * 127.1 + 45.3) * 49582.224;
    return a - Math.floor(a);
  }
  function gradient(c, x, y, X, Y, stops) {
    let g = c.createLinearGradient(x, y, X, Y);
    stops.forEach((color, i) => g.addColorStop(i / (stops.length - 1), color));
    return g;
  }
  function disc(c, x, y, r, color) {
    c.fillStyle = color;
    c.beginPath();
    c.arc(x, y, max(0.01, r), 0, tau);
    c.fill();
  }
  function glow(c, x, y, r, color) {
    let g = c.createRadialGradient(x, y, 0, x, y, max(1, r));
    g.addColorStop(0, color);
    g.addColorStop(1, color.slice(0, 7) + '00');
    disc(c, x, y, r, g);
  }
  function oval(c, x, y, rx, ry, rot, color, line = 1) {
    c.beginPath();
    c.ellipse(x, y, rx, ry, rot, 0, tau);
    c.lineWidth = line;
    c.strokeStyle = color;
    c.stroke();
  }
  function segment(c, x, y, X, Y, color, line = 1) {
    c.strokeStyle = color;
    c.lineWidth = line;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(X, Y);
    c.stroke();
  }

  function draw(c, w, h, style, t, amp) {
    const cx = w / 2,
      cy = h / 2,
      r = min(w, h) * (0.382 + 0.028 * amp);
    t += 1.25;
    const pulse = 0.55 + 0.28 * sin(2.9 * t) + 0.14 * cos(6 * t);
    const env = (u) => exp(-u * u * 3.5),
      wave = (x, i) =>
        0.44 +
        0.31 * sin(6 * x + t * 2.7 + i) +
        0.19 * sin(13 * x - 2 * t + i * 0.69) +
        0.14 * cos(27 * x + 2.5 * t);
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    if (style === 'Aurora') {
      c.translate(cx, cy);
      c.rotate(-0.43);
      glow(c, 0, 0, r * 1.5, '#5477ff70');
      glow(c, r * 0.4, r * 0.13, r * 0.94, '#8e31d952');
      const grad = gradient(c, -r, -r * 0.3, r, r * 0.45, ['#25fce4', '#22b8ff', '#5f54ff', '#db7eff']);
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 82; i++) {
        let b = (i / 81) * tau;
        c.beginPath();
        for (let j = 0; j <= 164; j++) {
          let a = (tau * j) / 164;
          let bend = 0.12 * sin(2 * a + b + t) + 0.18 * cos(3 * a - t) * sin(b) * amp;
          let d = r * (0.88 + bend + 0.08 * sin(a * 4 - b * 2 + t) * amp + 0.035 * sin(2 * t));
          const x = cos(a) * d,
            y = sin(a) * d * (0.72 + 0.24 * cos(b + t * 0.33)) + 0.215 * r * cos(b + 2.1 * t + 2 * a);
          c.lineTo(x, y);
        }
        c.strokeStyle = grad;
        c.globalAlpha = 0.125 + 0.095 * (1 + sin(b * 3 + t));
        c.lineWidth = 0.66;
        c.stroke();
      }
      c.globalAlpha = 0.54;
      for (let j = 0; j < 98; j++) {
        let a = seed(j + 90) * tau,
          rr = r * (0.6 + 0.55 * seed(j + 10));
        disc(c, rr * cos(a + t * 0.09), rr * sin(a + t * 0.09), seed(j + 40) * 0.85, '#b3deff');
      }
    }
    if (style === 'Relay') {
      let base = w * 0.073,
        top = h * 0.18,
        bottom = h * 0.84;
      c.lineCap = 'butt';
      for (let i = 0; i < 41; i++) {
        let x = base + ((w - base * 2) * i) / 40;
        segment(c, x, top, x, top - (i % 5 ? 4 : 8), '#22252b63', 0.8);
        segment(c, x, bottom, x, bottom + (i % 5 ? 3 : 6), '#22252b55', 0.8);
        if (i % 5 === 0) segment(c, x, top + 4, x, bottom - 4, '#5f574915', 1);
      }
      segment(c, base, cy, w - base, cy, '#45413b40', 1);
      const count = 55,
        step = (w - 2 * base) / (count - 1);
      c.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        let x = (i / (count - 1)) * 2 - 1,
          v = wave(x, 0.5) * 0.75 + 0.23 * seed(i + 90) + 0.25 * sin(i * 2.1 - t * 2);
        let len = 1 + min(0.28, abs(v) * amp * (0.18 + 0.22 * env(x))) * h;
        let xx = base + i * step;
        segment(c, xx, cy - len, xx, cy + len, i > 13 && i < 41 ? '#e75525' : '#343937', step * 0.67);
      }
      disc(c, base + (w - 2 * base) * 0.5, h * 0.087, 3, '#ed5e2b');
    }
    if (style === 'Radar') {
      c.translate(cx, cy);
      glow(c, 0, 0, r * 1.28, '#27ffac2c');
      for (let j = 1; j <= 4; j++) oval(c, 0, 0, r * 0.26 * j, r * 0.26 * j, 0, '#63fdad38', 0.8);
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 144; i++) {
        let a = (tau * i) / 144,
          high = cos(a - t * 1.4),
          k = 0.07 + 0.095 * (1 + cos(5 * a - t * 2)) + 0.065 * sin(a * 7 + t);
        let start = r * 0.69,
          end = r * (0.71 + amp * k * (0.55 + 0.48 * seed(i + 12)));
        segment(
          c,
          start * cos(a),
          start * sin(a),
          end * cos(a),
          end * sin(a),
          `rgba(91,247,166,${0.45 + high * 0.24})`,
          1.6,
        );
        if (i % 3 === 0) {
          let R = r * 1.06;
          segment(
            c,
            R * cos(a),
            R * sin(a),
            R * (i % 12 ? 1.029 : 1.08) * cos(a),
            R * (i % 12 ? 1.029 : 1.08) * sin(a),
            '#a5ffc978',
            1,
          );
        }
      }
      c.rotate(t * 0.7);
      const g = c.createConicGradient(0, 0, 0);
      g.addColorStop(0, '#37eba500');
      g.addColorStop(0.79, '#37eba500');
      g.addColorStop(1, '#37eba533');
      disc(c, 0, 0, r * 1.04, g);
      segment(c, 0, 0, r * 1.04, 0, '#83ffbf73', 1);
      disc(c, r * 1.04, 0, 2.5, '#69edac');
      c.rotate(-t * 0.7);
      c.globalCompositeOperation = 'source-over';
      disc(c, 0, 0, r * 0.45, '#10392e');
      disc(c, 0, 0, r * 0.4, '#80f3b0');
      for (let i = -2; i < 3; i++) {
        let hh = (0.12 + 0.06 * cos(i * 3 + t * 3)) * r,
          x = i * r * 0.077;
        segment(c, x, -hh, x, hh, '#093628', max(1.6, r * 0.038));
      }
    }
    if (style === 'Bloom') {
      c.translate(cx, cy);
      c.scale(1, 0.93);
      c.rotate(0.18 * t);
      glow(c, 0, 0, r * 1.25, '#fa739940');
      for (let layer = 0; layer < 3; layer++) {
        const n = [9, 7, 6][layer],
          size = r * (1.04 - layer * 0.235) * (1 + 0.1 * pulse * amp);
        for (let i = 0; i < n; i++) {
          c.save();
          c.rotate((tau * i) / n + 0.4 * layer + 0.14 * sin(i * 3 + t) + layer * t * 0.09);
          c.scale(1, 0.93 + 0.13 * cos(i + t));
          const g = gradient(
            c,
            -size * 0.43,
            -size,
            size * 0.4,
            0,
            layer === 0
              ? ['#fffdffcf', '#ffbfbdc9', '#f573a7ad', '#af6296b0']
              : layer === 1
                ? ['#fff5df', '#ffb493dd', '#fa528da6', '#ad4277ba']
                : ['#fff7d8', '#fcada9', '#ea498a', '#ad3768'],
          );
          c.beginPath();
          c.moveTo(0, 0);
          c.bezierCurveTo(-0.62 * size, -0.31 * size, -0.52 * size, -1.09 * size, -0.03 * size, -size);
          c.bezierCurveTo(0.58 * size, -0.89 * size, 0.45 * size, -0.24 * size, 0, 0);
          c.fillStyle = g;
          c.fill();
          c.strokeStyle = '#fff8eaa6';
          c.lineWidth = 1;
          c.stroke();
          for (let j = 0; j < 7; j++) {
            c.beginPath();
            c.moveTo(0, 0);
            c.quadraticCurveTo(size * (j - 3) * 0.12, -size * 0.52, -size * 0.03, -size);
            c.lineWidth = 0.65;
            c.strokeStyle = '#fff4db32';
            c.stroke();
          }
          c.restore();
        }
      }
      glow(c, 0, 0, r * 0.34, '#fff6dcfe');
      disc(c, 0, 0, r * 0.09, '#fff3d6');
    }
    if (style === 'Glide') {
      const n = 49,
        st = w / n;
      for (let i = 0; i < n; i++) {
        let x = (i / (n - 1)) * 2 - 1,
          xx = (i + 0.5) * st,
          len = max(
            1.3,
            min(
              0.43,
              amp *
                (0.14 + 0.37 * env(x)) *
                (0.65 + 0.31 * cos(x * 13 + t * 2) + 0.21 * cos(x * 22 - t * 2) + 0.13 * sin(i * 2)),
            ) * h,
          );
        segment(
          c,
          xx,
          cy - len,
          xx,
          cy + len,
          `rgba(193,250,104,${0.28 + 0.72 * env(0.8 * x)})`,
          st * 0.56,
        );
      }
    }
    if (style === 'Orbit') {
      c.translate(cx, cy);
      glow(c, 0, 0, r * 1.35, '#739dff60');
      for (let i = 0; i < 6; i++) {
        let angle = (i * PI) / 6 + 0.18 * t,
          rx = r * (1.12 + 0.05 * cos(t + i)),
          ry = r * (0.39 + 0.11 * sin(t * 1.2 + i) * amp);
        oval(c, 0, 0, rx, ry, angle, '#2159e778', 0.95);
        let a = t * (0.71 + i * 0.12) + i * 2;
        let x = cos(a) * rx,
          y = sin(a) * ry;
        c.save();
        c.rotate(angle);
        disc(c, x, y, r * 0.05, i % 2 ? '#285adf' : '#00a4eb');
        disc(c, x - r * 0.018, y - r * 0.012, r * 0.015, '#eaf5ff');
        c.restore();
      }
      const R = r * (0.42 + 0.04 * pulse * amp),
        g = c.createRadialGradient(-R * 0.35, -R * 0.58, 0, 0, 0, R);
      ['#f2ffff', '#7ed6ff', '#4d79f4', '#123fb8', '#0b2d83'].forEach((v, i) => g.addColorStop(i / 4, v));
      disc(c, 0, 0, R, g);
      oval(c, 0, 0, R, R, 0, '#ffffffac', 1.4);
    }
    if (style === 'Ember') {
      const rows = 17,
        cols = 35,
        dx = w / (cols + 3),
        dy = h / (rows + 3);
      for (let x = 0; x < cols; x++) {
        let u = (x / (cols - 1)) * 2 - 1,
          m =
            amp *
            (0.39 + 0.73 * env(u)) *
            (0.54 + 0.25 * sin(u * 10 + t * 3) + 0.11 * cos(x * 4 - t) + 0.12 * sin(x * 1.3 + t * 3));
        const limit = Math.round(7 * m);
        for (let y = 0; y < rows; y++) {
          let dd = abs(y - 8),
            xx = dx * (2 + x),
            yy = dy * (2 + y),
            rad = min(dx, dy) * 0.32;
          let on = dd <= limit;
          if (on && dd > 1) glow(c, xx, yy, rad * 3, '#ff761538');
          disc(
            c,
            xx,
            yy,
            rad,
            on ? (dd === 0 ? '#ffd48c' : dd === limit ? '#ffbd64' : '#ff791c') : '#402b1e',
          );
        }
      }
    }
    if (style === 'Verse') {
      for (let j = 0; j < 36; j++) {
        c.beginPath();
        const offset = j * 0.072;
        for (let x = 0; x <= w; x += 2) {
          let u = x / w,
            e = sin(u * PI);
          let y =
            cy +
            h *
              0.37 *
              amp *
              e *
              (sin(u * 8 + t * 2 + offset) * 0.87 + 0.24 * cos(u * 21 - t * 1.4 - offset)) +
            0.42 * (j - 17);
          c.lineTo(x, y);
        }
        c.lineWidth = 1.05;
        c.strokeStyle = gradient(c, 0, 0, w, 0, [
          '#6335a02e',
          '#8855dcb5',
          '#4811a5ca',
          '#783ac7ad',
          '#6335a02e',
        ]);
        c.stroke();
      }
    }
    if (style === 'Facet') {
      c.translate(cx, cy);
      glow(c, 0, 0, r * 1.48, '#8267ff55');
      const verts = [
          [0, -1.15, 0],
          [0, 1.15, 0],
        ],
        faces = [];
      for (let i = 0; i < 6; i++) {
        let a = (i * tau) / 6;
        verts.push([cos(a) * 0.96, 0.13 * cos(3 * a), sin(a) * 0.96]);
      }
      const ax = 0.32 * cos(t * 0.66),
        ay = t * 0.42 + 0.32 + 0.16 * amp,
        az = 0.16 * sin(t * 0.7) + 0.22;
      const v = verts.map(([x, y, z]) => {
        let X = x * cos(ay) + z * sin(ay),
          Z = z * cos(ay) - x * sin(ay),
          Y = y * cos(ax) - Z * sin(ax);
        Z = Z * cos(ax) + y * sin(ax);
        return [(X * cos(az) - Y * sin(az)) * r, (X * sin(az) + Y * cos(az)) * r, Z];
      });
      for (let i = 0; i < 6; i++)
        for (let j = 0; j < 2; j++) faces.push([v[j], v[2 + i], v[2 + ((i + 1) % 6)], i + j * 6]);
      faces.sort((a, b) => a[0][2] + a[1][2] + a[2][2] - b[0][2] - b[1][2] - b[2][2]);
      const palette = [
        '#9397ff',
        '#76e8ff',
        '#9c6bf3',
        '#f1b1ff',
        '#6068ff',
        '#5369db',
        '#bd65f8',
        '#75ceff',
      ];
      for (const [a, b, d, i] of faces) {
        let g = gradient(c, a[0], a[1], d[0], d[1], [
          palette[i % 8] + 'de',
          '#362577ab',
          palette[(i + 2) % 8] + 'ce',
        ]);
        c.beginPath();
        c.moveTo(...a.slice(0, 2));
        c.lineTo(...b.slice(0, 2));
        c.lineTo(...d.slice(0, 2));
        c.closePath();
        c.fillStyle = g;
        c.fill();
        c.strokeStyle = '#edebffae';
        c.lineWidth = 0.95;
        c.stroke();
        for (let k = 1; k < 8; k++) {
          let l = k / 8;
          segment(c, a[0], a[1], b[0] + (d[0] - b[0]) * l, b[1] + (d[1] - b[1]) * l, '#d0eeff27', 0.6);
        }
      }
      for (let p of v) {
        glow(c, p[0], p[1], r * 0.22, '#bcd6ff7c');
        disc(c, p[0], p[1], max(0.8, 1.4 + amp * pulse), '#ffffff');
      }
    }
    if (style === 'Horizon') {
      c.fillStyle = gradient(c, 0, 0, 0, h, [
        '#131c37',
        '#363463',
        '#cd6c79',
        '#ffae77',
        '#282855',
        '#151b36',
      ]);
      c.fillRect(0, 0, w, h);
      for (let i = 0; i < 72; i++)
        disc(c, w * seed(i + 5.6), h * 0.45 * seed(i + 12), seed(i + 0.7) * 0.85, '#fff5dbb0');
      const x0 = w * 0.68,
        y0 = h * 0.543,
        R = min(w, h) * 0.115;
      glow(c, x0, y0, R * 2.6, '#ffba766b');
      disc(c, x0, y0, R, '#ffe2a1');
      for (let j = 0; j < 7; j++) {
        const path = new Path2D();
        const y1 = 0.577 + j * 0.043;
        for (let x = 0; x <= w + 2; x += 2) {
          let u = x / w;
          let y =
            h *
            (y1 +
              0.046 * sin(6 * u + j * 1.2 + t * 0.45) +
              0.032 * cos(10 * u - j * 0.4 - t * 0.53) +
              0.025 * amp * sin(17 * u + j * 0.32 + t * 0.67) +
              0.01 * sin(23 * u + j));
          path.lineTo(x, y);
        }
        c.lineWidth = 1;
        c.strokeStyle = ['#ffc6a9', '#efaca6', '#caa5da', '#a89ac7', '#7694de', '#779ce5', '#6a85be'][j];
        c.stroke(path);
        path.lineTo(w, h);
        path.lineTo(0, h);
        path.closePath();
        c.fillStyle = gradient(c, 0, h * y1, 0, h, [
          ['#c66d89', '#935782', '#6e4c82', '#493d72', '#313664', '#242c53', '#192246'][j],
          '#0e142c',
        ]);
        c.fill(path);
        for (let i = 1; i <= 5; i++) {
          c.save();
          c.translate(0, i * 4);
          c.lineWidth = 0.62;
          c.strokeStyle = '#ffd6dd30';
          c.stroke(path);
          c.restore();
        }
      }
      c.fillStyle = gradient(c, 0, h * 0.68, 0, h, ['#11183200', '#111632f9']);
      c.fillRect(0, h * 0.68, w, h * 0.32);
    }
    c.restore();
  }

  window.drawVoiceArtwork = draw;
})();
