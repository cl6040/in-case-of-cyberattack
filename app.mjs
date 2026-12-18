import { newVault, seal, unseal, validateEnvelope, fromBase64 } from './crypto.mjs';
import { configurePdf, makePdf } from './pdf.mjs';
import { extractLocalDocument, suggestDocumentFields, cancelDocumentExtraction } from './documents.mjs';

const $ = id => document.getElementById(id);
const STORAGE_KEY = 'in-case-of-cyberattack.encrypted-plan.v1';
const LOCK_AFTER = 5 * 60 * 1000;
const BACKGROUND_LOCK_AFTER = 60 * 1000;
const pageNames = ['Household & contacts', 'Care & essential services', 'Finances & insurance', 'Records & trusted sources', 'Technology & readiness', 'Disruption & recovery'];
const shortNames = ['Household', 'Care', 'Finances', 'Records', 'Readiness', 'Recovery'];
const descriptions = [
  'Start with the people and places that matter. Write down how you’ll find each other when phones or Internet are unavailable.',
  'Keep important phone numbers and backup arrangements for medical, accessibility and home care needs close at hand.',
  'Bring your financial contacts and insurance references together. Use partial account references if full details are stored separately.',
  'Record official phone numbers and websites now, so you can find trusted information during a disruption.',
  'Check the actions you have completed, and record where to find your backups, records and emergency supplies.',
  'Keep track of uncertain transactions, verify them through official channels, and plan your recovery checks.'
];
const sectionNotes = {
  '6. Payment options and financial contacts': 'Select your available payment options. Keep a small amount of emergency cash in small bills.',
  '10. Official information and reporting sources': 'Include emergency, utility, financial and public health sources, local police, the Canadian Anti-Fraud Centre and the Canadian Centre for Cyber Security.',
  '14. Payment / transfer verification': 'If a payment appears to fail, do not repeat it immediately. Record it and verify the status through official channels.'
};
let sessionPassword = null;
let documentRequest = 0;
let schema, vault = null, values = Object.create(null), currentPage = 1;
let savedEnvelope = null, pendingImport = null, lastActivity = Date.now(), hiddenAt = null;
let saveTimer, toastTimer, saveQueue = Promise.resolve(), generation = 0, revision = 0, savedRevision = 0;
let storageAvailable = true, deferredInstall = null, offlineReady = false, busy = false, locking = false;

