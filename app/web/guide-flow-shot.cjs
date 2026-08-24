const { chromium } = require('playwright-core');
const OUT = '/tmp/claude-1000/-home-bilal-Desktop-Blockchain-DecExam/b8be21be-af82-42f4-9e83-952c48e3c77b/scratchpad';

(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--ignore-certificate-errors'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1400 }, ignoreHTTPSErrors: true });

  await page.goto('https://localhost:4173/guide?role=creator', { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/flow-creator.png`, fullPage: true });
  console.log('captured flow-creator.png');

  await page.goto('https://localhost:4173/guide?role=taker', { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${OUT}/flow-taker.png`, fullPage: true });
  console.log('captured flow-taker.png');

  // click through a couple of flow tabs on the creator role to confirm interactivity
  await page.goto('https://localhost:4173/guide?role=creator', { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  const tabs = await page.locator('.landing-flow-tab').all();
  if (tabs[1]) {
    await tabs[1].click();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/flow-creator-tab2.png`, fullPage: false });
    console.log('captured flow-creator-tab2.png');
  }

  await browser.close();
})();
