// Deterministic animation runtime: window.seek(t) puts every element in its state at time t (seconds).
const TL = window.TL;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const easeOut = x => 1 - Math.pow(1 - clamp(x), 3);
const easeInOut = x => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const backOut = x => { x = clamp(x); const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
const anims = {
  pop:    u => ({ o: clamp(u / 0.12), tf: `scale(${0.55 + 0.45 * backOut(u / 0.32)})` }),
  fadeUp: u => ({ o: clamp(u / 0.22), tf: `translateY(${(1 - easeOut(u / 0.35)) * 50}px)` }),
  slideL: u => ({ o: clamp(u / 0.18), tf: `translateX(${(1 - easeOut(u / 0.32)) * -140}px)` }),
  stamp:  u => { const k = clamp(u / 0.16), s = 2.1 - 1.1 * k * k;
                 const sh = u > 0.16 && u < 0.36 ? Math.sin(u * 90) * 6 * (1 - (u - 0.16) / 0.2) : 0;
                 return { o: clamp(u / 0.06), tf: `translate(${sh}px,0) scale(${u < 0.16 ? s : 1})` }; },
  tick:   u => ({ o: clamp(u / 0.08), tf: `scale(${0.3 + 0.7 * backOut(u / 0.25)})` }),
  grow:   u => ({ o: clamp(u / 0.05), tf: `scaleY(${0.02 + 0.98 * easeOut(u / 0.45)})` }),
};
const els = [...document.querySelectorAll('[data-t0]')].map(el => ({ el, t0: parseFloat(el.dataset.t0), anim: el.dataset.anim }));
const hls = [...document.querySelectorAll('[data-hl]')].map(el => ({ el, t0: parseFloat(el.dataset.hl) }));
const SC = Object.fromEntries(TL.scenes.map(s => [s.name, s]));
const scenes = [...document.querySelectorAll('.scene')].map(el => ({ el, s: SC[el.dataset.scene] }));
// ---- hook / camera effects (scene.fx from the timeline) ----
const overlay = (parent, cls, inner) => { const d = document.createElement('div'); d.className = 'fx ' + cls; d.innerHTML = inner; d.style.display = 'none'; parent.appendChild(d); return d; };
for (const sc of scenes) {
  sc.main = sc.el.querySelector('.main');
  sc.fx = (sc.s.fx || []).map(f => {
    const o = Object.assign({}, f, { target: f.on != null ? sc.el.querySelector(`[data-bi="${f.on}"]`) : null });
    if (f.fx === 'count') o.ov = overlay(sc.el, 'cd', '<div class="ring"><svg viewBox="0 0 200 200"><circle class="bg" cx="100" cy="100" r="88"/><circle class="fg" cx="100" cy="100" r="88"/></svg><div class="num"></div></div>');
    if (f.fx === 'cut') o.ov = overlay(sc.el, 'cutin', `<div class="pn">${f.tag ? `<div class="tg">${f.tag}</div>` : ''}<div class="tt">${f.text}</div>${f.sub ? `<div class="ss">${f.sub}</div>` : ''}</div>`);
    if (f.fx === 'ff') {
      o.ov = overlay(sc.el, 'ff', `<div class="bd"><span class="ic">▶▶</span>${f.speed || '×8'}</div><div class="trk"><div class="ln"></div><div class="ffrow">` +
        f.items.map(it => `<div class="ffch${it.hl ? ' hl' : ''}"><div class="d"${it.size ? ` style="font-size:${it.size}px"` : ''}>${it.d}</div>${it.w ? `<div class="w">${it.w}</div>` : ''}</div>`).join('') +
        `</div><div class="ph"></div></div>${f.text ? `<div class="tt">${f.text}</div>` : ''}`);
      o.row = o.ov.querySelector(".ffrow"); o.chips = [...o.ov.querySelectorAll(".ffch")]; o.bd = o.ov.querySelector('.bd');
    }
    if (f.fx === 'blur' && f.af !== false) o.ov = overlay(sc.el, 'af', '<i class="c1"></i><i class="c2"></i><i class="c3"></i><i class="c4"></i><b>AF</b>');
    if (o.ov && f.y != null) o.ov.style.top = f.y + 'px';
    return o;
  });
}
function center(sc, el) { return el ? [el.offsetLeft + el.offsetWidth / 2, el.offsetTop + el.offsetHeight / 2] : [sc.main.clientWidth / 2, sc.main.clientHeight / 2]; }
function applyFx(sc, t, visible) {
  let k = 1, org = null, blur = 0, dim = 1;
  for (const f of sc.fx) {
    const u = t - f.t;
    if (f.ov) f.ov.style.display = 'none';
    if (!visible) continue;
    if (f.fx === 'punch' || f.fx === 'drop') {            // 一瞬ズームイン: in 0.08s, hold, back by 0.6s
      const S = f.scale || 1.4;
      if (u >= 0 && u < 0.6) { org = center(sc, f.target); k *= u < 0.08 ? 1 + (S - 1) * easeOut(u / 0.08) : u < 0.25 ? S : 1 + (S - 1) * (1 - easeInOut((u - 0.25) / 0.35)); }
    } else if (f.fx === 'qzoom') {                         // 問いかけズーム: push in over 0.5s, hold, release at `until`
      const S = f.scale || 1.45;
      if (u >= 0) { let z = easeInOut(u / (f.dur || 0.5)); if (f.until != null && t > f.until) z *= 1 - easeInOut((t - f.until) / 0.35); if (z > 0) { org = center(sc, f.target); k *= 1 + (S - 1) * z; } }
    } else if (f.fx === 'blur') {                          // ぼかし→ピント: focus within `dur` (<= 1s)
      const d = f.dur || 0.8, z = u < 0 ? 0 : easeOut(u / d);
      blur = Math.max(blur, (f.px || 24) * (1 - z)); k *= 1 + 0.05 * (1 - z);
      if (f.ov && u < d + 0.75) {
        const el = f.target || sc.main, base = f.target ? [sc.main.offsetLeft + el.offsetLeft, sc.main.offsetTop + el.offsetTop] : [sc.main.offsetLeft, sc.main.offsetTop];
        const sc2 = 1.3 - 0.3 * z, pad = 26, w = el.offsetWidth + pad * 2, h = el.offsetHeight + pad * 2;
        const cx = base[0] + el.offsetWidth / 2, cy = base[1] + el.offsetHeight / 2;
        Object.assign(f.ov.style, { display: 'block', left: (cx - w * sc2 / 2) + 'px', top: (cy - h * sc2 / 2) + 'px', width: (w * sc2) + 'px', height: (h * sc2) + 'px',
          opacity: u < d + 0.4 ? 1 : 1 - clamp((u - d - 0.4) / 0.35) });
        f.ov.classList.toggle('ok', u >= d);
      }
    } else if (f.fx === 'count') {                         // 高速カウントダウン: n..1, `step` s per number
      const n = f.n || 3, st = f.step || 0.3, end = n * st;
      if (u >= 0 && u < end + 0.15) {
        f.ov.style.display = 'flex';
        const i = Math.min(n - 1, Math.floor(u / st)), v = (u - i * st) / st;
        f.ov.querySelector('.num').textContent = n - i;
        f.ov.querySelector('.num').style.transform = `scale(${0.6 + 0.4 * backOut(v / 0.5)})`;
        f.ov.querySelector('.fg').style.strokeDashoffset = 553 * clamp(u / end);
        f.ov.style.opacity = u < end ? 1 : 1 - clamp((u - end) / 0.15);
      }
      if (u < end) dim = 0;
    } else if (f.fx === 'ff') {                            // タイムライン早送り: dates rush past the playhead, then land on the last one
      const D = f.dur || 1.2, H = f.hold || 0.4, n = f.chips.length, end = D + H, W = 340;
      if (u >= 0 && u < end + 0.2) {
        f.ov.style.display = 'block';
        const p = clamp(u / D), e = p < 0.8 ? 0.9 * p / 0.8 : 0.9 + 0.1 * easeOut((p - 0.8) / 0.2), pos = e * (n - 1);
        f.row.style.transform = `translateX(${540 - 150 - pos * W}px)`;
        f.chips.forEach((c, i) => { const dd = Math.abs(i - pos); c.classList.toggle('on', dd < 0.5);
          c.style.transform = `skewX(${p < 0.8 ? -9 : -9 * (1 - (p - 0.8) / 0.2)}deg) scale(${dd < 0.5 ? 1.1 : 0.9})`; });
        f.bd.style.opacity = p < 1 && Math.floor(u / 0.16) % 2 ? 0.45 : 1;
        f.ov.style.opacity = u < end ? 1 : 1 - clamp((u - end) / 0.2);
      }
      if (u < end) dim = 0;
    } else if (f.fx === 'cut') {                           // 画面割り込み: panel slides in from the right in 0.3s
      const hold = f.until != null ? f.until - f.t : (f.hold || 1e9);
      if (u >= 0 && u < hold + 0.25) {
        const x = u < hold ? 1100 * (1 - easeOut(u / 0.3)) : -1100 * easeInOut((u - hold) / 0.25);
        Object.assign(f.ov.style, { display: 'block', transform: `translateX(${x}px)` });
        dim = Math.min(dim, u < hold ? 1 - 0.6 * clamp(u / 0.3) : 0.4 + 0.6 * clamp((u - hold) / 0.25));
      }
    }
  }
  sc.main.style.transformOrigin = org ? `${org[0]}px ${org[1]}px` : '';
  sc.main.style.transform = k !== 1 ? `scale(${k})` : '';
  sc.main.style.filter = blur > 0.05 ? `blur(${blur.toFixed(2)}px)` : '';
  sc.main.style.opacity = dim;
}
const lastScene = TL.scenes[TL.scenes.length - 1].name;
const chunks = TL.lines.flatMap(l => l.chunks);
const subbox = document.getElementById('subbox');
let lastSub = null;

window.seek = function (t) {
  document.getElementById('grid').style.transform = `translate(${(t * 6) % 90}px, ${(t * 9) % 90}px)`;
  document.getElementById('b1').style.transform = `translate(${Math.sin(t * 0.35) * 80}px, ${Math.cos(t * 0.27) * 60}px)`;
  document.getElementById('b2').style.transform = `translate(${Math.cos(t * 0.3) * 70}px, ${Math.sin(t * 0.22) * 90}px)`;
  document.getElementById('prog').style.width = (1080 * clamp(t / TL.total)) + 'px';
  for (const { el, s } of scenes) {
    const tin = t - s.start, tout = s.end - t;
    let o = 0, tf = '';
    if (tin >= 0 && tout > -0.001) {
      o = Math.min(s.start === 0 ? 1 : clamp(tin / 0.18), s.name === lastScene ? 1 : clamp(tout / 0.14));
      tf = `scale(${1 + 0.02 * clamp(tin / Math.max(1, s.end - s.start))}) translateY(${s.start === 0 ? 0 : (1 - easeOut(tin / 0.3)) * 30}px)`;
    }
    el.style.opacity = o; el.style.transform = tf; el.style.display = o > 0 ? 'block' : 'none';
  }
  for (const sc of scenes) if (sc.fx.length) applyFx(sc, t, sc.el.style.display !== 'none');
  for (const { el, t0, anim } of els) {
    const u = t - t0;
    if (u < 0) { el.style.opacity = 0; continue; }
    const r = anims[anim](u); el.style.opacity = r.o; el.style.transform = r.tf;
  }
  for (const { el, t0 } of hls) {
    const on = t >= t0;
    el.style.borderColor = on ? 'var(--red)' : 'transparent';
    const tag = el.querySelector('.tag'); if (tag) tag.style.opacity = on ? 1 : 0;
    el.style.transform = on ? `scale(${1 + 0.05 * Math.sin(clamp((t - t0) / 0.3) * Math.PI)})` : '';
  }
  let cur = null;
  for (let i = 0; i < chunks.length; i++) {
    const next = chunks[i + 1];
    if (t >= chunks[i].start - 0.05 && (!next || t < next.start - 0.05)) { cur = chunks[i]; break; }
  }
  if (cur) {
    if (cur !== lastSub) {
      subbox.innerHTML = cur.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\[\[(.+?)\]\]/g, '<em>$1</em>');
      lastSub = cur;
    }
    const u = t - (cur.start - 0.05);
    subbox.style.opacity = clamp(u / 0.08);
    subbox.style.transform = `scale(${0.94 + 0.06 * easeOut(u / 0.14)})`;
  } else subbox.style.opacity = 0;
};
window.READY = true;
