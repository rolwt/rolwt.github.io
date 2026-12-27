const PREFIX = "note:";
export const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const greeting = (name, now = new Date()) => `Good ${now.getHours() < 12 ? "morning" : now.getHours() < 18 ? "afternoon" : "evening"}, ${name}`;

// The oldest date whose downloaded copies stay on the phone: 30 days back.
export const cutoff = (now = new Date()) => localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 30));

export function createNotes(storage) {
  const get = (date) => storage.getItem(PREFIX + date) ?? "";
  const save = (date, text) => { try { storage.setItem(PREFIX + date, text); return true; } catch { return false; } };
  return {
    get, save,
    list(today) {
      const dates = [];
      for (let i = 0; i < storage.length; i++) if (storage.key(i).startsWith(PREFIX)) dates.push(storage.key(i).slice(PREFIX.length));
      dates.sort();
      return { upcoming: dates.filter((d) => d >= today), past: dates.filter((d) => d < today).reverse() };
    },
    leave(date) { if (storage.getItem(PREFIX + date) !== null && !get(date).trim()) storage.removeItem(PREFIX + date); },
    changeDate(from, to) {
      if (from === to) return "ok";
      if (get(to).trim()) return "taken";
      if (storage.getItem(PREFIX + from) !== null) {
        if (!save(to, get(from))) return "failed";
        storage.removeItem(PREFIX + from);
      }
      return "ok";
    },
  };
}

export const seenLine = (note) => (note?.seenBy ? (note.seenBy.length ? "Seen by " + note.seenBy.join(", ") : "Not seen by anyone yet") : "");

// Team notes: a copy of what the script sent, what this phone typed but has not posted,
// and the key for each note written here. Holding the key is what allows changing a note.
export function createTeam(storage) {
  const read = (key, fallback) => { try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { storage.setItem(key, value); return true; } catch { return false; } };
  const held = new Map(); // drafts the phone could not store
  const keep = (n, limit) => n.pinned || n.date >= limit; // pinned notes stay until unpinned
  let seen = "";
  const seenUpTo = () => { const saved = storage.getItem("team:seen") ?? ""; return saved > seen ? saved : seen; };
  const cached = () => read("team:notes", []);
  const stored = (prefix) => { const ids = []; for (let i = 0; i < storage.length; i++) if (storage.key(i).startsWith(prefix)) ids.push(storage.key(i).slice(prefix.length)); return ids; };
  const draftIds = () => [...new Set([...stored("team:draft:"), ...held.keys()])];
  const draft = (id) => held.get(id) ?? read("team:draft:" + id, null);
  const order = (a, b) => a.date.localeCompare(b.date) || (a.createdAt ?? "~").localeCompare(b.createdAt ?? "~");
  const saveDraft = (id, value) => {
    if (write("team:draft:" + id, JSON.stringify(value))) { held.delete(id); return true; }
    held.set(id, value);
    return false;
  };
  const removeDraft = (id) => { held.delete(id); storage.removeItem("team:draft:" + id); };
  // Openings the script has not confirmed yet; kept in memory too, for when the phone is full.
  let queue = read("team:opened", []);
  const setQueue = (next) => { queue = next; write("team:opened", JSON.stringify(queue)); };
  const same = (a, b) => a.id === b.id && a.rev === b.rev;
  return {
    draft, saveDraft, removeDraft,
    opened(id, member) {
      const note = cached().find((n) => n.id === id);
      if (!member || !note || note.mine || note.seenBy?.some((n) => n.toLowerCase() === member.toLowerCase())) return false;
      const entry = { id, rev: note.rev, by: member };
      if (queue.some((q) => same(q, entry) && q.by === member)) return false;
      setQueue([...queue, entry]);
      return true;
    },
    unsent: (member) => queue.filter((q) => q.by === member).map(({ id, rev }) => ({ id, rev })),
    sent: (member, items) => setQueue(queue.filter((q) => q.by !== member || !items.some((i) => same(i, q)))),
    unsaved: () => held.size > 0,
    get: (id) => cached().find((n) => n.id === id),
    replace: (notes, limit = "") => write("team:notes", JSON.stringify(notes.filter((n) => keep(n, limit)))),
    expire: (limit) => { if (cached().some((n) => !keep(n, limit))) write("team:notes", JSON.stringify(cached().filter((n) => keep(n, limit)))); },
    pinned: () => cached().filter((n) => n.pinned).sort(order),
    // At most 3 notes posted since the box was last closed, newest first. Never this person's own.
    unseen: () => cached().filter((n) => !n.mine && !storage.getItem("team:key:" + n.id) && n.createdAt > seenUpTo())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 3),
    markSeen(createdAt) {
      if (createdAt <= seenUpTo()) return;
      seen = createdAt; // kept here too, for when the phone is full
      write("team:seen", createdAt);
    },
    key: (id) => storage.getItem("team:key:" + id),
    saveKey: (id, value) => write("team:key:" + id, value),
    list(today) {
      const all = new Map(cached().map((n) => [n.id, { id: n.id, date: n.date, title: n.title, by: n.createdBy, createdAt: n.createdAt }]));
      for (const id of draftIds()) {
        const d = draft(id);
        if (d) all.set(id, { by: "", ...all.get(id), id, date: d.date, title: d.title, draft: true });
      }
      // A pinned note has its own card at the top, unless this phone still holds unposted text for it.
      const entries = [...all.values()].filter((e) => e.draft || !cached().find((n) => n.id === e.id)?.pinned).sort(order);
      return { upcoming: entries.filter((e) => e.date >= today), past: entries.filter((e) => e.date < today).reverse() };
    },
    // A member may change their own notes from any phone; otherwise only the phone with the key.
    canChange(id, member) { return member ? !!cached().find((n) => n.id === id)?.mine : !!storage.getItem("team:key:" + id); },
    // Moves unposted text to a new note. '' means the phone could not, and the old one is kept.
    renew(id) {
      const fresh = crypto.randomUUID();
      if (!saveDraft(fresh, draft(id))) { held.delete(fresh); return ""; }
      removeDraft(id);
      return fresh;
    },
  };
}
