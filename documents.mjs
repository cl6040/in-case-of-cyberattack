// Documents are untrusted data. No instructions, links or scripts are executed.
let activeOcr = null;
let activeDocumentCancel = null;
let extractionToken = 0;
function docDecode(text) { return Uint8Array.from(atob(text), c => c.charCodeAt(0)); }
export function cancelDocumentExtraction() {
  extractionToken++;
  activeDocumentCancel?.(); activeDocumentCancel = null;
  if (activeOcr) { activeOcr.terminate(); activeOcr = null; }
}
export function suggestDocumentFields(text) {
  const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const reference = text.match(/(?:account|policy|customer|member)\s*(?:number|no\.?|#|reference|id)?\s*[:#-]?\s*([A-Z0-9][A-Z0-9 -]{3,35})/i)?.[1]?.trim() || '';
  const phone = text.match(/(?:\+?1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]\d{3}[ .-]\d{4}/)?.[0] || '';
  const website = text.match(/(?:https?:\/\/|www\.)[a-z0-9][a-z0-9.-]+\.[a-z]{2,}(?:\/[a-z0-9_./-]*)?/i)?.[0] || '';
  const labelled = text.match(/(?:provider|company|insurer|bank)\s*:\s*([^\r\n]+)/i)?.[1]?.trim();
  const provider = labelled || lines.find(s => s.length > 2 && s.length < 90 && !/^(account|policy|customer|invoice|statement|bill|date|amount|page|total|due|service address|\d)/i.test(s)) || '';
  return { provider, reference, contact: [phone, website].filter(Boolean).join(' / ') };
}
export async function extractLocalDocument(file, password, progress) {
  const token = ++extractionToken;
  if (file.size > 15 * 1024 * 1024) throw new Error('Choose a file smaller than 15 MB.');
  let text = '';
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    const pdf = await globalThis.PDFProtect.PDF.load(new Uint8Array(await file.arrayBuffer()), password ? { credentials: password } : undefined);
    try {
      if (pdf.isEncrypted && !pdf.isAuthenticated) throw new Error('This PDF needs its document password. Enter it and select the file again.');
      if (pdf.getPageCount() > 20) throw new Error('Choose a PDF with 20 pages or fewer.');
      const pages = pdf.extractText();
      text = pages.map(p => p.text).join('\n\n');
      if (!text.trim()) throw new Error('No selectable text was found. For a scanned PDF, save or photograph a page as a PNG or JPEG, then import that image for on-device OCR.');
    } finally { /* PDF and bytes remain in memory only and are released after this call. */ }
  } else if (/\.(txt|csv)$/i.test(file.name) || file.type === 'text/plain') {
    text = await file.text();
  } else if (/\.(png|jpe?g|webp)$/i.test(file.name) || /^image\/(png|jpeg|webp)$/.test(file.type)) {
    const bitmap = await createImageBitmap(file);
    if (bitmap.width * bitmap.height > 40000000) { bitmap.close(); throw new Error('Choose an image smaller than 40 megapixels.'); }
    const ratio = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas'); canvas.width = Math.round(bitmap.width * ratio); canvas.height = Math.round(bitmap.height * ratio);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
    if (token !== extractionToken) return '';
    const assets = globalThis.OCR_ASSETS;
    // Supply bundled language bytes in memory. Tesseract's string-language
    // path is intercepted inside this worker; no network fetch occurs.
    const languageUrl = 'blob:in-case-of-cyberattack-language/eng.traineddata.gz';
    const languageShim = `const originalOcrFetch = self.fetch.bind(self); self.fetch = (url, ...args) => String(url) === ${JSON.stringify(languageUrl)} ? Promise.resolve(new Response(Uint8Array.from(atob(${JSON.stringify(assets.language)}), c => c.charCodeAt(0)))) : originalOcrFetch(url, ...args);\n`;
    const workerCode = languageShim + new TextDecoder().decode(docDecode(assets.core)) + '\n' + new TextDecoder().decode(docDecode(assets.worker));
    const workerUrl = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
    let worker;
    let cancelRead, rejectRead, deadline;
    const cancelled = new Promise(resolve => { cancelRead = () => resolve(null); });
    const failed = new Promise((_, reject) => { rejectRead = reject; deadline = setTimeout(() => reject(new Error('Text recognition took too long. Try a smaller, sharper image.')), 90000); });
    activeDocumentCancel = cancelRead;
    let initializing;
    try {
      initializing = globalThis.Tesseract.createWorker('eng', 1, {
        workerPath: workerUrl, workerBlobURL: false, corePath: 'embedded-core.js', cacheMethod: 'none',
        langPath: 'blob:in-case-of-cyberattack-language',
        errorHandler: () => rejectRead(new Error('On-device text recognition could not start. Try a smaller image or a current browser.')),
        logger: m => { if (token === extractionToken) progress?.(m.status === 'recognizing text' ? `Reading image: ${Math.round(m.progress * 100)}%` : 'Preparing on-device text recognition…'); }
      });
      worker = await Promise.race([initializing, cancelled, failed]);
      if (!worker) { initializing.then(w => w.terminate()).catch(() => {}); return ''; }
      if (token !== extractionToken) return '';
      activeOcr = worker;
      const result = await Promise.race([worker.recognize(canvas), cancelled, failed]);
      text = result?.data.text || '';
    } finally {
      clearTimeout(deadline);
      if (activeDocumentCancel === cancelRead) activeDocumentCancel = null;
      if (worker) await worker.terminate();
      if (activeOcr === worker) activeOcr = null;
      URL.revokeObjectURL(workerUrl); canvas.width = canvas.height = 0;
    }
  } else throw new Error('Choose a PDF, TXT, CSV, PNG, JPEG or WebP file.');
  if (token !== extractionToken) return '';
  if (!text.trim()) throw new Error('No readable text was found. Try a sharper, upright image with good lighting.');
  if (text.length > 60000) throw new Error('This document has too much text. Import a smaller document or an individual page.');
  return text;
}
