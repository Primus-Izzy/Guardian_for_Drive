// Browser test of Guardian for Drive's main flows in a 300 px sidebar and its dialogs: scan a
// chosen folder, see an incomplete scan flagged, handle a bad folder link, save settings and
// save/remove a schedule. google.script.run is wired to the real server code (tools/gas-mock).
//
// Requires Playwright with Chromium: npx playwright install chromium
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createAddonRuntime } from '../tools/gas-mock/index.mjs';
import { loadPlaywright, bridgeScript } from '../tools/ui-harness.mjs';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const pw = loadPlaywright();
const ME = 'owner@acme.example';
const XSS_NAME = '<img src=x onerror="window.__xss=1">';

async function openUi(browser, rt, ui, { width = 300, height = 1400 } = {}) {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on('pageerror', e => errors.push(`page error: ${e.message}`));
  page.on('console', m => m.type() === 'error' && errors.push(`console.error: ${m.text()}`));
  page.on('dialog', dialog => {
    errors.push(`unexpected browser dialog: ${dialog.message()}`);
    dialog.dismiss();
  });
  await page.exposeBinding('__gasCall', async (_source, name, argsJson) => {
    try {
      const value = rt.callFromClient(name, ...JSON.parse(argsJson));
      for (const p of rt.state.clientProblems.splice(0)) errors.push(`unsendable: ${p.problems.join('; ')}`);
      return JSON.stringify({ ok: true, value: value === undefined ? null : value });
    } catch (e) {
      return JSON.stringify({ ok: false, error: e.message });
    }
  });
  await page.exposeBinding('__gasHost', async () => {});
  const bridge = `<script>${bridgeScript(rt.functionNames().filter(n => !n.endsWith('_')))}</script>`;
  await page.setContent(ui.html.replace(/<head[^>]*>/i, m => m + bridge), { waitUntil: 'load' });
  return { page, errors };
}

// True when the element's top edge is on screen and not hidden under the sticky header.
const inView = (page, selector) => page.$eval(selector, el => {
  const top = el.getBoundingClientRect().top;
  return top >= document.querySelector('.header').getBoundingClientRect().bottom && top < window.innerHeight;
});

function runtime() {
  const rt = createAddonRuntime(SRC, {
    spreadsheet: { name: 'Security reviews', sheets: { Notes: [['Our notes']] } },
    user: { email: ME },
    timeZone: 'Asia/Tokyo',
  });
  const folder = (id, name, parent = 'root-folder') => rt.env.registerDriveFile({ id, name, isFolder: true, mimeType: 'application/vnd.google-apps.folder', parents: [parent] });
  const file = (id, name, parent, extra = {}) => rt.env.registerDriveFile({ id, name, mimeType: 'application/vnd.google-apps.document', parents: [parent], ...extra });
  folder('folderClients0001', 'Clients');
  folder('folderOddName0001', XSS_NAME);
  file('fileQuote00000001', 'Quote for Acme', 'folderClients0001', { sharing: { access: 'ANYONE_WITH_LINK', permission: 'VIEW' } });
  file('fileTerms00000001', 'Terms', 'folderClients0001', { viewers: ['buyer@outside.org'] });
  file('fileNotes00000001', 'Meeting notes', 'folderClients0001');
  return rt;
}

