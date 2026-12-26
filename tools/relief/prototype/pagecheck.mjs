import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
const url = 'file://' + process.argv[2];
const b = await chromium.launch();
for (const [w, h, name] of [[390, 844, 'phone'], [1280, 900, 'desk']]) {
  const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await p.goto(url); await p.waitForTimeout(800);
  const over = await p.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('.scroll,.car,nav')).map(e => e.tagName + '.' + e.className).slice(0, 8));
  const broken = await p.evaluate(() => [...document.images].filter(i => !i.complete || !i.naturalWidth).map(i => i.src).filter(s => !s.includes('lazy')));
  console.log(name, 'overflowing:', JSON.stringify(over), 'docW', await p.evaluate(() => document.documentElement.scrollWidth));
  await p.screenshot({ path: (process.argv[3] || '/tmp/claude-0/s/032171818459/scratchpad/relief/look') + '/check-' + name + '.png', fullPage: false });
  await p.evaluate(() => document.querySelectorAll('img').forEach(i => i.loading = 'eager')); await p.waitForTimeout(1500);
  console.log(name, 'broken images', JSON.stringify(await p.evaluate(() => [...document.images].filter(i => !i.naturalWidth).map(i => i.getAttribute('src')))));
}
await b.close();
