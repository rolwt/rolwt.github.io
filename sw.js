// Change the version number whenever any app file changes.
const CACHE = "songbook-v38";
const FILES = [
  "./",
  "index.html",
  "style.css",
  "config.js",
  "fonts/OFL.txt",
  "fonts/nunito-latin.woff2",
  "manifest.webmanifest",
  "icons/icon-180.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/logo.png",
  "js/html-lines.js",
  "js/alerts.js",
  "js/edit-song.js",
  "js/import-song.js",
  "js/letters.js",
  "js/main.js",
  "js/metronome.js",
  "js/notes.js",
  "js/parse-song.js",
  "js/render-song.js",
  "js/setlists.js",
  "js/songs-db.js",
  "js/sync.js",
  "js/torch.js",
  "js/wake-lock.js",
  "js/widths.js"
];

// A new version waits until the app is closed or Update is tapped, so it cannot change by itself mid-service.
self.addEventListener("message", (e) => e.data === "skip" && self.skipWaiting());
self.addEventListener("install", (e) => e.waitUntil((async () => {
  await (await caches.open(CACHE)).addAll(FILES.map((f) => new Request(f, { cache: "reload" })));
  // Versions before 8 have no working way to hand over (Safari keeps them alive), so take over from them at once.
  if ((await caches.keys()).some((k) => /^songbook-v[1-7]$/.test(k))) await self.skipWaiting();
})()));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((saved) => saved ?? fetch(e.request)));
});

const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });
self.addEventListener("push", (e) => e.waitUntil((async () => {
  await self.registration.showNotification("ROL Worship Team", { body: "New team note", icon: "icons/icon-192.png", tag: "notes", renotify: true });
  for (const w of await windows()) w.postMessage("notes");
})()));
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const [open] = await windows();
    if (!open) return self.clients.openWindow("./#/notes");
    open.postMessage("open-notes");
    return open.focus();
  })());
});
