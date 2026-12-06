// Render a reel page frame-by-frame with Playwright and encode with ffmpeg.
//
//   node render.js <reel.html> <timeline.json> <out.mp4> [--workers 3]
//   node render.js <reel.html> <timeline.json> <prefix> --stills t1,t2,...   (PNG per time)
//   node render.js <reel.html> <timeline.json> - --check                      (layout overflow report)
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const [htmlPath, tlPath, out] = args;
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const TL = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
const FPS = TL.fps;

async function openPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  await page.addInitScript(tl => { window.TL = tl; }, TL);
  page.on('pageerror', e => { console.error('PAGE ERROR', e); process.exit(1); });
  await page.goto('file://' + path.resolve(htmlPath));
  await page.waitForFunction(() => window.READY === true);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

(async () => {
  const browser = await chromium.launch();
  if (args.includes('--check')) {
    const page = await openPage(browser);
    const res = await page.evaluate(() => [...document.querySelectorAll('.scene')].map(s => {
      s.style.display = 'block'; s.style.opacity = 1;
      const m = s.querySelector('.main');
      const r = { scene: s.dataset.scene, content: m.scrollHeight, box: m.clientHeight };
      const wide = [...m.querySelectorAll('*')].filter(e => e.scrollWidth > e.clientWidth + 2 && getComputedStyle(e).overflow !== 'visible');
      r.over = m.scrollHeight > m.clientHeight + 1;
      s.style.display = 'none';
      return r;
    }));
    console.log(JSON.stringify(res));
    await browser.close();
    return;
  }
  const stills = opt('--stills', null);
  if (stills) {
    const page = await openPage(browser);
    for (const s of stills.split(',')) {
      const t = parseFloat(s);
      await page.evaluate(t => window.seek(t), t);
      const f = `${out}_${t.toFixed(2)}.png`;
      await page.screenshot({ path: f });
      console.log(f);
    }
    await browser.close();
    return;
  }
  const total = Math.ceil(TL.total * FPS);
  const W = parseInt(opt('--workers', '3'));
  const per = Math.ceil(total / W);
  const segs = [];
  const t0 = Date.now();
  await Promise.all([...Array(W).keys()].map(async w => {
    const a = w * per, b = Math.min(total, a + per);
    const seg = out.replace(/\.mp4$/, '') + `_seg${w}.mp4`;
    segs[w] = seg;
    const page = await openPage(browser);
    const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(FPS), seg], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise(r => ff.on('close', r));
    for (let f = a; f < b; f++) {
      await page.evaluate(t => window.seek(t), f / FPS);
      const buf = await page.screenshot({ type: 'jpeg', quality: 95 });
      if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
      if (w === 0 && f % 150 === 0) console.log(`frame ${f}/${b} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    }
    ff.stdin.end();
    await done;
  }));
  await browser.close();
  const list = out.replace(/\.mp4$/, '') + '_segs.txt';
  fs.writeFileSync(list, segs.map(s => `file '${path.resolve(s)}'`).join('\n'));
  await new Promise((res, rej) => spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', out], { stdio: 'inherit' })
    .on('close', c => c === 0 ? res() : rej(new Error('concat failed'))));
  segs.forEach(s => fs.unlinkSync(s)); fs.unlinkSync(list);
  console.log('video:', out, `${((Date.now() - t0) / 1000).toFixed(0)}s`);
})();
