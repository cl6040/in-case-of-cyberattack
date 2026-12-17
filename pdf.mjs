// All processing happens in the browser, using the unchanged blank template.
let pdfTemplate;
let unicodeFontBytes;
export function configurePdf(template, font) { pdfTemplate = template; unicodeFontBytes = font; }

function wrapLines(text, font, size, width) {
  const lines = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = '';
    for (const char of paragraph) {
      const candidate = line + char;
      if (line && font.widthOfTextAtSize(candidate, size) > width) {
        const space = line.lastIndexOf(' ');
        if (space > 0) { lines.push(line.slice(0, space)); line = line.slice(space + 1) + char; }
        else { lines.push(line); line = char; }
      } else line = candidate;
    }
    lines.push(line);
  }
  return lines;
}
function fitSize(text, font, spec) {
  for (let size = 10; size >= 6; size -= .25) {
    const lines = spec.multiline ? wrapLines(text, font, size, spec.width - 6) : [text.replace(/\r?\n/g, ' ')];
    if (lines.every(s => font.widthOfTextAtSize(s, size) <= spec.width - 6) &&
        (!spec.multiline || lines.length * size * 1.2 <= spec.height - 4)) return size;
  }
  const e = new Error(`Shorten "${spec.label}"${spec.row ? ` (row ${spec.row})` : ''} on page ${spec.page} so it fits the PDF. Your text has been kept in the app.`);
  e.fieldId = spec.id;
  throw e;
}
export async function makePdf(schema, values, password) {
  if (typeof password !== 'string' || password.length < 12 || new TextEncoder().encode(password).length > 127) throw new Error('Use a PDF password of at least 12 characters and no more than 127 UTF-8 bytes.');
  const { PDFDocument, StandardFonts } = globalThis.PDFLib;
  const doc = await PDFDocument.load(pdfTemplate.slice());
  const form = doc.getForm();
  let font = await doc.embedFont(StandardFonts.Helvetica);
  const allText = schema.fields.filter(f => f.type === 'text').map(f => values[f.id] || '').join('');
  try { font.encodeText(allText); }
  catch {
    doc.registerFontkit(globalThis.fontkit);
    font = await doc.embedFont(unicodeFontBytes.slice(), { subset: true });
    const supported = new Set(font.getCharacterSet());
    const unsupported = [...new Set([...allText].filter(c => !['\n', '\r'].includes(c) && !supported.has(c.codePointAt(0))))];
    if (unsupported.length) throw new Error(`The PDF font cannot display these characters: ${unsupported.slice(0, 8).join(' ')}. Replace them before exporting. Your entries are still saved.`);
  }
  for (const spec of schema.fields) {
    if (spec.type === 'checkbox') {
      const field = form.getCheckBox(spec.id);
      if (values[spec.id]) field.check(); else field.uncheck();
    } else {
      const field = form.getTextField(spec.id);
      const text = String(values[spec.id] || '');
      const normalized = spec.multiline ? text : text.replace(/\r?\n/g, ' ');
      field.setText(normalized);
      field.setFontSize(fitSize(normalized, font, spec));
      field.disableScrolling();
      field.updateAppearances(font);
    }
  }
  form.updateFieldAppearances(font);
  doc.setTitle('Digital Disruption Household Preparedness Form');
  doc.setSubject('Completed locally on your device');
  // Retain the fields so the downloaded PDF can still be edited in a PDF reader.
  const protectedDoc = await globalThis.PDFProtect.PDF.load(await doc.save());
  protectedDoc.setProtection({ userPassword: password, ownerPassword: password, algorithm: 'AES-256' });
  return protectedDoc.save();
}
