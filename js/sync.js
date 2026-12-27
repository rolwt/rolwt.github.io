import { parseSong } from "./parse-song.js";

export async function postToScript(url, body) {
  // No custom headers: a string body is sent as text/plain, which Apps Script can answer.
  const res = await fetch(url, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  return res.json();
}

const readable = (title, html) => parseSong(title, html).sections.some((s) => s.rows.some((r) => r.type !== "gap"));
const usable = (song) => typeof song.html === "string" && readable(song.title, song.html);
const record = ({ id, title, version, html }) => ({ id, title, version, html });
const refusal = (reply) => (reply?.error === "bad-code" ? "bad-code" : "error");
const thrown = (e) => (["TypeError", "TimeoutError", "AbortError"].includes(e?.name) ? "offline" : "error");

// `want` lists the songs to keep on the phone; imported songs are never touched.
export async function syncSongs({ post, db, code, want = [], onProgress = () => {} }) {
  const failed = new Set();
  try {
    const have = Object.fromEntries((await db.all()).filter((s) => !s.imported).map((s) => [s.id, s.version]));
    for (let round = 0; round < 100; round++) {
      const reply = await post({ code, have, want });
      if (reply?.ok !== true) return { status: refusal(reply), failed: [...failed] };
      for (const song of reply.changed) {
        if (usable(song)) await db.put(record(song));
        else failed.add(song.title);
        have[song.id] = song.version;
      }
      for (const { id, title } of reply.songs) {
        const saved = await db.get(id);
        if (saved && saved.title !== title) await db.put({ ...saved, title });
      }
      const wanted = reply.songs.filter((s) => want.includes(s.id));
      if (wanted.length) onProgress(wanted.filter((s) => have[s.id] === s.version).length, wanted.length);
      if (reply.more) {
        if (!reply.changed.length) break;
        continue;
      }
      if (reply.songs.length) {
        const keep = new Set(reply.songs.map((s) => s.id));
        for (const s of await db.all()) if (!s.imported && !keep.has(s.id)) await db.remove(s.id);
      }
      reply.failing?.forEach((t) => failed.add(t));
      return {
        status: "ok", songs: reply.songs, failed: [...failed], checkedAt: reply.checkedAt, ...(reply.notes && { notes: reply.notes }), ...(reply.member && { member: reply.member }), ...(reply.admin && { admin: true }),
        // Both times come from the script, so a phone's clock or being offline cannot cause a false warning.
        stale: Date.parse(reply.now) - Date.parse(reply.checkedAt) > 3600000,
      };
    }
    return { status: "error", failed: [...failed] };
  } catch (e) {
    return { status: thrown(e), failed: [...failed] };
  }
}

export async function fetchSong({ post, code, id }) {
  try {
    const reply = await post({ code, have: {}, want: [id] });
    if (reply?.ok !== true) return { status: refusal(reply) };
    if (!reply.songs.some((s) => s.id === id)) return { status: "gone" };
    const song = reply.changed.find((s) => s.id === id);
    return song && usable(song) ? { status: "ok", song: record(song) } : { status: "error" };
  } catch (e) {
    return { status: thrown(e) };
  }
}

// Team notes without the songs. Null when there is nothing to use.
// The empty have and want stop a script from before alerts sending every song.
export async function fetchNotes({ post, code, alert, seen }) {
  try {
    const reply = await post({ code, notes: true, have: {}, want: [], ...(alert && { alert }), ...(seen?.length && { seen }) });
    return reply?.ok === true && Array.isArray(reply.notes) ? reply : null;
  } catch {
    return null;
  }
}

// Removes downloaded songs no setlist needs. `wanted` is asked per song, so one added meanwhile is kept.
export async function tidy(db, wanted) {
  for (const song of await db.all()) if (!song.imported && !wanted().has(song.id)) await db.remove(song.id);
}
