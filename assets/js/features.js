/* TursiopsX — Features: curved "cosmic wall" carousel.
   Infinite drift on a curved surface (bends toward the viewer on the right),
   a canvas starfield with warp streaks, and a stardust burst every time a
   card crosses the portal in the middle of the screen. No dependencies. */
(() => {
  "use strict";
  const sec = document.getElementById("modulos");
  if (!sec) return;
  const stage = sec.querySelector(".fw-stage");
  const track = sec.querySelector(".fw-track");
  const canvas = sec.querySelector(".fw-cosmos");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { sec.classList.add("fw-static"); return; }

  // Duplicate the set once so the loop always covers wide screens.
  const originals = Array.from(track.children);
  originals.forEach(li => { const c = li.cloneNode(true); c.setAttribute("aria-hidden", "true"); c.tabIndex = -1; track.appendChild(c); });
  const cards = Array.from(track.children);
  const colors = cards.map(c => {
    const cs = getComputedStyle(c);
    return [cs.getPropertyValue("--b").trim() || "#a62beb", cs.getPropertyValue("--c").trim() || "#d9b8ff"];
  });

  let W = 0, H = 0, cw = 300, ch = 380, gap = 14, span = 0, mobile = false;
  function measure() {
    W = stage.clientWidth; H = stage.clientHeight; mobile = W < 760;
    cw = mobile ? 236 : Math.round(Math.min(330, Math.max(260, W * 0.2)));
    ch = Math.round(cw * (mobile ? 1.5 : 1.27));
    gap = mobile ? 10 : 14;
    span = cards.length * (cw + gap);
    stage.style.setProperty("--cw", cw + "px"); stage.style.setProperty("--ch", ch + "px");
    const dpr = Math.min(devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(canvas.clientWidth * dpr); canvas.height = Math.round(canvas.clientHeight * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /* ---------- Cosmos (stars, warp, stardust) ---------- */
  const ctx = canvas.getContext("2d");
  const stars = [];
  function seedStars() {
    stars.length = 0;
    const n = mobile ? 110 : 220;
    for (let i = 0; i < n; i++) stars.push({ x: Math.random(), y: Math.random(), z: [0.25, 0.55, 1][i % 3], r: Math.random() * 1.2 + 0.3, t: Math.random() * 6.28 });
  }
  const parts = [];
  const MAXP = 300;
  function burst(x, y, h, col) {
    const n = mobile ? 40 : 80;
    for (let i = 0; i < n && parts.length < MAXP; i++) {
      const edge = Math.random() < .5 ? -1 : 1;              // spark from left/right edge of the card
      const px = x + edge * cw * 0.5 * (0.8 + Math.random() * 0.25);
      const py = y + (Math.random() - .5) * h;
      const a = Math.random() * Math.PI * 2, sp = 0.6 + Math.random() * 3.2;
      parts.push({ x: px, y: py, vx: Math.cos(a) * sp - 1.2, vy: Math.sin(a) * sp, life: 1, decay: 0.008 + Math.random() * 0.02, r: Math.random() * 2.2 + 0.4, c: col[Math.random() < .5 ? 0 : 1] });
    }
    rings.push({ x, y, r: cw * 0.3, life: 1, c: col[0] });
  }
  const rings = [];

  function drawCosmos(speed, dt) {
    const cwid = canvas.clientWidth, chei = canvas.clientHeight;
    ctx.clearRect(0, 0, cwid, chei);
    // stars with warp streaks proportional to speed
    const warp = Math.min(Math.max(Math.abs(speed) - 1.4, 0) * 9, 140);
    ctx.lineCap = "round";
    for (const s of stars) {
      s.x -= (speed * s.z * dt) / cwid * 0.6;
      if (s.x < -0.05) s.x += 1.1; if (s.x > 1.05) s.x -= 1.1;
      s.t += 0.03 * dt;
      const x = s.x * cwid, y = s.y * chei;
      const tw = 0.55 + Math.sin(s.t) * 0.35;
      ctx.globalAlpha = tw * (0.35 + s.z * 0.6);
      ctx.strokeStyle = "#e9ddff"; ctx.lineWidth = s.r;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + warp * s.z + 0.01, y); ctx.stroke();
    }
    // stardust + rings (additive light)
    ctx.globalCompositeOperation = "lighter";
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.x += p.vx * dt - speed * 0.4 * dt; p.y += p.vy * dt; p.vx *= 0.985; p.vy *= 0.985; p.life -= p.decay * dt;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      ctx.globalAlpha = p.life;
      ctx.fillStyle = p.c; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 2.6, 0, 6.283); ctx.fill();
      ctx.globalAlpha = p.life * 0.9; ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 0.8, 0, 6.283); ctx.fill();
    }
    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i]; r.r += 4.5 * dt; r.life -= 0.022 * dt;
      if (r.life <= 0) { rings.splice(i, 1); continue; }
      ctx.globalAlpha = r.life * 0.7; ctx.strokeStyle = r.c; ctx.lineWidth = 2 * r.life + 0.5;
      ctx.beginPath(); ctx.ellipse(r.x, r.y, r.r, r.r * 1.25, 0, 0, 6.283); ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
  }

  /* ---------- Curved wall ---------- */
  let offset = 0, vel = 0, base = 0.9, target = 0.9;
  const lastSide = new Array(cards.length).fill(0);
  const portal = () => W * (mobile ? 0.5 : 0.46);

  function curve(u) {                       // u = card centre / stage width (0..1)
    const k = mobile ? 0.55 : 0.5;
    if (u <= k) return { ry: (k - u) * (mobile ? 10 : 14), z: -(k - u) * 60, s: 1 };   // slight concave on the left
    const t = Math.min((u - k) / (1 - k), 1.4);
    return { ry: -Math.pow(t, 1.5) * (mobile ? 34 : 46), z: Math.pow(t, 2) * (mobile ? 140 : 300), s: 1 + t * 0.06 };
  }

  function layout(dt) {
    const pX = portal();
    const stageTop = canvas.offsetTop;      // canvas is offset by -60px relative to stage
    for (let i = 0; i < cards.length; i++) {
      let x = ((i * (cw + gap) - offset) % span + span) % span - (cw + gap);
      const cx = x + cw / 2, u = cx / W;
      const { ry, z, s } = curve(u);
      const el = cards[i];
      el.style.transform = `translate3d(${x.toFixed(1)}px,0,${z.toFixed(1)}px) rotateY(${ry.toFixed(2)}deg) scale(${s.toFixed(3)})`;
      el.style.opacity = u < -0.1 || u > 1.15 ? 0 : 1;
      // portal crossing → stardust burst + light
      const side = cx < pX ? -1 : 1;
      if (lastSide[i] === 1 && side === -1 && Math.abs(cx - pX) < cw) {
        burst(pX, H / 2 - stageTop, ch, colors[i]);
        el.classList.add("is-lit"); setTimeout(() => el.classList.remove("is-lit"), 900);
      }
      lastSide[i] = side;
    }
  }

  /* ---------- Input: scroll boost, drag, hover, keyboard ---------- */
  let lastY = scrollY;
  addEventListener("scroll", () => { const d = scrollY - lastY; lastY = scrollY; vel += Math.max(-12, Math.min(12, d * 0.18)); }, { passive: true });

  let dragging = false, dx0 = 0, lastX = 0;
  stage.addEventListener("pointerdown", e => { dragging = true; dx0 = lastX = e.clientX; stage.setPointerCapture(e.pointerId); });
  stage.addEventListener("pointermove", e => {
    if (dragging) { const d = e.clientX - lastX; lastX = e.clientX; offset -= d; vel = -d * 0.8; }
    const card = e.target.closest(".fw-card");
    cards.forEach(c => { if (c !== card) c.querySelector(".fw-widget").style.transform = ""; });
    if (card && !dragging) {
      const r = card.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - .5, py = (e.clientY - r.top) / r.height - .5;
      card.querySelector(".fw-widget").style.transform = `translate(${px * 10}px, ${py * 10 - 6}px) rotateX(${-py * 8}deg) rotateY(${px * 8}deg)`;
    }
  });
  const endDrag = () => { dragging = false; };
  stage.addEventListener("pointerup", endDrag); stage.addEventListener("pointercancel", endDrag);
  stage.addEventListener("pointerenter", () => { target = 0.2; });
  stage.addEventListener("pointerleave", () => { target = base; cards.forEach(c => c.querySelector(".fw-widget").style.transform = ""); });
  track.addEventListener("focusin", e => {               // keyboard: stop and bring the focused card near the portal
    target = 0;
    const i = cards.indexOf(e.target.closest(".fw-card"));
    if (i >= 0) offset = i * (cw + gap) - (portal() - cw / 2) + (cw + gap);
  });
  track.addEventListener("focusout", () => { target = base; });

  /* ---------- Loop (only while visible) ---------- */
  let running = false, prev = 0, raf = 0;
  function frame(t) {
    const dt = Math.min((t - prev) / 16.67 || 1, 3); prev = t;
    if (!dragging) {
      vel *= 0.94;
      speedNow += (target - speedNow) * 0.05;
      offset += (speedNow + vel) * dt;
    }
    layout(dt);
    drawCosmos(speedNow + vel, dt);
    if (running) raf = requestAnimationFrame(frame);
  }
  let speedNow = base;
  function start() { if (running) return; running = true; prev = performance.now(); raf = requestAnimationFrame(frame); }
  function stop() { running = false; cancelAnimationFrame(raf); }

  measure(); seedStars(); layout(1);
  addEventListener("resize", () => { measure(); seedStars(); });
  if ("IntersectionObserver" in window) new IntersectionObserver(([e]) => e.isIntersecting ? start() : stop(), { rootMargin: "100px" }).observe(sec);
  else start();
  document.addEventListener("visibilitychange", () => document.hidden ? stop() : start());
  window.txFeatures = { fps: () => new Promise(res => { let n = 0; const t0 = performance.now(); (function f() { n++; performance.now() - t0 < 2000 ? requestAnimationFrame(f) : res(n / 2); })(); }) };
})();