test('scan a folder, see an incomplete scan flagged and handle a bad link in the sidebar', { skip: !pw && 'playwright is not installed', timeout: 180000 }, async () => {
  const rt = runtime();
  rt.callFromClient('updateUserSettings', { maxFilesPerScan: 1000, includeNoRiskFiles: true });
  rt.open('FULL');
  rt.call('openSecurityScanner');
  const browser = await pw.chromium.launch();
  try {
    // A laptop-sized sidebar: the results are below the fold unless the page brings them into view.
    const { page, errors } = await openUi(browser, rt, rt.lastUi(), { height: 700 });
    const text = selector => page.textContent(selector);

    // Saved settings are preselected; folders are listed as text, never markup.
    await page.waitForSelector('.folder-item.selected');
    assert.equal(await page.inputValue('#maxFiles'), '1000');
    assert.equal(await page.isChecked('#detailedReport'), true);
    assert.deepEqual(await page.locator('.folder-name').allTextContents(), ['My Drive (Root)', XSS_NAME, 'Clients']);
    assert.equal(await page.evaluate(() => window.__xss), undefined);
    assert.equal(await page.isEnabled('#scanBtn'), true);

    // Scan the Clients folder only.
    await page.click('.folder-item:has-text("Clients")');
    await page.click('#scanBtn');
    await page.waitForFunction(() => document.getElementById('resultsSection').style.display === 'block');
    assert.equal(await text('#highRiskCount'), '1');
    assert.equal(await text('#mediumRiskCount'), '1');
    assert.match(await text('#resultSummary'), /Checked 3 file\(s\) in 1 folder\(s\) of "Clients"/);
    assert.equal(await page.isVisible('#resultCaveats'), false, 'a complete scan carries no warning');
    assert.match(await text('#alertArea'), /Scan complete\. Report: the "Security Scan \d{4}-\d\d-\d\d" sheet\./);
    assert.equal(await inView(page, '#resultsSection'), true, 'the results are scrolled into view');
    const report = rt.sheetNames().find(n => n.startsWith('Security Scan'));
    // The detailed report (saved setting) also lists the folder itself and the file with no risk.
    assert.deepEqual(rt.values(report).slice(6).map(r => [r[0], r[1]]), [['NONE', 'Clients'], ['HIGH', 'Quote for Acme'], ['MEDIUM', 'Terms'], ['NONE', 'Meeting notes']]);
    await page.waitForSelector('.history-item');
    assert.match(await text('.history-item'), /Clients/);
    assert.match(await text('.history-item'), /3 files • 2 risks • 1 public • 1 external/);

    // A Quick Scan that hits its 100-file limit is flagged, and the warning stays.
    for (let i = 0; i < 120; i++) rt.env.registerDriveFile({ id: `fileBulk${String(i).padStart(9, '0')}`, name: `Scan ${i}`, mimeType: 'image/png', parents: ['root-folder'] });
    await page.click('#quickScanAction');
    await page.waitForFunction(() => /did NOT cover everything/.test(document.getElementById('resultCaveats').textContent));
    assert.equal(await page.isVisible('#resultCaveats'), true);
    assert.equal(await inView(page, '#resultsSection'), true, 'started from the top, the results are still brought into view');
    assert.match(await text('#alertArea'), /Scan finished with warnings/);
    assert.match(await text('#resultCaveats'), /folder\(s\) were not scanned/);

    // A pasted link wins over the list; a bad one gets a clear error and nothing is written.
    const sheetsBefore = rt.sheetNames().length;
    await page.fill('#folderLink', 'my clients folder');
    await page.click('#scanBtn');
    await page.waitForSelector('.alert.error');
    assert.match(await text('.alert.error'), /The scan failed: "my clients folder" is not a Google Drive folder link or ID/);
    assert.equal(await inView(page, '.alert.error'), true, 'the error is scrolled into view');
    assert.equal(rt.sheetNames().length, sheetsBefore);

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
});

test('Settings and the scheduler save real values and report invalid input', { skip: !pw && 'playwright is not installed', timeout: 180000 }, async () => {
  const rt = runtime();
  const browser = await pw.chromium.launch();
  try {
    // Settings: an invalid domain is refused with the reason, a valid one is saved for the user.
    rt.call('openSettings');
    const settings = await openUi(browser, rt, rt.lastUi(), { width: 600 });
    await settings.page.waitForSelector('#settingsForm', { state: 'visible' });
    await settings.page.fill('#organizationDomain', 'gmail.com');
    await settings.page.click('#saveBtn');
    await settings.page.waitForSelector('.alert.error');
    assert.match(await settings.page.textContent('.alert.error'), /personal email provider/);
    await settings.page.fill('#organizationDomain', '@Acme.Example');
    await settings.page.selectOption('#maxFilesPerScan', '100');
    await settings.page.uncheck('#emailNotifications');
    await settings.page.click('#saveBtn');
    await settings.page.waitForSelector('.alert.success');
    assert.equal(await settings.page.inputValue('#organizationDomain'), 'acme.example');
    const stored = JSON.parse(rt.state.properties.user.get('guardian_user_settings'));
    assert.deepEqual([stored.organizationDomain, stored.maxFilesPerScan, stored.emailNotifications], ['acme.example', 100, false]);
    assert.deepEqual(settings.errors, []);

    // Scheduler: times are in the spreadsheet's time zone; saving creates one trigger, removing deletes it.
    rt.call('openScheduler');
    const scheduler = await openUi(browser, rt, rt.lastUi(), { width: 500 });
    const page = scheduler.page;
    await page.waitForFunction(() => /Asia\/Tokyo/.test(document.getElementById('timeZoneNote').textContent));
    assert.match(await page.textContent('#currentSchedule'), /No scheduled audit is configured/);
    assert.match(await page.textContent('#emailNote'), /Email summaries are off/);
    await page.waitForFunction(() => document.querySelectorAll('#folderSelect option').length === 3);
    await page.selectOption('#frequency', 'daily');
    await page.selectOption('#hour', '6');
    await page.selectOption('#folderSelect', 'folderClients0001');
    await page.click('#saveBtn');
    await page.waitForFunction(() => /every day around 06:00 \(Asia\/Tokyo\), auditing Clients/.test(document.getElementById('currentSchedule').textContent));
    assert.equal(rt.state.triggers.length, 1);
    assert.deepEqual([rt.state.triggers[0]._spec.atHour, rt.state.triggers[0]._spec.tz], [6, 'Asia/Tokyo']);
    assert.match(await page.textContent('#currentSchedule'), /Last run: not yet/);

    await page.click('#removeBtn');
    await page.waitForFunction(() => /No scheduled audit is configured/.test(document.getElementById('currentSchedule').textContent));
    assert.equal(rt.state.triggers.length, 0);
    assert.deepEqual(scheduler.errors, []);
  } finally {
    await browser.close();
  }
});
