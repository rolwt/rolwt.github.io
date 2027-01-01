import { SCRIPT_URL, ALERT_KEY } from "../config.js";
import { parseSong, parseLines } from "./parse-song.js";
import { changes, applyChanges, forDoc } from "./edit-song.js";
import { renderSong, escapeHtml as esc, matches } from "./render-song.js";
import { createNotes, createTeam, localDate, cutoff, greeting, seenLine } from "./notes.js";
import { createSetlists, songStatus } from "./setlists.js";
import { openSongsDb } from "./songs-db.js";
import { syncSongs, syncSets, claim, fetchSong, fetchNotes, openEdit, saveEdit, tidy, postToScript } from "./sync.js";
import { alertState } from "./alerts.js";
import { createWakeLock } from "./wake-lock.js";
import { tempo, tempoOf, lampLit, createMetronome, TIMES, SPLITS, STOPS, startLevels, readBar, barToSave } from "./metronome.js";
import { createTorch } from "./torch.js";
import { KEYS, toLetters, setlistKeyLine } from "./letters.js";
import { toPreview, previewToHtml } from "./import-song.js";

const REFUSED = "This password no longer works. Ask the song owner for yours. Your saved songs still work.";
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
const drafts = new Map(); // song edits, until Save or Cancel
const edited = (d) => d.to !== d.text;
const setlists = createSetlists(localStorage, () => sendSets());
const visited = new Map(); // songs opened but in no setlist, until the app closes
const dbReady = openSongsDb();
let asked = [], syncing = null, query = "", openNote = null, openSong = null, editing = null;

const wake = createWakeLock({ navigator, document, onState(state) {
  const el = document.getElementById("wake");
  if (el) el.textContent = state === "refused" ? "The screen may lock. Check your phone's Auto-Lock setting." : "";
} });

