const { chromium } = require('playwright-core');
const OUT = '/tmp/claude-1000/-home-bilal-Desktop-Blockchain-DecExam/b8be21be-af82-42f4-9e83-952c48e3c77b/scratchpad';

(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--ignore-certificate-errors'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true });

  for (const role of ['creator', 'taker']) {
    await page.goto(`https://localhost:4173/guide?role=${role}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);
    const tabs = await page.locator('.landing-flow-tab').all();
    console.log(role, 'tab count:', tabs.length);
    for (let i = 0; i < tabs.length; i++) {
      await tabs[i].click();
      await page.waitForTimeout(250);
      const img = page.locator('.landing-flow-preview img');
      const broken = await img.evaluate((el) => !el.complete || el.naturalWidth === 0).catch(() => true);
      console.log(`  ${role} tab ${i + 1}: image broken =`, broken);
      await page.screenshot({ path: `${OUT}/final-${role}-tab${i + 1}.png`, clip: { x: 0, y: 0, width: 1280, height: 900 } });
    }
  }

  await browser.close();
})();
