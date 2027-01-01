/**
 * File downloads and PDF export helpers.
 *
 * Browsers get a normal Blob download or print window. The Android/iOS app
 * WebView cannot download blob: URLs, so native builds send the bytes to the
 * shell's download bridge (window.WalletPlannerDownload), which saves the file
 * and opens the system share sheet. If the bridge is missing or fails, they
 * fall back to uploading the file for a moment and fetching it through a
 * normal HTTP URL that the shell downloads.
 */

import { apiBase, request } from './api.js';

export function isNativeWebView() {
  try {
    if (document.documentElement.getAttribute('data-native-app') === 'true') return true;
    if (window.WalletPlannerUpdate && window.WalletPlannerUpdate.available === true) return true;
    if (window.WalletPlannerDownload && window.WalletPlannerDownload.available === true) return true;
    if (window.WalletPlannerPdf && window.WalletPlannerPdf.available === true) return true;
    if (window.flutter_inappwebview) return true;
  } catch { /* browser */ }
  return false;
}

function clickAnchor(href, filename, download = true) {
  const link = document.createElement('a');
  link.href = href;
  if (download && filename) link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : '');
    };
    reader.onerror = () => reject(reader.error || new Error('read_failed'));
    reader.readAsDataURL(blob);
  });
}

/** Download a Blob (or string) on desktop, Android WebView and iOS WebView. */
export async function downloadBlobFile(filename, content, type = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const mime = String(blob.type || type || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  const safeName = String(filename || 'walletplanner-export').replace(/[^\w.\-]+/g, '_').slice(0, 80) || 'walletplanner-export';

  // Native app: hand the bytes straight to the shell so exports work offline
  // and do not depend on the server upload/fetch round trip.
  const bridge = window.WalletPlannerDownload;
  if (bridge && typeof bridge.save === 'function') {
    try {
      const base64 = await blobToBase64(blob);
      if (!base64) throw new Error('empty_file');
      const saved = await bridge.save(safeName, mime, base64);
      if (saved && saved.ok === true) return 'download';
      throw new Error(saved?.error || 'native_save_failed');
    } catch (error) {
      console.warn('Native save failed, trying upload:', error?.message || error);
    }
  }

  if (isNativeWebView()) {
    const response = await request(`/api/files/export?name=${encodeURIComponent(safeName)}`, {
      method: 'POST',
      blob: new Blob([blob], { type: mime }),
      timeout: 30_000,
    });
    const key = response?.data?.key;
    if (!key) throw new Error('Export upload failed');
    clickAnchor(`${apiBase()}/api/files-download?key=${encodeURIComponent(key)}`, safeName, true);
    return 'download';
  }

  const url = URL.createObjectURL(new Blob([blob], { type: mime }));
  clickAnchor(url, safeName, true);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'download';
}

/* ------------------------------ PDF generation ---------------------------- */

const PDF_PAGE_W_PT = 595.28;
const PDF_PAGE_H_PT = 841.89;

function bytesFromDataUrl(dataUrl) {
  const base64 = String(dataUrl || '').split(',')[1] || '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function buildPdfFromJpegs(pages) {
  const encoder = new TextEncoder();
  const chunks = [];
  let length = 0;
  const push = (value) => {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    chunks.push(bytes);
    length += bytes.length;
  };
  const offsets = [];
  const totalObjects = 2 + pages.length * 3;
  const addObject = (number, writeBody) => {
    offsets[number] = length;
    push(`${number} 0 obj\n`);
    writeBody();
    push('\nendobj\n');
  };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  addObject(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  const kids = pages.map((_, index) => `${3 + index * 3} 0 R`).join(' ');
  addObject(2, () => push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`));

  pages.forEach((page, index) => {
    const pageObj = 3 + index * 3;
    const contentObj = pageObj + 1;
    const imageObj = pageObj + 2;
    const imageHeightPt = PDF_PAGE_W_PT * (page.height / page.width);
    const content = `q ${PDF_PAGE_W_PT.toFixed(2)} 0 0 ${imageHeightPt.toFixed(2)} 0 ${(PDF_PAGE_H_PT - imageHeightPt).toFixed(2)} cm /Im0 Do Q`;
    addObject(pageObj, () => push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PDF_PAGE_W_PT} ${PDF_PAGE_H_PT}] `
      + `/Resources << /XObject << /Im0 ${imageObj} 0 R >> >> /Contents ${contentObj} 0 R >>`,
    ));
    addObject(contentObj, () => {
      push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    });
    addObject(imageObj, () => {
      push(
        `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} `
        + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.bytes.length} >>\nstream\n`,
      );
      push(page.bytes);
      push('\nendstream');
    });
  });

  const xrefOffset = length;
  push(`xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`);
  for (let number = 1; number <= totalObjects; number += 1) {
    push(`${String(offsets[number] || 0).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

function waitFrame(iframe) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    iframe.addEventListener('load', finish, { once: true });
    setTimeout(finish, 1200);
  });
}

/** Render an HTML document to a real PDF Blob by drawing it on a canvas. */
export async function htmlToPdfBlob(html) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;height:1200px;border:0;visibility:hidden;';
  document.body.appendChild(frame);
  try {
    const loaded = waitFrame(frame);
    frame.srcdoc = html;
    await loaded;
    const doc = frame.contentDocument;
    if (!doc || !doc.body) return null;
    await (doc.fonts?.ready || Promise.resolve()).catch(() => {});
    const width = 794;
    const bodyStyle = frame.contentWindow.getComputedStyle(doc.body);
    const height = Math.max(1, Math.ceil(Math.max(
      doc.documentElement.scrollHeight,
      doc.body.scrollHeight,
      doc.body.getBoundingClientRect().height,
    )));

    const wrapper = doc.createElement('div');
    wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
    wrapper.style.cssText = `width:${width}px;background:#ffffff;`;
    const styleEl = doc.createElement('style');
    styleEl.textContent = [...doc.querySelectorAll('style')].map((node) => node.textContent || '').join('\n');
    wrapper.appendChild(styleEl);

    const body = doc.createElement('div');
    body.style.cssText = [
      `width:${width}px`,
      'box-sizing:border-box',
      'background:#ffffff',
      `color:${bodyStyle.color}`,
      `font-family:${bodyStyle.fontFamily}`,
      `font-size:${bodyStyle.fontSize}`,
      `font-weight:${bodyStyle.fontWeight}`,
      `line-height:${bodyStyle.lineHeight}`,
      `padding:${bodyStyle.padding}`,
      `margin:${bodyStyle.margin}`,
      `letter-spacing:${bodyStyle.letterSpacing}`,
    ].join(';');
    for (const node of [...doc.body.childNodes]) body.appendChild(node.cloneNode(true));
    wrapper.appendChild(body);

    const xhtml = new XMLSerializer().serializeToString(wrapper);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
      + `<foreignObject x="0" y="0" width="${width}" height="${height}">${xhtml}</foreignObject></svg>`;
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Report render failed'));
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    }).catch(() => null);
    if (!image) return null;

    const maxArea = 12_000_000;
    const scale = Math.max(0.75, Math.min(2, Math.sqrt(maxArea / (width * height))));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

    const pageHeightPx = Math.round(width * PDF_PAGE_H_PT / PDF_PAGE_W_PT);
    const pages = [];
    for (let top = 0; top < height; top += pageHeightPx) {
      const sliceHeight = Math.min(pageHeightPx, height - top);
      const pageCanvas = document.createElement('canvas');
      const srcY = Math.round(top * scale);
      const srcH = Math.max(1, Math.round(sliceHeight * scale));
      pageCanvas.width = canvas.width;
      pageCanvas.height = srcH;
      const pageCtx = pageCanvas.getContext('2d');
      if (!pageCtx) return null;
      pageCtx.fillStyle = '#ffffff';
      pageCtx.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      pageCtx.drawImage(canvas, 0, srcY, canvas.width, srcH, 0, 0, canvas.width, srcH);
      const jpeg = pageCanvas.toDataURL('image/jpeg', 0.9);
      pages.push({ width: pageCanvas.width, height: pageCanvas.height, bytes: bytesFromDataUrl(jpeg) });
    }
    if (!pages.length) return null;
    return buildPdfFromJpegs(pages);
  } catch (error) {
    console.warn('PDF render failed:', error?.message || error);
    return null;
  } finally {
    frame.remove();
  }
}