const beat = { flash: prefs.get("beat-flash", "on") === "on", sound: prefs.get("beat-sound") === "on", light: prefs.get("beat-light") === "on" };
const setBeat = (name, on) => { beat[name] = on; prefs.set("beat-" + name, on ? "on" : "off"); };
const LIGHT_SAYS = {
  asking: "Starting the light. If your phone asks, allow the camera.",
  refused: "Light is off because the camera was not allowed. You can allow it in your phone's settings.",
  none: "Light is off because the flashlight cannot be used on this phone.",
};
let beatNote = "";
let autoplay = prefs.get("autoplay") === "on";
const torch = createTorch({ mediaDevices: navigator.mediaDevices, onState(state) {
  if (state === "refused" || state === "none") setBeat("light", false);
  beatNote = LIGHT_SAYS[state] ?? "";
  drawBeat();
} });
const metronome = createMetronome({
  newContext: () => new AudioContext(),
  waiting: () => torch.asking,
  onLit(lit, n, at) {
    document.getElementById("band")?.classList.toggle("lit", lit);
    main.querySelectorAll("[data-dot]").forEach((dot, i) => dot.classList.toggle("now", lit && i === at));
    torch.blink(lampLit(lit, openSong?.bpm, n));
  },
  onStop(stalled) {
    torch.off();
    beatNote = stalled ? "The metronome stopped. Tap ♩ to start it again." : "";
    drawBeat();
  },
});
function drawBeat() {
  const button = document.getElementById("beat");
  if (!button) return;
  const { running } = metronome;
  button.setAttribute("aria-pressed", running);
  const dots = document.getElementById("dots");
  // A count-in ends by itself, perhaps under a finger or a screen reader.
  if (!running && dots.contains(document.activeElement)) button.focus();
  dots.hidden = !running;
  document.getElementById("band").hidden = !running || !beat.flash;
  for (const b of main.querySelectorAll("[data-beat]")) b.setAttribute("aria-pressed", beat[b.dataset.beat]);
  document.getElementById("beatnote").textContent = beatNote || (running && !Object.values(beat).includes(true) ? "Flash, Sound and Light are all off." : "");
  fitHeader();
}
main.addEventListener("click", (e) => {
  const b = e.target.closest("#beat,[data-beat]");
  if (!b || !openSong) return;
  const name = b.dataset.beat;
  if (!name) return metronome.running ? metronome.stop() : startBeat();
  beatNote = "";
  setBeat(name, !beat[name]);
  if (name === "sound") metronome.setSound(beat.sound);
  if (!beat.light) torch.off();
  else if (metronome.running) torch.on(); // does nothing if it is on already
  drawBeat();
});
// The options drop over the song. A tap anywhere else, or Escape, puts them away.
function showBars(open) {
  const bars = document.getElementById("bars");
  if (!bars) return;
  bars.hidden = !open;
  document.getElementById("opts").setAttribute("aria-expanded", open);
  if (!open) return;
  const panel = document.getElementById("panel"); // a screenshot song has no Aa
  if (panel) panel.hidden = true;
  document.getElementById("aa")?.setAttribute("aria-expanded", false);
}
document.addEventListener("click", (e) => {
  const bars = document.getElementById("bars");
  if (!bars) return;
  if (e.target.closest("#opts")) showBars(bars.hidden);
  else if (e.target.closest("#beat") && openSong && !openSong.bpm) {
    if (main.querySelector(".songhead.stage")) setStage(false);
    showBars(true);
    document.getElementById("tempo").focus(); // inside the tap, so the keyboard opens
  }
  else if (!e.target.closest("#bars,#dots")) showBars(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || document.getElementById("bars")?.hidden !== false) return;
  showBars(false);
  document.getElementById("opts").focus();
});
// One set of line icons: typed characters like ☀ and ▾ look different on every phone.
const icon = (paths) => `<svg class="i" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const SUN = icon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>');
const MOON = icon('<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>');
const LEFT = icon('<path d="m15 18-6-6 6-6"/>'), RIGHT = icon('<path d="m9 18 6-6-6-6"/>'), DOWN = icon('<path d="m6 9 6 6 6-6"/>');
const CHECK = icon('<path d="M20 6 9 17l-5-5"/>');
const NOTE = icon('<circle cx="9" cy="18" r="3.5" fill="currentColor"/><path d="M12.5 18V3"/>');
const beatFace = (bpm) => `${NOTE} ${bpm ?? "?"}`;
const choice = (attr, value, label = value) => `<button type="button" data-${attr}="${value}">${label}</button>`;
const beatName = (bpm) => (bpm ? `♩ ${bpm}, metronome` : "Set the tempo");
// The ♩ pair, and what goes under it. A song without a tempo also gets a box to type one.
function beatParts() {
  const { bpm, bar, id, song } = openSong;
  const pick = (name, label, values, text = String) => `<label><span class="small">${label}</span><select data-bar="${name}">${values.map((v) => `<option value="${v}"${v === bar[name] ? " selected" : ""}>${text(v)}</option>`).join("")}</select></label>`;
  const typed = tempo(song.bpm) !== null ? "" : `<label><span class="small">Tempo</span><input id="tempo" class="field" inputmode="numeric" maxlength="3" autocomplete="off" placeholder="30 to 300" value="${tempoOf(null, prefs.get("bpm:" + id)) ?? ""}"></label>`;
  return {
    button: `<div class="switch tempo"><button type="button" id="beat" aria-pressed="false" aria-label="${beatName(bpm)}">${beatFace(bpm)}</button><button type="button" id="opts" aria-expanded="false" aria-controls="bars" aria-label="Metronome options">${DOWN}</button></div>`,
    below: `<div id="dots" role="group" aria-label="Beats" hidden></div><div id="bars" role="group" aria-label="Metronome options" hidden>${typed}<div class="options" id="beats" role="group" aria-label="Metronome">${choice("beat", "flash", "Flash")}${choice("beat", "sound", "Sound")}${choice("beat", "light", "Light")}</div><div class="picks">${pick("time", "Time", TIMES)}${pick("split", "Between beats", SPLITS, (n) => (n === 1 ? "None" : String(n)))}${pick("stop", "Stop after", STOPS, (n) => (n ? `${n} bar${n === 1 ? "" : "s"}` : "Never"))}</div></div><div class="small" id="beatnote" role="status"></div>`,
  };
}
main.addEventListener("input", (e) => {
  if (e.target.id !== "tempo" || !openSong) return;
  openSong.bpm = tempoOf(null, e.target.value);
  prefs.set("bpm:" + openSong.id, openSong.bpm ? String(openSong.bpm) : "");
  metronome.stop(); // the old speed; ♩ starts the new one
  const button = document.getElementById("beat");
  button.innerHTML = beatFace(openSong.bpm);
  button.setAttribute("aria-label", beatName(openSong.bpm));
  beatNote = "";
  drawBeat();
});
main.addEventListener("change", (e) => {
  if (e.target.id !== "tempo" || !openSong || openSong.bpm || !e.target.value.trim()) return;
  beatNote = "Type a whole number from 30 to 300.";
  drawBeat();
});
const LOUD = ["silent", "normal", "loud"];
function drawDots() {
  const box = document.getElementById("dots"), { levels } = openSong.bar;
  if (box.children.length !== levels.length) box.innerHTML = levels.map((_, i) => `<button type="button" data-dot="${i}"></button>`).join("");
  levels.forEach((level, i) => {
    box.children[i].dataset.level = level;
    box.children[i].setAttribute("aria-label", `Beat ${i + 1}: ${LOUD[level]}`);
  });
}
function changeBar(change) {
  openSong.bar = { ...openSong.bar, ...change };
  prefs.set("bars:" + openSong.id, barToSave(openSong.bar, openSong.song.time));
  metronome.setBar(openSong.bar);
  drawDots();
}
function startBeat() {
  if (!openSong.bpm) return;
  beatNote = "";
  metronome.start(openSong.bpm, beat.sound, openSong.bar);
  if (beat.light && metronome.running) torch.on();
  drawBeat();
}
main.addEventListener("change", (e) => {
  const name = e.target.dataset.bar, { value } = e.target;
  if (!name || !openSong) return;
  changeBar(name === "time" ? { time: value, levels: startLevels(value) } : { [name]: Number(value) });
});
main.addEventListener("click", (e) => {
  const dot = e.target.closest("[data-dot]");
  if (dot && openSong) changeBar({ levels: openSong.bar.levels.map((l, i) => (i === Number(dot.dataset.dot) ? (l + 2) % 3 : l)) }); // loud, normal, silent
});
// iPhones allow sound only from a tap, and the next song is still loading when this one ends.
main.addEventListener("click", (e) => {
  if (autoplay && (e.target.closest("#rows a,.turn a") || (e.target.closest("#again") && route()[2]))) metronome.unlock();
});

const systemDark = matchMedia("(prefers-color-scheme: dark)");
const theme = () => prefs.get("theme") || (systemDark.matches ? "dark" : "light");
function applyLook() {
  document.documentElement.dataset.theme = theme();
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  document.documentElement.style.setProperty("--size", prefs.get("size", "20") + "px");
  for (const b of document.querySelectorAll("[data-theme-button]")) {
    b.innerHTML = theme() === "dark" ? SUN : MOON;
    b.setAttribute("aria-label", theme() === "dark" ? "Switch to light mode" : "Switch to dark mode");
  }
}
systemDark.addEventListener("change", applyLook);
const themeButton = '<button type="button" data-theme-button></button>';
const logo = '<img class="logo" src="icons/logo.png" width="180" height="180" alt="Humility, Community, Christ-likeness. Acts 2:38">';

function screen(html) {
  metronome.stop();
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
const installHelp = "<p><strong>iPhone:</strong> in Safari tap Share, then Add to Home Screen. Open ROL Worship Team from the new icon.</p><p><strong>Android:</strong> in Chrome tap the menu, then Install app or Add to Home screen.</p>";
const state = () => { try { return JSON.parse(prefs.get("lastSync", "{}")); } catch { return {}; } };

const recent = () => { try { return JSON.parse(prefs.get("recent", "[]")); } catch { return []; } };
const titles = () => { try { return JSON.parse(prefs.get("titles", "[]")); } catch { return []; } };
const wanted = () => setlists.wanted(cutoff());
const post = (body) => postToScript(SCRIPT_URL, body);
// Only songs in a current setlist, and recent team notes, stay on the phone.
async function tidyPhone() {
  if (!prefs.get("synced")) return; // an upgraded phone may still be offline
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

// Team notes and whose they are arrive together, so the two never disagree.
function keepTeam(shared, member = "", admin = false) {
  if (!Array.isArray(shared)) return;
  team.replace(shared, cutoff());
  prefs.set("member", member);
  prefs.set("admin", admin ? "1" : "");
}

let exchanges = Promise.resolve(), sendWaiting = false;
// Resolves true if this device's setlists changed. A team password has no name, so there is nothing to ask.
function exchangeSets(code) {
  const run = async () => !!code && (code !== prefs.get("code") || !!prefs.get("member")) && syncSets({ post, code, db: await dbReady, setlists });
  return (exchanges = exchanges.then(run).catch((e) => { console.warn(e); return false; }));
}
// After a change here. Many quick ones wait as one. The update brings the songs of anything that came back.
function sendSets() {
  if (sendWaiting || !prefs.get("code")) return;
  sendWaiting = true;
  exchanges.then(() => { sendWaiting = false; return exchangeSets(prefs.get("code")); }).then((changed) => { if (changed) update(); });
}

// One update at a time; an open song is never redrawn.
function update(code = prefs.get("code"), onProgress = () => {}) {
  if (!code) return Promise.resolve(null);
  if (syncing && [...wanted()].some((id) => !asked.includes(id))) return syncing.then(() => update(code, onProgress));
  syncing ??= (async () => {
    await exchangeSets(code); // first, so songs in setlists from another device download now
    const before = posted;
    asked = [...wanted()];
    const result = await syncSongs({
      post, db: await dbReady, code, want: asked,
      onProgress: (done, total) => { onProgress(done, total); const s = document.getElementById("status"); if (s) s.textContent = `${done} of ${total} songs`; },
    });
    const last = state();
    const { notes: shared, songs, member, admin, ...rest } = result;
    if (before === posted && prefs.get("code")) keepTeam(shared, member, admin);
    if (songs?.length) {
      prefs.set("synced", "1");
      prefs.set("titles", JSON.stringify(songs));
      for (const [id, song] of visited) if (!songs.some((s) => s.id === id && s.version === song.version)) visited.delete(id);
    }
    // If the exchange failed at a log-in, the previous member's setlists must still go.
    if (result.member && setlists.owner()) try { await claim({ db: await dbReady, setlists, member: result.member }); } catch (e) { console.warn(e); }
    await tidyPhone();
    if (result.status === "ok") prefs.set("lastSync", JSON.stringify({ ...rest, at: Date.now() }));
    else prefs.set("lastSync", JSON.stringify({ ...last, status: result.status }));
    if (result.status === "ok" && team.unsent(prefs.get("member", "")).length) refreshNotes(); // openings from offline
    return result;
  })().finally(() => { syncing = null; const button = document.getElementById("update"); if (button) button.textContent = "Update"; if (!prefs.get("code")) return; if (route()[0] === "songs") showSongs(); if (route()[0] === "live") drawLive(); if (route()[0] === "live" && route()[1]) drawSetlist(); drawTeam(); if (route()[0] === "note-team" && !document.getElementById("post")) showTeamNote(route()[1], route()[2]); });
  return syncing;
}

// Hopping notes stand in for a "working" message; the words stay for screen readers. The next message replaces both.
const hopping = (words) => `<span class="notes" aria-hidden="true"><i>♪</i><i>♫</i><i>♬</i></span><span class="unseen">${words}</span>`;
const updateButton = () => `<button type="button" id="update">${syncing ? hopping("Updating…") : "Update"}</button>`;
// The same button on every tab. Live and Notes have no song status line, so there a tap says how it went.
function onUpdate(said) {
  on("update", "click", async (e) => {
    e.currentTarget.innerHTML = hopping("Updating…");
    newVersion();
    const result = await update();
    if (!said || !result) return;
    say(said, result.status === "ok" ? "Updated " + niceTime(Date.now())
      : result.status === "offline" ? "No connection. Your saved songs still work."
      : result.status === "bad-code" ? "Your password was not accepted. Open Songs to enter a new one."
      : "Could not update. Your saved songs still work.");
  });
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
    if (!unsaved.size && !team.unsaved() && ![...drafts.values()].some(edited) && route()[0] !== "live-import") location.reload(); // never drop a note that could not be saved
  };
  worker.addEventListener("statechange", step);
  step();
}

function showSetup() {
  if (!installed() && !sessionStorage.getItem("continued")) {
    screen(`<header><div class="bar"><h1>Add ROL Worship Team to your home screen</h1>${themeButton}</div></header>${logo}${installHelp}<button type="button" id="continue">Continue in browser</button>`);
    return on("continue", "click", () => { sessionStorage.setItem("continued", "1"); showSetup(); });
  }
  screen(`<header><div class="bar"><h1>ROL Worship Team</h1>${themeButton}</div></header>${logo}
    <form id="form" class="stack"><label for="code">Your password</label>
    <div class="secret"><input id="code" type="password" autocomplete="current-password" autocapitalize="none" spellcheck="false" required>
    <button type="button" id="eye" aria-label="Hold to show password"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></div>
    <button id="go" class="main">Log in</button></form><p id="status" role="status"></p>`);
  // The password shows only while the eye is held, by finger, mouse, Space or Enter.
  const show = (yes) => { document.getElementById("code").type = yes ? "text" : "password"; };
  const holds = (e) => e.key === " " || e.key === "Enter";
  on("eye", "pointerdown", (e) => { e.preventDefault(); e.target.releasePointerCapture(e.pointerId); show(true); }); // released, so sliding off hides it
  for (const end of ["pointerup", "pointerleave", "pointercancel", "blur"]) on("eye", end, () => show(false));
  on("eye", "keydown", (e) => { if (holds(e)) { e.preventDefault(); show(true); } });
  on("eye", "keyup", (e) => { if (holds(e)) show(false); });
  on("eye", "contextmenu", (e) => e.preventDefault());
  on("form", "submit", async (e) => {
    e.preventDefault();
    const code = document.getElementById("code").value.trim();
    const status = document.getElementById("status"), go = document.getElementById("go");
    if (!SCRIPT_URL) return void (status.textContent = "This app is not connected to the songs yet.");
    go.disabled = true;
    status.innerHTML = hopping("Logging in…");
    await syncing; // an update still running with the old password must not answer for this one
    const result = await update(code);
    go.disabled = false;
    if (result?.status === "ok") {
      prefs.set("code", code);
      keepTeam(result.notes, result.member, result.admin);
      navigator.storage?.persist?.();
      resendAlert();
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
  screen(`<header><div class="bar"><h1>Songs</h1>${updateButton()}${themeButton}</div>
    <input id="search" type="search" placeholder="Search songs" aria-label="Search songs" value="${esc(query)}"></header>
    ${prefs.get("member") ? `<p class="greet">${esc(greeting(prefs.get("member")))}</p>` : ""}
    <div id="pins"></div>
    ${problems.map((p) => `<p class="warn">${p}</p>`).join("")}
    <div id="recent"></div>
    <ul class="list" id="list"></ul>
    <p class="small" id="status" role="status">${last.at ? "Updated " + niceTime(last.at) : ""}</p>`);
  const row = (s) => `<li><a class="item" href="#/song/${encodeURIComponent(s.id)}">${esc(s.title)}${saved.has(s.id) ? `<span class="small mark">${CHECK} Saved</span>` : ""}</a></li>`;
  const list = () => {
    const found = songs.filter((s) => matches(s.title, query));
    // Searching shows only the matches.
    const opened = query ? [] : recent().map((id) => songs.find((s) => s.id === id)).filter(Boolean);
    document.getElementById("recent").innerHTML = opened.length ? `<h2>Recent</h2><ul class="list">${opened.map(row).join("")}</ul><h2>All songs</h2>` : "";
    document.getElementById("list").innerHTML = found.map(row).join("")
      || `<li>${songs.length ? "No songs match." : "No songs yet. Tap Update."}</li>`;
  };
  list();
  drawTeam();
  const search = document.getElementById("search");
  if (typing) { search.focus(); search.setSelectionRange(query.length, query.length); }
  search.addEventListener("input", () => { query = search.value; list(); });
  onUpdate();
  on("newcode", "click", () => { localStorage.removeItem("code"); localStorage.removeItem("member"); showSetup(); });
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
  const set = (size, columns) => {
    body.style.fontSize = size ? size + "px" : "";
    body.style.columnCount = columns || "";
    fitChords(body);
  };
  body.classList.remove("fill");
  set();
  // A phone, upright or sideways, keeps its chosen size and scrolls.
  if (innerWidth < 900 || innerHeight <= 500) return;
  const room = innerHeight - body.getBoundingClientRect().top - scrollY - (main.querySelector(".stage") ? 23 : 72) - (main.querySelector(".turn")?.offsetHeight ?? 0);
  const shot = body.querySelector(".shot"); // half a screenshot is too small to read, so those keep their ways
  const least = shot ? Number(prefs.get("size", "20")) : 16;
  body.classList.add("fill"); // no line may wrap just to make the text bigger
  for (let size = 64; size >= least; size -= 2) for (const columns of shot ? [1, 2, 3, 4] : [2, 3, 4]) {
    set(size, columns);
    if (body.scrollHeight <= room && [...body.querySelectorAll(".row")].every((row) => row.scrollWidth <= row.clientWidth)) return;
  }
  // Too long to show at once, even small: the chosen size, in one column, scrolling.
  body.classList.remove("fill");
  set();
}
addEventListener("resize", fitColumns);

function drawSong() {
  const { song, id } = openSong;
  const view = prefs.get("view", "both");
  const letters = prefs.get("letters") === "on";
  const major = KEYS.includes(song.key) ? song.key : "";
  const key = openSong.setId ? openSong.gig : prefs.get("key:" + id, major); // a setlist never falls back to the chart's key
  const body = document.getElementById("song");
  body.className = "view-" + view;
  body.innerHTML = renderSong(song, view, letters && key ? (c) => toLetters(c, key) : undefined);
  for (const b of main.querySelectorAll("[data-view]")) b.setAttribute("aria-pressed", b.dataset.view === view);
  const size = prefs.get("size", "20"), at = SIZES.indexOf(Number(size));
  for (const b of main.querySelectorAll("[data-step]")) {
    const next = SIZES[at + Number(b.dataset.step)];
    b.disabled = !next;
    b.dataset.size = next ?? size;
  }
  document.getElementById("sizenow").textContent = "Text size " + size;
  for (const b of main.querySelectorAll("[data-letters]")) b.setAttribute("aria-pressed", (b.dataset.letters === "on") === letters);
  for (const b of main.querySelectorAll("[data-key]")) b.setAttribute("aria-pressed", b.dataset.key === key);
  document.getElementById("keys").hidden = !letters || !!openSong.setId;
  fitHeader(true);
}

// Refit the song when the header grows or shrinks.
function fitHeader(always) {
  const root = document.documentElement.style, height = main.querySelector("header").offsetHeight + "px";
  if (!always && height === root.getPropertyValue("--head")) return;
  root.setProperty("--head", height);
  fitColumns();
}

const songProblem = {
  offline: "This song needs a connection. Only songs in a setlist are saved on this phone.",
  gone: "This song is no longer in the song folder.",
  "bad-code": REFUSED,
  error: "Could not get this song. Try again shortly.",
};

// The Previous and Next bar for a song opened from a setlist, and its place in it.
function inSetlist(id, setId) {
  const songs = setlists.get(setId)?.songs ?? [];
  const at = songs.findIndex((s) => s.id === id);
  if (at < 0) return { turn: "", place: "" };
  const link = (song, label) => song ? `<a class="item" href="#/song/${encodeURIComponent(song.id)}/${encodeURIComponent(setId)}">${label}</a>` : "<span></span>";
  return { turn: `<div class="turn">${link(songs[at - 1], `${LEFT} Previous`)}${link(songs[at + 1], `Next ${RIGHT}`)}</div>`, place: `${at + 1} of ${songs.length}` };
}

let loads = 0; // an earlier, slower load of the same song must not draw over a later one

async function showSong(id, setId) {
  if (!prefs.get("code")) return showSetup();
  const mine = ++loads;
  const here = () => mine === loads && route()[0] === "song" && route()[1] === id && route()[2] === (setId ?? "");
  const { turn, place } = setId ? inSetlist(id, setId) : { turn: "", place: "" };
  let stored = await (await dbReady).get(id) ?? visited.get(id);
  if (!here()) return;
  const back = place ? `<a class="back" href="#/live/${encodeURIComponent(setId)}" aria-label="Back to the setlist">${LEFT}</a>`
    : `<a class="back" href="#/songs" aria-label="Back to songs">${LEFT}</a>`;
  // From a setlist the song starts in stage mode; the arrow shows the rest.
  const stage = place ? " stage" : "";
  const more = place ? `<button type="button" id="more" aria-expanded="false" aria-label="Song controls">${DOWN}</button>` : "";
  if (!stored) {
    const title = titles().find((s) => s.id === id)?.title ?? "Song";
    screen(`<header class="songhead${stage}"><div class="bar">${back}<h1>${esc(title)}</h1>${themeButton}</div></header><p id="loading" role="status">${hopping("Loading…")}</p>${turn}`);
    if (id.startsWith("import-")) return void (document.getElementById("loading").textContent = prefs.get("member") ? "This picture or chart is not on this device. Open it on the device where you added it." : "This imported song is no longer on this phone.");
    const { status, song: got } = await getSong(id);
    if (!here()) return;
    if (status !== "ok") {
      const box = document.getElementById("loading");
      box.textContent = songProblem[status];
      if (status !== "gone" && status !== "bad-code") {
        box.insertAdjacentHTML("afterend", '<button type="button" id="again">Try again</button>');
        on("again", "click", show); // the same clean-up as any other way in
      }
      return;
    }
    stored = got;
  }
  const gig = setId ? setlists.get(setId)?.songs.find((s) => s.id === id)?.key : undefined;
  prefs.set("recent", JSON.stringify([id, ...recent().filter((r) => r !== id)].slice(0, 5)));
  const open = (song) => (openSong = { id, song, setId, gig, bar: readBar(prefs.get("bars:" + id), song.time), bpm: tempoOf(song.bpm, prefs.get("bpm:" + id)) });
  const autoStart = () => { if (autoplay && place && document.visibilityState === "visible") startBeat(); };
  if (stored.images) {
    // An imported screenshot is shown as it is; pinch to zoom.
    open({ bpm: null, time: null });
    const { button, below } = beatParts();
    screen(`<div id="band" aria-hidden="true" hidden></div><header class="songhead${stage}"><div class="bar">${back}<h1>${esc(stored.title)}</h1>${themeButton}${more}</div>
      <div class="small">${esc([place, gig && gig !== stored.key ? `Key: ${gig} (chart in ${stored.key})` : "Key: " + stored.key].filter(Boolean).join(" · "))}</div><div class="views">${button}</div>${below}<div class="small" id="wake" role="status"></div></header>
      ${pictureHtml(stored.images)}${turn}`);
    drawDots();
    wake.enable();
    return autoStart();
  }
  const song = parseSong(stored.title, stored.html);
  open(song);
  const { button, below } = beatParts();
  const written = tempo(song.bpm) === null ? song.keyLine : song.keyLine.replace(/\s*\d+(\.\d+)?\s*bpm/i, "");
  const keyed = setId ? setlistKeyLine(written, gig) : written;
  const line = [place, keyed].filter(Boolean).join(" · ");
  const sub = song.subtitle ? `<span class="sub">${line ? " · " : ""}${esc(song.subtitle)}</span>` : "";
  screen(`<div id="band" aria-hidden="true" hidden></div><header class="songhead${stage}"><div class="bar">${back}<h1>${esc(song.title)}</h1>
      <button type="button" id="aa" aria-expanded="false" aria-controls="panel">Aa</button>${themeButton}${more}</div>
    <div class="small">${esc(line)}${sub}</div>
    <div class="views"><div class="switch" role="group" aria-label="Show">${choice("view", "both", "Both")}${choice("view", "chords", "Chords")}${choice("view", "lyrics", "Lyrics")}</div>${button}</div>
    ${below}
    <div id="panel" hidden><div class="options sizes" role="group" aria-label="Text size"><button type="button" data-step="-1" aria-label="Smaller text">A−</button><span id="sizenow" role="status"></span><button type="button" data-step="1" aria-label="Larger text">A+</button></div>
      <div class="options" role="group" aria-label="Chords as">${choice("letters", "off", "Numbers")}${choice("letters", "on", "Letters")}</div>
      <div class="options" role="group" aria-label="Key" id="keys">${KEYS.map((k) => choice("key", k)).join("")}</div>
      ${prefs.get("admin") && !stored.imported ? `<a class="quiet" href="#/edit/${encodeURIComponent(id)}${setId ? "/" + encodeURIComponent(setId) : ""}">Edit song</a>` : ""}</div>
    <div class="small" id="wake" role="status"></div></header>
    <div id="song"></div>${turn}`);
  drawDots();
  drawSong();
  wake.enable();
  autoStart();
  on("aa", "click", (e) => {
    const panel = document.getElementById("panel");
    panel.hidden = !panel.hidden;
    e.currentTarget.setAttribute("aria-expanded", !panel.hidden);
  });
}

function setStage(on) {
  main.querySelector(".songhead").classList.toggle("stage", on);
  document.getElementById("more").setAttribute("aria-expanded", !on);
  fitHeader(true); // and the song takes the room that changed
}
main.addEventListener("click", (e) => {
  if (e.target.closest("#more")) setStage(!main.querySelector(".songhead").classList.contains("stage"));
});

main.addEventListener("click", (e) => {
  const b = e.target.closest("[data-view],[data-size],[data-letters],[data-key]");
  if (!b || !openSong) return;
  const { view, size, letters, key } = b.dataset;
  // Keep the section at the top of the screen in place while the layout changes.
  const edge = Math.max(main.querySelector("header").getBoundingClientRect().bottom, 0);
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

const teamCards = (list, label) => list.map((n) => `<a class="team" href="${teamHref(n.id)}"><strong>${esc(n.title)}</strong><span class="small">${label} · ${esc(niceDate(n.date))}</span><span class="teamtext">${esc(n.text)}</span><span class="small">— ${esc(n.createdBy)}</span></a>`).join("");

// Fills the note boxes only, so typing, focus and scroll stay.
function drawTeam() {
  const pins = document.getElementById("pins");
  if (pins) pins.innerHTML = teamCards(team.pinned(), "Pinned");
  showTeamList();
  // Never for a newer revision: the old text is still on screen.
  const box = document.getElementById("seenby"), shown = box && team.get(route()[1]);
  if (shown && String(shown.rev) === box.dataset.rev) drawSeen(shown);
  // The dot on the Notes tab: something new since Notes was last on screen.
  let unseen = prefs.get("code") ? team.unseen() : [];
  if (unseen.length && route()[0] === "notes") { team.markSeen(unseen[0].createdAt); unseen = []; }
  const tab = document.querySelector('nav a[href="#/notes"]');
  tab.classList.toggle("new", unseen.length > 0);
  if (unseen.length) tab.setAttribute("aria-label", "Notes, new team notes");
  else tab.removeAttribute("aria-label");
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
  const pinned = teamCards(team.pinned(), "Pinned");
  box.innerHTML = `<h2>Team notes</h2>${pinned}${dateLists(teamItems, upcoming, past) || (pinned ? "" : '<p class="small">No team notes yet.</p>')}`;
}

function showNotes() {
  const { upcoming, past } = notes.list(localDate(new Date()));
  const dated = (dates) => dates.map((date) => ({ date }));
  screen(`<header><div class="bar"><h1>Notes</h1>${prefs.get("code") ? updateButton() : ""}${themeButton}</div></header>
    <p class="small" id="updated" role="status"></p>
    <div id="alerts"></div>
    <form id="new" class="stack"><div class="pair"><button value="note-team">+ Team note</button><button value="note">+ My note</button></div>
      <details><summary>For another date</summary><input type="date" id="date" aria-label="Date of the new note" value="${localDate(new Date())}"></details></form>
    <div id="team"></div>
    <h2>My notes</h2>
    ${dateLists(dateItems, dated(upcoming), dated(past)) || '<p class="small">No notes yet.</p>'}
    <p class="small">My notes stay on this phone only. Removing the app erases them.</p>
    <details><summary>About team notes</summary><p class="small">Everyone can read team notes. Only the writer can change one${prefs.get("member") ? "" : ", on the same phone"}. Phones keep them for 30 days, pinned ones until they are unpinned.</p></details>`);
  drawTeam();
  drawAlerts();
  if (prefs.get("code")) onUpdate("updated");
  on("new", "submit", (e) => {
    e.preventDefault();
    const date = document.getElementById("date").value || localDate(new Date()); // a cleared box means today
    location.hash = e.submitter?.value === "note" ? `#/note/${date}` : `#/note-team/${crypto.randomUUID()}/${date}`;
  });
}

