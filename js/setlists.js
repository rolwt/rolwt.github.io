// Setlists kept on this phone only: { id, date, name, songs: [{ id, title, imported? }] }.
const KEY = "live:setlists";

export function createSetlists(storage) {
  const all = () => { try { return JSON.parse(storage.getItem(KEY)) ?? []; } catch { return []; } };
  const write = (sets) => { try { storage.setItem(KEY, JSON.stringify(sets)); return true; } catch { return false; } };
  const get = (id) => all().find((s) => s.id === id);
  const save = (set) => write([...all().filter((s) => s.id !== set.id), set]);
  const change = (id, edit) => { const set = get(id); return !!set && save({ ...set, songs: edit(set.songs) }); };
  return {
    get, save,
    list(today) {
      const sorted = all().sort((a, b) => a.date.localeCompare(b.date));
      return { upcoming: sorted.filter((s) => s.date >= today), past: sorted.filter((s) => s.date < today).reverse() };
    },
    remove: (id) => write(all().filter((s) => s.id !== id)),
    clear: () => storage.removeItem(KEY),
    add(id, entry) {
      if (get(id)?.songs.some((s) => s.id === entry.id)) return "there";
      return change(id, (songs) => [...songs, entry]) ? "added" : "failed";
    },
    move: (id, songId, step) => change(id, (songs) => {
      const from = songs.findIndex((s) => s.id === songId), to = from + step;
      if (from < 0 || to < 0 || to >= songs.length) return songs;
      const next = [...songs];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    }),
    drop: (id, songId) => change(id, (songs) => songs.filter((s) => s.id !== songId)),
    uses: (songId) => all().some((s) => s.songs.some((x) => x.id === songId)),
    wanted: (limit) => new Set(all().filter((s) => s.date >= limit).flatMap((s) => s.songs.filter((x) => !x.imported).map((x) => x.id))),
  };
}

// Why a setlist row cannot be opened offline; "" when it is ready.
export function songStatus(entry, { saved, listed, current }) {
  if (saved.has(entry.id)) return "";
  if (entry.imported) return "Missing from this phone";
  if (!listed.has(entry.id)) return "No longer in the song folder";
  return current ? "Not saved yet" : "Needs a connection (setlist over 30 days old)";
}
