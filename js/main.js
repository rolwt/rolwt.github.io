import { SCRIPT_URL } from "../config.js";
import { parseSong } from "./parse-song.js";
import { renderSong, escapeHtml as esc, matches } from "./render-song.js";
import { createNotes, createTeam, localDate, cutoff } from "./notes.js";
import { createSetlists, songStatus } from "./setlists.js";
import { openSongsDb } from "./songs-db.js";
import { syncSongs, fetchSong, tidy, postToScript } from "./sync.js";
import { createWakeLock } from "./wake-lock.js";
import { KEYS, toLetters } from "./letters.js";

const REFUSED = "The password has changed. Ask the song owner for the new one. Your saved songs still work.";
const SIZES = [16, 20, 24, 28, 34, 40];
const main = document.getElementById("main");
const prefs = {
  get: (k, fallback = "") => localStorage.getItem(k) ?? fallback,
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const notes = createNotes(localStorage);
const team = createTeam(localStorage);
let posted = 0; // an update that began before a post must not put the older notes back
const unsaved = new Map();
const setlists = createSetlists(localStorage);
const visited = new Map(); // songs opened but in no setlist, until the app closes
const dbReady = openSongsDb();
let syncing = null, query = "", openNote = null, openSong = null;

const wake = createWakeLock({ navigator, document, onState(state) {
  const el = document.getElementById("wake");
  if (el) el.textContent = state === "refused" ? "The screen may lock. Check your phone's Auto-Lock setting." : "";
} });

const systemDark = matchMedia("(prefers-color-scheme: dark)");
const theme = () => prefs.get("theme") || (systemDark.matches ? "dark" : "light");
function applyLook() {
  document.documentElement.dataset.theme = theme();
  document.documentElement.style.setProperty("--size", prefs.get("size", "20") + "px");
  for (const b of document.querySelectorAll("[data-theme-button]")) {
    b.textContent = theme() === "dark" ? "☀" : "☾";
    b.setAttribute("aria-label", theme() === "dark" ? "Switch to light mode" : "Switch to dark mode");
  }
}
systemDark.addEventListener("change", applyLook);
const themeButton = '<button type="button" data-theme-button></button>';

function screen(html) {
  main.innerHTML = html;
  applyLook();
}
const on = (id, event, fn) => document.getElementById(id)?.addEventListener(event, fn);
main.addEventListener("click", (e) => {
  if (!e.target.closest("[data-theme-button]")) return;
  prefs.set("theme", theme() === "dark" ? "light" : "dark");
  applyLook();
});

const niceDate = (iso) => new Date(iso + "T12:00").toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const niceTime = (ms) => new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const installHelp = "<p><strong>iPhone:</strong> in Safari tap Share, then Add to Home Screen. Open Songbook from the new icon.</p><p><strong>Android:</strong> in Chrome tap the menu, then Install app or Add to Home screen.</p>";
const state = () => { try { return JSON.parse(prefs.get("lastSync", "{}")); } catch { return {}; } };

const titles = () => { try { return JSON.parse(prefs.get("titles", "[]")); } catch { return []; } };
const wanted = () => setlists.wanted(cutoff());
const post = (body) => postToScript(SCRIPT_URL, body);
// Only songs in a current setlist, and recent team notes, stay on the phone.
async function tidyPhone() {
  try { await tidy(await dbReady, wanted); team.expire(cutoff()); } catch (e) { console.warn(e); }
}
async function getSong(id) {
  let song = visited.get(id), status = "ok";
  if (!song) ({ status, song } = await fetchSong({ post, code: prefs.get("code"), id }));
  if (status !== "ok" || !prefs.get("code")) return { status, song };
  visited.set(id, song);
  if (wanted().has(id)) try { await (await dbReady).put(song); visited.delete(id); } catch (e) { console.warn(e); }
  return { status, song };
}

// One update at a time; an open song is never redrawn.
function update(code = prefs.get("code"), onProgress = () => {}) {
  if (!code) return Promise.resolve(null);
  syncing ??= (async () => {
    const before = posted;
    const result = await syncSongs({
      post, db: await dbReady, code, want: [...wanted()],
      onProgress: (done, total) => { onProgress(done, total); const s = document.getElementById("status"); if (s) s.textContent = `${done} of ${total} songs`; },
    });
    const last = state();
    const { notes: shared, songs, ...rest } = result;
    if (Array.isArray(shared) && before === posted && prefs.get("code")) team.replace(shared, cutoff());
    if (songs?.length) {
      prefs.set("titles", JSON.stringify(songs));
      for (const [id, song] of visited) if (!songs.some((s) => s.id === id && s.version === song.version)) visited.delete(id);
    }
    await tidyPhone();
    if (result.status === "ok") prefs.set("lastSync", JSON.stringify({ ...rest, at: Date.now() }));
    else prefs.set("lastSync", JSON.stringify({ ...last, status: result.status }));
    return result;
  })().finally(() => { syncing = null; if (!prefs.get("code")) return; if (route()[0] === "songs") showSongs(); if (route()[0] === "notes") showTeamList(); if (route()[0] === "note-team" && !document.getElementById("post")) showTeamNote(route()[1], route()[2]); });
  return syncing;
}

// Only a tap on Update swaps in a new app version, so it never changes by itself mid-service.
async function newVersion() {
  const reg = await navigator.serviceWorker?.getRegistration();
  if (!reg) return;
  await reg.update().catch(() => {});
  const worker = reg.installing ?? reg.waiting;
  if (!worker) return;
  const step = async () => {
    if (worker.state === "installed") worker.postMessage("skip");
    if (worker.state !== "activated") return;
    await syncing;
    if (!unsaved.size && !team.unsaved()) location.reload(); // never drop a note that could not be saved
  };
  worker.addEventListener("statechange", step);
  step();
}

function showSetup() {
  if (!installed() && !sessionStorage.getItem("continued")) {
    screen(`<header><div class="bar"><h1>Add Songbook to your home screen</h1>${themeButton}</div></header>${installHelp}<button type="button" id="continue">Continue in browser</button>`);
    return on("continue", "click", () => { sessionStorage.setItem("continued", "1"); showSetup(); });
  }
  screen(`<header><div class="bar"><h1>Songbook</h1>${themeButton}</div></header>
    <form id="form" class="stack"><label for="code">Enter the team password</label>
    <input id="code" autocomplete="off" autocapitalize="none" spellcheck="false" required>
    <button id="go">Get songs</button></form><p id="status" role="status"></p>`);
  on("form", "submit", async (e) => {
    e.preventDefault();
    const code = document.getElementById("code").value.trim();
    const status = document.getElementById("status"), go = document.getElementById("go");
    if (!SCRIPT_URL) return void (status.textContent = "This app is not connected to the songs yet.");
    go.disabled = true;
    status.textContent = "Getting songs…";
    const result = await update(code);
    go.disabled = false;
    if (result?.status === "ok") {
      prefs.set("code", code);
      navigator.storage?.persist?.();
      return showSongs();
    }
    status.textContent = result?.status === "bad-code" ? "That password did not work. Check it and try again."
      : result?.status === "offline" ? "No connection. Try again." : "The songs are not ready. Try again shortly.";
  });
}

async function showSongs() {
  if (!prefs.get("code")) return showSetup();
  const saved = new Set((await (await dbReady).all()).map((s) => s.id));
  const songs = titles().sort((a, b) => a.title.localeCompare(b.title));
  if (route()[0] !== "songs") return;
  const last = state();
  const problems = [
    last.status === "bad-code" ? `${REFUSED} <button type="button" id="newcode">Enter new password</button>` : "",
    last.status === "offline" ? "No connection. Your saved songs still work." : "",
    last.status === "error" ? "Could not update. Your saved songs still work." : "",
    last.stale ? "The song folder has not been checked for over an hour." : "",
    last.failed?.length ? `Not updated: ${esc(last.failed.join(", "))}` : "",
  ].filter(Boolean);
  const typing = document.activeElement?.id === "search";
  screen(`<header><div class="bar"><h1>Songs</h1><button type="button" id="update">${syncing ? "Updating…" : "Update"}</button>${themeButton}</div>
    <input id="search" type="search" placeholder="Search songs" aria-label="Search songs" value="${esc(query)}"></header>
    ${nextTeamNote()}
    ${problems.map((p) => `<p class="warn">${p}</p>`).join("")}
    <ul class="list" id="list"></ul>
    <p class="small" id="status" role="status">${last.at ? "Updated " + niceTime(last.at) : ""}</p>
    <details><summary>Menu</summary><div class="stack">${installHelp}<button type="button" id="signout">Sign out</button></div></details>`);
  const list = () => {
    const found = songs.filter((s) => matches(s.title, query));
    document.getElementById("list").innerHTML = found.map((s) => `<li><a class="item" href="#/song/${encodeURIComponent(s.id)}">${esc(s.title)}${saved.has(s.id) ? '<span class="small mark">✓ Saved</span>' : ""}</a></li>`).join("")
      || `<li>${songs.length ? "No songs match." : "No songs yet. Tap Update."}</li>`;
  };
  list();
  const search = document.getElementById("search");
  if (typing) { search.focus(); search.setSelectionRange(query.length, query.length); }
  search.addEventListener("input", () => { query = search.value; list(); });
  on("update", "click", (e) => { e.target.textContent = "Updating…"; update(); newVersion(); });
  on("newcode", "click", () => { localStorage.removeItem("code"); showSetup(); });
  on("signout", "click", async () => {
    if (!confirm("Sign out? Setlists, saved songs, imported songs and team notes are removed from this phone. Imported songs are lost for good. You will no longer be able to change team notes you posted. Your own notes are kept.")) return;
    await syncing; // an update still running would put songs back
    await (await dbReady).clear();
    localStorage.removeItem("code");
    localStorage.removeItem("lastSync");
    localStorage.removeItem("name");
    localStorage.removeItem("titles");
    setlists.clear();
    visited.clear();
    team.clear();
    showSetup();
  });
}

// A long chord may hang over the words that follow it; it only pushes them apart if it would hit the next chord or the edge.
function fitChords(body) {
  const chords = [...body.querySelectorAll(".seg .ch:not(:empty)")];
  for (const c of chords) c.classList.remove("free");
  chords.forEach((c, i) => {
    c.classList.add("free");
    const text = document.createRange();
    text.selectNodeContents(c);
    const mine = text.getBoundingClientRect();
    const next = chords[i + 1];
    let limit = c.closest(".row").getBoundingClientRect().right;
    if (next && next.closest(".row") === c.closest(".row")) {
      const box = next.getBoundingClientRect();
      if (Math.abs(box.top - mine.top) < mine.height / 2) limit = Math.min(limit, box.left - 6);
    }
    if (mine.right > limit) c.classList.remove("free");
  });
}

function fitColumns() {
  const body = document.getElementById("song");
  if (!body) return;
  body.classList.remove("two");
  fitChords(body);
  if (innerWidth < 900) return;
  const room = innerHeight - body.getBoundingClientRect().top - scrollY - 72;
  if (body.scrollHeight <= room) return;
  body.classList.add("two");
  fitChords(body);
  if (body.scrollHeight > room) { body.classList.remove("two"); fitChords(body); }
}
addEventListener("resize", fitColumns);

function drawSong() {
  const { song, id } = openSong;
  const view = prefs.get("view", "both");
  const letters = prefs.get("letters") === "on";
  const major = KEYS.includes(song.key) ? song.key : "";
  const key = prefs.get("key:" + id, major);
  const body = document.getElementById("song");
  body.className = "view-" + view;
  body.innerHTML = renderSong(song, view, letters && key ? (c) => toLetters(c, key) : undefined);
  for (const b of main.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", b.dataset.view === view);
  for (const b of main.querySelectorAll("[data-size]")) b.setAttribute("aria-pressed", b.dataset.size === prefs.get("size", "20"));
  for (const b of main.querySelectorAll("[data-letters]")) b.setAttribute("aria-pressed", (b.dataset.letters === "on") === letters);
  for (const b of main.querySelectorAll("[data-key]")) b.setAttribute("aria-pressed", b.dataset.key === key);
  document.getElementById("keys").hidden = !letters;
  document.documentElement.style.setProperty("--head", main.querySelector("header").offsetHeight + "px");
  fitColumns();
}

const songProblem = {
  offline: "This song needs a connection. Only songs in a setlist are saved on this phone.",
  gone: "This song is no longer in the song folder.",
  "bad-code": REFUSED,
  error: "Could not get this song. Try again shortly.",
};

async function showSong(id) {
  if (!prefs.get("code")) return showSetup();
  const here = () => route()[0] === "song" && route()[1] === id;
  let stored = await (await dbReady).get(id) ?? visited.get(id);
  if (!here()) return;
  const back = '<a class="back" href="#/songs" aria-label="Back to songs">‹</a>';
  if (!stored) {
    const title = titles().find((s) => s.id === id)?.title ?? "Song";
    screen(`<header><div class="bar">${back}<h1>${esc(title)}</h1>${themeButton}</div></header><p id="loading" role="status">Loading…</p>`);
    const { status, song: got } = await getSong(id);
    if (!here()) return;
    if (status !== "ok") {
      const box = document.getElementById("loading");
      box.textContent = songProblem[status];
      if (status !== "gone" && status !== "bad-code") {
        box.insertAdjacentHTML("afterend", '<button type="button" id="again">Try again</button>');
        on("again", "click", () => showSong(id));
      }
      return;
    }
    stored = got;
  }
  const song = parseSong(stored.title, stored.html);
  openSong = { id, song };
  const choice = (attr, value, label = value) => `<button type="button" data-${attr}="${value}">${label}</button>`;
  screen(`<header><div class="bar">${back}<h1>${esc(song.title)}</h1>
      <button type="button" id="aa" aria-expanded="false" aria-controls="panel">Aa</button>${themeButton}</div>
    <div class="small">${esc([song.keyLine, song.subtitle].filter(Boolean).join(" · "))}</div>
    <div class="switch" role="group" aria-label="Show">${choice("view", "both", "Both")}${choice("view", "chords", "Chords")}${choice("view", "lyrics", "Lyrics")}</div>
    <div id="panel" hidden><div class="options" role="group" aria-label="Text size">${SIZES.map((s) => choice("size", s)).join("")}</div>
      <div class="options" role="group" aria-label="Chords as">${choice("letters", "off", "Numbers")}${choice("letters", "on", "Letters")}</div>
      <div class="options" role="group" aria-label="Key" id="keys">${KEYS.map((k) => choice("key", k)).join("")}</div></div>
    <div class="small" id="wake" role="status"></div></header>
    <div id="song"></div>`);
  drawSong();
  wake.enable();
  on("aa", "click", (e) => {
    const panel = document.getElementById("panel");
    panel.hidden = !panel.hidden;
    e.currentTarget.setAttribute("aria-expanded", !panel.hidden);
  });
}

main.addEventListener("click", (e) => {
  const b = e.target.closest("[data-view],[data-size],[data-letters],[data-key]");
  if (!b || !openSong) return;
  const { view, size, letters, key } = b.dataset;
  // Keep the section at the top of the screen in place while the layout changes.
  const edge = main.querySelector("header").offsetHeight;
  const top = [...main.querySelectorAll("#song section")].find((s) => s.getBoundingClientRect().bottom > edge + 8);
  const scrolled = scrollY > 0;
  if (view) prefs.set("view", view);
  if (size) prefs.set("size", size);
  if (letters) prefs.set("letters", letters);
  if (key) prefs.set("key:" + openSong.id, key);
  applyLook();
  drawSong();
  if (scrolled && top) main.querySelector(`#song section[data-i="${top.dataset.i}"]`)?.scrollIntoView();
});

const dayShape = /^\d{4}-\d{2}-\d{2}$/;
const byline = (n) => `— ${n.createdBy}, ${niceTime(Date.parse(n.createdAt))}` + (n.revisedAt ? ` · Edited ${niceTime(Date.parse(n.revisedAt))}` : "");
const teamHref = (id) => `#/note-team/${encodeURIComponent(id)}`;

function nextTeamNote() {
  return team.next(localDate(new Date())).map((n) => `<a class="team" href="${teamHref(n.id)}"><strong>${esc(n.title)}</strong><span class="small">Team note · ${esc(niceDate(n.date))}</span><span class="teamtext">${esc(n.text)}</span><span class="small">— ${esc(n.createdBy)}</span></a>`).join("");
}

const dateItems = (entries) => entries.map((e) => `<li><a class="item" href="#/note/${e.date}">${esc(niceDate(e.date))}</a></li>`).join("");
const teamItems = (entries) => entries.map((e) => `<li><a class="item two" href="${teamHref(e.id)}"><strong>${esc(e.title || "Untitled")}</strong><span class="small">${esc(niceDate(e.date))}${e.by ? " · " + esc(e.by) : ""}${e.draft ? " · Not posted" : ""}</span></a></li>`).join("");
const dateLists = (items, upcoming, past) =>
  (upcoming.length ? `<h3>Upcoming</h3><ul class="list">${items(upcoming)}</ul>` : "") +
  (past.length ? `<h3>Past</h3><ul class="list">${items(past)}</ul>` : "");

function showTeamList() {
  const box = document.getElementById("team");
  if (!box) return;
  const { upcoming, past } = team.list(localDate(new Date()));
  box.innerHTML = `<h2>Team notes</h2>${dateLists(teamItems, upcoming, past) || '<p class="small">No team notes yet.</p>'}`;
}

function showNotes() {
  const { upcoming, past } = notes.list(localDate(new Date()));
  const dated = (dates) => dates.map((date) => ({ date }));
  screen(`<header><div class="bar"><h1>Notes</h1>${themeButton}</div></header>
    <form id="new" class="stack"><label for="date">Date</label><input type="date" id="date" required value="${localDate(new Date())}">
      <div class="switch"><button value="note-team">+ Team note</button><button value="note">+ My note</button></div></form>
    <div id="team"></div>
    <h2>My notes</h2>
    ${dateLists(dateItems, dated(upcoming), dated(past))}
    <p class="small">My notes stay on this phone only. Removing the app erases them. Everyone signed in can read team notes. Only the writer can change one, on the phone it was written on. Team notes over 30 days old are not kept on phones.</p>`);
  showTeamList();
  on("new", "submit", (e) => {
    e.preventDefault();
    const date = document.getElementById("date").value;
    location.hash = e.submitter?.value === "note" ? `#/note/${date}` : `#/note-team/${crypto.randomUUID()}/${date}`;
  });
}

function showTeamNote(id, date, message = "") {
  if (!prefs.get("code")) return showSetup();
  const note = team.get(id), draft = team.draft(id), key = team.key(id);
  const day = draft?.date ?? note?.date ?? date;
  const header = (title) => `<header><div class="bar"><a class="back" href="#/notes" aria-label="Back to notes">‹</a><h1>${esc(title)}</h1>${themeButton}</div>
    <div class="small">Team note · everyone signed in can read this</div></header>`;
  if (!dayShape.test(day)) return screen(`${header("Team note")}<p>This note was erased, is over 30 days old, or is not on this phone yet.</p>`);
  if (note && !key) return screen(`${header(niceDate(day))}<h2 class="title">${esc(note.title)}</h2><p class="teamtext">${esc(note.text)}</p><p class="small">${esc(byline(note))}</p>`);
  screen(`${header(niceDate(day))}
    <form id="post" class="stack"><label for="title">Title</label><input id="title" class="field" maxlength="80">
    <label for="text">Note</label><textarea id="text" class="short" placeholder="Announcement, line-up, rehearsal time…"></textarea>
    <label for="who">Your name</label><input id="who" class="field" maxlength="40" autocomplete="name">
    <button id="send">Post for everyone</button>${note ? '<button type="button" id="erase">Erase note</button>' : ""}<p id="said" role="status"></p></form>`);
  const title = document.getElementById("title"), text = document.getElementById("text"), who = document.getElementById("who");
  const said = document.getElementById("said"), buttons = [...document.querySelectorAll("#post button")];
  title.value = draft?.title ?? note?.title ?? "";
  text.value = draft?.text ?? note?.text ?? "";
  who.value = prefs.get("name") || note?.createdBy || "";
  said.textContent = message || (draft ? "Not posted yet." : "");
  const keep = () => {
    if (team.saveDraft(id, { date: day, title: title.value, text: text.value })) said.textContent = "Not posted yet.";
    else said.textContent = "Not saved on this phone. Copy your text before closing.";
  };
  for (const field of [title, text]) field.addEventListener("input", () => {
    if (title.value === (note?.title ?? "") && text.value === (note?.text ?? "")) { team.removeDraft(id); said.textContent = ""; } else keep();
  });
  const post = async (erase) => {
    const name = who.value.trim() || (erase ? note.createdBy : ""), heading = title.value.trim(), body = text.value;
    const problem = erase ? "" : !name ? "Type your name first." : !heading ? "Give the note a title." : body.length > 20000 ? "Too long. Shorten it to 20,000 characters." : "";
    if (problem) return void (said.textContent = problem);
    const secret = key || team.key(id) || crypto.randomUUID();
    if (!team.saveKey(id, secret)) return void (said.textContent = "Not posted. This phone could not save it. Copy your text.");
    prefs.set("name", name);
    if (!erase) keep();
    const rev = Math.max(Date.now(), (team.get(id)?.rev ?? 0) + 1); // a later post always beats an earlier one
    for (const b of buttons) b.disabled = true;
    title.readOnly = text.readOnly = true;
    said.textContent = erase ? "Erasing…" : "Posting…";
    let reply = null;
    try { reply = await postToScript(SCRIPT_URL, { code: prefs.get("code"), note: { id, rev, key: secret, date: day, title: erase ? "" : heading, author: name, text: erase ? "" : body } }); } catch {}
    if (!prefs.get("code")) return; // signed out while posting
    if (Array.isArray(reply?.notes)) { team.replace(reply.notes); posted++; }
    const ok = reply?.saved === id, now = team.draft(id);
    if (ok && now && (erase || (now.title.trim() === heading && now.text === body))) team.removeDraft(id);
    if (route()[0] !== "note-team" || route()[1] !== id) return;
    if (ok) return erase ? void (location.hash = "#/notes") : showTeamNote(id, date, "Posted.");
    for (const b of buttons) b.disabled = false;
    title.readOnly = text.readOnly = false;
    said.textContent = reply?.error === "bad-code" ? REFUSED : reply?.error === "old" ? "Not posted. Tap Post again."
      : reply?.error === "not-yours" ? "This phone cannot change this note."
      : "Not posted. Your text is kept on this phone. " + (reply ? "Try again shortly." : "Try again when online.");
  };
  on("post", "submit", (e) => { e.preventDefault(); post(false); });
  on("erase", "click", () => { if (confirm("Erase this note for everyone?")) post(true); });
}

function showNote(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return void (location.hash = "#/notes");
  openNote = date;
  screen(`<header><div class="bar"><a class="back" href="#/notes" aria-label="Back to notes">‹</a><h1>${esc(niceDate(date))}</h1>${themeButton}</div>
    <div class="small">My note · only on this phone</div><div class="small" id="saved" role="status"></div></header>
    <textarea id="text" aria-label="Notes or line-up" placeholder="Type anything: songs, keys, singers, notes…"></textarea>
    <details><summary>Change date</summary><form id="change" class="stack"><input type="date" id="to" aria-label="New date" required value="${date}"><button>Move to this date</button><p id="moved" role="alert"></p></form></details>`);
  const text = document.getElementById("text"), saved = document.getElementById("saved");
  const failed = "Not saved. Copy your text before closing.";
  text.value = unsaved.get(date) ?? notes.get(date);
  if (unsaved.has(date)) saved.textContent = failed;
  text.addEventListener("input", () => {
    const ok = notes.save(date, text.value);
    if (ok) unsaved.delete(date); else unsaved.set(date, text.value);
    saved.textContent = ok ? "Saved" : failed;
  });
  on("change", "submit", (e) => {
    e.preventDefault();
    const to = document.getElementById("to").value;
    const result = unsaved.has(date) ? "failed" : notes.changeDate(date, to);
    if (result === "ok") location.hash = "#/note/" + to;
    else document.getElementById("moved").textContent = result === "taken" ? "That date already has a page." : failed;
  });
}

function route() {
  const [, name = "songs", arg = "", more = ""] = location.hash.split("/");
  return [name, decodeURIComponent(arg), decodeURIComponent(more)];
}

function show() {
  const [name, arg, more] = route();
  if (openNote && !unsaved.has(openNote)) notes.leave(openNote);
  openNote = openSong = null;
  if (name !== "song") wake.disable();
  for (const a of document.querySelectorAll("nav a")) {
    const current = a.hash.startsWith("#/note") === name.startsWith("note");
    if (current) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  scrollTo(0, 0);
  if (name === "song") showSong(arg);
  else if (name === "notes") showNotes();
  else if (name === "note") showNote(arg);
  else if (name === "note-team") showTeamNote(arg, more);
  else showSongs();
}

addEventListener("hashchange", show);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") update(); });
(async () => {
  // Version 14 keeps only titles; copy them from the old downloads before those are removed.
  try {
    if (localStorage.getItem("titles") === null) {
      const old = (await (await dbReady).all()).filter((s) => !s.imported);
      if (old.length) prefs.set("titles", JSON.stringify(old.map(({ id, title, version }) => ({ id, title, version }))));
    }
  } catch (e) { console.warn(e); }
  await tidyPhone();
  show();
  update();
})();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
