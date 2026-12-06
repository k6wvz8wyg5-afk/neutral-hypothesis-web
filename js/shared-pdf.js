import { STORAGE_LIMITS } from './storage.js';

// Explicit clipboard paste only. No URLs, uploads or automatic clipboard access.
export const MAX_SHARED_PDF_TEXT = Math.ceil(STORAGE_LIMITS.fileBytes / 3) * 4 + 1024 * 1024;
export function decodeSharedPDF(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Copy the PDF with the Raga PDF shortcut first.');
  if (text.length > MAX_SHARED_PDF_TEXT) throw new Error('The shared PDF is too large. Use a PDF of at most 16 MiB.');
  const encoded = text.replace(/[\t\r\n ]/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || !encoded || encoded.length % 4 !== 0) throw new Error('This clipboard does not contain an encoded PDF. Run the Raga PDF shortcut on the PDF attachment.');
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  const size = encoded.length / 4 * 3 - padding;
  if (size > STORAGE_LIMITS.fileBytes) throw new Error('The shared PDF exceeds the 16 MiB file limit.');
  // Reject non-canonical padding and non-PDF content before changing any draft.
  const binary = atob(encoded);
  if (btoa(binary) !== encoded || !binary.startsWith('%PDF-')) throw new Error('The shared data is not a PDF. Share the PDF attachment itself from Notes.');
  const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
  return new File([bytes], 'Shared from Notes.pdf', { type: 'application/pdf' });
}
