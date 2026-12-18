// Pure grouping for the amber "Check before relying" list (no DOM, no storage).
// Each input string is placed in a group's `items`. verifyGrouping checks that every string's count across groups
// matches the input and that the item total equals the input length. If that check fails, each input string is
// returned as its own verbatim action.

const OCR_PAGE = /^(.*?): page (\d+): rendered-page OCR checked\./;
const PDF_ORDER = /^(.*?): PDF text order, octave marks, rhythm and image\/vector notation may be incomplete\./;
const NO_TEXT = /^(.*?): page (\d+) has no readable text\. Original retained\.$/;
const NO_EXTRACTABLE = /^(.*?): page (\d+) has no extractable text;/;
const OCR_FAILED = /^(.*?): page (\d+): rendered-page OCR failed/;
const IMAGE_OCR = /^(.*?): OCR is an unconfirmed draft;/;
const FILENAME_ACTIVITY = /^(.*?): activity label is provisional from the filename;/;
const OUTSIDE_APP = /^Some original attachments are stored outside the app\./;
const IDENTICAL_TEXT = /^Text files identical to the pasted note were retained without repeating their notation: (.*)$/;
const REUSED_READING = /^Saved reviewed text and its recorded extraction were reused\./;
const ROW_MESSAGE = /^(.*?), line (\d+): (.*)$/;

const ROW_TEMPLATES = [
  {
    key: 'leading-hyphen', re: /^leading hyphen may be a Notes list marker/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line starts', 'lines start')} with a hyphen. Each is kept as a one-beat silent gap; check the source timing before relying on it.`,
  },
  {
    key: 'punctuation', re: /^punctuation convention is unconfirmed/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line uses', 'lines use')} commas, semicolons or hyphens, which currently play as silent gaps. Check the source; to lengthen a swara, write an explicit duration such as S:2 in the reviewed reading.`,
  },
  {
    key: 'swara-missing', re: /^(?:.{1,40}?: )?Swara is missing or ambiguous in the selected (?:profile|raga)\./,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line uses', 'lines use')} a swara spelling that the selected raga profile does not define exactly once. Open Show details to see each spelling, and compare it with the swaras the raga defines; ${plural(n, 'that line does not play', 'those lines do not play')} until it matches.`,
  },
  {
    key: 'unsupported-token', re: /^(?:.{1,40}?: )?Unsupported token; no partial row was played\./,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line contains', 'lines contain')} a token the notation reader does not recognise, and ${plural(n, 'that line does not play', 'those lines do not play')}. Open Show details to see each token and correct it in the reviewed reading.`,
  },
  {
    key: 'register', re: /^source register extends outside preferred range/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line extends', 'lines extend')} outside the preferred range. The original notes were kept; check the register before relying on it.`,
  },
];

// Row messages carry a page suffix ("name.pdf · revision x · page 3"); it is removed from the group key.
function pageless(name) {
  return name.replace(/ · page \d+$/, '');
}

// Display name: the revision tag is removed from visible text; it stays in the group key so distinct revisions remain distinct.
function displayName(name) {
  return String(name ?? '').replace(/ · revision [0-9a-f]+/, '');
}

function plural(n, one, many) {
  return n === 1 ? one : many;
}

function pageList(pages) {
  return pages.join(', ');
}

// Returns { kind, file, key, template?, page?, notePart? } for a raw string, or null for the catch-all.
function classify(text) {
  let m;
  if ((m = OCR_PAGE.exec(text)) || (m = PDF_ORDER.exec(text))) {
    const file = m[1];
    return { kind: 'pdf-ocr', file, key: `pdf-ocr|${file}`, page: m[2] ? Number(m[2]) : null };
  }
  if ((m = NO_TEXT.exec(text)) || (m = NO_EXTRACTABLE.exec(text))) {
    const file = m[1];
    return { kind: 'no-text', file, key: `no-text|${file}`, page: Number(m[2]) };
  }
  if ((m = OCR_FAILED.exec(text))) {
    const file = m[1];
    return { kind: 'ocr-failed', file, key: `ocr-failed|${file}`, page: Number(m[2]) };
  }
  if ((m = IMAGE_OCR.exec(text))) {
    const file = m[1];
    return { kind: 'image-ocr', file, key: `image-ocr|${file}` };
  }
  if ((m = FILENAME_ACTIVITY.exec(text))) {
    const file = m[1];
    return { kind: 'filename-activity', file, key: `filename-activity|${file}` };
  }
  if (OUTSIDE_APP.test(text)) return { kind: 'outside-app', file: null, key: 'outside-app' };
  if ((m = IDENTICAL_TEXT.exec(text))) return { kind: 'note-identical', file: null, key: 'note-identical', names: m[1] };
  if (REUSED_READING.test(text)) return { kind: 'note-reused', file: null, key: 'note-reused' };
  if ((m = ROW_MESSAGE.exec(text))) {
    const file = pageless(m[1]);
    const message = m[3];
    const template = ROW_TEMPLATES.find(t => t.re.test(message));
    if (template) return { kind: 'row', file, key: `row|${template.key}|${file}`, template };
    // Fallback: rows whose first sentence matches in one source group together. A leading token ("R2: ") is masked,
    // and later sentences ("D2: ...") are left to "Show details", so they do not split the group.
    const core = message.replace(/^[^:]{1,24}: /, '');
    const category = core.split(/(?<=\.)\s|;\s/)[0];
    return { kind: 'row', file, key: `row|generic|${file}|${category}`, template: null, message: category };
  }
  return null;
}

