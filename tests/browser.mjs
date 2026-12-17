// Runs only against an isolated browser profile and synthetic test data.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || '@playwright/test');
const base = process.env.TEST_URL || 'http://127.0.0.1:4173/';
const root = fileURLToPath(new URL('../', import.meta.url));
const results = resolve(root, 'test-results'); await mkdir(results, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
const passphrase = 'river orchard lantern mountain';
const errors = [], requests = [];
async function createPlan(page) {
  await page.goto(base);
  await page.getByLabel('Passphrase', { exact: true }).fill(passphrase);
  await page.getByLabel('Confirm passphrase', { exact: true }).fill(passphrase);
  await page.getByRole('button', { name: /Create private plan/ }).click();
  await page.locator('#workspace').waitFor({ state: 'visible' });
}
async function unlock(page) {
  await page.locator('#gate-pass').fill(passphrase);
  await page.locator('#gate-submit').click();
  await page.locator('#workspace').waitFor({ state: 'visible' });
}
async function downloaded(page, button, filename) {
  const wait = page.waitForEvent('download', { timeout: 30000 });
  await button.click();
  if (await page.locator('#pdf-password-dialog').isVisible()) {
    await page.locator('#pdf-pass').fill('private PDF export password');
    await page.locator('#pdf-confirm').fill('private PDF export password');
    await page.locator('#pdf-protected-submit').click();
  }
  const file = await wait; await file.saveAs(resolve(results, filename)); return file;
}
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => requests.push({ method: r.method(), url: r.url(), body: r.postData() }));
  await page.goto(base); await page.locator('#gate').waitFor({ state: 'visible' });
  await page.screenshot({ path: resolve(results, 'desktop-welcome.png'), fullPage: true });
  await createPlan(page);
  await page.locator('#field_001').fill('PRIVATE TEST HOUSEHOLD — 14 Example Road');
  await page.getByRole('button', { name: 'Copy Household name / address', exact: true }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'PRIVATE TEST HOUSEHOLD — 14 Example Road');
  await page.locator('#field_002').click(); await page.keyboard.press('Control+V');
  assert.equal(await page.locator('#field_002').inputValue(), 'PRIVATE TEST HOUSEHOLD — 14 Example Road');
  await page.locator('#field_002').fill('Sample Person');
  const schema = JSON.parse(await readFile(resolve(root, 'schema.json'), 'utf8'));
  const expected = {};
  for (let p = 1; p <= 6; p++) {
    if (p !== 1) await page.locator(`.step[data-page="${p}"]`).click();
    for (const f of schema.fields.filter(f => f.page === p)) {
      if (f.type === 'checkbox') { await page.locator('#' + f.id).check(); expected[f.id] = true; }
      else {
        expected[f.id] = f.id === 'field_001' ? 'PRIVATE TEST HOUSEHOLD — 14 Example Road' : `Entry ${f.id.slice(-3)}`;
        await page.locator('#' + f.id).fill(expected[f.id]);
      }
    }
  }
  await page.locator('#save-status').getByText('Saved on this device', { exact: true }).waitFor();
  const local = await page.evaluate(() => ({ ...localStorage }));
  assert.equal(Object.keys(local).length, 1);
  assert.ok(!JSON.stringify(local).includes('PRIVATE TEST HOUSEHOLD'));
  assert.ok(!JSON.stringify(local).includes(passphrase));
  assert.ok(!JSON.stringify(local).includes('Entry 002'));
  await downloaded(page, page.locator('#pdf-button'), 'all-fields.pdf');
  await downloaded(page, page.locator('#backup-button'), 'backup.cyberplan');
  await page.locator('.step[data-page="1"]').click();
  await page.screenshot({ path: resolve(results, 'desktop-editor.png'), fullPage: true });
  await page.locator('#lock-button').click(); await page.locator('#gate').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#plan-form').textContent(), '');
  assert.equal(await page.locator('#gate-pass').inputValue(), '');
  await page.locator('#gate-pass').fill('this is the wrong passphrase'); await page.locator('#gate-submit').click();
  await page.locator('#gate-error').getByText(/Could not unlock/).waitFor();
  assert.equal(await page.locator('#workspace').isVisible(), false);
  await page.reload(); await unlock(page);
  assert.equal(await page.locator('#field_001').inputValue(), expected.field_001);
  await page.locator('#field_001').fill('x'.repeat(1000));
  await page.locator('#pdf-button').click();
  await page.locator('#pdf-pass').fill('private PDF export password');
  await page.locator('#pdf-confirm').fill('private PDF export password');
  await page.locator('#pdf-protected-submit').click(); await page.locator('#toast').getByText(/Shorten/).waitFor();
  await page.locator('#pdf-password-dialog').getByRole('button', { name: 'Cancel PDF download' }).click();
  assert.equal(await page.locator('#field_001').inputValue(), 'x'.repeat(1000));
  await page.locator('#field_001').fill('Дом семьи / Famille café');
  await downloaded(page, page.locator('#pdf-button'), 'unicode.pdf');
  await page.getByText(/Ready offline · on this device/, { exact: true }).waitFor({ timeout: 30000 });
  await context.setOffline(true); await page.reload(); await unlock(page);
  assert.equal(await page.locator('#field_001').inputValue(), 'Дом семьи / Famille café');
  await page.locator('#field_001').fill('Updated entirely offline');
  await downloaded(page, page.locator('#pdf-button'), 'offline-filled.pdf');
  console.log('PASS: all 133 fields, clipboard, encrypted save, reload, wrong passphrase, long text validation, Unicode and offline PDF');
  assert.ok(requests.every(r => r.method === 'GET' && !r.body && new URL(r.url).origin === new URL(base).origin), 'Only same-origin GETs for public assets are allowed');
  console.log('PASS: no POST requests, third-party requests or form uploads');
  await context.close();

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, hasTouch: true, acceptDownloads: true });
  const phone = await mobile.newPage(); phone.on('pageerror', e => errors.push(e.message));
  await phone.goto(base); await phone.locator('#gate').waitFor({ state: 'visible' });
  await phone.screenshot({ path: resolve(results, 'mobile-welcome.png'), fullPage: true });
  await phone.locator('#import-file').setInputFiles(resolve(results, 'backup.cyberplan'));
  await phone.locator('#restore-dialog').waitFor({ state: 'visible' });
  await phone.locator('#restore-pass').fill(passphrase); await phone.locator('#restore-submit').click();
  await phone.locator('#workspace').waitFor({ state: 'visible' });
  await phone.locator('.step[data-page="1"]').click();
  assert.equal(await phone.locator('#field_001').inputValue(), expected.field_001);
  const overflowing = await phone.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  assert.equal(overflowing, false, 'Mobile page must not scroll horizontally');
  await phone.screenshot({ path: resolve(results, 'mobile-editor.png'), fullPage: true });
  await phone.locator('.step[data-page="3"]').click();
  assert.ok(await phone.getByLabel('Debit', { exact: true }).isChecked());
  await downloaded(phone, phone.locator('#pdf-button'), 'mobile-filled.pdf');
  console.log('PASS: mobile restoration, field mapping, checkboxes, layout and PDF download');
  await mobile.close();

  const standaloneContext = await browser.newContext({ acceptDownloads: true });
  const standalone = await standaloneContext.newPage(); standalone.on('pageerror', e => errors.push(e.message));
  const standaloneRequests = [];
  standalone.on('request', r => { if (/^https?:/.test(r.url())) standaloneRequests.push(r.url()); });
  await standalone.goto(new URL('../offline-app.html', import.meta.url).href);
  await standalone.locator('#gate').waitFor({ state: 'visible' });
  await standalone.locator('#gate-pass').fill(passphrase); await standalone.locator('#gate-confirm').fill(passphrase); await standalone.locator('#gate-submit').click();
  await standalone.locator('#workspace').waitFor({ state: 'visible' });
  await standalone.locator('#field_001').fill('Standalone private plan');
  await downloaded(standalone, standalone.locator('#pdf-button'), 'standalone-filled.pdf');
  assert.equal(standaloneRequests.length, 0);
  console.log('PASS: downloaded standalone HTML fills and exports PDF with zero HTTP requests');
  await standaloneContext.close();
  assert.deepEqual(errors, [], 'No browser JavaScript errors');
  console.log('All browser checks passed.');
} finally { await browser.close(); }