let flash = ""; // said on the next team note shown
// Unposted text on a note this person cannot change moves to a new note.
function moveDraft(id, day) {
  const fresh = team.renew(id);
  if (!fresh) return false;
  flash = "That note cannot be changed. Your text is kept here as a new note.";
  location.hash = `#/note-team/${fresh}/${day}`;
  return true;
}

function showTeamNote(id, date, message = "") {
  if (!prefs.get("code")) return showSetup();
  message ||= flash;
  flash = "";
  const note = team.get(id), draft = team.draft(id), key = team.key(id), member = prefs.get("member", "");
  const day = draft?.date ?? note?.date ?? date;
  const header = (title) => `<header><div class="bar"><a class="back" href="#/notes" aria-label="Back to notes">${LEFT}</a><h1>${esc(title)}</h1>${themeButton}</div>
    <div class="small">Team note · everyone signed in can read this</div></header>`;
  if (!dayShape.test(day)) return screen(`${header("Team note")}<p>This note was erased, is over 30 days old, or is not on this phone yet.</p>`);
  if (note && !team.canChange(id, member)) {
    if (draft && moveDraft(id, day)) return;
    const unsavedText = draft ? `<p class="warn">Your unposted text could not be moved. Copy it now.</p><p class="teamtext">${esc(draft.text)}</p>` : "";
    screen(`${header(niceDate(day))}<h2 class="title">${esc(note.title)}</h2><p class="teamtext">${esc(note.text)}</p><p class="small">${esc(byline(note))}</p><p class="small" id="seenby"></p>${unsavedText}
      ${prefs.get("admin") ? `<div class="stack">${pinButton(note)}<button type="button" id="adminerase">Erase note</button></div><p id="said" role="status">${esc(message)}</p>` : ""}`);
    drawSeen(note);
    if (team.opened(id, member)) refreshNotes();
    on("pin", "click", () => manageNote(id, date, note.pinned ? "unpin" : "pin"));
    on("adminerase", "click", () => { if (confirm("Erase this note for everyone?")) manageNote(id, date, "erase"); });
    return;
  }
  screen(`${header(niceDate(day))}
    <form id="post" class="stack"><label for="title">Title</label><input id="title" class="field" maxlength="80">
    <label for="text">Note</label><textarea id="text" class="short" placeholder="Announcement, line-up, rehearsal time…"></textarea>
    ${member ? `<p class="small">Signed: ${esc(member)}</p>` : '<label for="who">Your name</label><input id="who" class="field" maxlength="40" autocomplete="name">'}
    <button id="send">Post for everyone</button>${note ? '<button type="button" id="erase">Erase note</button>' : ""}${note && prefs.get("admin") ? pinButton(note) : ""}<p id="said" role="status"></p></form><p class="small" id="seenby"></p>`);
  drawSeen(note);
  const title = document.getElementById("title"), text = document.getElementById("text"), who = document.getElementById("who");
  const said = document.getElementById("said"), buttons = [...document.querySelectorAll("#post button")];
  title.value = draft?.title ?? note?.title ?? "";
  text.value = draft?.text ?? note?.text ?? "";
  if (who) who.value = prefs.get("name") || note?.createdBy || "";
  said.textContent = message || (draft ? "Not posted yet." : "");
  const keep = () => {
    if (team.saveDraft(id, { date: day, title: title.value, text: text.value })) said.textContent = "Not posted yet.";
    else said.textContent = "Not saved on this phone. Copy your text before closing.";
  };
  for (const field of [title, text]) field.addEventListener("input", () => {
    if (title.value === (note?.title ?? "") && text.value === (note?.text ?? "")) { team.removeDraft(id); said.textContent = ""; } else keep();
  });
  const post = async (erase) => {
    const name = member || who.value.trim() || (erase ? note.createdBy : ""), heading = title.value.trim(), body = text.value;
    const problem = erase ? "" : !name ? "Type your name first." : !heading ? "Give the note a title." : body.length > 20000 ? "Too long. Shorten it to 20,000 characters." : "";
    if (problem) return void (said.textContent = problem);
    const secret = key || team.key(id) || crypto.randomUUID();
    if (!team.saveKey(id, secret)) return void (said.textContent = "Not posted. This phone could not save it. Copy your text.");
    if (!member) prefs.set("name", name);
    if (!erase) keep();
    const rev = Math.max(Date.now(), (team.get(id)?.rev ?? 0) + 1); // a later post always beats an earlier one
    for (const b of buttons) b.disabled = true;
    title.readOnly = text.readOnly = true;
    said.textContent = erase ? "Erasing…" : "Posting…";
    let reply = null;
    try { reply = await postToScript(SCRIPT_URL, { code: prefs.get("code"), note: { id, rev, key: secret, date: day, title: erase ? "" : heading, author: name, text: erase ? "" : body } }); } catch {}
    if (!prefs.get("code")) return; // signed out while posting
    if (Array.isArray(reply?.notes)) { keepTeam(reply.notes, reply.member, reply.admin); posted++; }
    const ok = reply?.saved === id, now = team.draft(id);
    if (ok && now && (erase || (now.title.trim() === heading && now.text === body))) team.removeDraft(id);
    if (route()[0] !== "note-team" || route()[1] !== id) return;
    if (ok) return erase ? void (location.hash = "#/notes") : showTeamNote(id, date, "Posted.");
    if (reply?.error === "not-yours" && team.draft(id) && moveDraft(id, day)) return;
    for (const b of buttons) b.disabled = false;
    title.readOnly = text.readOnly = false;
    said.textContent = reply?.error === "bad-code" ? REFUSED : reply?.error === "old" ? "Not posted. Tap Post again."
      : reply?.error === "not-yours" ? "You cannot change this note."
      : "Not posted. Your text is kept on this phone. " + (reply ? "Try again shortly." : "Try again when online.");
  };
  on("post", "submit", (e) => { e.preventDefault(); post(false); });
  on("erase", "click", () => { if (confirm("Erase this note for everyone?")) post(true); });
  on("pin", "click", () => manageNote(id, date, note.pinned ? "unpin" : "pin"));
}

