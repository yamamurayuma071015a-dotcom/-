// Subtitle fit check: every subtitle chunk must render in exactly the number of lines it was written with
// (a 3rd line runs into the footnote; an unplanned wrap breaks words).
//   node subcheck.js <spec.json> [<spec.json> ...]     prints one line per problem, nothing when all fit
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  const css = fs.readFileSync(path.join(__dirname, 'base.css'), 'utf8');
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1080, height: 1920 } });
  await p.setContent(`<html><head><style>${css}</style></head><body><div id="sub"><div id="subbox" style="opacity:1"></div></div></body></html>`);
  await p.evaluate(() => document.fonts.ready);
  for (const f of process.argv.slice(2)) {
    const s = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const l of s.lines) for (const ch of l.sub) {
      const lines = await p.evaluate((t) => {
        const e = document.getElementById('subbox');
        e.innerHTML = t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\[\[(.+?)\]\]/g, '<em>$1</em>');
        const cs = getComputedStyle(e);
        return Math.round((e.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)) / parseFloat(cs.lineHeight));
      }, ch);
      const want = ch.split('\n').length;
      if (lines !== want || want > 2) console.log(`  SUBTITLE ${s.slug || path.basename(path.dirname(f))} ${l.id}: written as ${want} line(s), renders as ${lines} -> ${JSON.stringify(ch)}`);
    }
  }
  await b.close();
})();
