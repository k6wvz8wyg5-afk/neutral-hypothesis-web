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
const OUTSIDE_APP = /^Some original attachments are stored outside the app[.:]/;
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
    text: (file, n) => `${file}: ${n} ${plural(n, 'line uses', 'lines use')} commas, semicolons or hyphens. Hyphens play as silent gaps; commas and semicolons hold the previous swara. Check the source; to lengthen a swara, write an explicit duration such as S:2 in the reviewed reading.`,
  },
  {
    key: 'swara-missing', re: /^(?:.{1,40}?: )?Swara (?:is missing or ambiguous|is not defined|is defined more than once) in the selected (?:raga )?(?:profile|raga)\./,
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
  {
    key: 'source-tonic', re: /^source (?:tonic|sruti) is retained but not applied automatically/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line records', 'lines record')} a source tonic or sruti that is not applied automatically. Set Sa in the practice settings to match your source before listening.`,
  },
  {
    key: 'unresolved-tempo', re: /^unresolved source tempo\./,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line has', 'lines have')} a tempo that is missing or outside 20–400 BPM. Correct the tempo in the source; until then the selected tempo is used.`,
  },
  {
    key: 'song-heading', re: /^song heading text is retained as a title\/comment/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line is a song heading', 'lines are song headings')}. The text is kept as a title and is not played; the notation below it remains a source draft, so compare it with the source before relying on it.`,
  },
  {
    key: 'same-line-section', re: /^same-line section material needs classification/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line puts', 'lines put')} section material on the same line as notation. No melody was generated for it; move the section label to its own line with a supported heading.`,
  },
  {
    key: 'unresolved-activity-heading', re: /^unresolved activity heading;/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'heading is', 'headings are')} not a supported activity, so no substitute was generated. Rename ${plural(n, 'it', 'them')} to a supported activity heading in the source.`,
  },
  {
    key: 'unknown-source-heading', re: /^unknown source heading;/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'heading is', 'headings are')} not recognised, so the rows after ${plural(n, 'it stay', 'them stay')} unclassified. Use a supported activity heading above those rows.`,
  },
  {
    key: 'notation-placeholder', re: /^unresolved notation placeholder;/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line contains', 'lines contain')} a question-mark placeholder, and no substitute was generated. Replace the placeholder with the intended notation in the reviewed reading.`,
  },
  {
    key: 'latin-syllables', re: /^Latin swara syllables need explicit numbered notation review/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line uses', 'lines use')} Latin swara syllables, and ${plural(n, 'that line does not play', 'those lines do not play')}. Rewrite ${plural(n, 'it', 'them')} in numbered notation, for example S R G, in the reviewed reading.`,
  },
  {
    key: 'non-latin-notation', re: /^non-Latin swaras or dotted register notation needs explicit transliteration/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line uses', 'lines use')} non-Latin swaras or dotted register notation, and ${plural(n, 'that line does not play', 'those lines do not play')}. Transliterate ${plural(n, 'it', 'them')} into numbered notation with explicit register marks.`,
  },
  {
    key: 'unknown-heading-notation', re: /^notation retained under an unknown heading;/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line of notation sits', 'lines of notation sit')} under an unknown heading and is not assigned to an activity. Add a supported activity heading above ${plural(n, 'it', 'them')}.`,
  },
  {
    key: 'row-over-4096', re: /^row exceeds 4096 events\./,
    text: (file, n) => `${file}: ${n} ${plural(n, 'row has', 'rows have')} more than 4096 events and ${plural(n, 'does not play', 'do not play')}. Split ${plural(n, 'it', 'them')} into shorter rows in the reviewed reading.`,
  },
  {
    key: 'expression-marks', re: /^original expression marks retained;/,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line has', 'lines have')} expression marks that plain playback does not interpret. Compare the marks with the original source before relying on the playback.`,
  },
  {
    key: 'no-pitched-notes', re: /^No pitched notes\./,
    text: (file, n) => `${file}: ${n} ${plural(n, 'line has', 'lines have')} no pitched notes, so ${plural(n, 'it does not play', 'they do not play')}. Check that the line contains numbered swaras, or remove it.`,
  },
];

// One action for every "choose the raga" message (both templates below carry this text).
const RAGA_CHOICE_TEXT = 'The raga is not chosen or resolved. Choose the raga in the practice settings, or declare it in the source and prepare again, before using raga-dependent exercises and studies. Explicit numbered swaras can still play as nominal pitches only.';

