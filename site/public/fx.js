// Эффекты сайта. Без этого файла, без WebGL и при «уменьшить движение» страница остаётся полной и рабочей.
window.fx = (() => {
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const hero = document.getElementById('start');
  const screen = document.getElementById('screen');
  const ease = (t) => t * t * (3 - 2 * t);
  const seen = (el, fn, options) => new IntersectionObserver((list) => fn(list.at(-1).isIntersecting), options).observe(el);

  // Светодиодная стена за телевизором: точки светятся цветами того, что сейчас на экране.
  const wall = (() => {
    const canvas = document.getElementById('led');
    const gl = canvas.getContext('webgl', { antialias: false, powerPreference: 'low-power' });
    if (!gl) return null;
    const VERTEX = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';
    const FRAGMENT = `
      precision highp float;
      uniform vec2 size; uniform float dpr, time, turn; uniform vec2 mouse; uniform vec4 tv;
      uniform sampler2D before, after;
      void main() {
        vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / dpr;
        vec2 dot_ = (floor(p / 14.) + .5) * 14.;
        vec2 uv = (dot_ - tv.xy) / tv.zw;
        vec2 edge = clamp(uv, .05, .95);
        float far = length((uv - edge) * tv.zw);
        float wave = .5 + .5 * sin(dot_.x * .011 + time * .5 + 2. * sin(dot_.y * .009 - time * .35));
        // Новый кадр расходится от экрана волной.
        float fresh = smoothstep(0., 1., clamp(turn * 2.2 - far / 520., 0., 1.));
        vec3 picture = mix(texture2D(before, edge).rgb, texture2D(after, edge).rgb, fresh);
        picture /= max(.3, max(picture.r, max(picture.g, picture.b)));
        float near = exp(-far / (tv.z * .3));
        vec3 light = vec3(.25, .2, .5) * (.3 + .5 * wave) * (1. - near);
        light += picture * near * (.75 + .25 * wave);
        light += vec3(1., .78, .18) * .75 * exp(-length(dot_ - mouse) / 70.);
        light *= smoothstep(0., 200., size.y / dpr - p.y);
        float power = clamp(max(light.r, max(light.g, light.b)), 0., 1.);
        float r = mix(.9, 4.4, power);
        float a = 1. - smoothstep(r - .7, r + .7, length(p - dot_));
        gl_FragColor = vec4(min(light, 1.) * a, a);
      }`;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(gl.getAttribLocation(program, 'a'), 2, gl.FLOAT, false, 0, 0);
    const at = Object.fromEntries(['size', 'dpr', 'time', 'turn', 'mouse', 'tv', 'before', 'after'].map((n) => [n, gl.getUniformLocation(program, n)]));

    const small = Object.assign(document.createElement('canvas'), { width: 32, height: 16 });
    const pen = small.getContext('2d');
    const upload = (unit, img) => {
      pen.drawImage(img, 0, 0, 32, 16);
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, small);
      for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    };
    const textures = [gl.createTexture(), gl.createTexture()];
    gl.uniform1i(at.before, 0);
    gl.uniform1i(at.after, 1);

    let current;
    let turned = 0;
    let visible = true;
    let frame = 0;
    let last = 0;
    const mouse = { x: -999, y: -999, toX: -999, toY: -999 };
    const draw = (now) => {
      gl.uniform2f(at.size, canvas.width, canvas.height);
      gl.uniform1f(at.dpr, canvas.width / canvas.clientWidth);
      gl.uniform1f(at.time, still.matches ? 2 : now / 1000);
      gl.uniform1f(at.turn, still.matches ? 9 : (now - turned) / 1400);
      gl.uniform2f(at.mouse, mouse.x, mouse.y);
      const box = canvas.getBoundingClientRect();
      const tv = screen.getBoundingClientRect();
      gl.uniform4f(at.tv, tv.left - box.left, tv.top - box.top, tv.width, tv.height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const loop = (now) => {
      frame = 0;
      if (now - last > 30) { // 30 кадров в секунду достаточно
        last = now;
        mouse.x += (mouse.toX - mouse.x) * 0.25;
        mouse.y += (mouse.toY - mouse.y) * 0.25;
        draw(now);
      }
      wake();
    };
    const wake = () => { if (!frame && visible && current && !still.matches) frame = requestAnimationFrame(loop); };
    const redraw = () => { if (current) draw(performance.now()); wake(); };
    const resize = () => {
      const dpr = Math.min(devicePixelRatio, 1.5);
      canvas.width = canvas.clientWidth * dpr;
      canvas.height = canvas.clientHeight * dpr;
      gl.viewport(0, 0, canvas.width, canvas.height);
      redraw();
    };
    new ResizeObserver(resize).observe(canvas);
    seen(hero, (on) => { visible = on; wake(); });
    still.addEventListener('change', redraw);
    hero.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse') return;
      const box = canvas.getBoundingClientRect();
      mouse.toX = e.clientX - box.left;
      mouse.toY = e.clientY - box.top;
      if (mouse.x < 0) { mouse.x = mouse.toX; mouse.y = mouse.toY; }
    });
    hero.addEventListener('pointerleave', () => { mouse.x = mouse.y = mouse.toX = mouse.toY = -999; });
    return {
      show(img) {
        upload(0, current ?? img);
        upload(1, img);
        current = img;
        turned = performance.now();
        redraw();
      },
    };
  })();

  // Смена кадра на телевизоре: сначала загораются крупные точки, потом они становятся картинкой.
  const canvas = document.getElementById('pixels');
  const pen = canvas.getContext('2d');
  const COLS = 32;
  const ROWS = 18;
  const CELL = canvas.width / COLS;
  const mosaic = Object.assign(document.createElement('canvas'), { width: COLS, height: ROWS }).getContext('2d', { willReadFrequently: true });
  let running = 0;
  const pixels = (from, to) => {
    cancelAnimationFrame(running);
    if (canvas.hidden) pen.drawImage(from, 0, 0, canvas.width, canvas.height);
    canvas.hidden = false;
    mosaic.drawImage(to, 0, 0, COLS, ROWS);
    const { data } = mosaic.getImageData(0, 0, COLS, ROWS);
    const cells = Array.from({ length: COLS * ROWS }, (_, i) => {
      const x = i % COLS;
      const y = Math.floor(i / COLS);
      return { x: x * CELL, y: y * CELL, color: `rgb(${data[i * 4]},${data[i * 4 + 1]},${data[i * 4 + 2]})`, at: ((x + y) / (COLS + ROWS)) * 520 + Math.random() * 260, stage: 0 };
    });
    const start = performance.now();
    const step = (now) => {
      let left = 0;
      for (const c of cells) {
        const age = now - start - c.at;
        if (c.stage < 2 && age > 240) {
          pen.drawImage(to, c.x, c.y, CELL, CELL, c.x, c.y, CELL, CELL);
          c.stage = 2;
        } else if (c.stage === 0 && age > 0) {
          pen.fillStyle = '#07050f';
          pen.fillRect(c.x, c.y, CELL, CELL);
          pen.fillStyle = c.color;
          pen.beginPath();
          pen.arc(c.x + CELL / 2, c.y + CELL / 2, CELL * 0.4, 0, 7);
          pen.fill();
          c.stage = 1;
        }
        if (c.stage < 2) left += 1;
      }
      if (left) running = requestAnimationFrame(step);
      else canvas.hidden = true; // под холстом уже тот же кадр
    };
    running = requestAnimationFrame(step);
  };

  const first = screen.querySelector('img');
  first.decode().then(() => wall?.show(first)).catch(() => {});

  // Стена экранов чуть поворачивается за мышью.
  const scene = document.querySelector('.wall');
  hero.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || still.matches) return;
    scene.style.setProperty('--x', (e.clientX / innerWidth - 0.5).toFixed(3));
    scene.style.setProperty('--y', (e.clientY / innerHeight - 0.5).toFixed(3));
  });

  // Схемы и линии связи двигаются, только пока они на экране.
  for (const el of document.querySelectorAll('.facts li, .connect ol')) seen(el, (on) => el.classList.toggle('live', on), { threshold: 0.2 });

  // Раздел, который сейчас читают, отмечен в меню.
  for (const link of document.querySelectorAll('nav a')) {
    seen(document.querySelector(link.hash), (on) => {
      if (on) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }, { rootMargin: '-50% 0px -50% 0px' });
  }

  return {
    slide(to, quiet) {
      const from = screen.querySelector('img.on');
      if (!quiet) pixels(from, to);
      wall?.show(to);
    },
    // Цена не перескакивает, а быстро досчитывает до новой.
    count(el, value, text) {
      const from = el.fxValue ?? value;
      el.fxValue = value;
      cancelAnimationFrame(el.fxFrame);
      if (still.matches || from === value) { el.textContent = text(value); return; }
      const start = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - start) / 350);
        el.textContent = text(t < 1 ? Math.round((from + (value - from) * ease(t)) / 10) * 10 : value);
        if (t < 1) el.fxFrame = requestAnimationFrame(step);
      };
      el.fxFrame = requestAnimationFrame(step);
    },
  };
})();
