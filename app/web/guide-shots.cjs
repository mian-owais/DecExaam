const { chromium } = require('playwright-core');

const PDA2 = process.argv[2] || 'V3PNW2hGXNiW2UzysCNWYrpHUyGGTLGVyCCBYyJAZpK';
const BASE = 'https://decexam-dev.vercel.app';
const OUT = '/tmp/claude-1000/-home-bilal-Desktop-Blockchain-DecExam/b8be21be-af82-42f4-9e83-952c48e3c77b/scratchpad';

async function shot(page, url, path, opts = {}) {
  await page.goto(url, { waitUntil: 'load', timeout: 45000 });
  await page.waitForTimeout(opts.wait || 800);
  try {
    await page.locator('.log-drawer-close').click({ timeout: 500 });
    await page.waitForTimeout(200);
  } catch {}
  if (opts.clip) {
    await page.screenshot({ path, clip: opts.clip });
  } else {
    await page.screenshot({ path, fullPage: opts.fullPage !== false });
  }
  console.log('captured', path);
}

(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1400 } });

  await page.goto(`${BASE}/login`, { waitUntil: 'load', timeout: 45000 });
  await page.evaluate(() => localStorage.setItem('decexam:role', 'taker'));

  await shot(page, `${BASE}/session/${PDA2}/results?roll=1`, `${OUT}/g-taker-3-results.png`, { wait: 8000, clip: { x: 0, y: 0, width: 1280, height: 1050 } });
  await shot(page, `${BASE}/session/${PDA2}/certificate?roll=1`, `${OUT}/g-taker-4-certificate.png`, { wait: 5000, clip: { x: 0, y: 0, width: 1280, height: 900 } });

  await browser.close();
})();