// Messages that are not row messages ("name, line N: ..."). Each entry maps a generated string to an action.
// `file` is the capture-group index of the source or activity name (null when the message has no name).
// Phrases checked by browser_qa.mjs (for example "outside the selected range", "song-bound practice identified ...
// remains available" and "source-derived draft ... provisional ... no generated substitute was added") are kept in the
// action text.
const OTHER_TEMPLATES = [
  {
    // v30: the bounded local-reader stall message from ocr.js (OCRStallError). It is an actionable device notice, not a file issue.
    key: 'local-reading-stalled', re: /^(Local page reading (?:did not finish on this device within \d+ seconds|stopped unexpectedly on this device)\. Your files and the text already read are kept\. Retry, or untick 'Read scanned pages and images locally' to use the text you typed\.)$/, file: null,
    text: (file, args) => args[1],
  },
  {
    key: 'prepared-music-draft', re: /^Prepared music is an editable draft\./, file: null,
    text: () => 'The prepared music is an editable draft. Compare its register, timing and expression with the source before relying on it.',
  },
  {
    key: 'nominal-pitch-anchors', re: /^(.*?): nominal pitch anchors and paths only;/, file: 1,
    text: (file) => `${file}: only the nominal pitch anchors and paths are known. Compare the pitch anchors and paths with the source's raga grammar and gamakas before relying on them.`,
  },
  {
    key: 'corrected-reading', re: /^Corrected reading is active\. Original PDF declaration studies were not re-added/, file: null,
    text: () => 'Corrected reading is active. The original PDF declaration studies were not added again. Put any study you need as explicit notation in the corrected reading, or open the original PDF and read it again.',
  },
  {
    key: 'nominal-catalog-override', re: /^Your selected nominal catalog profile is used for this draft;/, file: null,
    text: () => 'The selected nominal catalog profile is used for this draft, and the saved profile’s contextual restrictions are not applied. Review the override before saving.',
  },
  {
    key: 'saved-raga-paths-reused', re: /^Saved raga paths were reused because no plain-text raga\/path declaration/, file: null,
    text: () => 'Saved raga paths were reused because no raga or path declaration was recognised in the sources. Check the raga paths against your source before relying on this draft.',
  },
  {
    key: 'example-private-source', re: /^Private source example\. Referenced PDFs are not included/, file: null,
    text: () => 'This is an example source. Its referenced PDFs are not included, so import the PDFs separately if you need them.',
  },
  {
    key: 'example-illustrative', re: /^Illustrative notation for trying the interface/, file: null,
    text: () => 'This is illustrative notation for trying the interface. It is not a song or guru transcription; do not use it as one.',
  },
  {
    key: 'source-rows-over-256', re: /^More than 256 source rows;/, file: null,
    text: () => 'The source has more than 256 rows, and the rest is kept without partial coverage. Split the source into shorter files and prepare each one.',
  },
  {
    key: 'notices-omitted', re: /^(\d+) additional preparation notices are omitted from this summary/, file: null,
    text: (_file, m) => `${m[1]} more preparation ${Number(m[1]) === 1 ? 'notice is' : 'notices are'} not shown in this summary. The original source is kept; check it for the omitted ${Number(m[1]) === 1 ? 'notice' : 'notices'}.`,
  },
  {
    key: 'equivalent-documents', re: /^(.*?): equivalent prepared source documents use the first combined choice/, file: 1,
    text: (file) => `${file}: equivalent source documents were combined into one choice. Check the original documents and their rows before relying on the combined choice.`,
  },
  {
    key: 'rows-separate-clocks', re: /^(.*?): rows remain separate because their clocks differ/, file: 1,
    text: (file) => `${file}: the rows stay separate because their clocks differ or the combined size exceeds 4096 events. Play each row on its own.`,
  },
  {
    key: 'no-playable-song-reading', re: /^No playable song notation was prepared from this reading\./, file: null,
    text: () => 'No playable song notation was prepared from this reading. Add the notation as explicit text in the note if you need it to play; the original attachments remain available for reference. Lyrics and audio were not converted into melody notes.',
  },
  {
    key: 'no-playable-source-song', re: /^No playable source song notation is recorded\./, file: null,
    text: () => 'No playable song notation is recorded. The exercises use the resolved raga paths and do not transcribe the song melody; add the notation as text if you need the melody.',
  },
  {
    key: 'resolve-raga-paths', re: /^Resolve the raga paths before proposing movement\./, file: null,
    text: () => 'Movement cannot be proposed until the raga paths are resolved. Choose the raga in the practice settings or declare its paths in the source.',
  },
  {
    key: 'free-time-alapana', re: /^Source alapana is free-time:/, file: null,
    text: () => 'The source alapana is free-time, so its contour timing is not metered. Write a separate timing draft if you need exact contour timing.',
  },
  {
    key: 'no-app-contextual-study', re: /^No app-designed contextual study is available for this raga;/, file: null,
    text: () => 'No app-designed contextual study exists for this raga, so none was added. Use the explicit notation in the reading, or compare the gamakas with your source.',
  },
  {
    key: 'movement-experimental', re: /^Movement is an experimental listening draft;/, file: null,
    text: () => 'The movement is an experimental listening draft. Compare it with the original performance before relying on it.',
  },
  {
    key: 'no-eligible-phrase-context', re: /^No eligible phrase context matched; notes remain plain\./, file: null,
    text: () => 'No phrase context matched, so the notes play plain. Check the phrase markings in the source if you need the expression.',
  },
  {
    key: 'raga-choice', re: /^Raga unresolved\. Explicit numbered swaras can play/, file: null,
    text: () => RAGA_CHOICE_TEXT,
  },
  {
    key: 'raga-name-blank', re: /^The imported raga name is blank\./, file: null,
    text: () => 'The raga name in the source is blank, so no raga was assigned. Choose the intended raga profile in the practice settings before using the declared paths.',
  },
  {
    key: 'more-than-one-raga', re: /^More than one raga is declared\./, file: null,
    text: () => 'More than one raga is declared, so none was assigned. Choose the intended raga profile in the practice settings, or remove the extra declaration from the source.',
  },
  {
    key: 'melakarta-invalid', re: /^Melakarta metadata is invalid or conflicting\./, file: null,
    text: () => 'The Melakarta metadata is invalid or conflicting, so raga-dependent exercises were not generated. Correct the Melakarta declaration in the source and prepare again; explicit numbered notes remain available.',
  },
  {
    key: 'mela-override-not-applied', re: /^Selected raga override was not applied because source Mela metadata/, file: null,
    text: () => 'The selected raga override was not applied because the source Mela metadata is invalid or contradictory. Correct or remove that Mela declaration in the prepared-source review text and prepare again.',
  },
  {
    key: 'raga-mela-conflict', re: /^Raga and Melakarta metadata conflict:/, file: null,
    text: () => 'The raga and Melakarta declarations conflict, so raga-dependent exercises were not generated. Correct the parent Mela or the raga name in the source and prepare again; explicit numbered notes remain available.',
  },
  {
    key: 'mela-nominal-only', re: /^Supplied Mela is compatible with the nominal swara set only/, file: null,
    text: () => 'The Mela matches the nominal swara set only; that does not confirm a unique janya parent or raga grammar. Check the parent raga in your source before relying on its exercises.',
  },
  {
    key: 'profile-override-bypassed-paths', re: /^Selected profile override bypassed imported ascending\/descending/, file: null,
    text: () => 'The selected profile replaced the ascending and descending paths declared in the source. Compare the saved or catalog paths with the source’s path text before relying on them.',
  },
  {
    key: 'explicit-profile-override', re: /^Selected explicit profile overrides imported raga metadata/, file: null,
    text: () => 'The explicitly selected profile replaced the raga metadata from the source, and that metadata is not verified. Compare the selected profile with your source.',
  },
  {
    key: 'raga-not-in-catalog', re: /^Selected raga “.*” is not in the nominal catalog/, file: null,
    text: () => 'The selected raga is not in the nominal catalog. Declare its ascending and descending paths explicitly in the source.',
  },
  {
    key: 'raga-override-imported', re: /^Selected raga overrides imported metadata;/, file: null,
    text: () => 'The selected raga replaced the imported metadata. Compare it with your original source before relying on it.',
  },
  {
    key: 'paths-needed', re: /^Both ascending and descending paths are needed;/, file: null,
    text: () => 'Both ascending and descending paths are needed, and none was guessed. Declare both paths in the source and prepare again.',
  },
  {
    key: 'paths-invalid-conflict', re: /^Declared paths are invalid or conflict;/, file: null,
    text: () => 'The declared paths are invalid or conflict, and none was discarded silently. Correct the ascending and descending declarations in the source and prepare again.',
  },
  {
    key: 'paths-from-S', re: /^Declare paths from S to S' and back;/, file: null,
    text: () => 'Declare the paths from S to S′ and back. The endpoint registers of an unknown raga are not guessed, so enter them explicitly.',
  },
  {
    key: 'explicit-paths-differ', re: /^Imported explicit paths differ from the named nominal outline;/, file: null,
    text: () => 'The explicit paths in the source differ from the named nominal outline, and the explicit paths were kept. Compare them with your original source before relying on them.',
  },
  {
    key: 'practice-tempo-override', re: /^Selected practice tempo overrides source tempo for listening;/, file: null,
    text: () => 'The selected practice tempo overrides the source tempo for listening. Each source row keeps its original BPM; set the tempo you want in the practice settings.',
  },
  {
    key: 'source-tempos-conflict', re: /^Source tempos are conflicting or invalid;/, file: null,
    text: () => 'The source tempos conflict or are invalid, so the selected tempo is used provisionally. Check the tempo against the source before relying on the timing.',
  },
  {
    key: 'source-tala-unresolved', re: /^Source tala is unresolved or conflicting;/, file: null,
    text: () => 'The source tala is unresolved or conflicting, so the selected count is used. Check the count against the source before relying on the pulses.',
  },
  {
    key: 'activity-extraction-unresolved', re: /^(song|alapana|kalpanaSwara): imported source extraction is unresolved;/, file: null,
    text: (_file, _m, items) => `${[...new Set(items.map(item => /^(song|alapana|kalpanaSwara):/.exec(item)[1]))].join(', ')}: the imported source extraction is unresolved, so no generated substitute was added. Open the original attachments and add this material as explicit notation in the note to use it.`,
  },
  {
    key: 'source-derived-drafts', perName: true, re: /^(song|alapana|kalpanaSwara): (\d+) source-derived drafts? (?:is|are) available/, file: 1,
    text: (file, m, items) => {
      const count = items.reduce((sum, item) => sum + Number((/: (\d+) source-derived/.exec(item) ?? [0, 0])[1]), 0);
      return `${file}: ${count} source-derived ${count === 1 ? 'draft is' : 'drafts are'} available, but the reading is not fully confirmed. These drafts are provisional; no generated substitute was added. Compare each one with the original source before relying on it.`;
    },
  },
  {
    key: 'song-not-fully-read', re: /^song: (?:attached song material was not fully read\b|\d+ attached song-notation sources? (?:was|were) (?:not read|only partly read)\b)/, file: null,
    text: (_file, m, items) => {
      // Counts are parsed from the stored issue text. Older stored wording ("... were only partly read. The rest of the song plays") still groups here; the unsupported "rest of the song plays" claim is not repeated.
      const notRead = /(\d+) attached song-notation sources? (?:was|were) not read/.exec(items[0])?.[1];
      const partlyRead = /(\d+) attached song-notation sources? (?:was|were) only partly read/.exec(items[0])?.[1];
      const parts = [];
      if (notRead) parts.push(`${notRead} attached song-notation ${notRead === '1' ? 'source was' : 'sources were'} not read (stored outside the app or deferred by Quick start)`);
      if (partlyRead) parts.push(`${partlyRead} attached song-notation ${partlyRead === '1' ? 'source was' : 'sources were'} only partly read`);
      const lead = 'song: attached song material was not fully read' + (parts.length ? ': ' + parts.join(' and ') : '');
      return /song-bound practice identified/.test(items[0])
        ? lead + '. The song-bound practice identified in the current reading remains available. No substitute was added for unread attachment content; open the attachment and compare it with the practice before relying on it.'
        : lead + ', and no song practice was identified in the current reading. The original remains available for later review.';
    },
  },
  {
    key: 'imported-page-label', re: /^(.*?): imported page label is unresolved;/, file: 1,
    text: (file) => `${file}: the page label is unresolved, so the original text is kept as it was. Check the page order in the original before relying on the page references.`,
  },
  {
    key: 'logical-source-credit', re: /^(.*?): logical source credit is blank;/, file: 1,
    text: (file) => `${file}: the source credit is blank. The file identity and clock are unchanged; add the credit in the source if you want it listed.`,
  },
  {
    key: 'raga-choice', re: /^Resolve the source raga before reading its declared study notation\./, file: null,
    text: () => RAGA_CHOICE_TEXT,
  },
  {
    key: 'profile-validation-failed', re: /(?:^|: )(?:Jaganmohini )?[Pp]rofile validation failed/, file: null,
    text: () => 'The raga profile failed validation, so no source study was inferred. Check the raga profile in the catalog, then prepare again.',
  },
  {
    key: 'counted-grid-symbols', re: /^(.*?): counted-grid symbol conventions are incomplete;/, file: 1,
    text: (file) => `${file}: the counted-grid symbol conventions are incomplete, so no grid was inferred. Write the grid’s symbols out in the note or add the symbol key.`,
  },
  {
    key: 'counted-grid-unreadable', re: /^(.*?): .*\. No partial counted grid was substituted;/, file: 1,
    text: (file) => `${file}: the counted grid could not be read, so no partial grid was used. Check the grid’s rows and symbols against the original source.`,
  },
  {
    key: 'sketch-outside-range', re: /^(.*?), sketch line \d+: .*outside the selected range/, file: 1,
    text: (file) => `${file}: a sketch line is outside the selected range, so no pitch was folded into it. Widen the practice range in the settings, or correct the sketch, then prepare again.`,
  },
  {
    key: 'sketch-unreadable', re: /^(.*?), sketch line \d+: /, file: 1,
    text: (file) => `${file}: a sketch line could not be read, so it was not used. Check the sketch against the original source; the original remains available.`,
  },
  {
    key: 'conflicting-swara-aliases', re: /^(.*?): conflicting local swara aliases;/, file: 1,
    text: (file) => `${file}: the local swara aliases conflict, so no study was inferred. Use one spelling for each swara in the source and prepare again.`,
  },
  {
    key: 'extraction-failed', re: /^(.*?): extraction failed \(/, file: 1,
    text: (file) => `${file}: text extraction failed, so the original is kept without text. Check the file opens in its own app, then import it again.`,
  },
  {
    key: 'rich-text-unsupported', re: /^(.*?): rich-text\/HTML\/office-document extraction is not supported\./, file: 1,
    text: (file) => `${file}: rich-text, HTML and office documents are not extracted. Paste the plain note text, or export a PDF or plain-text copy and import that.`,
  },
  {
    key: 'audio-reference-only', re: /^(.*?): audio retained as a reference; audio-to-melody transcription is not supported\./, file: 1,
    text: (file) => `${file}: the audio is kept as a reference only; the app does not transcribe audio to melody. Write the notation as text in the note if you need it to play.`,
  },
  {
    key: 'file-format-unsupported', re: /^(.*?): file format is not supported for text extraction\./, file: 1,
    text: (file) => `${file}: this file format cannot be read for text. Use a plain-text file, a PDF or a supported image.`,
  },
  {
    key: 'file-size-limit', re: /^(.*?): empty, larger than 16 MiB, or beyond the 32 MiB batch limit;/, file: 1,
    text: (file) => `${file}: the file is empty, larger than 16 MiB, or beyond the 32 MiB batch limit, so no text was extracted. Import a smaller file, or fewer files at once.`,
  },
  {
    key: 'page-limit-64', re: /^(.*?): 64-page extraction limit reached;/, file: 1,
    text: (file) => `${file}: the 64-page extraction limit was reached, so no text was extracted. Split the PDF into parts of 64 pages or fewer and import each part.`,
  },
  {
    key: 'image-ocr-unavailable', re: /^(.*?): image OCR is not installed in this offline version\./, file: 1,
    text: (file) => `${file}: image OCR is not available in this offline version. Type or paste the notation from the image as text in the note.`,
  },
  {
    key: 'batch-page-limit', re: /^(.*?): \d+ pages fit the 64-page batch limit\./, file: 1,
    text: (file) => `${file}: only the first pages fit the 64-page batch limit. The remaining pages are kept in the original; import them as a separate file to read them.`,
  },
  {
    key: 'filename-or-aliases-invalid', re: /^(.*?): filename or aliases are empty, oversized/, file: 1,
    text: (file) => `${file}: the file name or aliases are unusable, so no text was extracted. Rename the file to a short plain name and import it again.`,
  },
  {
    key: 'revision-checksum-invalid', re: /^(.*?): source revision checksum is invalid;/, file: 1,
    text: (file) => `${file}: the source revision checksum is invalid, so no text was extracted. Import the file again.`,
  },
  {
    key: 'local-file-unreadable', re: /^(.*?): could not read the local file;/, file: 1,
    text: (file) => `${file}: the app could not read the file, so no text was extracted. Import the file again from Files or iCloud Drive.`,
  },
  {
    key: 'page-over-char-limit', re: /^(.*?): page (\d+) exceeds the 500,000-character extraction limit;/, file: 1,
    text: (file) => `${file}: a page is longer than the 500,000-character extraction limit, so no partial text was added. Add that page’s notation as text in the note to use it.`,
  },
  {
    key: 'page-null-characters', re: /^(.*?): page (\d+) contains unresolved null characters;/, file: 1,
    text: (file) => `${file}: a page contains unreadable null characters, so no musical text was added. Add that page’s notation as text in the note to use it.`,
  },
  {
    key: 'pdf-context-empty', re: /^(.*?): page 1 context was empty;/, file: 1,
    text: (file) => `${file}: the first-page study context is empty, so no later study declarations were inferred. Add any study notation as text in the note if you need it.`,
  },
  {
    key: 'pdf-context-checksum', re: /^(.*?): page 1 study context was not used because the exact PDF revision checksum is unavailable/, file: 1,
    text: (file) => `${file}: the first-page study context was not used because the PDF’s exact revision checksum is unavailable. Import the PDF again, or add the study notation as text.`,
  },
  {
    key: 'pdf-context-over-limit', re: /^(.*?): page 1 context exceeds the 500,000-character extraction limit;/, file: 1,
    text: (file) => `${file}: the first-page study context is longer than the 500,000-character limit, so no context was added. Add the study notation as text in the note.`,
  },
  {
    key: 'pdf-context-null-characters', re: /^(.*?): page 1 context contains unresolved null characters;/, file: 1,
    text: (file) => `${file}: the first-page study context contains unreadable null characters, so no study context was added. Add the study notation as text in the note.`,
  },
  {
    key: 'pdf-context-supplies-declarations', re: /^(.*?): page 1 supplies declarations as context for later pages of this exact PDF\./, file: 1,
    text: (file) => `${file}: the first page declares study context for later pages of this PDF, and it is not played as notation. Check the later pages against those declarations before relying on them.`,
  },
  {
    key: 'pdf-context-unavailable', re: /^(.*?): page 1 study context was unavailable;/, file: 1,
    text: (file) => `${file}: the first-page study context was unavailable and was not played as notation. Check the original PDF before relying on its later pages.`,
  },
  {
    key: 'pdf-ocr-no-text', re: /^(.*?): (?:page \d+: )?rendered-page OCR found no text\./, file: 1,
    text: (file) => `${file}: OCR found no text on the page. Native declarations and text, if present, are kept; open the original page and add its notation as text in the note if you need it.`,
  },
  {
    key: 'both-readings-over-limit', re: /^(.*?): (?:page \d+: )?both raw text readings exceed the 500,000-character retention limit\./, file: 1,
    text: (file) => `${file}: both text readings are longer than the 500,000-character limit, so no partial reading was stored. Add the notation as text in the note.`,
  },
  {
    key: 'native-path-octaves', sub: m => m[2], re: /^(.*?): (ascending|descending) path octaves were not saved\./, file: 1,
    text: (file, m) => `${file}: the native ${m[2]} path octaves were not saved, so the original profile is kept. Check the register of varisais from this path before using them.`,
  },
  {
    key: 'native-context-rules', re: /^(.*?): native context rules are preserved, but web enforcement must be checked/, file: 1,
    text: (file) => `${file}: the native context rules are kept, but the web app does not enforce them. Check the rules against the source before generating new exercises.`,
  },
  {
    key: 'native-singing-range-missing', re: /^(.*?): no native singing range was saved;/, file: 1,
    text: (file) => `${file}: no singing range was saved in the native file. The app’s default G♯3–G♯5 range is used for generated exercises; set the range in the practice settings if your source has one.`,
  },
  {
    key: 'native-queues-templates', re: /^(.*?): saved queues\/templates\/rhythm choices are retained/, file: 1,
    text: (file) => `${file}: saved queues, templates and rhythm choices are kept in the native metadata, but the web controls do not reproduce them all. Set the practice controls by hand if you need them.`,
  },
  {
    key: 'native-speed-retained', re: /^(.*?): native speed .* is retained in original metadata;/, file: 1,
    text: (file) => `${file}: the native speed is kept in the metadata, and web playback uses 1×. Set the speed in the practice settings if you need another one.`,
  },
  {
    key: 'native-range-retained', re: /^(.*?): native singing range is retained in original metadata;/, file: 1,
    text: (file) => `${file}: the native singing range is kept in the metadata, but web range checks are off for these bounds. Check the notes against the range in your source.`,
  },
  {
    key: 'native-contours-preserved', re: /^(.*?): multiple\/nonpitch contours are preserved as native expression data;/, file: 1,
    text: (file) => `${file}: multiple or non-pitch contours are kept as native expression data, and no combined curve was made. Check the expression data in the native file.`,
  },
  {
    key: 'native-expression-no-contour', re: /^(.*?): a saved expression mark has no playable contour\./, file: 1,
    text: (file) => `${file}: a saved expression mark has no playable contour, so the web guide cannot play its gamaka. Check the gamaka against the source.`,
  },
  {
    key: 'native-unplaced-expressions', re: /^(.*?): unplaced native expressions\/boundaries remain unresolved/, file: 1,
    text: (file) => `${file}: some native expressions or phrase boundaries are not placed on notes and remain unresolved. Check their position in the native file before relying on the phrase.`,
  },
  {
    key: 'native-activity-label-missing', re: /^(.*?): no saved four-activity label;/, file: 1,
    text: (file) => `${file}: no activity label was saved, so the activity is mapped provisionally. Check the activity against the source heading.`,
  },
  {
    key: 'native-eduppu', re: /^(.*?): native eduppu is retained;/, file: 1,
    text: (file) => `${file}: the native eduppu (pickup) is kept. Check the pickup and count-in against the source before using the web guide.`,
  },
  {
    key: 'native-phrase-tala', re: /^(.*?): native phrase-specific tala is retained/, file: 1,
    text: (file) => `${file}: the phrase-specific tala is kept in the metadata, and the web cycle display uses the lesson setting. Confirm the pulses against the source before listening.`,
  },
  {
    key: 'native-free-time', re: /^(.*?): native free-time source is preserved;/, file: 1,
    text: (file) => `${file}: the native free-time source is kept. The saved unit durations are a reference only, not a metered alapana performance.`,
  },
  {
    key: 'native-lyric-alignment', re: /^(.*?): lyric alignment is retained in native metadata;/, file: 1,
    text: (file) => `${file}: lyric alignment is kept in the native metadata. Web highlighting follows the notes, not the lyrics; check the lyrics against the source.`,
  },
  {
    key: 'native-variant-absent', re: /^(.*?): saved active variant is absent;/, file: 1,
    text: (file) => `${file}: the saved active variant is missing, so the first retained variant is selected. Choose the intended variant in the practice settings.`,
  },
  {
    key: 'native-activity-unresolved', re: /^(.*?): a saved activity selection cannot be resolved in the selected variant;/, file: 1,
    text: (file) => `${file}: the saved activity selection does not exist in the selected variant. Choose the activity again in the practice settings.`,
  },
  {
    key: 'native-caf-no-wav', re: /^(.*?): (.*?) Original CAF retained without a WAV playback copy;/, file: 1,
    text: (file) => `${file}: browser playback is unavailable for this audio because no WAV copy could be made. Play the original CAF file in the native app, or import a WAV copy.`,
  },
  {
    key: 'generated-study-unavailable', perName: true, re: /^(alapana|kalpanaSwara): (.*)$/, file: 1,
    text: (file, m, items) => `${file}: a generated path study could not be prepared${items.length === 1 ? ` (${m[2].replace(/\.$/, '')})` : ''}. Change the practice range or the raga in the practice settings, or write this material as explicit notation in the note.`,
  },
  {
    key: 'varisai-option-unavailable', perName: true, re: /^(Ascending \/ descending|Sarali-style|Jantai-style|Dhattu-style|Upper register|Lower register|Alankara-style): (.*)$/, file: 1,
    text: (file, m, items) => `${file}${items.length === 1 ? ' exercise' : ''} could not be generated for this raga and range${items.length === 1 ? ` (${m[2].replace(/\.$/, '')})` : ''}. Change the raga or the practice range, or write the exercise as explicit notation in the note.`,
  },
  {
    key: 'attachment-format', re: /^(.*?): original retained; this attachment format is not read as notation\./, file: 1,
    text: (file) => `${file}: this file type (not PDF, image, text or audio) cannot be read as notation, so it is kept for reference only. Add its notation as text in the note to use it, or save the file as a PDF or text file and import it again.`,
  },
  {
    key: 'quick-start-attachments', re: /^Quick start: attached notation has not been read for music;/, file: null,
    text: () => 'Quick start: the attached notation has not been read for music. Untick Quick start and import the note again to read the attachments, or open “Original note and files” and choose “Prepare all activities from my sources”, then check the result.',
  },
  {
    key: 'page-over-extraction-limit', re: /^(.*?): page (\d+) exceeds the 500,000-character extraction limit;/, file: 1,
    text: (file) => `${file}: a page has more text than the 500,000-character limit, so it was not added. Split the file into smaller parts and prepare each part, or add that page’s notation as text in the note.`,
  },
  {
    key: 'page-null-characters', re: /^(.*?): page (\d+) contains unresolved null characters;/, file: 1,
    text: (file) => `${file}: a page contains characters the reader could not decode, so no text was taken from it. Open that page in the original and copy its notation into the note as text.`,
  },
  {
    key: 'batch-page-limit', re: /^(.*?): only the first (\d+) of (\d+) pages fit the 64-page batch limit\./, file: 1,
    text: (file) => `${file}: only some pages were read, because one import holds at most 64 pages. Split the PDF into parts of up to 64 pages and prepare each part; the remaining pages are kept in the original.`,
  },
  {
    key: 'page-one-study-context', re: /^(.*?): page 1 study context was unavailable;/, file: 1,
    text: (file) => `${file}: the study declarations on page 1 could not be read, so they were not used. Check page 1 of the original for the raga, path and tala declarations, and write them into the note as text.`,
  },
  {
    key: 'extraction-failed', re: /^(.*?): extraction failed \(.*\)\. Original retained\./, file: 1,
    text: (file) => `${file}: the file could not be read. The original is kept; check that it opens and is not password-protected, or add its notation as text in the note.`,
  },
  {
    key: 'expression-without-pitch', re: /^Expression needs a preceding pitch;/, file: null,
    text: () => 'An expression mark has no pitch before it, so it was not applied. The mark is kept in the source; place it after the note it applies to, or remove it.',
  },
  {
    key: 'study-cycle-count', sub: m => m[2].slice(0, 20), re: /^(?:(.*?): )?(one complete cycle-count declaration is required|declared grid cycle count is outside supported bounds)$/, file: 1,
    text: (file, m) => `${file ? file + ': ' : ''}${m[2] === 'one complete cycle-count declaration is required' ? 'the source study needs exactly one cycle-count declaration, such as “retain 4 complete cycles”.' : 'the declared cycle count is outside the supported range of 1 to 256.'} Write one declaration in the source and prepare again.`,
  },
  {
    key: 'jaganmohini-profile-check', re: /^Jaganmohini profile validation failed; no source study was inferred\./, file: null,
    text: () => 'The Jaganmohini raga profile did not pass its check, so no source study was inferred from this source. Compare the raga paths in the source with the profile, then prepare again.',
  },
  {
    key: 'song-exercise-input', re: /^A saved song and the exercise template collection are required\./, file: null,
    text: () => 'This song could not be matched with the exercise templates, so its generated exercises are not shown. Open the song again; if it remains, restore a verified backup.',
  },
  {
    key: 'native-web-limit', sub: m => (m[2].startsWith('lesson') ? 'title' : m[2].startsWith('invalid preferred') ? 'range' : 'octaves'), re: /^(.*?): (invalid (?:ascending|descending) path octaves\.|invalid preferred singing range\.|lesson title exceeds the web limit of 500 characters)/, file: 1,
    text: (file, m) => `${file}: ${m[2].startsWith('lesson title') ? 'the title is longer than the 500-character web limit' : m[2].startsWith('invalid preferred') ? 'the preferred singing range is not valid' : 'the path octaves are outside the raga’s allowed octaves'}, so this item was not restored. Correct it in the native app, make a new backup, and restore that backup.`,
  },
  {
    key: 'category-no-generated-study', perName: true, re: /^(sarali|jantai|dhattu|alankara|alapana|kalpanaSwara|ascendingDescending|song|upperRegister|lowerRegister): (.*)$/, file: 1,
    text: (file) => `${file}: no generated study fits the selected range, so none was made for this activity. Widen the range in the practice settings, or use the explicit notation in the reading.`,
  },
  // v27 additions: shapes found in the producer audit that had no template (page-level extraction failure, page OCR/native
  // reading reasons, stored raga-alignment notices, explicit-path identity, the foundation-source errors, movement reasons).
  {
    key: 'page-extraction-failed', re: /^(.*?): page (\d+) extraction failed \(/, file: 1,
    text: (file) => `${file}: a page could not be read, so no text was taken from it. The original is kept; check that the page opens, or add its notation as text in the note.`,
  },
  {
    key: 'page-ocr-reading-conflict', re: /^(.*?): page \d+: (?:Conflicting source-study conventions|OCR omitted or changed locally declared|Multiple source section headings cannot be placed|OCR contains extra pitches|Equal notation counts)/, file: 1,
    text: (file) => `${file}: the OCR and native readings of a page conflict or cannot be combined. Both raw readings are kept; correct the reading in the note before relying on the study.`,
  },
  {
    key: 'saved-raga-paths-incomplete', re: /^Saved raga paths were incomplete\./, file: null,
    text: () => 'Saved raga paths were incomplete. The generated exercises use the raga outline resolved from the current reading. Check the raga paths against your source before relying on them.',
  },
  {
    key: 'saved-raga-conflict', re: /^Saved (?:pitch anchors|raga identity|raga path|raga octave limits) conflict/, file: null,
    text: () => 'A saved raga setting conflicts with the resolved raga outline. Check the saved raga paths, or choose an explicit catalog override before generating exercises.',
  },
  {
    key: 'explicit-path-identity', re: /^The name “.*” is not recognized in the nominal catalog\./, file: null,
    text: () => 'A raga name in the explicit paths is not in the nominal catalog. This draft uses only your explicit paths; the raga identity and grammar are not confirmed.',
  },
  {
    key: 'jagan-qualifier', re: /^Jaganmohini has an unrecognized qualifier\./, file: null,
    text: () => 'The Jaganmohini name has a qualifier that is not recognized. Correct the raga name or choose an explicit catalog profile.',
  },
  {
    key: 'no-raga-paths-first', re: /^Resolve this song’s ascending and descending raga paths first\./, file: null,
    text: () => 'The song needs its ascending and descending raga paths. Name the raga or declare its paths in your note.',
  },
  {
    key: 'movement-no-context', re: /^No (?:eligible consecutive-swara transitions|eligible contextual phrase match|app-designed contextual study)/, file: null,
    text: () => 'No movement context could be applied to this phrase. Compare the gamakas with your source if you need them.',
  },
  {
    key: 'foundation-source', re: /^(?:Unresolved foundation source: |Incomplete source cycle: |Missing source rows\.|Conflicting upper and lower octave marks\.)/, file: null,
    text: () => 'A guided study source could not be read, so that study was not made from it. Check the source rows and notation in the note.',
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
  if ((m = PDF_ORDER.exec(text))) {
    return { kind: 'pdf-order', file: m[1], key: 'pdf-order', page: null };
  }
  if ((m = OCR_PAGE.exec(text))) {
    const file = m[1];
    return { kind: 'ocr-read', file, key: 'ocr-read', page: Number(m[2]) };
  }
  if ((m = NO_TEXT.exec(text)) || (m = NO_EXTRACTABLE.exec(text))) {
    const file = m[1];
    return { kind: 'no-text', file, key: 'no-text', page: Number(m[2]) };
  }
  if ((m = OCR_FAILED.exec(text))) {
    const file = m[1];
    return { kind: 'ocr-failed', file, key: 'ocr-failed', page: Number(m[2]) };
  }
  if ((m = IMAGE_OCR.exec(text))) {
    const file = m[1];
    return { kind: 'ocr-read', file, key: 'ocr-read' };
  }
  if ((m = FILENAME_ACTIVITY.exec(text))) {
    const file = m[1];
    return { kind: 'filename-activity', file, key: 'filename-activity' };
  }
  if (OUTSIDE_APP.test(text)) return { kind: 'outside-app', file: null, key: 'outside-app' };
  if ((m = IDENTICAL_TEXT.exec(text))) return { kind: 'note-identical', file: null, key: 'note-identical', names: m[1] };
  if (REUSED_READING.test(text)) return { kind: 'note-reused', file: null, key: 'note-reused' };
  if ((m = ROW_MESSAGE.exec(text))) {
    const file = pageless(m[1]);
    const message = m[3];
    const template = ROW_TEMPLATES.find(t => t.re.test(message));
    if (template) return { kind: 'row', file, key: `row|${template.key}`, template };
    // Fallback: rows whose first sentence matches in one source group together. A leading token ("R2: ") is masked,
    // and later sentences ("D2: ...") are left to "Show details", so they do not split the group.
    const core = message.replace(/^[^:]{1,24}: /, '');
    const category = core.split(/(?<=\.)\s|;\s/)[0];
    return { kind: 'row', file, key: `row|generic|${category}`, template: null, message: category };
  }
  for (const t of OTHER_TEMPLATES) {
    if ((m = t.re.exec(text))) {
      const file = t.file ? m[t.file] : null;
      return { kind: t.key, file, key: t.perName ? `${t.key}|${file ?? ''}` : (t.sub ? `${t.key}|${t.sub(m)}` : t.key), template: t, args: m };
    }
  }
  return null;
}

function pagesClause(group) {
  return group.files.length === 1 && group.pages.length ? ` (page ${pageList(group.pages)})` : '';
}

function actionText(group) {
  const n = group.items.length;
  const file = group.fileLabel;
  switch (group.kind) {
    case 'pdf-order':
      return `${file}: PDF text order, octave marks and rhythm may be incomplete. Text extraction is not a faithful musical transcription; open the original and compare before relying on it.`;
    case 'no-text':
      return `${file}: ${n} ${plural(n, 'page', 'pages')} gave no usable text${pagesClause(group)}. The original is kept; add that page's notation as text in the note to use it.`;
    case 'ocr-failed':
      return `${file}: OCR could not read ${n} ${plural(n, 'page', 'pages')}${pagesClause(group)}. The original is kept. If a page has no usable native text, add that page's notation as text in the note to use it.`;
    case 'ocr-read':
      return `${file}: ${n} ${plural(n, 'page or image was', 'pages or images were')} read by OCR and may have mistakes. Open the original and compare swaras, octave marks and rhythm with the practice lines before relying on ${plural(n, 'it', 'them')}.`;
    case 'filename-activity':
      return n === 1
        ? `${file}: the activity was taken from the filename. Check the actual heading in the source.`
        : `${file}: ${n} activities were taken from their filenames. Check the actual headings in the sources.`;
    case 'outside-app':
      return 'Some original attachments are not stored in the app. On the song page, open “Original note and files”. Rows marked “Not offline · load from Files/iCloud Drive” need that file loaded from Files/iCloud Drive; rows marked “Available offline” have an “Open / save” button. These attachments were not included in this preparation.';
    case 'row':
      if (group.templateKey) return ROW_TEMPLATES.find(t => t.key === group.templateKey).text(file, n);
      return `${file}: ${n} ${plural(n, 'line has', 'lines have')} an issue without a standard instruction (${group.message}). Open Show details and correct each named line in the reviewed reading.`;
    default:
      if (group.template) return group.template.text(file, group.args, group.items);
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

// Top-level categories (v27). Every raw line is assigned to exactly one category at render time, so saved songs collapse
// without re-import. Each category has one action; a category whose lines are all one kind keeps that kind's own action text.
export const CATEGORY_TEXT = {
  attachments: 'Some attached files were not read as notation, or are not stored in the app. Open Show details, check each named file, and add its notation as text in the note if you need it to play.',
  'text-reading': 'Some pages or files were read by OCR, or gave no usable text. Compare each named page with the original before relying on its notation, and add any notation that was not read as text in the note.',
  'source-lines': 'Some source lines need a check before they play. Open Show details, compare each named line with the source, and correct it in the reviewed reading.',
  'drafts-provenance': 'Draft readings, pitch anchors, example notices and source credits need comparing with the original before you rely on them. Open Show details to see each named item.',
  'raga-and-profile': 'The raga, Mela or path declarations need a check. Choose the raga in the practice settings or correct the declaration in the source, then prepare again.',
  'studies-and-exercises': 'Some generated studies or exercises could not be made from this source. Change the practice range or the raga, or write the material as explicit notation in the note.',
  'native-metadata': 'Saved native-app metadata is kept for reference and may not match web playback. Compare each named item with the native app before relying on it.',
  'other-notes': 'Other notes: open Show details and review each line before relying on these drafts.',
};
export const OTHER_CATEGORY = 'other-notes';
// v27: short action phrase per kind (<= 90 characters, no file names). Used only for a mixed category's "What to do:" list; a category
// whose lines are all one kind keeps that kind's full action text. Keys: classify() kind, or "row:" plus the row template key.
export const SHORT_ACTION = {
  'pdf-order': 'Compare each PDF with its original; text order and octave marks may be wrong.',
  'no-text': 'Add these pages’ notation as text in the note; the originals are kept.',
  'ocr-failed': 'Add these pages’ notation as text in the note; OCR could not read them.',
  'ocr-read': 'Compare OCR-read pages with the originals: swaras, octaves and rhythm.',
  'filename-activity': 'Check the activity headings in the sources; they came from filenames.',
  'outside-app': 'Load the attachments kept outside the app from Files or iCloud Drive.',
  'row:leading-hyphen': 'Check source timing; lines starting with a hyphen play as silent gaps.',
  'row:punctuation': 'Check the source; hyphens play as silent gaps, and commas and semicolons hold the previous swara.',
  'row:swara-missing': 'Correct swara spellings to ones the raga profile defines exactly once.',
  'row:unsupported-token': 'Correct the unrecognised tokens in the reviewed reading.',
  'row:register': 'Check the register of lines outside the preferred range.',
  'row:source-tonic': 'Set Sa in the practice settings to match the source tonic.',
  'row:unresolved-tempo': 'Correct the source tempo (20–400 BPM); the selected tempo is used.',
  'row:song-heading': 'Compare the headings and the notation below them with the source.',
  'row:same-line-section': 'Move section labels to their own line with a supported heading.',
  'row:unresolved-activity-heading': 'Rename the heading to a supported activity heading.',
  'row:unknown-source-heading': 'Add a supported activity heading above the unclassified rows.',
  'row:notation-placeholder': 'Replace the question-mark placeholders with the intended notation.',
  'row:latin-syllables': 'Rewrite Latin swara syllables in numbered notation, such as S R G.',
  'row:non-latin-notation': 'Transliterate non-Latin or dotted notation into numbered notation.',
  'row:unknown-heading-notation': 'Add a supported activity heading above the notation.',
  'row:row-over-4096': 'Split rows over 4096 events into shorter rows in the reviewed reading.',
  'row:expression-marks': 'Compare the expression marks with the original source.',
  'row:no-pitched-notes': 'Check that the line has numbered swaras, or remove it.',
  'row:generic': 'Check the named lines and correct them in the reviewed reading.',
  'prepared-music-draft': 'Compare the draft’s register, timing and expression with the source.',
  'nominal-pitch-anchors': 'Compare the pitch anchors and paths with the source’s raga grammar.',
  'corrected-reading': 'Put any needed study as explicit notation in the corrected reading.',
  'nominal-catalog-override': 'Review the nominal catalog override before saving.',
  'saved-raga-paths-reused': 'Check the reused raga paths against your source.',
  'example-private-source': 'Import the referenced example PDFs separately if you need them.',
  'example-illustrative': 'This is illustrative notation; do not use it as a transcription.',
  'source-rows-over-256': 'Split the source into shorter files and prepare each one.',
  'notices-omitted': 'Check the original source for the omitted notices.',
  'equivalent-documents': 'Check the original documents behind the combined choice.',
  'rows-separate-clocks': 'Play each row on its own; its clock or size differs.',
  'no-playable-song-reading': 'Add the song notation as explicit text in the note to make it play.',
  'no-playable-source-song': 'Add the melody as text if you need it; exercises use the raga paths.',
  'resolve-raga-paths': 'Choose the raga in the practice settings or declare its paths in the source.',
  'free-time-alapana': 'Write a separate timing draft if you need exact contour timing.',
  'no-app-contextual-study': 'Use explicit notation, or compare the gamakas with your source.',
  'movement-experimental': 'Compare the experimental movement with the original performance.',
  'no-eligible-phrase-context': 'Check the phrase markings in the source if you need the expression.',
  'raga-choice': 'Choose the raga in the practice settings or declare it in the source.',
  'raga-name-blank': 'Choose the intended raga profile in the practice settings.',
  'more-than-one-raga': 'Choose the intended raga, or remove the extra declaration from the source.',
  'melakarta-invalid': 'Correct the Melakarta declaration in the source and prepare again.',
  'mela-override-not-applied': 'Correct or remove the invalid Mela declaration, then prepare again.',
  'raga-mela-conflict': 'Correct the Mela or raga name in the source and prepare again.',
  'mela-nominal-only': 'Check the parent raga in your source before relying on its exercises.',
  'profile-override-bypassed-paths': 'Compare the saved or catalog paths with the source’s path text.',
  'explicit-profile-override': 'Compare the selected profile with your source.',
  'raga-not-in-catalog': 'Declare the raga’s ascending and descending paths in the source.',
  'raga-override-imported': 'Compare the selected raga with your original source.',
  'paths-needed': 'Declare both ascending and descending paths in the source, then prepare again.',
  'paths-invalid-conflict': 'Correct the ascending and descending path declarations, then prepare again.',
  'paths-from-S': 'Declare the paths from S to S′ and back explicitly.',
  'explicit-paths-differ': 'Compare the explicit paths with your source before relying on them.',
  'practice-tempo-override': 'Set the tempo you want in the practice settings.',
  'source-tempos-conflict': 'Check the tempo against the source before relying on the timing.',
  'source-tala-unresolved': 'Check the pulse count against the source.',
  'activity-extraction-unresolved': 'Add this material as explicit notation in the note to use it.',
  'source-derived-drafts': 'Compare the provisional drafts with the original before relying on them.',
  'song-not-fully-read': 'Check the song-bound practice against the original attachments.',
  'imported-page-label': 'Check the page order in the original before using page references.',
  'logical-source-credit': 'Add the source credit in the source if you want it listed.',
  'profile-validation-failed': 'Check the raga profile in the catalog, then prepare again.',
  'counted-grid-symbols': 'Write the grid’s symbols out in the note or add a symbol key.',
  'counted-grid-unreadable': 'Check the grid’s rows and symbols against the original.',
  'sketch-outside-range': 'Widen the practice range or correct the sketch, then prepare again.',
  'sketch-unreadable': 'Check the sketch against the original; the original remains available.',
  'conflicting-swara-aliases': 'Use one spelling per swara in the source and prepare again.',
  'extraction-failed': 'Check the file opens and is not protected, or add its notation as text.',
  'rich-text-unsupported': 'Paste the plain note text, or import a PDF or plain-text copy.',
  'audio-reference-only': 'Add the notation as text in the note if you need it to play.',
  'file-format-unsupported': 'Use a plain-text file, a PDF or a supported image instead.',
  'file-size-limit': 'Import a smaller file, or fewer files at once.',
  'page-limit-64': 'Split the PDF into parts of 64 pages or fewer and import each part.',
  'image-ocr-unavailable': 'Type or paste the notation from the image as text in the note.',
  'batch-page-limit': 'Import the remaining pages as a separate file to read them.',
  'filename-or-aliases-invalid': 'Rename the file to a short plain name and import it again.',
  'revision-checksum-invalid': 'Import the file again.',
  'local-file-unreadable': 'Import the file again from Files or iCloud Drive.',
  'page-over-char-limit': 'Add that page’s notation as text in the note to use it.',
  'page-null-characters': 'Add that page’s notation as text in the note to use it.',
  'pdf-context-empty': 'Add any study notation as text in the note if you need it.',
  'pdf-context-checksum': 'Import the PDF again, or add the study notation as text.',
  'pdf-context-over-limit': 'Add the study notation as text in the note.',
  'pdf-context-null-characters': 'Add the study notation as text in the note.',
  'pdf-context-supplies-declarations': 'Check the later pages against the first-page declarations.',
  'pdf-context-unavailable': 'Check the original PDF before relying on its later pages.',
  'pdf-ocr-no-text': 'Open the original page and add its notation as text if needed.',
  'both-readings-over-limit': 'Add the notation as text in the note.',
  'native-path-octaves': 'Check the register of varisais from this path before using them.',
  'native-context-rules': 'Check the native context rules against the source before generating exercises.',
  'native-singing-range-missing': 'Set the singing range in the practice settings if your source has one.',
  'native-queues-templates': 'Set the practice controls by hand if you need the saved queues.',
  'native-speed-retained': 'Set the speed in the practice settings if you need another one.',
  'native-range-retained': 'Check the notes against the singing range in your source.',
  'native-contours-preserved': 'Check the expression data in the native file.',
  'native-expression-no-contour': 'Check the gamaka against the source; the web guide cannot play it.',
  'native-unplaced-expressions': 'Check the unplaced expressions in the native file before relying on the phrase.',
  'native-activity-label-missing': 'Check the activity against the source heading.',
  'native-eduppu': 'Check the pickup and count-in against the source.',
  'native-phrase-tala': 'Confirm the pulses against the source before listening.',
  'native-free-time': 'Use the saved unit durations as reference only.',
  'native-lyric-alignment': 'Check the lyrics against the source; highlighting follows the notes.',
  'native-variant-absent': 'Choose the intended variant in the practice settings.',
  'native-activity-unresolved': 'Choose the activity again in the practice settings.',
  'native-caf-no-wav': 'Play the original CAF in the native app, or import a WAV copy.',
  'native-web-limit': 'Correct the native item to fit the web limit, then check it.',
  'generated-study-unavailable': 'Change the practice range or raga, or write this as explicit notation.',
  'varisai-option-unavailable': 'Change the raga or practice range, or write the exercise as explicit notation.',
  'attachment-format': 'Add the notation as text in the note, or import a PDF or text copy.',
  'quick-start-attachments': 'Untick Quick start and import again, or prepare all activities to read them.',
  'page-over-extraction-limit': 'Split the file into smaller parts, or add that page’s notation as text.',
  'page-one-study-context': 'Check page 1 of the original and write its declarations into the note.',
  'expression-without-pitch': 'Place the expression mark after the note it applies to, or remove it.',
  'study-cycle-count': 'Write one valid cycle-count declaration in the source study.',
  'jaganmohini-profile-check': 'Compare the source raga paths with the profile, then prepare again.',
  'song-exercise-input': 'Open the song again; if it remains, restore a verified backup.',
  'category-no-generated-study': 'Widen the range in the practice settings, or use explicit notation.',
};

// v27: short headline for a mixed category's bullet (the full CATEGORY_TEXT is kept for other uses).
export const CATEGORY_HEADLINE = {
  attachments: 'Some attached files were not read as notation or are not stored in the app.',
  'text-reading': 'Some pages or files were read by OCR or gave no usable text.',
  'source-lines': 'Some source lines need a check before they play.',
  'drafts-provenance': 'Draft readings, pitch anchors and source credits need a check.',
  'raga-and-profile': 'The raga, Mela or path declarations need a check.',
  'studies-and-exercises': 'Some generated studies or exercises could not be made from this source.',
  'native-metadata': 'Saved native-app metadata may not match web playback.',
  'other-notes': 'Other notes need a review.',
};
// Mixed bullets stay near this length; actions past the limit are left to Show details (every raw line stays there).
export const MIXED_TEXT_LIMIT = 320;

// Short action for one line's kind; unknown kinds fall back to the category's first short action.
function shortActionKey(info) {
  if (info.kind === 'row') return info.template ? `row:${info.template.key}` : 'row:generic';
  return info.kind;
}


// Category of each classified kind (classify() kind, or template key). Native metadata keys share the "native-" prefix.
const CATEGORY_OF = {};
function assignCategory(category, keys) { for (const key of keys) CATEGORY_OF[key] = category; }
assignCategory('attachments', ['outside-app', 'attachment-format', 'file-format-unsupported', 'rich-text-unsupported', 'audio-reference-only',
  'file-size-limit', 'image-ocr-unavailable', 'local-file-unreadable', 'filename-or-aliases-invalid', 'revision-checksum-invalid', 'quick-start-attachments',
  'song-not-fully-read']);
assignCategory('text-reading', ['ocr-read', 'ocr-failed', 'pdf-order', 'no-text', 'pdf-ocr-no-text', 'both-readings-over-limit', 'page-over-char-limit',
  'page-over-extraction-limit', 'page-null-characters', 'pdf-context-empty', 'pdf-context-checksum', 'pdf-context-over-limit', 'pdf-context-null-characters',
  'pdf-context-supplies-declarations', 'pdf-context-unavailable', 'page-one-study-context', 'extraction-failed', 'page-extraction-failed', 'batch-page-limit',
  'page-limit-64', 'page-ocr-reading-conflict']);
assignCategory('text-reading', ['local-reading-stalled']);
assignCategory('source-lines', ['row', 'filename-activity', 'source-rows-over-256', 'practice-tempo-override', 'source-tempos-conflict', 'source-tala-unresolved']);
assignCategory('drafts-provenance', ['prepared-music-draft', 'nominal-pitch-anchors', 'corrected-reading', 'movement-experimental', 'free-time-alapana', 'source-derived-drafts',
  'no-eligible-phrase-context', 'expression-without-pitch', 'equivalent-documents', 'rows-separate-clocks', 'imported-page-label', 'logical-source-credit',
  'example-private-source', 'example-illustrative']);
assignCategory('raga-and-profile', ['raga-choice', 'raga-name-blank', 'more-than-one-raga', 'melakarta-invalid', 'mela-override-not-applied', 'raga-mela-conflict',
  'mela-nominal-only', 'profile-override-bypassed-paths', 'explicit-profile-override', 'raga-not-in-catalog', 'raga-override-imported', 'paths-needed',
  'paths-invalid-conflict', 'paths-from-S', 'explicit-paths-differ', 'profile-validation-failed', 'jaganmohini-profile-check', 'resolve-raga-paths',
  'nominal-catalog-override', 'saved-raga-paths-reused', 'saved-raga-paths-incomplete', 'saved-raga-conflict', 'explicit-path-identity', 'jagan-qualifier',
  'no-raga-paths-first']);
assignCategory('studies-and-exercises', ['activity-extraction-unresolved', 'no-playable-song-reading',
  'no-playable-source-song', 'no-app-contextual-study', 'movement-no-context', 'generated-study-unavailable', 'varisai-option-unavailable',
  'category-no-generated-study', 'study-cycle-count', 'sketch-outside-range', 'sketch-unreadable', 'counted-grid-symbols', 'counted-grid-unreadable',
  'conflicting-swara-aliases', 'song-exercise-input', 'foundation-source']);

function categoryOf(info) {
  if (!info) return OTHER_CATEGORY;
  if (CATEGORY_OF[info.kind]) return CATEGORY_OF[info.kind];
  if (String(info.kind).startsWith('native-')) return 'native-metadata';
  return OTHER_CATEGORY;
}

// Identity of a line's kind, used to decide whether a category's lines are all one kind (and so keep that kind's action text).
function kindIdOf(info) {
  if (!info) return 'other';
  if (info.kind === 'row') return info.template ? `row|${info.template.key}` : `row|generic|${info.message}`;
  if (info.template) return `${info.kind}#${OTHER_TEMPLATES.indexOf(info.template)}`;
  return info.kind;
}

// Test and report helper: the category a raw line is assigned to (notes are not categories and return null).
export function categoryForText(text) {
  const info = classify(text);
  if (info && (info.kind === 'note-identical' || info.kind === 'note-reused')) return null;
  return categoryOf(info);
}

// Fallback when the self-check fails: every line stays in one catch-all group with its raw text in "Show details".
function fallback(list) {
  const actions = list.length
    ? [{ key: `category:${OTHER_CATEGORY}`, category: OTHER_CATEGORY, kind: 'category', file: null, files: [], pages: [], fileLabel: null,
      count: list.length, items: list.slice(), text: CATEGORY_TEXT[OTHER_CATEGORY], instructions: [], verbatim: false }]
    : [];
  return { actions, notes: [], total: list.length };
}

// One kind's lines as a group object, so that its own action text (the single-kind wording) can be produced for a mixed category.
function kindGroup(bucket) {
  const info = bucket.info;
  const files = [...new Set(bucket.files)];
  const pages = [...new Set(bucket.pages)].sort((a, b) => a - b);
  return {
    kind: info.kind, templateKey: info.template?.key ?? null, template: info.template ?? null, args: info.args ?? null, message: info.message ?? null,
    items: bucket.items, count: bucket.items.length, files, pages, file: files.length === 1 ? files[0] : null,
    fileLabel: files.length <= 1 ? (files[0] === undefined ? null : displayName(files[0])) : `${files.length} files`,
  };
}

// Category grouping (v27): one action per category across all files and all issue kinds. Each action's "Show details" keeps every
// affected line verbatim. A category whose lines share one kind keeps that kind's action text. A mixed category keeps its headline and
// adds "What to do:" with each distinct kind's own action text (`instructions`), so every bullet says what to do.
export function groupIssues(issues) {
  const list = Array.isArray(issues) ? issues : typeof issues === 'string' ? [issues] : [];
  const groups = new Map();
  const notes = new Map();
  const order = [];
  list.forEach(item => {
    const text = typeof item === 'string' ? item : null;
    const info = text === null ? null : classify(text);
    if (info && (info.kind === 'note-identical' || info.kind === 'note-reused')) {
      if (!notes.has(info.key)) notes.set(info.key, { key: info.key, kind: info.kind, file: null, pages: [], names: [], items: [] });
      const note = notes.get(info.key);
      note.items.push(item);
      if (info.names) note.names.push(info.names);
      return;
    }
    const category = categoryOf(info);
    if (!groups.has(category)) {
      groups.set(category, { key: `category:${category}`, category, kinds: new Set(), byKind: new Map(), firstInfo: null, files: [], pages: [], items: [] });
      order.push(category);
    }
    const group = groups.get(category);
    group.items.push(item);
    const kid = kindIdOf(info);
    group.kinds.add(kid);
    if (!group.byKind.has(kid)) group.byKind.set(kid, { info, items: [], files: [], pages: [] });
    const bucket = group.byKind.get(kid);
    bucket.items.push(item);
    if (info?.file) bucket.files.push(info.file);
    if (info?.page) bucket.pages.push(info.page);
    if (info && !group.firstInfo) group.firstInfo = info;
    if (info?.file) group.files.push(info.file);
    if (info?.page) group.pages.push(info.page);
  });
  const actions = order.map(category => {
    const group = groups.get(category);
    const files = [...new Set(group.files)];
    group.files = files;
    group.fileLabel = files.length <= 1 ? (files[0] === undefined ? null : displayName(files[0])) : `${files.length} files`;
    group.pages = [...new Set(group.pages)].sort((a, b) => a - b);
    group.file = files.length === 1 ? files[0] : null;
    group.count = group.items.length;
    group.verbatim = false;
    const info = group.firstInfo;
    if (info && group.kinds.size === 1) {
      // One kind: keep that kind's own action text (per-file wording, row template text, or the template's custom text).
      group.kind = info.kind;
      group.templateKey = info.template?.key ?? null;
      group.template = info.template ?? null;
      group.args = info.args ?? null;
      group.message = info.message ?? null;
      group.text = actionText(group);
      group.instructions = [group.text];
    } else {
      // Mixed (or unclassified) lines: the headline stays, then each distinct kind's own instruction, from the kinds actually present.
      // Unclassified lines have no instruction of their own; the headline tells the user to open Show details for them.
      group.kind = 'category';
      const shorts = [...new Set([...group.byKind.values()].filter(bucket => bucket.info).map(bucket => SHORT_ACTION[shortActionKey(bucket.info)] ?? SHORT_ACTION['row:generic']))];
      group.instructions = [];
      let text = CATEGORY_TEXT[category];
      if (shorts.length) {
        const head = `${CATEGORY_HEADLINE[category] ?? CATEGORY_TEXT[category]} What to do:`;
        text = head;
        const TAIL = ' Other actions are in Show details.';
        const full = head + shorts.map(phrase => ' ' + phrase).join('');
        if (full.length <= MIXED_TEXT_LIMIT) {
          text = full; group.instructions.push(...shorts);
        } else {
          for (const phrase of shorts) {
            if (text.length + 1 + phrase.length + TAIL.length > MIXED_TEXT_LIMIT) break;
            text += ' ' + phrase; group.instructions.push(phrase);
          }
          text += TAIL;
        }
      }
      group.text = text;
    }
    return group;
  });
  const noteGroups = [...notes.values()].map(group => ({ ...group, count: group.items.length, text: noteText(group) }));
  const result = { actions, notes: noteGroups, total: list.length };
  const check = verifyGrouping(list, result);
  return check.ok ? result : fallback(list);
}

// Bullet plan for one amber-box action. A single line is shown verbatim (its own raw text, no disclosure). A group of lines
// shows the category action text, and every line stays in "Show details".
export function bulletPlan(group) {
  if (group.items.length === 1) return { text: group.items[0], details: false };
  return { text: group.text, details: true };
}

// Header text for the summary line, computed from the number of actions.
export function headerText(result) {
  const n = result.actions.length;
  return `${n} ${plural(n, 'thing', 'things')} to check before relying on these drafts`;
}
