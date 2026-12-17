import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '@playwright/test');
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const base = process.env.TEST_URL || 'http://127.0.0.1:4173/';
const pass = 'river orchard lantern mountain';
async function create(page) {
  await page.goto(base); await page.locator('#gate').waitFor({ state: 'visible' });
  await page.locator('#gate-pass').fill(pass); await page.locator('#gate-confirm').fill(pass); await page.locator('#gate-submit').click();
  await page.locator('#workspace').waitFor({ state: 'visible' });
}
async function unlock(page) {
  await page.locator('#gate-pass').fill(pass); await page.locator('#gate-submit').click();
  await page.locator('#workspace').waitFor({ state: 'visible' });
}
try {
  const context = await browser.newContext(); const page = await context.newPage();
  await page.clock.install(); await create(page);
  await page.locator('#field_001').fill('Auto lock private entry');
  await page.clock.fastForward(310000);
  await page.locator('#gate').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#plan-form').textContent(), '');
  await unlock(page); assert.equal(await page.locator('#field_001').inputValue(), 'Auto lock private entry');
  console.log('PASS: idle auto-lock clears editor and preserves encrypted data');
  const second = await context.newPage(); await second.goto(base); await second.locator('#gate').waitFor({ state: 'visible' }); await unlock(second);
  await second.locator('#field_001').fill('Newer tab value');
  await page.locator('#gate').waitFor({ state: 'visible' });
  await unlock(page); assert.equal(await page.locator('#field_001').inputValue(), 'Newer tab value');
  console.log('PASS: cross-tab changes lock the older editor without overwriting the new save');
  await context.close();

  const limited = await browser.newContext({ acceptDownloads: true });
  const memory = await limited.newPage();
  await memory.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.includes('encrypted-plan.v1')) throw new DOMException('Full', 'QuotaExceededError');
      return original.call(this, key, value);
    };
  });
  await create(memory); await memory.locator('#field_001').fill('Memory only private plan');
  const backupWait = memory.waitForEvent('download'); await memory.locator('#backup-button').click();
  const backup = await backupWait;
  await backup.saveAs(resolve(fileURLToPath(new URL('../test-results/', import.meta.url)), 'memory-backup.cyberplan'));
  await memory.locator('#lock-button').click(); await memory.locator('#gate').waitFor({ state: 'visible' });
  assert.equal(await memory.locator('#plan-form').textContent(), '');
  await unlock(memory); assert.equal(await memory.locator('#field_001').inputValue(), 'Memory only private plan');
  console.log('PASS: full/blocked storage still permits encrypted backup download and in-memory locking');
  await limited.close();
} finally { await browser.close(); }