function toast(message, error = false) {
  clearTimeout(toastTimer);
  $('toast').textContent = message;
  $('toast').classList.toggle('error-toast', error);
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, error ? 11000 : 5500);
}
function download(data, name, type) {
  const blob = new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function cleanPayload(payload) {
  if (!payload || payload.schema !== 1 || !payload.values || typeof payload.values !== 'object' || Array.isArray(payload.values)) {
    throw new Error('This backup uses an unsupported plan format.');
  }
  const clean = Object.create(null);
  for (const f of schema.fields) {
    const value = payload.values[f.id];
    if (f.type === 'checkbox') clean[f.id] = value === true;
    else if (typeof value === 'string' && value.length <= 12000) clean[f.id] = value;
    else if (value !== undefined && value !== '') throw new Error('A backup field contains invalid or oversized data.');
  }
  return clean;
}
function snapshot() { return { schema: 1, values: { ...values }, page: currentPage, savedAt: new Date().toISOString() }; }
function status(text, cls = '') { $('save-status').textContent = text; $('save-status').className = cls; }
function readStored() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const test = `${STORAGE_KEY}.test`;
    try { localStorage.setItem(test, '1'); localStorage.removeItem(test); }
    catch { storageAvailable = false; toast('Browser storage cannot save changes. Download encrypted backups to keep your work.', true); }
    if (!raw) return null;
    return validateEnvelope(JSON.parse(raw));
  } catch (e) {
    // Do not overwrite an existing unreadable vault with a new empty one.
    if (e.name === 'SecurityError' || e.name === 'QuotaExceededError') {
      storageAvailable = false;
      toast('Browser storage is unavailable. Use encrypted backup downloads to keep your work.', true);
      return null;
    }
    throw new Error('The saved plan is damaged or unsupported. Restore an encrypted backup; the existing saved file has not been changed.');
  }
}
function showGate(message = '') {
  document.body.classList.remove('workspace-open');
  $('workspace').hidden = true;
  $('gate').hidden = false;
  $('offline-gate-tools').hidden = false;
  const existing = !!savedEnvelope;
  $('gate-title').textContent = existing ? 'Welcome back. Unlock your plan.' : 'Create your private plan';
  $('gate-description').textContent = existing ? 'Your saved plan is encrypted on this device. Enter your passphrase to continue.' : 'Choose a long, unique passphrase. It protects your saved plan and encrypted backups.';
  $('gate-submit').textContent = existing ? 'Unlock my plan →' : 'Create private plan →';
  $('confirm-wrap').hidden = existing;
  $('gate-confirm').required = !existing;
  $('gate-pass').minLength = existing ? 1 : 12;
  $('gate-pass').autocomplete = existing ? 'current-password' : 'new-password';
  $('gate-pass').value = ''; $('gate-confirm').value = '';
  for (const field of [$('gate-pass'), $('gate-confirm'), $('restore-pass')]) field.type = 'password';
  for (const b of document.querySelectorAll('.password-toggle')) { b.textContent = 'Show'; b.setAttribute('aria-pressed', 'false'); }
  $('gate-error').textContent = message;
  $('gate-submit').disabled = false;
}
function clearSensitiveUI() {
  clearDocumentReview();
  for (const id of ['change-current', 'change-new', 'change-confirm']) $(id).value = '';
  $('plan-form').replaceChildren();
  $('restore-pass').value = '';
  $('gate-pass').value = ''; $('gate-confirm').value = '';
  // Copy stays under user control. Do not read or overwrite the system clipboard.
}
function clearDocumentReview() {
  documentRequest++;
  cancelDocumentExtraction();
  for (const id of ['document-file', 'document-pass', 'document-text', 'document-provider', 'document-reference', 'document-contact']) $(id).value = '';
  $('document-results').hidden = true; $('document-status').textContent = '';
  $('document-existing').textContent = '';
  $('document-replace').checked = false;
  $('document-file').disabled = false;
}
function documentDestination() {
  const type = $('document-target').value, row = +$('document-row').value;
  const config = { utility: [69, 5, 4], bank: [44, 4, 3], insurance: [56, 3, 3], contact: [22, 4, 2] }[type];
  const base = config[0] + (Math.min(row, config[1]) - 1) * 3;
  return { page: config[2], ids: [0, 1, 2].map(i => `field_${String(base + i).padStart(3, '0')}`) };
}
function updateDocumentDestination() {
  const max = { utility: 5, bank: 4, insurance: 3, contact: 4 }[$('document-target').value];
  for (const option of $('document-row').options) option.disabled = +option.value > max;
  if (+$('document-row').value > max) $('document-row').value = '1';
  const dest = documentDestination();
  const fields = ['provider', 'reference', 'contact'];
  const existing = dest.ids.filter((id, i) => $(`document-use-${fields[i]}`).checked && values[id]?.trim());
  $('document-existing').textContent = existing.length ? 'This will replace selected fields in this row. Existing values: ' + dest.ids.map(id => values[id] || '(blank)').join(' ; ') : 'Selected fields will be added to this row. Existing unselected fields are kept.';
  $('document-replace-wrap').hidden = !existing.length;
  $('document-apply').disabled = !!existing.length && !$('document-replace').checked;
}
function showWorkspace() {
  document.body.classList.add('workspace-open');
  $('gate').hidden = true; $('offline-gate-tools').hidden = true; $('workspace').hidden = false;
  lastActivity = Date.now(); hiddenAt = null;
  renderSteps(); renderPage(); updateProgress();
  status(storageAvailable ? 'Saved on this device' : 'Memory only — download a backup', storageAvailable ? '' : 'failed');
}
function queueSave() {
  if (!vault) return Promise.resolve();
  clearTimeout(saveTimer);
  const data = snapshot(), usingVault = vault, usingGeneration = generation, usingRevision = revision;
  status('Saving encrypted…', 'unsaved');
  const task = saveQueue.catch(() => {}).then(async () => {
    const envelope = await seal(data, usingVault);
    if (generation !== usingGeneration) return;
    if (storageAvailable) {
      try {
        if (savedEnvelope && localStorage.getItem(STORAGE_KEY) !== JSON.stringify(savedEnvelope)) throw new Error('The saved plan changed in another tab.');
        localStorage.setItem(STORAGE_KEY, JSON.stringify(envelope));
      }
      catch {
        storageAvailable = false;
        toast('Device storage is full or unavailable. Your plan is held in memory; download an encrypted backup before closing.', true);
      }
    }
    savedEnvelope = envelope;
    savedRevision = usingRevision;
    if (revision === usingRevision) status(storageAvailable ? 'Saved on this device' : 'Memory only — download a backup', storageAvailable ? '' : 'failed');
  });
  saveQueue = task;
  return task;
}
function scheduleSave() {
  revision++; status('Unsaved changes…', 'unsaved'); clearTimeout(saveTimer);
  saveTimer = setTimeout(() => queueSave().catch(e => toast(e.message, true)), 650);
}
async function lock(reason = '') {
  if (!vault || locking || busy) return;
  locking = true;
  try {
    await queueSave();
    if (!storageAvailable) toast('Plan locked in memory. Browser storage is unavailable; download an encrypted backup after unlocking to keep it.', true);
    generation++; vault = null; sessionPassword = null; values = Object.create(null); revision = 0; savedRevision = 0;
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    pendingImport = null; clearSensitiveUI(); showGate(reason);
    window.scrollTo({ top: 0, behavior: 'instant' });
  } catch (e) { toast(e.message, true); }
  finally { locking = false; }
}
function node(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}
async function copyText(text, input) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error();
    await navigator.clipboard.writeText(text);
    toast('Copied. Your device’s clipboard settings apply.');
  } catch {
    if (input) { input.focus(); input.select(); toast('Text selected. Use your device’s Copy command.'); }
    else toast('Clipboard access is unavailable. Select and copy text directly from the fields.', true);
  }
}
function fieldNode(f) {
  if (f.type === 'checkbox') {
    const wrap = node('div', 'check-field'), input = node('input'), label = node('label', '', f.label);
    input.type = 'checkbox'; input.id = f.id; input.name = f.id; input.checked = !!values[f.id]; label.htmlFor = f.id;
    input.addEventListener('change', () => { values[f.id] = input.checked; scheduleSave(); updateProgress(); });
    wrap.append(input, label); return wrap;
  }
  const wrap = node('div', 'form-field'), top = node('div', 'field-label');
  const label = node('label', '', f.label.replace(/\*$/, ''));
  const input = node(f.multiline || f.width > 300 ? 'textarea' : 'input');
  if (input.tagName === 'INPUT') input.type = 'text';
  else input.rows = f.multiline ? 2 : 2;
  input.id = f.id; input.name = f.id; input.autocomplete = 'off'; input.maxLength = 12000;
  input.value = values[f.id] || ''; input.spellcheck = false;
  input.setAttribute('autocapitalize', 'off');
  label.htmlFor = f.id;
  if (f.row) input.setAttribute('aria-label', `${f.label.replace(/\*$/, '')}, row ${f.row}`);
  const copy = node('button', 'copy-field', 'Copy'); copy.type = 'button'; copy.setAttribute('aria-label', `Copy ${f.label}${f.row ? ` row ${f.row}` : ''}`);
  copy.addEventListener('click', () => copyText(input.value, input));
  top.append(label, copy); wrap.append(top, input);
  input.addEventListener('input', () => { values[f.id] = input.value; scheduleSave(); updateProgress(); });
  return wrap;
}
function renderSteps() {
  const steps = $('steps'); steps.replaceChildren();
  for (let page = 1; page <= 6; page++) {
    const b = node('button', 'step'); b.type = 'button'; b.dataset.page = page;
    b.setAttribute('aria-label', `Page ${page}: ${pageNames[page - 1]}`);
    b.append(node('span', 'step-number', String(page)), node('span', 'step-label', matchMedia('(max-width: 700px)').matches ? shortNames[page - 1] : pageNames[page - 1]), node('span', 'step-done'));
    b.addEventListener('click', () => goToPage(page)); steps.append(b);
  }
}
function renderPage() {
  $('page-title').textContent = pageNames[currentPage - 1];
  $('page-eyebrow').textContent = `PAGE ${currentPage} OF 6`;
  $('page-description').textContent = descriptions[currentPage - 1];
  $('page-counter').textContent = `${currentPage} / 6`;
  $('previous-page').disabled = currentPage === 1;
  $('next-page').textContent = currentPage === 6 ? 'Back to first page ↑' : 'Next page →';
  for (const b of $('steps').children) {
    if (+b.dataset.page === currentPage) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current');
  }
  const form = $('plan-form'); form.replaceChildren();
  const fields = schema.fields.filter(f => f.page === currentPage);
  const sections = [...new Set(fields.map(f => f.section))];
  for (const title of sections) {
    const section = node('section', 'form-section'), heading = node('div', 'section-heading');
    const h = node('h2', '', title.replace(/^\d+\. /, '')); h.id = `section-${currentPage}-${sections.indexOf(title)}`;
    section.setAttribute('aria-labelledby', h.id); heading.append(h); section.append(heading);
    if (sectionNotes[title]) section.append(node('p', 'section-note', sectionNotes[title]));
    let lastRowKey, rowContainer;
    for (const f of fields.filter(f => f.section === title)) {
      if (f.table) {
        const key = `${f.table}:${f.row}`;
        if (key !== lastRowKey) {
          const record = node('div', 'record-row'); record.append(node('h3', '', `Entry ${f.row}`));
          rowContainer = node('div', 'record-fields'); record.append(rowContainer); section.append(record); lastRowKey = key;
        }
        rowContainer.append(fieldNode(f));
      } else section.append(fieldNode(f));
    }
    form.append(section);
  }
}
function updateProgress() {
  const filled = f => f.type === 'checkbox' ? values[f.id] === true : !!values[f.id]?.trim();
  const done = schema.fields.filter(filled).length;
  $('progress').max = schema.fields.length; $('progress').value = done;
  $('progress-label').textContent = `${done} of ${schema.fields.length} filled`;
  $('progress-percent').textContent = `${Math.round(done / schema.fields.length * 100)}%`;
  for (const b of $('steps').children) {
    const pageFields = schema.fields.filter(f => f.page === +b.dataset.page);
    b.querySelector('.step-done').textContent = `${pageFields.filter(filled).length}/${pageFields.length}`;
  }
}
function goToPage(page) {
  currentPage = page; renderPage(); updateProgress();
  if (vault) scheduleSave();
  $('page-title').focus({ preventScroll: true });
  window.scrollTo({ top: Math.max(0, $('workspace').offsetTop - 15), behavior: 'instant' });
}
function updateOfflineStatus() {
  const standalone = !!globalThis.OFFLINE_BOOTSTRAP;
  const ready = offlineReady || standalone;
  $('network-status').classList.toggle('ready', ready);
  $('network-status').lastChild.textContent = ready ? (standalone ? 'Offline copy · on this device' : navigator.onLine ? 'Ready offline · on this device' : 'Offline · ready on this device') : navigator.onLine ? 'Online · offline cache not ready' : 'Offline · app files not fully cached';
  $('offline-detail').textContent = ready ? 'This copy is ready to use without a connection. Your saved plan stays on this device.' : 'Keep this page open online until the header says “Ready offline.” If your browser blocks installation, download the separate offline copy below.';
  if (standalone) {
    const link = $('offline-download'); link.href = location.href;
    link.textContent = 'Save another copy of this offline app';
  }
}
async function setupOffline() {
  if (globalThis.OFFLINE_BOOTSTRAP) { offlineReady = true; updateOfflineStatus(); return; }
  if (!('serviceWorker' in navigator) || !['https:', 'http:'].includes(location.protocol)) { updateOfflineStatus(); return; }
  try {
    const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
    const refresh = () => reg.active?.postMessage({ type: 'OFFLINE_STATUS' });
    navigator.serviceWorker.addEventListener('message', e => {
      if (e.source?.scriptURL !== new URL('./sw.js', location.href).href) return;
      if (e.data?.type === 'OFFLINE_READY') { offlineReady = true; updateOfflineStatus(); }
    });
    await navigator.serviceWorker.ready; refresh();
    navigator.serviceWorker.addEventListener('controllerchange', refresh);
    if (navigator.storage?.persisted && !await navigator.storage.persisted()) navigator.storage.persist?.().catch(() => {});
  } catch { updateOfflineStatus(); }
}
async function exportPdf() {
  if (!vault || busy) return;
  busy = true; $('pdf-button').disabled = true; $('pdf-button').textContent = 'Preparing PDF…';
  try {
    await queueSave();
    const pdf = await makePdf(schema, { ...values }, sessionPassword);
    download(pdf, 'household-preparedness-plan.pdf', 'application/pdf');
    toast('Password-protected PDF downloaded using the original six-page template. Open it with your saved-plan passphrase.');
  } catch (e) {
    if (e.fieldId) {
      const spec = schema.fields.find(f => f.id === e.fieldId);
      goToPage(spec.page); $(e.fieldId)?.focus();
    }
    toast(e.message || 'Could not create the PDF. Your entries have been kept.', true);
  } finally { busy = false; $('pdf-button').disabled = false; $('pdf-button').textContent = 'Download filled PDF ↓'; }
}
async function exportBackup() {
  if (!vault || busy) return;
  busy = true; $('backup-button').disabled = true;
  try {
    await queueSave();
    download(JSON.stringify(await seal(snapshot(), vault)), 'household-plan-encrypted.cyberplan', 'application/json');
    toast('Encrypted backup downloaded. You will need your passphrase to restore it.');
  } catch (e) { toast(e.message, true); }
  finally { busy = false; $('backup-button').disabled = false; }
}
function bindEvents() {
  $('gate-form').addEventListener('submit', async e => {
    e.preventDefault(); if (busy) return;
    const passphrase = $('gate-pass').value, confirm = $('gate-confirm').value;
    if (!savedEnvelope && (passphrase.length < 12 || passphrase !== confirm)) {
      $('gate-error').textContent = passphrase !== confirm ? 'The passphrases do not match.' : 'Choose a passphrase with at least 12 characters.'; return;
    }
    busy = true; $('gate-submit').disabled = true; $('gate-error').textContent = '';
    try {
      if (savedEnvelope) {
        const result = await unseal(savedEnvelope, passphrase);
        const clean = cleanPayload(result.payload);
        vault = result.vault; values = clean;
        currentPage = Number.isInteger(result.payload.page) && result.payload.page >= 1 && result.payload.page <= 6 ? result.payload.page : 1;
      } else {
        vault = await newVault(passphrase); values = Object.create(null); currentPage = 1;
        await queueSave();
      }
      sessionPassword = passphrase;
      $('gate-pass').value = ''; $('gate-confirm').value = ''; showWorkspace();
    } catch (err) {
      if (!savedEnvelope) vault = null;
      $('gate-error').textContent = err.message;
    } finally { busy = false; $('gate-submit').disabled = false; }
  });
  $('plan-form').addEventListener('submit', e => e.preventDefault());
  for (const id of ['privacy-button', 'footer-privacy']) $(id).addEventListener('click', () => $('privacy-dialog').showModal());
  for (const id of ['offline-button', 'gate-offline']) $(id).addEventListener('click', () => { updateOfflineStatus(); $('offline-dialog').showModal(); });
  for (const b of document.querySelectorAll('[data-close]')) b.addEventListener('click', () => { if (b.dataset.close === 'document-dialog') clearDocumentReview(); $(b.dataset.close).close(); });
  for (const b of document.querySelectorAll('[data-password]')) b.addEventListener('click', () => {
    const field = $(b.dataset.password), show = field.type === 'password';
    field.type = show ? 'text' : 'password'; b.textContent = show ? 'Hide' : 'Show'; b.setAttribute('aria-pressed', String(show)); b.setAttribute('aria-label', `${show ? 'Hide' : 'Show'} passphrase`);
  });
  $('previous-page').addEventListener('click', () => goToPage(Math.max(1, currentPage - 1)));
  $('next-page').addEventListener('click', () => goToPage(currentPage === 6 ? 1 : currentPage + 1));
  $('copy-page').addEventListener('click', () => {
    const lines = [pageNames[currentPage - 1]], pageFields = schema.fields.filter(f => f.page === currentPage);
    let section = '';
    for (const f of pageFields) {
      if (f.section !== section) { section = f.section; lines.push('', section); }
      if (f.type === 'checkbox') lines.push(`${values[f.id] ? '[x]' : '[ ]'} ${f.label}`);
      else if (values[f.id]) lines.push(`${f.label}${f.row ? ` (entry ${f.row})` : ''}: ${values[f.id]}`);
    }
    copyText(lines.join('\n'));
  });
  $('lock-button').addEventListener('click', () => lock('Your plan is saved and locked on this device.'));
  $('pdf-button').addEventListener('click', exportPdf);
  $('backup-button').addEventListener('click', exportBackup);
  for (const id of ['delete-plan-button', 'gate-delete-plan']) $(id).addEventListener('click', () => {
    if (busy) return;
    $('delete-confirm').value = ''; $('delete-submit').disabled = true; $('delete-error').textContent = '';
    $('delete-plan-dialog').showModal();
  });
  $('delete-confirm').addEventListener('input', () => { $('delete-submit').disabled = $('delete-confirm').value !== 'DELETE'; });
  $('delete-plan-dialog').addEventListener('close', () => { $('delete-confirm').value = ''; });
  $('delete-plan-form').addEventListener('submit', async e => {
    e.preventDefault(); if (busy || $('delete-confirm').value !== 'DELETE') return;
    busy = true; $('delete-submit').disabled = true;
    try {
      clearTimeout(saveTimer); generation++; await saveQueue.catch(() => {});
      localStorage.removeItem(STORAGE_KEY);
      vault = null; sessionPassword = null; values = Object.create(null); savedEnvelope = null; pendingImport = null;
      revision = savedRevision = 0; currentPage = 1; clearSensitiveUI();
      for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
      showGate('Your saved plan has been deleted from this browser. Downloaded files and device backups have not been removed.');
      updateProgress(); window.scrollTo({ top: 0, behavior: 'instant' });
    } catch { $('delete-error').textContent = 'The browser did not allow deletion. Your plan has not been cleared; use your browser’s site-data settings to remove this app’s saved data.'; }
    finally { busy = false; $('delete-submit').disabled = $('delete-confirm').value !== 'DELETE'; }
  });
  $('document-button').addEventListener('click', () => {
    if (!vault || busy) return;
    clearDocumentReview(); $('document-dialog').showModal();
  });
  $('document-dialog').addEventListener('close', clearDocumentReview);
  $('document-file').addEventListener('change', async () => {
    const file = $('document-file').files[0]; if (!file || !vault) return;
    cancelDocumentExtraction(); const documentGeneration = generation;
    const request = ++documentRequest;
    $('document-results').hidden = true; $('document-status').textContent = 'Reading only on this device…';
    $('document-file').disabled = true;
    try {
      const text = await extractLocalDocument(file, $('document-pass').value, message => { $('document-status').textContent = message; });
      if (!text || !vault || generation !== documentGeneration || request !== documentRequest || !$('document-dialog').open) return;
      $('document-text').value = text;
      const suggested = suggestDocumentFields(text);
      for (const field of ['provider', 'reference', 'contact']) {
        $(`document-${field}`).value = suggested[field]; $(`document-use-${field}`).checked = !!suggested[field];
      }
      $('document-replace').checked = false; $('document-results').hidden = false;
      $('document-status').textContent = 'Read locally. Review every suggestion before adding it.';
      updateDocumentDestination();
    } catch (err) {
      if (vault && generation === documentGeneration && request === documentRequest && $('document-dialog').open) $('document-status').textContent = err.message || 'Could not read the document. Try a text PDF or a clearer image.';
    } finally { if (request === documentRequest) { $('document-file').disabled = false; $('document-file').value = ''; $('document-pass').value = ''; } }
  });
  for (const id of ['document-target', 'document-row', 'document-use-provider', 'document-use-reference', 'document-use-contact', 'document-replace']) $(id).addEventListener('change', updateDocumentDestination);
  $('document-apply').addEventListener('click', () => {
    if (!vault || busy) return;
    updateDocumentDestination(); if ($('document-apply').disabled) return;
    const dest = documentDestination(); let count = 0;
    ['provider', 'reference', 'contact'].forEach((field, i) => {
      if ($(`document-use-${field}`).checked) { values[dest.ids[i]] = $(`document-${field}`).value; count++; }
    });
    if (!count) { $('document-status').textContent = 'Select at least one field to add.'; return; }
    scheduleSave(); clearDocumentReview(); $('document-dialog').close(); goToPage(dest.page);
    toast('Reviewed fields added to the plan. The source document was not saved or uploaded.');
  });
  $('change-password-button').addEventListener('click', () => {
    if (!vault || busy) return;
    for (const id of ['change-current', 'change-new', 'change-confirm']) $(id).value = '';
    $('change-error').textContent = '';
    $('change-password-dialog').showModal();
  });
  $('change-password-dialog').addEventListener('close', () => {
    for (const id of ['change-current', 'change-new', 'change-confirm']) $(id).value = '';
  });
  $('change-password-dialog').addEventListener('cancel', e => { if ($('change-submit').disabled) e.preventDefault(); });
  $('change-password-form').addEventListener('submit', async e => {
    e.preventDefault(); if (!vault || busy) return;
    const password = $('change-new').value;
    if ($('change-current').value !== sessionPassword) { $('change-error').textContent = 'The current passphrase is incorrect.'; return; }
    if (password.length < 12 || password !== $('change-confirm').value || password === sessionPassword) {
      $('change-error').textContent = 'Choose a different passphrase with at least 12 characters, and enter it identically in both new-passphrase fields.'; return;
    }
    busy = true; $('change-submit').disabled = true; $('change-error').textContent = '';
    const closeButton = document.querySelector('[data-close="change-password-dialog"]');
    closeButton.disabled = true;
    const expectedGeneration = generation;
    try {
      clearTimeout(saveTimer); await saveQueue.catch(() => {});
      if (!storageAvailable) throw new Error('Device storage is unavailable. Download an encrypted backup before closing; a saved passphrase cannot be changed until storage is available.');
      const nextVault = await newVault(password);
      const nextEnvelope = await seal(snapshot(), nextVault);
      if (!vault || generation !== expectedGeneration) throw new Error('The plan changed or locked in another tab. Unlock the latest saved copy and try again.');
      // Write atomically before replacing the working key. On failure the old
      // passphrase, saved envelope and editable plan remain usable.
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextEnvelope));
      generation++; vault = nextVault; savedEnvelope = nextEnvelope; sessionPassword = password;
      savedRevision = revision; status('Saved on this device');
      $('change-password-dialog').close();
      toast('Passphrase changed. Future PDFs and backups use the new passphrase. Existing downloads keep their original passwords.');
    } catch (err) { $('change-error').textContent = err.message || 'Could not save the new passphrase. Your previous passphrase still works.'; }
    finally { busy = false; $('change-submit').disabled = false; closeButton.disabled = false; }
  });
  for (const id of ['gate-import', 'restore-button']) $(id).addEventListener('click', () => { $('import-file').value = ''; $('import-file').click(); });
  $('import-file').addEventListener('change', async () => {
    const file = $('import-file').files[0]; if (!file) return;
    try {
      if (file.size > 3000000) throw new Error('Choose an encrypted plan backup smaller than 3 MB.');
      pendingImport = validateEnvelope(JSON.parse(await file.text()));
      $('restore-pass').value = ''; $('restore-error').textContent = ''; $('restore-dialog').showModal();
    } catch (e) { pendingImport = null; toast(e.message || 'Could not read that encrypted backup.', true); }
    finally { $('import-file').value = ''; }
  });
  $('restore-dialog').addEventListener('close', () => { pendingImport = null; $('restore-pass').value = ''; });
  $('restore-form').addEventListener('submit', async e => {
    e.preventDefault(); if (!pendingImport || busy) return;
    busy = true; $('restore-submit').disabled = true; $('restore-error').textContent = '';
    try {
      const result = await unseal(pendingImport, $('restore-pass').value);
      const clean = cleanPayload(result.payload);
      // Wait for an earlier save to finish before switching vaults.
      clearTimeout(saveTimer); await saveQueue.catch(() => {});
      if (storageAvailable) localStorage.setItem(STORAGE_KEY, JSON.stringify(pendingImport));
      generation++; vault = result.vault; values = clean; savedEnvelope = pendingImport;
      revision = 0; savedRevision = 0;
      currentPage = Number.isInteger(result.payload.page) && result.payload.page >= 1 && result.payload.page <= 6 ? result.payload.page : 1;
      sessionPassword = $('restore-pass').value;
      $('restore-dialog').close(); showWorkspace(); toast('Backup restored locally. Nothing was uploaded.');
    } catch (err) { $('restore-error').textContent = err.message; }
    finally { busy = false; $('restore-submit').disabled = false; }
  });
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; $('install-button').hidden = false; });
  $('install-button').addEventListener('click', async () => {
    if (!deferredInstall) return;
    await deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; $('install-button').hidden = true;
  });
  window.addEventListener('appinstalled', () => { deferredInstall = null; $('install-button').hidden = true; toast('App installed. Open it once online to confirm offline readiness.'); });
  for (const event of ['pointerdown', 'keydown', 'input', 'scroll']) document.addEventListener(event, () => { lastActivity = Date.now(); }, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenAt = Date.now(); if (vault) queueSave().catch(e => toast(e.message, true));
    } else if (vault && hiddenAt && Date.now() - hiddenAt >= BACKGROUND_LOCK_AFTER) lock('Your plan locked while the app was in the background.');
    else { hiddenAt = null; lastActivity = Date.now(); }
  });
  setInterval(() => { if (vault && !busy && (Date.now() - lastActivity >= LOCK_AFTER || (hiddenAt && Date.now() - hiddenAt >= BACKGROUND_LOCK_AFTER))) lock('Your plan locked after a period of inactivity.'); }, 10000);
  window.addEventListener('beforeunload', e => {
    if ((vault && revision !== savedRevision) || (savedEnvelope && !storageAvailable)) { e.preventDefault(); e.returnValue = ''; }
  });
  window.addEventListener('storage', e => {
    if (e.key !== STORAGE_KEY && e.key !== null) return;
    if (!e.newValue) {
      clearTimeout(saveTimer); generation++; vault = null; sessionPassword = null; values = Object.create(null); savedEnvelope = null; pendingImport = null;
      revision = savedRevision = 0; clearSensitiveUI();
      for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
      showGate('The saved plan was deleted in another tab. This tab has been cleared too.'); return;
    }
    // Another tab has saved a plan. Avoid silently overwriting that tab’s newer plan.
    if (vault) {
      clearTimeout(saveTimer); generation++; vault = null; sessionPassword = null; values = Object.create(null); clearSensitiveUI();
      for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
      pendingImport = null;
    }
    try { savedEnvelope = validateEnvelope(JSON.parse(e.newValue)); showGate('The saved plan changed in another tab. Unlock the latest saved copy to continue.'); }
    catch { showGate('The saved plan changed in another tab. Reload this page before continuing.'); }
  });
  window.addEventListener('pageshow', e => { if (e.persisted && vault) lock('Unlock to resume your saved plan.'); });
  window.addEventListener('online', updateOfflineStatus); window.addEventListener('offline', updateOfflineStatus);
  matchMedia('(max-width: 700px)').addEventListener('change', () => { if (vault) { renderSteps(); renderPage(); updateProgress(); } });
}
async function init() {
  try {
    if (!crypto.subtle) throw new Error('This browser cannot encrypt the plan. Open the HTTPS website in a current browser.');
    let template, font;
    if (globalThis.OFFLINE_BOOTSTRAP) {
      schema = globalThis.OFFLINE_BOOTSTRAP.schema;
      template = fromBase64(globalThis.OFFLINE_BOOTSTRAP.template); font = fromBase64(globalThis.OFFLINE_BOOTSTRAP.font);
    } else {
      const fetchFile = async (url, type) => { const r = await fetch(url, { credentials: 'omit' }); if (!r.ok) throw new Error('Could not load the app files. Reconnect once and reload.'); return type === 'json' ? r.json() : new Uint8Array(await r.arrayBuffer()); };
      [schema, template, font] = await Promise.all([fetchFile('./schema.json', 'json'), fetchFile('./assets/template.pdf'), fetchFile('./assets/DejaVuSans.ttf')]);
    }
    configurePdf(template, font); bindEvents();
    try { savedEnvelope = readStored(); showGate(); }
    catch (e) { showGate(e.message); $('gate-submit').disabled = true; }
    $('loading').hidden = true; updateOfflineStatus(); setupOffline();
  } catch (e) { $('loading').textContent = e.message || 'Could not start the app. Please reload.'; $('loading').setAttribute('role', 'alert'); }
}
init();
