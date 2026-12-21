const BANK_URL = new URL('../assets/clarinet/manifest.json', import.meta.url);
const BANK_BASE = new URL('../', import.meta.url);
const finite = (n, lo, hi) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;

export function eventFrequency(event, tonicHz) {
  if (!finite(tonicHz, 30, 1000) || !finite(event.cents, -24000, 24000) || !Number.isInteger(event.octave) || Math.abs(event.octave) > 8) throw new Error('This note has an invalid tonic, pitch or register.');
  const hz = tonicHz * 2 ** ((event.cents + 1200 * event.octave) / 1200);
  if (!finite(hz, 100, 1400)) throw new Error('This note is outside the bundled clarinet range. Its register was preserved; no substitute pitch was played.');
  return hz;
}

export function makeTimeline(phrase, settings) {
  const bpm = settings.bpm ?? phrase.bpm ?? 60, speed = settings.speed ?? 1;
  if (!finite(bpm, 20, 400) || !finite(speed, 0.25, 4)) throw new Error('Choose a tempo between 20 and 400 BPM and a supported speed.');
  if (!Array.isArray(phrase.events) || !phrase.events.length || phrase.events.length > 4096) throw new Error('Choose a playable phrase with at most 4096 events.');
  const timeline = [], marks = []; let cursor = 0, previous = null;
  for (let index = 0; index < phrase.events.length; index++) {
    const event = phrase.events[index];
    if (!finite(event.beats, 1 / 1024, 128)) throw new Error('A source duration is unresolved; correct it before listening.');
    const duration = event.beats * 60 / bpm / speed;
    // v33b: a display-only tile is a silent rest; it is kept as a mark so the whole-song highlight can still advance across it.
    // v33l/v33m: a song ';' or ',' holds the previous pitch (same extension as a hold); a leading one with no previous pitch is a silent rest.
    if (event.kind === 'rest' && event.holdsPrevious === true && previous) { previous.duration += duration; previous.lastIndex = index; }
    else if (event.kind === 'rest') { previous = null; if (event.displayOnly === true) marks.push({ index, start: cursor, duration, displayOnly: true }); }
    else if (event.kind === 'hold') {
      if (!previous) throw new Error('A hold has no preceding pitch. No musical reading was invented.');
      previous.duration += duration; previous.lastIndex = index;
    } else if (event.kind === 'pitch') {
      const hz = eventFrequency(event, settings.tonicHz ?? 277.18);
      if (event.contour) {
        if (!Array.isArray(event.contour) || event.contour.length < 2 || event.contour.length > 256) throw new Error('Invalid source pitch movement.');
        let last = -1;
        for (const point of event.contour) {
          if (!finite(point.position, 0, 1) || point.position <= last || !finite(point.cents, -1200, 1200)) throw new Error('Invalid source pitch movement.');
          const contourHz = hz * 2 ** (point.cents / 1200);
          if (!finite(contourHz, 100, 1400)) throw new Error('Pitch movement leaves the clarinet range; the source remains unchanged.');
          last = point.position;
        }
        if (event.contour[0].position !== 0 || event.contour.at(-1).position !== 1) throw new Error('Pitch movement must have explicit start and end anchors.');
      }
      previous = { index, lastIndex: index, start: cursor, duration, contourDuration: duration, hz, event };
      timeline.push(previous);
    } else throw new Error('Unresolved event kind; no partial phrase was played.');
    cursor += duration;
  }
  if (cursor > 1200) throw new Error('Choose a phrase shorter than twenty minutes.');
  if (!timeline.length) throw new Error('This phrase has no playable notes.');
  return { notes: timeline, marks, duration: cursor };
}

// One decision for the Listen/Stop control. Whole-song activity is the sequencer state (running, loading the next phrase, or paused), not the phrase player state, which is 'stopped' between phrases.
// Listen during an active whole song stops the song and never starts a single phrase.
export function listenAction(player) {
  if (player.sequenceStatus !== 'idle') return 'stop-whole-song';
  return player.state === 'playing' ? 'stop-phrase' : 'play-phrase';
}
// A second Play activation within this window after a whole-song start is the same double click, not a Stop request.
export const REPEAT_ACTIVATION_MS = 400;
export function isRepeatActivation(startedAt, now) { return startedAt !== null && startedAt !== undefined && now - startedAt < REPEAT_ACTIVATION_MS; }

