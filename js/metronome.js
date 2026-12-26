export const tempo = (bpm) => (bpm >= 30 && bpm <= 300 ? bpm : null);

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

const TICK = 25, AHEAD = 0.2, STUCK = 40; // ms, seconds, ticks (one second)

export function createMetronome({ newContext, waiting, onLit, onStop }) {
  let ctx = null, master, timer, first, gap, next, stuck, lit, seen;
  const light = (now, beat = 0) => { if (now !== lit) onLit(lit = now, beat); };
  function end(stalled) {
    if (!ctx) return;
    clearInterval(timer);
    light(false);
    master.disconnect(); // silences clicks already scheduled
    ctx.close().catch(() => {});
    ctx = null;
    onStop(stalled);
  }
  function click(at) {
    const osc = ctx.createOscillator(), env = ctx.createGain();
    osc.frequency.value = 1000;
    env.gain.setValueAtTime(1, at);
    env.gain.exponentialRampToValueAtTime(0.001, at + 0.04);
    osc.connect(env);
    env.connect(master);
    osc.start(at);
    osc.stop(at + 0.05);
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
    const due = beatsDue(first, gap, next, ctx.currentTime, AHEAD);
    next = due.next;
    due.times.forEach(click);
    light(isLit(first, gap, ctx.currentTime), Math.floor((ctx.currentTime - first) / gap));
  }
  return {
    get running() { return ctx !== null; },
    // Call inside the tap: iPhones allow audio only from there.
    start(bpm, sound) {
      if (ctx) return;
      try { ctx = newContext(); } catch { return onStop(true); }
      master = ctx.createGain();
      master.gain.value = sound ? 1 : 0;
      master.connect(ctx.destination);
      ctx.resume().catch(() => {});
      first = ctx.currentTime + 0.1;
      gap = 60 / bpm;
      next = stuck = 0;
      seen = -1;
      lit = false;
      timer = setInterval(tick, TICK);
    },
    setSound(on) { if (ctx) master.gain.value = on ? 1 : 0; },
    stop() { end(false); },
  };
}
