const { chromium } = require('playwright-core');

const PDA = process.argv[2] || 'Gc38GTkPVFjpENz7J1fnPQBWoGXsKG7cHrX8SgsCeAZj';
const BASE = 'https://decexam-dev.vercel.app';
const OUT = '/tmp/claude-1000/-home-bilal-Desktop-Blockchain-DecExam/b8be21be-af82-42f4-9e83-952c48e3c77b/scratchpad';

(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });

  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.setItem('decexam:role', 'taker'));

  await page.goto(`${BASE}/session/${PDA}/take?roll=1`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);

  await page.screenshot({ path: `${OUT}/g-taker-2-exam.png`, clip: { x: 0, y: 0, width: 880, height: 700 } });
  console.log('captured g-taker-2-exam.png (cropped to exclude toasts/log panel)');

  await browser.close();
})();
