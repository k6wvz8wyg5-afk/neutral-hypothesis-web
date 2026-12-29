// v36 smart octave flow: a Viterbi choice of register for unmarked swaras only.
// Explicit markers (octaveSource 'explicit') and user overrides ('override') are fixed states and are never changed.
// Pitch positions are cents within the swara plus 1200 per octave (the same position as music.js position()).

const CANDIDATES = Object.freeze([0, -1, 1]);      // madhya first, so ties keep madhya
// Cost in semitone-equivalents for each octave step of register change between consecutive pitches (madhya->tara = 1 step,
// mandra->tara = 2). It is charged per change, not per note, so a run of notes in tara pays once to enter and once to leave.
// Set below 6 so a melodic saving of about 6 semitones or more is enough to leave madhya.
const W_REGISTER = 5;
// Opening anchor: the first pitch of a section, when it is S or P (and unmarked), pays W_REGISTER per octave step from madhya.
// Other openings are free, so the first leap decides them.
const ANCHOR_NAME = /^[SP]/;
const LEAP_SEMITONES = 11; // a leap of more than 11 semitones (an octave less a semitone is not charged); a fifth or sixth is an ordinary step within madhya
const W_LEAP = 3;          // extra cost for such a leap

/** Stable override key of an event (set by prepareLesson from section, line, token index and swara text). */
export function octaveOverrideKey(event) {
  return event?.tokenKey ?? null;
}

/**
 * events: parsed event list (pitch, hold, rest). Options:
 *   smartOctaveFlow (default true): when false, default events keep their parsed octave (madhya).
 *   sectionBreaks: iterable of event indices where a new section or double barline starts (no transition across; the opening anchor applies).
 *   minOctave / maxOctave: register limits (default -1 / +1, clamped to these).
 *   scaleCents: accepted for the interface; not used, because an octave-only choice cannot change the within-octave swara.
 * Returns a new array of event copies. Holds take the octave of the preceding pitch.
 */
export function resolveOctaves(events, { smartOctaveFlow = true, sectionBreaks = [], minOctave = -1, maxOctave = 1 } = {}) {
  const out = events.map(e => ({ ...e }));
  const breaks = new Set(sectionBreaks);
  if (smartOctaveFlow) {
    const nodes = [];
    out.forEach((e, index) => { if (e.kind === 'pitch') nodes.push(index); });
    // F3: a break applies to the first pitch at or after it, so a break on a rest or hold still resets the chain at the next pitch.
    const breakNodes = new Set([...breaks].map(b => nodes.find(n => n >= b)).filter(n => n !== undefined));
    const states = nodes.map(index => {
      const e = out[index];
      if (e.octaveSource !== 'default') return [e.octave];
      return CANDIDATES.filter(o => o >= minOctave && o <= maxOctave);
    });
    const pos = (index, octave) => out[index].cents + 1200 * octave;
    // Cost of starting a section (or the first pitch) at octave q: the anchor applies only to unmarked S/P-like pitches.
    const startCost = (k, q) => {
      const e = out[nodes[k]];
      return e.octaveSource === 'default' && ANCHOR_NAME.test(e.name ?? '') ? W_REGISTER * Math.abs(q) : 0;
    };
    // Viterbi over the pitch nodes. A section start ignores the previous pitch, so only its own anchor cost applies.
    let score = states[0]?.map(q => startCost(0, q)) ?? [];
    const back = [];
    for (let k = 1; k < nodes.length; k++) {
      const next = [], pointer = [];
      states[k].forEach((q, qi) => {
        let best = Infinity, arg = 0;
        states[k - 1].forEach((p, pi) => {
          let cost = score[pi];
          if (breakNodes.has(nodes[k])) {
            cost += startCost(k, q);
          } else {
            const d = Math.abs(pos(nodes[k], q) - pos(nodes[k - 1], p)) / 100;
            cost += d + (d > LEAP_SEMITONES ? W_LEAP : 0) + W_REGISTER * Math.abs(q - p);
          }
          if (cost < best) { best = cost; arg = pi; }
        });
        next.push(best);
        pointer.push(arg);
      });
      score = next;
      back.push(pointer);
    }
    if (nodes.length) {
      let state = score.indexOf(Math.min(...score));
      const chosen = new Array(nodes.length);
      for (let k = nodes.length - 1; k >= 0; k--) {
        chosen[k] = states[k][state];
        if (k > 0) state = back[k - 1][state];
      }
      nodes.forEach((index, k) => {
        const e = out[index];
        if (e.octaveSource !== 'default') return;
        e.octave = chosen[k];
        e.octaveSource = chosen[k] !== 0 ? 'inferred' : 'default';
      });
    }
  }
  // Holds inherit the octave and source of the pitch they sustain.
  let last = null;
  out.forEach(e => {
    if (e.kind === 'pitch') last = e;
    else if (e.kind === 'hold' && last) { e.octave = last.octave; if (last.octaveSource) e.octaveSource = last.octaveSource; }
  });
  return out;
}