// Who has opened the revision on screen.
function drawSeen(note) {
  const box = document.getElementById("seenby");
  box.textContent = seenLine(note);
  box.hidden = !box.textContent;
  box.dataset.rev = note?.rev ?? "";
}

const pinButton = (note) => `<button type="button" id="pin">${note.pinned ? "Unpin" : "Pin to top"}</button>`;
// The script checks the admin mark again; these buttons only ask.
async function manageNote(id, date, act) {
  const said = document.getElementById("said"), buttons = [...main.querySelectorAll("#pin,#adminerase,#post button")];
  for (const b of buttons) b.disabled = true;
  said.textContent = { pin: "Pinning…", unpin: "Unpinning…", erase: "Erasing…" }[act];
  let reply = null;
  try { reply = await post({ code: prefs.get("code"), manage: { id, act } }); } catch {}
  if (!prefs.get("code")) return;
  if (Array.isArray(reply?.notes)) { keepTeam(reply.notes, reply.member, reply.admin); posted++; }
  if (route()[0] !== "note-team" || route()[1] !== id) return;
  if (reply?.ok) return act === "erase" ? void (location.hash = "#/notes") : showTeamNote(id, date, act === "pin" ? "Pinned for everyone." : "Unpinned.");
  for (const b of buttons) b.disabled = false;
  said.textContent = reply?.error === "not-admin" ? "Only an admin can do this." : reply?.error === "gone" ? "This note was already erased."
    : reply?.error === "bad-code" ? REFUSED : reply ? "Not done. Try again shortly." : "Not done. Try again when online.";
}

