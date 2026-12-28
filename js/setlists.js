// Setlists, kept on this phone and, for a member, by the script: { id, date, name, songs: [{ id, title, imported? }] }.
// A stored record also has `at`, when it was changed, and `sent` once the script has it. A deletion not yet sent has `gone`.
const KEY = "live:setlists", OWNER = "live:owner";
const at = (record) => record.at || 1;

export function createSetlists(storage, onChange = () => {}) {
  const records = () => { try { return JSON.parse(storage.getItem(KEY)) ?? []; } catch { return []; } };
  const all = () => records().filter((s) => !s.gone);
  const write = (sets) => { try { storage.setItem(KEY, JSON.stringify(sets)); return true; } catch { return false; } };
  const get = (id) => all().find((s) => s.id === id);
  // A change is always later than what it replaces, even on a slow clock.
  const save = ({ sent, ...set }) => {
    const kept = records(), old = kept.find((s) => s.id === set.id);
    const ok = write([...kept.filter((s) => s.id !== set.id), { ...set, at: Math.max(Date.now(), old ? at(old) + 1 : 0) }]);
    if (ok) onChange();
    return ok;
  };
  const change = (id, edit) => { const set = get(id); return !!set && save({ ...set, songs: edit(set.songs) }); };
  return {
    get, save,
    list(today) {
      const sorted = all().sort((a, b) => a.date.localeCompare(b.date));
      return { upcoming: sorted.filter((s) => s.date >= today), past: sorted.filter((s) => s.date < today).reverse() };
    },
    remove: (id) => !get(id) || save({ id, gone: true, date: "", songs: [] }),
    clear: () => storage.removeItem(KEY),
    owner: () => storage.getItem(OWNER) || "",
    own: (member) => { try { storage.setItem(OWNER, member); } catch { /* asked again next time */ } },
    have: () => Object.fromEntries(records().map((s) => [s.id, at(s)])),
    unsent: () => records().filter((s) => !s.sent).map((s) => (s.gone ? { id: s.id, at: at(s), gone: true } : { id: s.id, at: at(s), date: s.date, name: s.name, songs: s.songs })),
    imports: () => [...new Set(all().flatMap((s) => s.songs.filter((x) => x.imported).map((x) => x.id)))],
    // What the script sent back and stored. False if the phone could not save it.
    // Imports are never deleted here: a stale device's change could otherwise destroy the only copy.
    merge(incoming, saved) {
      const kept = new Map(records().map((s) => [s.id, s]));
      for (const done of saved) {
        const mine = kept.get(done.id);
        if (!mine || at(mine) !== done.at) continue; // changed again while it was on its way
        if (mine.gone) kept.delete(done.id);
        else kept.set(done.id, { ...mine, at: done.at, sent: true });
      }
      for (const list of incoming) {
        const mine = kept.get(list.id);
        if (mine && list.at < at(mine)) continue;
        if (list.gone) kept.delete(list.id);
        else kept.set(list.id, { ...list, sent: true });
      }
      return write([...kept.values()]);
    },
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
    // The key this setlist's singer wants; other setlists keep their own. "" takes it off.
    setKey: (id, songId, key) => change(id, (songs) => songs.map((s) => (s.id === songId ? { ...s, key: key || undefined } : s))),
    uses: (songId) => all().some((s) => s.songs.some((x) => x.id === songId)),
    wanted: (limit) => new Set(all().filter((s) => s.date >= limit).flatMap((s) => s.songs.filter((x) => !x.imported).map((x) => x.id))),
  };
}

// Why a setlist row cannot be opened offline; "" when it is ready.
export function songStatus(entry, { saved, listed, current, member }) {
  if (saved.has(entry.id)) return "";
  if (entry.imported) return member ? "On your other device" : "Missing from this phone";
  if (!listed.has(entry.id)) return "No longer in the song folder";
  return current ? "Not saved yet" : "Needs a connection (setlist over 30 days old)";
}
