// The flashlight is reached through the back camera. Each turning-on is its own session, so a late answer cannot revive an old one.
export function createTorch({ mediaDevices, onState }) {
  let session = null;
  const release = (s) => s.stream?.getTracks().forEach((t) => t.stop());
  function end(s, state) {
    if (!s || session !== s) return;
    session = null;
    release(s);
    onState(state);
  }
  async function send(s) {
    if (s.busy || !s.track) return;
    s.busy = true;
    try {
      // Our own record of on and off: iPhones report the wrong one.
      while (session === s && s.shown !== s.want) {
        const torch = s.want;
        await s.track.applyConstraints({ advanced: [{ torch }] });
        s.shown = torch;
      }
    } catch { end(s, "none"); }
    s.busy = false;
  }
  return {
    get asking() { return session !== null && !session.track; },
    async on() {
      if (session) return;
      const s = session = { stream: null, track: null, want: false, shown: false, busy: false };
      onState("asking");
      try {
        s.stream = await mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (session !== s) return release(s);
        const [track] = s.stream.getVideoTracks();
        // An unsupported flashlight is ignored without an error, so ask first. Some phones know only a moment later.
        for (let i = 0; i < 10 && !track.getCapabilities?.().torch; i++) {
          await new Promise((r) => setTimeout(r, 100));
          if (session !== s) return;
        }
        if (!track.getCapabilities?.().torch) return end(s, "none");
        track.addEventListener("ended", () => end(s, "none"));
        s.track = track;
        onState("on");
      } catch (e) { end(s, e?.name === "NotAllowedError" ? "refused" : "none"); }
    },
    blink(lit) { if (session) { session.want = lit; send(session); } },
    off() { end(session, "off"); },
  };
}