function showNote(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return void (location.hash = "#/notes");
  openNote = date;
  screen(`<header><div class="bar"><a class="back" href="#/notes" aria-label="Back to notes">${LEFT}</a><h1>${esc(niceDate(date))}</h1>${themeButton}</div>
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

const setName = (set) => set.name || niceDate(set.date);
const isCurrent = (set) => set.date >= cutoff();
const storageFull = "Not saved. This phone's storage is full.";
const say = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
async function phoneSongs() {
  const all = await (await dbReady).all();
  return { saved: new Set(all.map((s) => s.id)), listed: new Set(titles().map((s) => s.id)), member: !!prefs.get("member") };
}
const missing = (set, have) => set.songs.filter((s) => songStatus(s, { ...have, current: isCurrent(set) })).length;
const usedElsewhere = (songId, setId) => Object.values(setlists.list("")).flat().some((s) => s.id !== setId && s.songs.some((x) => x.id === songId));
// Imports in no setlist are deleted; downloads are tidied by the usual rule.
async function removeUnused(entries) {
  const db = await dbReady;
  for (const e of entries) if (e.imported && !setlists.uses(e.id)) await db.remove(e.id);
  await tidyPhone();
}

async function drawLive() {
  if (!document.getElementById("sets")) return;
  const have = await phoneSongs();
  const box = document.getElementById("sets");
  if (!box) return;
  const items = (sets) => sets.map((s) => {
    const n = missing(s, have);
    return `<li><a class="item two" href="#/live/${encodeURIComponent(s.id)}"><strong>${esc(setName(s))}</strong><span class="small">${s.name ? `${esc(niceDate(s.date))} · ` : ""}${s.songs.length} song${s.songs.length === 1 ? "" : "s"}${n ? ` · ${n} not saved` : ""}</span></a></li>`;
  }).join("");
  const { upcoming, past } = setlists.list(localDate(new Date()));
  box.innerHTML = dateLists(items, upcoming, past) || '<p class="small">No setlists yet.</p>';
}

function showLive() {
  screen(`<header><div class="bar"><h1>Live</h1>${updateButton()}${themeButton}</div></header>
    <p class="small" id="updated" role="status"></p>
    <form id="newset" class="stack"><input id="name" class="field" maxlength="60" placeholder="Name (optional)" aria-label="Name (optional)">
      <button class="main">+ New setlist</button><p id="said" role="status"></p></form>
    <div id="sets"></div>
    <p class="small">${prefs.get("member") ? "Setlists are on every device where you sign in with your password. Their songs work without a connection until 30 days after the date." : "Setlists stay on this phone only. Their songs work without a connection until 30 days after you make the setlist."}</p>`);
  drawLive();
  drawTeam();
  onUpdate("updated");
  on("newset", "submit", (e) => {
    e.preventDefault();
    const set = { id: crypto.randomUUID(), date: localDate(new Date()), name: document.getElementById("name").value.trim(), songs: [] };
    if (setlists.save(set)) location.hash = "#/live/" + set.id; else say("said", storageFull);
  });
}

// The singer's key for one setlist song.
const keyButtons = (current) => `<div class="keypick" role="group" aria-label="Singer's key">${KEYS.map((k) => `<button type="button" data-pick="${k}" aria-pressed="${k === current}">${k}</button>`).join("")}</div>`;
let keying = ""; // the setlist row whose key buttons are open

async function drawSetlist() {
  const id = route()[1];
  if (!document.getElementById("rows")) return;
  const have = await phoneSongs();
  const set = setlists.get(id), rows = document.getElementById("rows");
  if (!rows || route()[1] !== id) return;
  if (!set) return void (location.hash = "#/live"); // deleted on another device
  // A name or date changed on another device shows here too, unless it is being edited, so Save cannot undo it.
  main.querySelector("h1").textContent = setName(set);
  main.querySelector("header .small").textContent = set.name ? niceDate(set.date) : "";
  for (const field of ["name", "date"]) {
    const input = document.getElementById(field); // only there while editing
    if (input && input.value === input.defaultValue) input.value = input.defaultValue = set[field];
  }
  const names = new Map(titles().map((s) => [s.id, s.title]));
  const n = missing(set, have), edit = editing === id;
  const offline = state().status === "offline" ? " No connection." : "";
  // Pictures and very long charts cannot be fetched; they are only where they were added.
  const elsewhere = have.member && n > 0 && set.songs.every((s) => s.imported || !missing({ ...set, songs: [s] }, have));
  say("status", !set.songs.length ? "" : !n ? (set.songs.length === 1 ? "1 song saved" : `All ${set.songs.length} songs saved`)
    : elsewhere ? (n === 1 ? "1 song is on your other device." : `${n} songs are on your other device.`)
    : !isCurrent(set) ? "Over 30 days old. Songs need a connection." : `${n} not saved yet.${offline}`);
  document.getElementById("retry").hidden = !n || elsewhere || !isCurrent(set);
  document.getElementById("retry").textContent = "Try again";
  rows.innerHTML = set.songs.map((s, i) => {
    const title = names.get(s.id) ?? s.title;
    const note = [s.imported ? "Imported" : "", songStatus(s, { ...have, current: isCurrent(set) })].filter(Boolean).join(" · ");
    const text = `<strong>${i + 1}. ${esc(title)}</strong><span class="small">${esc(note)}</span>`;
    const data = `data-song="${esc(s.id)}"`;
    return edit
      ? `<li class="edit"><span class="name">${text}</span><button type="button" data-move="-1" ${data} aria-label="Move ${esc(title)} up"${i ? "" : " disabled"}>↑</button><button type="button" data-move="1" ${data} aria-label="Move ${esc(title)} down"${i < set.songs.length - 1 ? "" : " disabled"}>↓</button><button type="button" data-drop ${data} aria-label="Remove ${esc(title)}">Remove</button></li>`
      : `<li class="keyed"><a class="item two" href="#/song/${encodeURIComponent(s.id)}/${encodeURIComponent(id)}">${text}</a><button type="button" data-key-of="${esc(s.id)}" aria-expanded="${keying === s.id}" aria-label="${s.key ? `Key ${esc(s.key)}, change` : "Set key"} for ${esc(title)}">${s.key ? `Key ${esc(s.key)}` : "Set key"}</button>${keying === s.id ? keyButtons(s.key) : ""}</li>`;
  }).join("") || '<li class="small">No songs yet. Tap + Add song.</li>';
}

let moved; // the pending tidy after a setlist's date changes
function showSetlist(id) {
  const set = setlists.get(id);
  if (!set) return void (location.hash = "#/live");
  const to = encodeURIComponent(id);
  const editNow = editing === id;
  // The name, date and Delete show only while editing, so the screen used during a service is just the songs.
  screen(`<header><div class="bar"><a class="back" href="#/live" aria-label="Back to setlists">${LEFT}</a><h1>${esc(setName(set))}</h1>
      <button type="button" id="edit" aria-pressed="${editNow}">${editNow ? "Done" : "Edit"}</button>${themeButton}</div>
    <div class="small">${set.name ? esc(niceDate(set.date)) : ""}</div></header>
    <p class="small" id="status" role="status"></p><button type="button" id="retry" hidden>Try again</button>
    ${editNow ? `<form id="change" class="stack">
      <label class="small" for="name">Name (optional)</label><input id="name" class="field" maxlength="60">
      <label class="small" for="date">Date</label><input type="date" id="date" required value="${set.date}">
      <p class="small" id="said" role="status"></p></form>`
    : `<div class="options"><button type="button" id="autoplay" aria-pressed="${autoplay}">Autoplay metronome</button></div>`}
    <ol class="list" id="rows"></ol>
    <div class="stack"><a class="item plain" href="#/live-add/${to}">+ Add song</a>
      ${editNow ? '<button type="button" id="delete" class="danger">Delete setlist</button>' : ""}</div>`);
  if (editNow) {
    document.getElementById("name").defaultValue = set.name;
    document.getElementById("date").defaultValue = set.date;
  }
  keying = "";
  drawSetlist();
  // Saves what is in the boxes. False if the phone could not, so Done keeps them on screen.
  const keep = () => {
    const now = setlists.get(id), name = document.getElementById("name"), day = document.getElementById("date");
    if (!now || !name) return true;
    const next = { ...now, name: name.value.trim(), date: day.value || now.date };
    if (next.name === now.name && next.date === now.date) return true;
    if (!setlists.save(next)) { say("said", storageFull); return false; }
    name.defaultValue = name.value;
    day.defaultValue = day.value = next.date;
    main.querySelector("h1").textContent = setName(next);
    main.querySelector("header .small").textContent = next.name ? niceDate(next.date) : "";
    say("said", "Saved");
    // A phone's date wheel reports every step, so songs are fetched or dropped only once it rests.
    if (next.date !== now.date) { clearTimeout(moved); moved = setTimeout(async () => { await tidyPhone(); update(); }, 1500); }
    return true;
  };
  on("edit", "click", () => { if (!keep()) return; editing = editing === id ? null : id; showSetlist(id); });
  on("change", "change", keep);
  on("change", "submit", (e) => { e.preventDefault(); keep(); }); // the keyboard's Return key
  on("autoplay", "click", (e) => {
    autoplay = !autoplay;
    prefs.set("autoplay", autoplay ? "on" : "off");
    e.target.setAttribute("aria-pressed", autoplay);
  });
  on("retry", "click", (e) => { e.currentTarget.innerHTML = hopping("Updating…"); update(); });
  on("rows", "click", async (e) => {
    const of = e.target.closest("[data-key-of]")?.dataset.keyOf, pick = e.target.closest("[data-pick]")?.dataset.pick;
    if (of || pick) {
      const songId = of || keying;
      if (pick && !setlists.setKey(id, songId, pick)) return say("status", storageFull);
      keying = of && keying !== of ? of : "";
      await drawSetlist();
      [...document.querySelectorAll("#rows [data-key-of]")].find((x) => x.dataset.keyOf === songId)?.focus();
      return;
    }
    const b = e.target.closest("button");
    if (!b) return;
    const songId = b.dataset.song, step = b.dataset.move;
    if (!setlists.get(id)) return showSetlist(id);
    if (step) {
      if (!setlists.move(id, songId, Number(step))) return say("status", storageFull);
      await drawSetlist();
      const again = [...document.querySelectorAll("#rows [data-move]")].filter((x) => x.dataset.song === songId);
      (again.find((x) => x.dataset.move === step && !x.disabled) ?? again.find((x) => !x.disabled))?.focus();
      return;
    }
    const entry = setlists.get(id)?.songs.find((s) => s.id === songId);
    if (!entry) return showSetlist(id); // changed on another device
    const lost = entry.imported && !usedElsewhere(songId, id);
    if (!confirm(lost ? "This imported song will be lost for good. Remove it?" : `Remove “${entry.title}” from this setlist?`)) return;
    if (!setlists.drop(id, songId)) return say("status", storageFull);
    await removeUnused([entry]);
    drawSetlist();
  });
  on("delete", "click", async () => {
    const now = setlists.get(id);
    if (!now) return showSetlist(id);
    const lost = now.songs.some((s) => s.imported && !usedElsewhere(s.id, id));
    if (!confirm("Delete this setlist?" + (prefs.get("member") ? " It is deleted on your other devices too." : "") + (lost ? " Imported songs in it are lost for good." : ""))) return;
    if (!setlists.remove(id)) return say("said", storageFull);
    await removeUnused(now.songs);
    location.hash = "#/live";
  });
}

async function showAdd(setId) {
  const set = setlists.get(setId);
  if (!set) return void (location.hash = "#/live");
  const db = await dbReady;
  const imports = (await db.all()).filter((s) => s.imported);
  if (route()[0] !== "live-add") return;
  const songs = [...titles(), ...imports.map((s) => ({ id: s.id, title: s.title, imported: true }))].sort((a, b) => a.title.localeCompare(b.title));
  const marks = new Map(set.songs.map((s) => [s.id, s.key ? "Added in " + s.key : "Added"]));
  let open = ""; // the song whose key buttons are showing
  screen(`<header><div class="bar"><a class="back" href="#/live/${encodeURIComponent(setId)}" aria-label="Back to the setlist">${LEFT}</a><h1>Add song</h1>${themeButton}</div>
    <input id="search" type="search" placeholder="Search songs" aria-label="Search songs"></header>
    <a class="item plain" href="#/live-import/${encodeURIComponent(setId)}">Import a new song</a>
    <ul class="list" id="list"></ul><p id="said" role="status"></p>`);
  const search = document.getElementById("search");
  const list = () => {
    const box = document.getElementById("list");
    if (!box) return; // left this screen while a song was saving
    box.innerHTML = songs.filter((s) => matches(s.title, search.value)).map((s) =>
      `<li><button type="button" class="item" data-song="${esc(s.id)}"${marks.has(s.id) ? "" : ` aria-expanded="${open === s.id}"`}>${esc(s.title)}<span class="small mark">${/^Added(?! ·)/.test(marks.get(s.id)) ? `${CHECK} ` : ""}${esc(marks.get(s.id) ?? (s.imported ? "Imported" : ""))}</span></button>${open === s.id ? keyButtons() : ""}</li>`).join("")
      || `<li>${songs.length ? "No songs match." : "No songs yet."}</li>`;
  };
  const mark = (id, text) => { marks.set(id, text); list(); };
  list();
  search.addEventListener("input", list);
  on("list", "click", async (e) => {
    const key = e.target.closest("[data-pick]")?.dataset.pick;
    const id = key ? open : e.target.closest("[data-song]")?.dataset.song;
    const song = songs.find((s) => s.id === id);
    if (!song || marks.has(id)) return;
    const refocus = () => [...document.querySelectorAll("#list [data-song]")].find((x) => x.dataset.song === id)?.focus();
    // The first tap shows the keys; the song is added only with one.
    if (!key) { open = open === id ? "" : id; list(); return refocus(); }
    open = "";
    const added = setlists.add(setId, { id, title: song.title, key, ...(song.imported && { imported: true }) });
    if (added === "there") return mark(id, "Added");
    if (added === "failed") { list(); return say("said", setlists.get(setId) ? storageFull : "This setlist was deleted on another device."); }
    mark(id, "Adding…");
    refocus();
    let ready = !!await db.get(id);
    if (!ready && !song.imported && isCurrent(set)) { await getSong(id); ready = !!await db.get(id); }
    mark(id, ready || !isCurrent(set) ? "Added in " + key : "Added · not saved yet");
  });
}

let pictures = []; // object URLs on screen, released when the screen changes
const pictureHtml = (blobs) => blobs.map((blob, i) => {
  const url = URL.createObjectURL(blob);
  pictures.push(url);
  return `<img class="shot" src="${url}" alt="Screenshot ${i + 1} of ${blobs.length}">`;
}).join("");

function showImport(setId) {
  if (!setlists.get(setId)) return void (location.hash = "#/live");
  const header = (step) => `<header><div class="bar"><a class="back" href="#/live/${encodeURIComponent(setId)}" aria-label="Back to the setlist">${LEFT}</a><h1>Import song</h1>${themeButton}</div>
    <div class="small">${step}</div></header>`;
  const typed = { pasted: "", title: "", key: "" };
  let mode = "paste", shots = [];
  const box = 'class="chart" spellcheck="false" autocapitalize="off" autocorrect="off"';
  const save = async (extra, key) => {
    const buttons = [...main.querySelectorAll("[data-pick], #addimport")];
    const busy = (on) => { for (const b of buttons) b.disabled = on; };
    busy(true);
    const song = { id: "import-" + crypto.randomUUID(), title: typed.title.trim(), version: "", imported: true, ...extra };
    let ok = false;
    try {
      const db = await dbReady;
      await db.put(song);
      ok = setlists.add(setId, { id: song.id, title: song.title, imported: true, ...(key && { key }) }) === "added";
      if (!ok) await db.remove(song.id);
    } catch (err) { console.warn(err); }
    if (ok) return void (location.hash = "#/live/" + setId);
    busy(false);
    say("said", setlists.get(setId) ? "Not saved. This phone's storage may be full." : "This setlist was deleted on another device. Copy your text before leaving.");
  };
  const paste = () => {
    const shot = mode === "shot";
    const source = shot
      ? `<label for="files">Screenshot of the chords</label><p class="small">Pick more than one if the song is long. They show in the order picked.</p>
        <input type="file" id="files" accept="image/*" multiple><div id="shown">${pictureHtml(shots)}</div>`
      : `<label for="pasted">Paste the song</label>
        <p class="small">Copy the chords and words from a website. Chords must be on the line above the words.</p>
        <textarea id="pasted" ${box}></textarea>`;
    screen(`${header(shot ? "" : "Step 1 of 2")}<div class="switch" role="group" aria-label="Import from">
        <button type="button" data-mode="paste" aria-pressed="${!shot}">Paste text</button><button type="button" data-mode="shot" aria-pressed="${shot}">Upload screenshot</button></div>
      <form id="one" class="stack">${source}
      <label for="title">Title</label><input id="title" class="field" maxlength="80">
      <label for="key">Key</label><select id="key" required><option value="">Choose a key</option>${KEYS.map((k) => `<option>${k}</option>`).join("")}</select>
      <p class="small">The key the chords are written in. For a minor song choose its relative major (Em: choose G).</p>
      <button class="main"${shot ? ' id="addimport"' : ""}>${shot ? "Add to setlist" : "Preview"}</button><p id="said" role="status"></p></form>`);
    const keep = () => { for (const id in typed) typed[id] = document.getElementById(id)?.value ?? typed[id]; };
    for (const id in typed) { const field = document.getElementById(id); if (field) field.value = typed[id]; }
    for (const b of main.querySelectorAll("[data-mode]")) b.addEventListener("click", () => { keep(); mode = b.dataset.mode; paste(); });
    on("files", "change", (e) => {
      shots = [...e.target.files].filter((f) => f.type.startsWith("image/"));
      document.getElementById("shown").innerHTML = pictureHtml(shots);
    });
    on("one", "submit", (e) => {
      e.preventDefault();
      keep();
      if (shot && !shots.length) return say("said", "Choose a screenshot first.");
      if (!shot && !typed.pasted.trim()) return say("said", "Paste the song first.");
      if (!typed.title.trim()) return say("said", "Give the song a title.");
      // shortcut: screenshots are stored as picked; shrink them if phones run out of space.
      if (shot) save({ html: "", key: typed.key, images: shots }); else check();
    });
  };
  const check = () => {
    const { text, chordLines, unread } = toPreview(typed.pasted, typed.key);
    const warning = !chordLines ? "No chords found. Chords must be on the line above the words."
      : unread ? `${unread} line${unread === 1 ? "" : "s"} could not be read and stay${unread === 1 ? "s" : ""} as pasted.` : "";
    screen(`${header("Step 2 of 2")}<form id="two" class="stack">${warning ? `<p class="warn">${esc(warning)}</p>` : ""}
      <label for="preview">${esc(typed.title.trim())}</label><p class="small">Check it and fix anything. Keep chords above their words.</p>
      <textarea id="preview" ${box}></textarea>
      <p>Tap the singer's key to add it.</p>${keyButtons()}<button type="button" id="backstep">Back</button><p id="said" role="status"></p></form>`);
    const preview = document.getElementById("preview");
    preview.value = text;
    on("backstep", "click", () => { if (preview.value === text || confirm("Go back? Your changes to the preview are lost.")) paste(); });
    on("two", "click", (e) => {
      const key = e.target.closest("[data-pick]")?.dataset.pick;
      if (key) save({ html: previewToHtml(preview.value) }, key);
    });
  };
  paste();
}

