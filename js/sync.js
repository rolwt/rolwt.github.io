import { parseSong } from "./parse-song.js";

export async function postToScript(url, body) {
  // No custom headers: a string body is sent as text/plain, which Apps Script can answer.
  const res = await fetch(url, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  return res.json();
}

const readable = (title, html) => parseSong(title, html).sections.some((s) => s.rows.some((r) => r.type !== "gap"));

export async function syncSongs({ post, db, code, onProgress = () => {} }) {
  const failed = new Set();
  try {
    const have = Object.fromEntries((await db.all()).map((s) => [s.id, s.version]));
    for (let round = 0; round < 100; round++) {
      const reply = await post({ code, have });
      if (reply?.ok !== true) return { status: reply?.error === "bad-code" ? "bad-code" : "error", failed: [...failed] };
      for (const song of reply.changed) {
        if (typeof song.html === "string" && readable(song.title, song.html)) {
          await db.put({ id: song.id, title: song.title, version: song.version, html: song.html });
        } else failed.add(song.title);
        have[song.id] = song.version;
      }
      for (const { id, title } of reply.songs) {
        const saved = await db.get(id);
        if (saved && saved.title !== title) await db.put({ ...saved, title });
      }
      onProgress(reply.songs.filter((s) => have[s.id] === s.version).length, reply.songs.length);
      if (reply.more) {
        if (!reply.changed.length) break;
        continue;
      }
      if (reply.songs.length) {
        const keep = new Set(reply.songs.map((s) => s.id));
        for (const s of await db.all()) if (!keep.has(s.id)) await db.remove(s.id);
      }
      reply.failing?.forEach((t) => failed.add(t));
      return {
        status: "ok", failed: [...failed], checkedAt: reply.checkedAt, ...(reply.notes && { notes: reply.notes }),
        // Both times come from the script, so a phone's clock or being offline cannot cause a false warning.
        stale: Date.parse(reply.now) - Date.parse(reply.checkedAt) > 3600000,
      };
    }
    return { status: "error", failed: [...failed] };
  } catch (e) {
    return { status: e?.name === "TypeError" || e?.name === "TimeoutError" || e?.name === "AbortError" ? "offline" : "error", failed: [...failed] };
  }
}
