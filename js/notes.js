const PREFIX = "note:";
export const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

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

// Team notes: a copy of what the script sent, plus what this phone has typed but not posted.
export function createTeam(storage) {
  const read = (key, fallback) => { try { return JSON.parse(storage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const write = (key, value) => { try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
  const shown = () => read("team:notes", []).filter((n) => n.text.trim()).sort((a, b) => a.date.localeCompare(b.date));
  const draft = (date) => read("team:draft:" + date, null);
  return {
    draft,
    get: (date) => read("team:notes", []).find((n) => n.date === date),
    replace: (notes) => write("team:notes", notes),
    next: (today) => shown().find((n) => n.date >= today),
    list(today) {
      const dates = new Set(shown().map((n) => n.date));
      for (let i = 0; i < storage.length; i++) if (storage.key(i).startsWith("team:draft:")) dates.add(storage.key(i).slice(11));
      const all = [...dates].sort().map((date) => ({ date, draft: draft(date) }));
      return { upcoming: all.filter((e) => e.date >= today), past: all.filter((e) => e.date < today).reverse() };
    },
    saveDraft: (date, value) => write("team:draft:" + date, value),
    removeDraft: (date) => storage.removeItem("team:draft:" + date),
    clear: () => storage.removeItem("team:notes"),
  };
}