const NOT_OPENED = {
  "not-admin": "Only an admin can edit songs.",
  gone: "This song's file is no longer in the song folder.",
  behind: "This song was just changed in Drive. Try again in 5 minutes.",
  unmapped: "This song's layout cannot be edited here. Change the file in Drive.",
  offline: "Editing needs a connection.",
  "bad-code": REFUSED,
};
const TOO_BIG = "Not saved. The song is empty or too long.";
const NOT_SAVED = {
  "bad-edit": TOO_BIG,
  changed: "Not saved. The file in Drive was changed after you opened it. Copy your text, tap Cancel, then edit again.",
  fixed: "Not saved. A line you changed is in a list or table, or holds a picture. Change that line in Drive.",
  busy: "Not saved. The song folder is being checked. Try again in a few minutes.",
  "not-kept": "Not saved. Drive could not keep the original version.",
  server: "Not saved. The file was not changed. Try again shortly.",
  gone: "Not saved. This song's file is no longer in the song folder.",
  "not-admin": "Not saved. Only an admin can edit songs.",
  "bad-code": REFUSED,
};

async function showEdit(id, setId) {
  if (!prefs.get("code")) return showSetup();
  const title = titles().find((s) => s.id === id)?.title ?? "Song";
  const back = "#/song/" + encodeURIComponent(id) + (setId ? "/" + encodeURIComponent(setId) : "");
  const here = () => route()[0] === "edit" && route()[1] === id;
  const header = (buttons, below = "") => `<header><div class="bar"><h1>${esc(title)}</h1><button type="button" id="cancel">Cancel</button>${buttons}${themeButton}</div>${below}</header>`;
  const leave = () => { drafts.delete(id); location.hash = back; };
  let d = drafts.get(id);
  // An untouched or finished one is opened again, so its version is never old.
  if (!d || (!d.saving && (d.closed || !edited(d)))) {
    screen(header("") + `<p id="said" role="status">${hopping("Opening…")}</p>`);
    on("cancel", "click", leave);
    const opened = await openEdit({ post, code: prefs.get("code"), id });
    if (!here()) return;
    if (opened.status !== "ok") return say("said", NOT_OPENED[opened.status] ?? "Could not open this song. Try again shortly.");
    drafts.set(id, (d = { ...opened, to: opened.text, mode: "text", said: "" }));
  }
  const off = () => (d.saving || d.closed ? " disabled" : "");
  const draw = () => {
    screen(header(`<button type="button" id="save" class="main"${off()}>Save</button>`,
      `<div class="switch" role="group" aria-label="Edit as"><button type="button" data-mode="text" aria-pressed="${d.mode === "text"}">Text</button><button type="button" data-mode="preview" aria-pressed="${d.mode === "preview"}">Preview</button></div>
      <div class="small" id="said" role="status">${esc(d.said)}</div>`) + (d.mode === "text"
      ? `<textarea id="typed" class="chart" aria-label="Song text" spellcheck="false" autocapitalize="off" autocorrect="off"${d.saving || d.closed ? " readonly" : ""}></textarea>`
      : '<p class="small" id="keyline"></p><div id="song" class="view-both"></div>'));
    if (d.closed) document.getElementById("cancel").textContent = "Close";
    if (d.mode === "text") {
      const box = document.getElementById("typed");
      const font = d.lines.flatMap((l) => l.runs).find((r) => r.text.trim())?.font;
      box.value = d.to;
      if (font) box.style.fontFamily = `"${font}", sans-serif`;
      box.addEventListener("input", () => { d.to = box.value.replace(/\u00a0/g, " "); });
    } else {
      const song = parseLines(title, applyChanges(d.lines, changes(d.text, d.to)));
      document.getElementById("keyline").textContent = song.keyLine;
      document.getElementById("song").innerHTML = renderSong(song, "both");
      fitHeader(true);
    }
    for (const b of main.querySelectorAll("[data-mode]")) b.addEventListener("click", () => { d.mode = b.dataset.mode; draw(); });
    on("cancel", "click", () => { if (d.closed || !edited(d) || confirm("Leave without saving? Your changes are lost.")) leave(); });
    on("save", "click", save);
  };
  const save = async () => {
    const tell = (text) => { d.said = text; say("said", text); };
    const sent = forDoc(d, d.to);
    if (!sent.ops.length) return tell("Nothing was changed.");
    if (!d.to.trim() || sent.to.length > 20000 || d.to.split("\n").some((l) => l.length > 1000)) return tell(TOO_BIG);
    if (!confirm("Replace the file in your Drive folder?")) return;
    d.saving = true;
    d.said = "Saving… This can take half a minute.";
    draw();
    const result = await saveEdit({ post, code: prefs.get("code"), id, version: d.version, ...sent });
    d.saving = false;
    if (result.status === "ok") {
      drafts.delete(id);
      await syncing; // an older update must not put the old song back
      visited.set(id, result.song);
      const db = await dbReady;
      try { if (await db.get(id)) { await db.put(result.song); visited.delete(id); } } catch (e) { console.warn(e); }
      if (here()) location.hash = back;
      return;
    }
    d.closed = result.status === "later";
    d.said = d.closed ? "Saved in Drive. The app shows it in about 5 minutes." : NOT_SAVED[result.status] ?? "No answer. Your text is still here. Tap Save again to check.";
    // Screens that were left and come back are drawn from the draft, which by then may be a newer one.
    if (here() && drafts.get(id) === d) draw();
  };
  draw();
}

