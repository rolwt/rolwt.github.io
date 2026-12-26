export const tempo = (bpm) => (bpm >= 30 && bpm <= 300 ? bpm : null);
// The song's own tempo, or else the whole number typed on this phone.
export const tempoOf = (songBpm, typed) => tempo(songBpm) ?? (/^\s*\d+\s*$/.test(typed) ? tempo(Number(typed)) : null);

// Times are counted from the first beat, not added up, so they cannot wander. Missed beats are skipped, never bunched up.
export function beatsDue(first, gap, next, now, ahead) {
  const times = [];
  let n = Math.max(next, Math.ceil((now - first) / gap));
  for (; first + n * gap < now + ahead; n++) times.push(first + n * gap);
  return { times, next: n };
}
export const isLit = (first, gap, now) => now >= first && (now - first) % gap < Math.min(0.1, gap / 2);

// At most 3 flashes a second from the flashlight, which lights a whole room.
export const lampLit = (lit, bpm, beat) => lit && (bpm <= 180 || beat % 2 === 0);

// The bar: its time signature, how loud each beat is (2 loud, 1 normal, 0 silent), clicks per beat, and bars to play (0 is no end).
export const TIMES = ["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8"];
export const SPLITS = [1, 2, 3, 4], STOPS = [0, 1, 2, 4, 8];
export function startLevels(time) {
  const beats = parseInt(time), threes = time.endsWith("/8") && beats % 3 === 0;
  return Array.from({ length: beats }, (_, i) => (i === 0 || (threes && i % 3 === 0) ? 2 : 1));
}
// Saved settings may be missing, damaged, or made before the song's time signature changed.
export function readBar(saved, songTime) {
  let s = null;
  try { s = JSON.parse(saved); } catch {}
  const pick = (list, value, other) => (list.includes(value) ? value : other);
  const time = pick(TIMES, s?.time, pick(TIMES, songTime, "4/4")), levels = startLevels(time);
  const fits = Array.isArray(s?.levels) && s.levels.length === levels.length && s.levels.every((l) => [0, 1, 2].includes(l));
  return { time, levels: fits ? s.levels : levels, split: pick(SPLITS, s?.split, 1), stop: pick(STOPS, s?.stop, 0) };
}
// The song's own time signature is not saved, so a later change in the song doc still reaches this phone.
export const barToSave = ({ time, ...rest }, songTime) => JSON.stringify(time === readBar("", songTime).time ? rest : { time, ...rest });

const SOUNDS = { loud: [1500, 1], normal: [1000, 0.6], between: [1000, 0.25] }; // Hz, volume
const TICK = 25, AHEAD = 0.2, STUCK = 40; // ms, seconds, ticks (one second)

export function createMetronome({ newContext, waiting, onLit, onStop }) {
  let ctx = null, master, timer, first, gap, next, stuck, lit, seen, bar, barStart, endAt, ready = null;
  const size = () => bar.levels.length;
  const place = (n) => (((n - barStart) % size()) + size()) % size(); // the beat now playing can be before a bar that starts on the next one
  const light = (now, beat = 0) => { if (now !== lit) onLit(lit = now, beat, place(beat)); };
  // The bar now playing is finished first, then the chosen number of bars.
  const setEnd = () => { endAt = bar.stop ? barStart + (Math.ceil((next - barStart) / size()) + bar.stop) * size() : Infinity; };
  function end(stalled) {
    if (!ctx) return;
    clearInterval(timer);
    light(false);
    master.disconnect(); // silences clicks already scheduled
    ctx.close().catch(() => {});
    ctx = null;
    onStop(stalled);
  }
  function click(at, [pitch, volume]) {
    const osc = ctx.createOscillator(), env = ctx.createGain();
    osc.frequency.value = pitch;
    env.gain.setValueAtTime(volume, at);
    env.gain.exponentialRampToValueAtTime(0.001, at + 0.04);
    osc.connect(env);
    env.connect(master);
    osc.start(at);
    osc.stop(at + 0.05);
  }
  function playBeat(n, at) {
    const level = bar.levels[place(n)];
    if (level) click(at, level === 2 ? SOUNDS.loud : SOUNDS.normal);
    for (let k = 1; k < bar.split; k++) click(at + (k * gap) / bar.split, SOUNDS.between);
  }
  function tick() {
    // Some phones say "running" while the clock stands still. One still tick is normal, a second of them is not.
    const running = ctx.state === "running", still = ctx.currentTime === seen;
    seen = ctx.currentTime;
    if (!running) { light(false); ctx.resume().catch(() => {}); }
    if (!running || still) {
      if (!waiting() && ++stuck > STUCK) end(true);
      return;
    }
    stuck = 0;
    if (ctx.currentTime >= first + endAt * gap) return end(false); // a whole beat after the last one, so its click is over
    const due = beatsDue(first, gap, next, ctx.currentTime, AHEAD), from = due.next - due.times.length;
    next = Math.min(due.next, endAt);
    for (let n = from; n < next; n++) playBeat(n, due.times[n - from]);
    light(isLit(first, gap, ctx.currentTime), Math.floor((ctx.currentTime - first) / gap));
  }
  return {
    get running() { return ctx !== null; },
    // Call inside the tap: iPhones allow audio only from there. A song that is still loading starts later, with this context.
    unlock() {
      try { ready ??= newContext(); } catch { return; }
      ready.resume().catch(() => {});
    },
    drop() { ready?.close().catch(() => {}); ready = null; },
    // Call inside the tap, or after unlock().
    start(bpm, sound, startBar) {
      if (ctx) return;
      try { ctx = ready ?? newContext(); } catch { return onStop(true); }
      ready = null;
      master = ctx.createGain();
      master.gain.value = sound ? 1 : 0;
      master.connect(ctx.destination);
      ctx.resume().catch(() => {});
      first = ctx.currentTime + 0.1;
      gap = 60 / bpm;
      next = stuck = barStart = 0;
      bar = startBar;
      setEnd();
      seen = -1;
      lit = false;
      timer = setInterval(tick, TICK);
    },
    setSound(on) { if (ctx) master.gain.value = on ? 1 : 0; },
    // Heard from the next beat on. A new time signature starts its bar there.
    setBar(now) {
      if (!ctx) return;
      const resized = now.levels.length !== size(), restop = now.stop !== bar.stop;
      bar = now;
      if (resized) barStart = next;
      if (resized || restop) setEnd();
    },
    stop() { end(false); },
  };
}
