// The landing page's motion. Everything here is decoration: the page reads the same without it,
// and a visitor who asks for reduced motion gets still pictures.

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Sound waves behind the hero: a few sines under one envelope, louder while the pointer is on the buttons. */
export function waves(canvas: HTMLCanvasElement, loud: Element | null) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  let w = 0;
  let h = 0;
  let level = 1;
  let target = 1;
  let visible = true;
  let frame = 0;

  const size = () => {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  };

  const LINES = [
    { amp: 1, freq: 1.6, speed: 0.9, width: 2.4, alpha: 0.9 },
    { amp: 0.75, freq: 2.3, speed: -1.2, width: 1.6, alpha: 0.55 },
    { amp: 0.55, freq: 3.1, speed: 1.6, width: 1.2, alpha: 0.4 },
    { amp: 0.9, freq: 1.1, speed: -0.6, width: 1, alpha: 0.3 },
    { amp: 0.4, freq: 4.2, speed: 2.1, width: 0.8, alpha: 0.25 },
  ];

  const draw = (time: number) => {
    const t = time / 1000;
    level += (target - level) * 0.06;
    ctx.clearRect(0, 0, w, h);
    const mid = h * 0.5;
    const height = Math.min(h * 0.28, 100) * level;
    const fade = ctx.createLinearGradient(0, 0, w, 0);
    fade.addColorStop(0, "rgb(255 78 107 / 0)");
    fade.addColorStop(0.3, "rgb(255 78 107 / 1)");
    fade.addColorStop(0.7, "rgb(255 120 150 / 1)");
    fade.addColorStop(1, "rgb(255 78 107 / 0)");
    ctx.strokeStyle = fade;
    for (const line of LINES) {
      // A slow swell, so the waves breathe like a song getting louder and softer.
      const swell = 0.75 + 0.25 * Math.sin(t * 0.8 + line.freq);
      ctx.globalAlpha = line.alpha;
      ctx.lineWidth = line.width;
      ctx.beginPath();
      for (let x = 0; x <= w; x += 4) {
        const u = x / w;
        const envelope = Math.exp(-(((u - 0.5) / 0.4) ** 2));
        const y =
          mid +
          Math.sin(u * Math.PI * 2 * line.freq + t * line.speed) *
            height *
            line.amp *
            envelope *
            swell;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  };

  const loop = (time: number) => {
    draw(time);
    frame = visible && !document.hidden ? requestAnimationFrame(loop) : 0;
  };
  const start = () => {
    if (!frame && visible && !document.hidden && !calm) frame = requestAnimationFrame(loop);
  };

  size();
  new ResizeObserver(() => {
    size();
    if (calm) draw(0);
  }).observe(canvas);
  if (calm) {
    draw(0);
    return;
  }
  new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true;
    start();
  }).observe(canvas);
  document.addEventListener("visibilitychange", start);
  loud?.addEventListener("pointerenter", () => {
    target = 1.7;
  });
  loud?.addEventListener("pointerleave", () => {
    target = 1;
  });
  start();
}

/** A soft light that follows the pointer across an element, through --mx and --my. */
export function spotlight(selector: string) {
  for (const el of document.querySelectorAll<HTMLElement>(selector)) {
    el.addEventListener("pointermove", (e) => {
      const box = el.getBoundingClientRect();
      el.style.setProperty("--mx", `${e.clientX - box.left}px`);
      el.style.setProperty("--my", `${e.clientY - box.top}px`);
    });
  }
}

/** The screenshots lie back and stand up as they scroll into view, through --tilt from 1 to 0. */
export function tilt(stage: HTMLElement) {
  if (calm) return;
  let queued = false;
  const update = () => {
    queued = false;
    const top = stage.getBoundingClientRect().top;
    // Lying back while the window starts low on the screen, upright once its top nears the top.
    const tilt = clamp((top - innerHeight * 0.12) / (innerHeight * 0.7), 0, 1);
    stage.style.setProperty("--tilt", tilt.toFixed(3));
  };
  const queue = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(update);
    }
  };
  addEventListener("scroll", queue, { passive: true });
  addEventListener("resize", queue);
  update();
}

/** Adds .in to each element the first time it scrolls into view, which starts its entrance. */
export function reveal(selector: string, onShow?: (el: Element) => void) {
  const seen = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("in");
        onShow?.(entry.target);
        seen.unobserve(entry.target);
      }
    },
    { rootMargin: "0px 0px -12% 0px" },
  );
  for (const el of document.querySelectorAll(selector)) seen.observe(el);
}

/** Counts a number up from zero to its own text. */
export function countUp(el: Element) {
  const end = Number(el.textContent);
  if (calm || !Number.isFinite(end)) return;
  const begin = performance.now();
  const step = (now: number) => {
    const p = clamp((now - begin) / 1400, 0, 1);
    el.textContent = String(Math.round(end * (1 - (1 - p) ** 3)));
    if (p < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Plays the lyrics panel like synced lyrics: one line at a time, each word lighting up as it's sung. */
export function lyrics(panel: HTMLElement) {
  const lines = [...panel.querySelectorAll<HTMLElement>("p")];
  if (!lines.length) return;
  let current = -1;
  let timers: number[] = [];

  const show = (index: number) => {
    for (const id of timers) clearTimeout(id);
    timers = [];
    current = index % lines.length;
    lines.forEach((line, i) => {
      line.classList.toggle("now", i === current);
      line.classList.toggle("past", i < current);
      for (const word of line.querySelectorAll("span")) word.classList.toggle("sung", i < current);
    });
    const line = lines[current];
    if (!line) return;
    // Keep the line being sung in the middle of the panel.
    const offset = line.offsetTop + line.offsetHeight / 2 - panel.clientHeight / 2;
    panel.style.setProperty("--scroll", `${-offset}px`);
    const words = [...line.querySelectorAll("span")];
    if (calm) {
      for (const word of words) word.classList.add("sung");
      return;
    }
    words.forEach((word, i) => {
      timers.push(window.setTimeout(() => word.classList.add("sung"), 250 + i * 330));
    });
    timers.push(window.setTimeout(() => show(current + 1), 900 + words.length * 330));
  };

  for (const [i, line] of lines.entries()) line.addEventListener("click", () => show(i));
  reveal(`#${panel.id}`, () => show(0));
}