function route() {
  const [, name = "songs", arg = "", more = ""] = location.hash.split("/");
  return [name, decodeURIComponent(arg), decodeURIComponent(more)];
}

function show() {
  const [name, arg, more] = route();
  if (openNote && !unsaved.has(openNote)) notes.leave(openNote);
  metronome.stop();
  openNote = openSong = null;
  for (const url of pictures.splice(0)) URL.revokeObjectURL(url);
  if (name !== "live" || arg !== editing) editing = null;
  if (name !== "song") { wake.disable(); metronome.drop(); }
  for (const a of document.querySelectorAll("nav a")) {
    const tab = name.startsWith("note") ? "#/notes" : name.startsWith("live") || ((name === "song" || name === "edit") && more) ? "#/live" : "#/songs";
    const current = a.hash === tab;
    if (current) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  }
  scrollTo(0, 0);
  // Whatever stopped this song from starting, the audio its tap opened is closed. Unless the next song is waiting for it.
  if (name === "song") {
    const done = showSong(arg, more), mine = loads;
    done.finally(() => { if (mine === loads) metronome.drop(); });
  }
  else if (name === "edit") showEdit(arg, more);
  else if (name.startsWith("live") && !prefs.get("code")) showSetup();
  else if (name === "live") arg ? showSetlist(arg) : showLive();
  else if (name === "live-add") showAdd(arg);
  else if (name === "live-import") showImport(arg);
  else if (name === "notes") showNotes();
  else if (name === "note") showNote(arg);
  else if (name === "note-team") showTeamNote(arg, more);
  else showSongs();
}