function openPrintWindow(html) {
  let report = null;
  try { report = window.open('', '_blank'); } catch { report = null; }
  if (report) {
    report.document.open();
    report.document.write(html);
    report.document.close();
    report.focus();
    setTimeout(() => { try { report.print(); } catch { /* ignore */ } }, 350);
    return true;
  }
  // Popup blocked: use a hidden iframe to reach the print dialog.
  try {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    frame.srcdoc = html;
    frame.addEventListener('load', () => {
      try { frame.contentWindow?.focus(); frame.contentWindow?.print(); } catch { /* ignore */ }
      setTimeout(() => frame.remove(), 60_000);
    }, { once: true });
    document.body.appendChild(frame);
    return true;
  } catch {
    return false;
  }
}

/**
 * Export an HTML report. Native apps get a real PDF file; browsers open the
 * print dialog (Save as PDF).
 * Returns 'downloaded', 'printed' or 'blocked'.
 */
export async function exportHtmlReport(html, filename) {
  if (isNativeWebView()) {
    // The Android app prints the report with the system WebView print engine:
    // real A4 pages with text and a header/footer on every page.
    const pdfBridge = window.WalletPlannerPdf;
    if (pdfBridge && pdfBridge.available === true && typeof pdfBridge.save === 'function') {
      try {
        const saved = await pdfBridge.save(html, filename);
        if (saved && saved.ok === true) return 'downloaded';
        console.warn('Native PDF export failed:', saved?.error || 'render_failed');
      } catch (error) {
        console.warn('Native PDF export failed:', error?.message || error);
      }
    }
    const blob = await htmlToPdfBlob(html);
    if (!blob) return 'blocked';
    await downloadBlobFile(filename, blob, 'application/pdf');
    return 'downloaded';
  }
  return openPrintWindow(html) ? 'printed' : 'blocked';
}
