import { parseSong } from "./parse-song.js";
import { htmlToLines, lineText } from "./html-lines.js";
import { tabGaps } from "./edit-song.js";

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

// The admin's edit box shows the app's lines. The song opens only if the script's text differs from them by tabs alone.
export async function openEdit({ post, code, id }) {
  try {
    const reply = await post({ code, have: {}, want: [], edit: { id } });
    if (!reply?.edit) return { status: reply?.error ?? "error" };
    const { version, html, text: doc } = reply.edit;
    const lines = htmlToLines(html), text = lines.map(lineText).join("\n");
    const gaps = tabGaps(doc, text);
    return gaps ? { status: "ok", version, doc, text, gaps, lines } : { status: "unmapped" };
  } catch (e) {
    return { status: thrown(e) };
  }
}

export async function saveEdit({ post, code, id, version, to, ops }) {
  try {
    const reply = await post({ code, have: {}, want: [], edit: { id, version, to, ops } });
    if (!reply?.edit) return { status: reply?.error ?? "error" };
    const { song } = reply.edit;
    return song && usable(song) ? { status: "ok", song: record(song) } : { status: "later" };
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

// A different member's setlists and imports leave the phone. Imports go first, so an interrupted removal starts again.
export async function claim({ db, setlists, member }) {
  const owner = setlists.owner(), other = !!owner && owner.toLowerCase() !== member.toLowerCase();
  if (other) {
    for (const song of await db.all()) if (song.imported) await db.remove(song.id);
    setlists.clear();
  }
  setlists.own(member);
  return other;
}

// Sends what is unsent and takes what is newer, pasted charts included. True if anything here changed.
export async function syncSets({ post, code, db, setlists }) {
  const tried = new Set();
  const fresh = (key) => !tried.has(key) && !!tried.add(key);
  let changed = false, need = [];
  try {
    for (let round = 0; round < 100; round++) {
      const lists = setlists.unsent().filter((l) => !tried.has(l.id + l.at)).slice(0, 50);
      for (const l of lists) tried.add(l.id + l.at);
      const charts = [], want = [];
      for (const id of need) {
        if (charts.length === 10 || !fresh("chart " + id)) continue;
        const song = await db.get(id);
        if (song?.html && !song.images && JSON.stringify({ title: song.title, html: song.html }).length <= 49000) charts.push({ id, title: song.title, html: song.html });
      }
      for (const id of setlists.imports()) if (want.length < 10 && !(await db.get(id)) && fresh("want " + id)) want.push(id);
      if (round && !lists.length && !charts.length && !want.length) break;
      const reply = await post({ code, notes: true, have: {}, want: [], sets: { for: setlists.owner(), have: setlists.have(), lists, charts, want } });
      // A script from before this, or the team password, answers without `sets` or a name.
      if (reply?.ok !== true || !reply.sets || !reply.member) break;
      if (await claim({ db, setlists, member: reply.member })) changed = true;
      if (!setlists.merge(reply.sets.lists, lists.filter((l) => reply.sets.saved.includes(l.id)))) break;
      if (reply.sets.lists.length) changed = true;
      for (const chart of reply.sets.charts) if (usable(chart) && setlists.uses(chart.id)) {
        await db.put({ id: chart.id, title: chart.title, version: "", html: chart.html, imported: true });
        changed = true;
      }
      need = reply.sets.need;
    }
  } catch (e) {
    console.warn(e); // still unsent, so it goes next time
  }
  return changed;
}

// Removes downloaded songs no setlist needs. `wanted` is asked per song, so one added meanwhile is kept.
export async function tidy(db, wanted) {
  for (const song of await db.all()) if (!song.imported && !wanted().has(song.id)) await db.remove(song.id);
}