export class ClarinetPlayer extends EventTarget {
  constructor() {
    super(); this.context = null; this.samples = null; this.loading = null;
    this.voices = []; this.timer = null; this.progressTimer = null; this.generation = 0; this.state = 'stopped'; this.finish = null; this.sequence = null; this.runEnd = null;
  }
  emit(type, detail = {}) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  async unlock() {
    // Call from the actual user tap, before any fetch/await, for Safari activation.
    if (!this.context) {
      const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Context) throw new Error('Web Audio is unavailable in this browser.');
      this.context = new Context({ latencyHint: 'interactive' });
    }
    await this.context.resume();
    if (this.context.state !== 'running') throw new Error('Tap Listen again to allow sound in Safari.');
  }
  async load() {
    if (this.samples) return;
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const response = await fetch(BANK_URL);
      if (!response.ok) throw new Error('The offline clarinet is not downloaded yet. Connect once and finish Download for offline.');
      const manifest = await response.json();
      if (manifest.records?.length !== 7) throw new Error('The bundled clarinet manifest is invalid.');
      const samples = [];
      for (const record of manifest.records) {
        const res = await fetch(new URL(record.url, BANK_BASE));
        if (!res.ok) throw new Error('A clarinet sample is unavailable. Reconnect and download the offline app.');
        const bytes = await res.arrayBuffer();
        const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(x => x.toString(16).padStart(2, '0')).join('');
        if (digest !== record.sha256) throw new Error('A clarinet sample failed its integrity check; no substitute instrument was played.');
        const buffer = await this.context.decodeAudioData(bytes);
        if (Math.abs(buffer.duration - record.frames / record.sampleRate) > 0.01 || record.loopStart >= record.loopEnd || record.loopEnd > buffer.duration + 0.001) throw new Error('The clarinet loop is invalid.');
        samples.push({ ...record, buffer });
      }
      this.samples = samples;
    })();
    try { await this.loading; } finally { this.loading = null; }
  }
  async play(phrase, settings = {}) {
    this.stop();
    const run = await this._beginPhrase(phrase, settings);
    return run?.timeline;
  }
  // Resolves 'ended' at the natural end of the phrase, or 'stopped' when stop, pause or another play interrupts it.
  async playPhrase(phrase, settings = {}) {
    this.stop();
    const run = await this._beginPhrase(phrase, settings);
    return run ? run.finished : 'stopped';
  }
  // Plays a list of {phrase, settings} items in order, each once, without overlap. Resolves 'ended' after the last item or 'stopped' if stop() cancels the sequence. pause() restarts the current item on resume().
  async playSequence(items, { onPhrase } = {}) {
    this.stop();
    const sequence = { items, index: 0, paused: false, wake: null };
    this.sequence = sequence;
    try {
      for (;;) {
        if (this.sequence !== sequence) return 'stopped';
        if (sequence.paused) { await new Promise(resolve => { sequence.wake = resolve; }); continue; }
        if (sequence.index >= items.length) { this.sequence = null; return 'ended'; }
        const item = items[sequence.index];
        onPhrase?.({ index: sequence.index, total: items.length, item });
        const run = await this._beginPhrase(item.phrase, item.settings);
        const outcome = run ? await run.finished : 'stopped';
        if (this.sequence !== sequence) return 'stopped';
        // A phrase that reached its natural end counts as played, even when a pause landed on its final moment (see pause()).
        if (outcome === 'ended') sequence.index += 1;
        // Paused mid-phrase: index is unchanged, so resume replays the current phrase. Paused after a completed phrase: index already points at the next phrase.
        if (sequence.paused) continue;
        // Still active and not paused: a pause/resume pair ran during the load window, so this phrase never started. Replay the same item instead of ending the song silently.
        if (outcome !== 'ended') continue;
      }
    } finally {
      if (this.sequence === sequence) this.sequence = null;
    }
  }
  // Pause keeps the sequence active. A phrase whose audio has already reached its end (inside the natural-end tail) counts as played, so resume starts the next phrase; any earlier pause restarts the current phrase.
  pause() {
    const sequence = this.sequence;
    if (!sequence || sequence.paused) return false;
    const completed = this.runEnd !== null && this.context.currentTime >= this.runEnd;
    sequence.paused = true; this._halt(completed ? 'ended' : 'stopped'); this.emit('state', { state: 'stopped' });
    return true;
  }
  resume() {
    const sequence = this.sequence;
    if (!sequence || !sequence.paused) return false;
    sequence.paused = false; const wake = sequence.wake; sequence.wake = null; wake?.();
    return true;
  }
  get sequenceStatus() { return this.sequence ? (this.sequence.paused ? 'paused' : 'playing') : 'idle'; }
  async _beginPhrase(phrase, settings = {}) {
    const token = this.generation;
    const timeline = makeTimeline(phrase, settings);
    await this.unlock(); await this.load();
    if (this.generation !== token) return null;
    const repeatCount = settings.repeatCount ?? 1;
    if (!Number.isInteger(repeatCount) || repeatCount < 1 || repeatCount > 100) throw new Error('Choose 1 to 100 total plays.');
    const start = this.context.currentTime + 0.08, totalDuration = timeline.duration * repeatCount;
    this.runEnd = start + totalDuration;
    let scheduled = 0;
    const fill = () => {
      const horizon = this.context.currentTime + 0.25;
      while (scheduled < repeatCount && start + scheduled * timeline.duration <= horizon) {
        const passStart = start + scheduled * timeline.duration;
        for (const note of timeline.notes) this.schedule(note, passStart, settings.volume ?? 0.65);
        scheduled++;
      }
    };
    fill();
    let resolveFinished; const finished = new Promise(resolve => { resolveFinished = resolve; });
    this.finish = resolveFinished;
    this.state = 'playing'; this.emit('state', { state: 'playing', duration: timeline.duration, totalDuration, repetition:1, repeatCount });
    this.progressTimer = setInterval(() => {
      if (this.generation !== token) return;
      if (this.context.state !== 'running') { this.stop(); return; }
      const totalElapsed = Math.max(0, this.context.currentTime - start);
      // Between phrases of a sequence the player stays logically playing; announce 'stopped' only when nothing else follows.
      if (totalElapsed >= totalDuration + 0.2) { this._halt('ended'); if (!this.sequence || this.sequence.index + 1 >= this.sequence.items.length) this.emit('state', { state: 'stopped' }); return; }
      fill();
      const repetition = Math.min(repeatCount, Math.floor(totalElapsed / timeline.duration) + 1);
      const elapsed = Math.min(timeline.duration, totalElapsed - (repetition - 1) * timeline.duration);
      const active = timeline.notes.find(n => elapsed >= n.start && elapsed < n.start + n.duration) ?? (timeline.marks ?? []).find(m => elapsed >= m.start && elapsed < m.start + m.duration);
      this.emit('progress', { elapsed, totalElapsed, duration: timeline.duration, totalDuration, index: active?.index ?? -1, repetition, repeatCount, phraseIndex: this.sequence?.index ?? null });
    }, 70);
    return { timeline, finished };
  }
  schedule(note, baseStart, volume) {
    if (!finite(volume, 0, 1)) throw new Error('Invalid playback volume.');
    const midi = 69 + 12 * Math.log2(note.hz / 440);
    const sample = this.samples.reduce((best, item) => Math.abs(item.rootKey - midi) < Math.abs(best.rootKey - midi) ? item : best);
    const source = this.context.createBufferSource(), gain = this.context.createGain();
    source.buffer = sample.buffer; source.loop = true; source.loopStart = sample.loopStart; source.loopEnd = sample.loopEnd;
    // SF2 correction is the tuning applied to playback, not the measured offset.
    const sampleHz = 440 * 2 ** ((sample.rootKey - 69 - sample.pitchCorrection / 100) / 12);
    const rate = note.hz / sampleHz, at = baseStart + note.start, end = at + note.duration, release = Math.min(0.15, note.duration / 4);
    source.playbackRate.setValueAtTime(rate, at);
    if (note.event.contour) {
      for (const [index, point] of note.event.contour.entries()) {
        const target = rate * 2 ** (point.cents / 1200), time = at + note.contourDuration * point.position;
        if (index === 0) source.playbackRate.setValueAtTime(target, time);
        else source.playbackRate.exponentialRampToValueAtTime(target, time);
      }
    }
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(volume, at + Math.min(0.008, note.duration / 4));
    gain.gain.setValueAtTime(volume, end);
    gain.gain.linearRampToValueAtTime(0, end + release);
    source.connect(gain).connect(this.context.destination);
    source.start(at); source.stop(end + release + 0.01);
    this.voices.push({ source, gain });
    source.onended = () => { source.disconnect(); gain.disconnect(); this.voices = this.voices.filter(v => v.source !== source); };
  }
  stop() {
    const sequence = this.sequence; this.sequence = null; sequence?.wake?.();
    this._halt('stopped'); this.emit('state', { state: 'stopped' });
  }
  // Silences voices and timers and resolves the pending phrase promise with the reason. Does not touch the sequence.
  _halt(reason) {
    this.generation++; this.runEnd = null; clearTimeout(this.timer); clearInterval(this.progressTimer);
    if (this.context) for (const { source, gain } of this.voices) {
      try { gain.gain.cancelScheduledValues(this.context.currentTime); gain.gain.setValueAtTime(0, this.context.currentTime); source.stop(); } catch {}
    }
    this.voices = []; this.state = 'stopped';
    const finish = this.finish; this.finish = null; finish?.(reason);
  }
}