let asking = false;
// Notes only. It fills the note boxes and never redraws a screen someone may be typing in.
async function refreshNotes(alert = "") {
  const code = prefs.get("code"), before = posted, old = localStorage.getItem("team:notes");
  if (!code || (asking && !alert)) return null;
  asking = true;
  const member = prefs.get("member", ""), seen = team.unsent(member);
  const reply = await fetchNotes({ post, code, alert, seen });
  asking = false;
  if (reply?.seen === true) team.sent(member, seen);
  // A note opened while that was on its way goes next, not a minute later. Deferred, so this reply is kept first.
  if (reply && team.unsent(member).some((u) => !seen.some((s) => s.id === u.id && s.rev === u.rev))) setTimeout(refreshNotes);
  if (!reply || before !== posted || code !== prefs.get("code")) return reply;
  posted++; // a song update that began earlier must not put older notes back
  keepTeam(reply.notes, reply.member, reply.admin);
  if (localStorage.getItem("team:notes") !== old) drawTeam();
  return reply;
}
setInterval(() => { if (document.visibilityState === "visible") refreshNotes(); }, 60000);
navigator.serviceWorker?.addEventListener("message", (e) => {
  if (e.data === "notes") refreshNotes();
  // Pasted text on the import screen is not saved anywhere, so a tap does not leave it.
  if (e.data === "open-notes" && route()[0] !== "live-import") { location.hash = "#/notes"; refreshNotes(); }
});

// ---- alerts ----
const canPush = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const subscription = async () => (await (await navigator.serviceWorker.ready).pushManager.getSubscription());
const appKey = () => Uint8Array.from(atob(ALERT_KEY.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

async function drawAlerts(said) {
  if (!prefs.get("member")) return;
  const permission = canPush() ? Notification.permission : "default";
  const on = canPush() && permission === "granted" && (await subscription())?.endpoint === prefs.get("alerts");
  const box = document.getElementById("alerts");
  if (!box) return;
  const state = alertState({ supported: canPush(), installed: installed(), permission, on,
    iphone: /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) });
  box.innerHTML = `${state.button ? '<button type="button" class="main" id="alertson">Turn on alerts</button>' : ""}<p class="small" id="alertsaid" role="status">${esc(said ?? state.text)}</p>`;
}
async function turnOnAlerts(button) {
  const asked = Notification.requestPermission(); // before any await, or an iPhone refuses
  button.disabled = true;
  const say = (text) => { const el = document.getElementById("alertsaid"); if (el) el.textContent = text; };
  say("Turning on…");
  try {
    const answer = await asked;
    if (answer === "denied") return void drawAlerts();
    if (answer !== "granted") return void drawAlerts("Alerts are still off. Tap again and choose Allow.");
    const sub = await (await navigator.serviceWorker.ready).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey() });
    if ((await refreshNotes(sub.endpoint))?.alert !== true) throw new Error("not saved");
    prefs.set("alerts", sub.endpoint);
    drawAlerts("Alerts are on.");
  } catch (e) {
    console.warn(e);
    say("Could not turn on alerts. Try again.");
    button.disabled = false;
  }
}
main.addEventListener("click", (e) => { const button = e.target.closest("#alertson"); if (button) turnOnAlerts(button); });
// A phone follows whoever is logged in. Never asks for permission.
async function resendAlert() {
  try {
    if (!canPush() || Notification.permission !== "granted") return;
    const endpoint = (await subscription())?.endpoint;
    if (endpoint && (await refreshNotes(endpoint))?.alert === true) prefs.set("alerts", endpoint);
  } catch (e) { console.warn(e); }
}

addEventListener("hashchange", show);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") update(); else { metronome.stop(); metronome.drop(); } });
(async () => {
  // Version 14 keeps only titles; copy them from the old downloads before those are removed.
  try {
    if (localStorage.getItem("titles") === null) {
      const old = (await (await dbReady).all()).filter((s) => !s.imported);
      if (old.length) prefs.set("titles", JSON.stringify(old.map(({ id, title, version }) => ({ id, title, version }))));
    }
  } catch (e) { console.warn(e); }
  // A member from before setlists had owners keeps theirs, so the next member to log in does not take them.
  if (!setlists.owner() && prefs.get("member")) setlists.own(prefs.get("member"));
  await tidyPhone();
  show();
  update();
  resendAlert();
})();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