function actionText(group) {
  const n = group.items.length;
  const file = displayName(group.file);
  switch (group.kind) {
    case 'pdf-ocr': {
      if (group.pages.length) {
        return `${file} (${group.pages.length} ${plural(group.pages.length, 'page', 'pages')}): read by OCR and may have mistakes — open the original and compare swaras, octave marks and rhythm with the practice lines before relying on them.`;
      }
      return `${file}: PDF text order, octave marks and rhythm may be incomplete. Text extraction is not a faithful musical transcription; open the original and compare before relying on it.`;
    }
    case 'no-text':
      return `${file}: ${group.pages.length} ${plural(group.pages.length, 'page', 'pages')} gave no usable text (page ${pageList(group.pages)}). The original is kept; add that page's notation as text in the note to use it.`;
    case 'ocr-failed':
      return `${file}: OCR could not read ${group.pages.length} ${plural(group.pages.length, 'page', 'pages')} (page ${pageList(group.pages)}). The original is kept. If a page has no usable native text, add that page's notation as text in the note to use it.`;
    case 'image-ocr':
      return `${file}: the image was read by OCR and is an unconfirmed draft. Open the original image and compare swaras, octave marks and rhythm before relying on it.`;
    case 'filename-activity':
      return `${file}: the activity was taken from the filename. Check the actual heading in the source.`;
    case 'outside-app':
      return 'Some original attachments are not stored in the app. On the song page, open “Original note and files”. Rows marked “Not offline · load from Files/iCloud Drive” need that file loaded from Files/iCloud Drive; rows marked “Available offline” have an “Open / save” button.';
    case 'row':
      if (group.templateKey) return ROW_TEMPLATES.find(t => t.key === group.templateKey).text(file, n);
      return `${file}: ${n} ${plural(n, 'line has', 'lines have')} an issue without a standard instruction (${group.message}). Open Show details and correct each named line in the reviewed reading.`;
    default:
      return group.items[0];
  }
}

function noteText(group) {
  if (group.kind === 'note-reused') {
    return 'The saved reviewed reading was reused; the original files were not extracted again. To extract them again, uncheck “Use the saved reviewed reading”.';
  }
  if (group.kind === 'note-identical') {
    return `Text files identical to your pasted note were kept without repeating their notation: ${group.names.join('; ')}.`;
  }
  return group.items[0];
}

// Self-check: each input string occurs across the groups as often as in the input, and the item total equals the input length. Order is not checked here.
export function verifyGrouping(input, result) {
  const problems = [];
  const counts = new Map();
  for (const group of [...result.actions, ...result.notes]) {
    for (const item of group.items) counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  const expected = new Map();
  for (const item of input) expected.set(item, (expected.get(item) ?? 0) + 1);
  for (const [item, n] of expected) {
    if ((counts.get(item) ?? 0) !== n) problems.push(`count mismatch for ${JSON.stringify(item)}: expected ${n}, got ${counts.get(item) ?? 0}`);
  }
  for (const [item, n] of counts) {
    if (!expected.has(item)) problems.push(`unexpected item ${JSON.stringify(item)} (${n})`);
  }
  const total = [...result.actions, ...result.notes].reduce((sum, g) => sum + g.items.length, 0);
  if (total !== input.length) problems.push(`item total ${total} != input length ${input.length}`);
  if (result.total !== input.length) problems.push(`result.total ${result.total} != input length ${input.length}`);
  return { ok: problems.length === 0, problems };
}

function fallback(list) {
  const actions = list.map((item, index) => ({
    key: `other#${index}`, kind: 'other', file: null, pages: [], text: typeof item === 'string' ? item : JSON.stringify(item),
    count: 1, items: [item], verbatim: true,
  }));
  return { actions, notes: [], total: list.length };
}

export function groupIssues(issues) {
  const list = Array.isArray(issues) ? issues : typeof issues === 'string' ? [issues] : [];
  const groups = new Map();
  const notes = new Map();
  const order = [];
  list.forEach((item, index) => {
    const text = typeof item === 'string' ? item : null;
    const info = text === null ? null : classify(text);
    if (info && (info.kind === 'note-identical' || info.kind === 'note-reused')) {
      if (!notes.has(info.key)) notes.set(info.key, { key: info.key, kind: info.kind, file: null, pages: [], names: [], items: [] });
      const note = notes.get(info.key);
      note.items.push(item);
      if (info.names) note.names.push(info.names);
      return;
    }
    const key = info ? info.key : `other#${index}`;
    if (!groups.has(key)) {
      const kind = info ? info.kind : 'other';
      groups.set(key, { key, kind, file: info?.file ?? null, pages: [], templateKey: info?.template?.key ?? null, message: info?.message ?? null, verbatim: !info, items: [] });
      order.push(key);
    }
    const group = groups.get(key);
    group.items.push(item);
    if (info?.page) group.pages.push(info.page);
  });
  const actions = order.map(key => {
    const group = groups.get(key);
    group.pages = [...new Set(group.pages)].sort((a, b) => a - b);
    group.count = group.items.length;
    group.text = group.verbatim ? (typeof group.items[0] === 'string' ? group.items[0] : JSON.stringify(group.items[0])) : actionText(group);
    return group;
  });
  const noteGroups = [...notes.values()].map(group => ({ ...group, count: group.items.length, text: noteText(group) }));
  const result = { actions, notes: noteGroups, total: list.length };
  const check = verifyGrouping(list, result);
  return check.ok ? result : fallback(list);
}

// Header text for the summary line, computed from the number of actions.
export function headerText(result) {
  const n = result.actions.length;
  return `${n} ${plural(n, 'thing', 'things')} to check before relying on these drafts`;
}
