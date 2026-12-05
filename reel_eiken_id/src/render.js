// Render reel.html frame-by-frame with Playwright and encode with ffmpeg.
//
//   node render.js <timeline.json> <out.mp4> [--stills t1,t2,...] [--workers 3]
//
// --stills writes PNG frames at the given seconds next to out (for checking layout).
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const args = process.argv.slice(2);
const tlPath = args[0], out = args[1];
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const TL = JSON.parse(fs.readFileSync(tlPath, 'utf8'));
const html = 'file://' + path.resolve(__dirname, 'reel.html');
const FPS = TL.fps;

async function openPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 }, deviceScaleFactor: 1 });
  await page.addInitScript(tl => { window.TL = tl; }, TL);
  page.on('pageerror', e => { console.error('PAGE ERROR', e); process.exit(1); });
  await page.goto(html);
  await page.waitForFunction(() => window.READY === true);
  await page.evaluate(() => document.fonts.ready);
  return page;
}

function ffmpegSegment(file) {
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', '-pix_fmt', 'yuv420p', '-r', String(FPS), file], { stdio: ['pipe', 'inherit', 'inherit'] });
  return ff;
}

(async () => {
  const browser = await chromium.launch();
  const stills = opt('--stills', null);
  if (stills) {
    const page = await openPage(browser);
    for (const s of stills.split(',')) {
      const t = parseFloat(s);
      await page.evaluate(t => window.seek(t), t);
      const f = out.replace(/\.mp4$/, '') + `_still_${t.toFixed(2)}.png`;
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
    const ff = ffmpegSegment(seg);
    const done = new Promise(r => ff.on('close', r));
    for (let f = a; f < b; f++) {
      await page.evaluate(t => window.seek(t), f / FPS);
      const buf = await page.screenshot({ type: 'jpeg', quality: 95 });
      if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
      if (w === 0 && f % 90 === 0) console.log(`frame ${f}/${b} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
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
