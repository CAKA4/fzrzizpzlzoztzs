/* Forest Inventory plot card — offline service worker.
   © 2026 Silv-Econ Ltd. All rights reserved. Proprietary — no license granted.
   Caches the app shell + map libraries so the form (and map shell) open with no signal
   after the first online visit. Bump CACHE when you change index.html so devices update. */
const CACHE = "fi-plotcard-v685";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"];
// v571: the written protocols (☰ Menu → Settings & help → Protocols), kept so they open with no signal. Fetched one by one so a
// missing file can never stop the app itself from installing.
const PROTOCOLS = ["how-to-use-the-app.pdf", "01-plot-measurement.pdf", "all-protocols.pdf", "04-stand-figures.pdf",
  "09-volume.pdf", "07-sampling-error.pdf", "03-stand-age.pdf", "06-plonski-stocking.pdf",
  "02-regeneration-stocking.pdf", "08-invasives-sar-wildlife.pdf", "10-heights-check.pdf", "11-past-inventory.pdf",
  "12-property-description.pdf", "13-nursery-stock.pdf", "05-forest-type-york.pdf", "05-forest-type-mississauga.pdf",
  "05-elc-type.pdf", "how-the-tree-canopy-map-is-made.pdf", "14-lidar-estimates.pdf", "15-ground-and-water-flow.pdf"].map(f => "./protocols/" + f);
// Aerial imagery tiles, kept in their own cache so an app update never wipes them: whatever
// ground the crew panned over while in signal stays viewable back in the bush. Imagery doesn't
// change, so tiles are served cache-first and only fetched when they're missing.
const TILE_CACHE = "fi-plotcard-tiles";
const TILE_HOSTS = ["server.arcgisonline.com", "services.arcgisonline.com", "ww2.yorkmaps.ca", "ww3.yorkmaps.ca", "ags2.yorkmaps.ca", "maps.simcoe.ca", "maps.durham.ca", "ws.geoservices.lrc.gov.on.ca"];   // v382: York Region and Simcoe County photography too
// v671: the province's aerial photo. Its server also answers for the provincial map layers, which must stay fresh, so only the photo's own address is kept.
const isPhoto_ = url => TILE_HOSTS.indexOf(url.hostname) >= 0 || (url.hostname === "ws.lioservices.lrc.gov.on.ca" && url.pathname.indexOf("/LIO_Imagery/") >= 0);
const TILE_MAX = 9000;   // roughly 200 MB of imagery; oldest tiles drop off beyond this (v371: room for a downloaded area of up to 6000)
// v557 (Chris, 2026-12-11: Esri photos "take a little bit to load"): the trim used to list the whole tile cache — up to 9000
// entries — after EVERY tile it stored, so with a full cache each new tile cost a scan of thousands and the tiles queued
// behind it. Now it runs at most once a minute (and after the last tile of a burst), which keeps the cache just as bounded.
let _trimAt = 0, _trimT = 0;
function trimSoon_() { const now = Date.now(); clearTimeout(_trimT);
  if (now - _trimAt > 60000) { _trimAt = now; return trimTiles_().catch(() => {}); }
  _trimT = setTimeout(() => { _trimAt = Date.now(); trimTiles_().catch(() => {}); }, 20000); }
async function trimTiles_() {
  const c = await caches.open(TILE_CACHE);
  const keys = await c.keys();
  if (keys.length <= TILE_MAX) return;
  for (const k of keys.slice(0, keys.length - TILE_MAX)) await c.delete(k);   // keys() is insertion order
}
// Map libraries (cross-origin). Cached so the Map view works offline after one online load.
const LIBS = [
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css",
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js",
  "https://unpkg.com/shpjs@4.0.4/dist/shp.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js"
];

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(SHELL).then(() => Promise.all(LIBS.concat(PROTOCOLS).map(u => c.add(u).catch(() => {})))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== TILE_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Aerial imagery: serve the stored tile if we have it, otherwise fetch and keep a copy.
  if (isPhoto_(url)) {
    e.respondWith(
      caches.open(TILE_CACHE).then(c => c.match(req).then(hit => hit || fetch(req).then(res => {
        // v655: the province's lidar service reports a fault as a page with status 200; only a picture is kept
        if (res && (res.ok || res.type === "opaque") && !(/^ws\.(geo|lio)services\.lrc\.gov\.on\.ca$/.test(url.hostname) && !/^image\//.test(res.headers.get("content-type") || ""))) { c.put(req, res.clone()).then(trimSoon_).catch(() => {}); }
        return res;
      })))
    );
    return;
  }

  // Map libraries from the CDNs: cache-first, and cache on first fetch (so the Map works offline).
  if (url.hostname === "cdnjs.cloudflare.com" || url.hostname === "unpkg.com") {
    e.respondWith(
      caches.match(req).then(r => r || fetch(req).then(res => {
        if (res && res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => caches.match(req)))
    );
    return;
  }

  // Beyond here, only our own same-origin GETs. Cross-origin (Apps Script POST, map tiles) passes through:
  // submissions fail fast offline so the app queues them; tiles simply need a connection.
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate") {
    // Network-first for the page: fresh when online, cached copy when offline.
    e.respondWith(
      fetch(req).then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put("./index.html", copy));
        return res;
      }).catch(() => caches.match("./index.html").then(r => r || caches.match("./")))
    );
    return;
  }

  // Cache-first for everything else we own (icons, manifest, the protocol PDFs). v571: a protocol fetched online is kept too.
  e.respondWith(caches.match(req).then(r => r || fetch(req).then(res => {
    if (res && res.ok && (url.pathname.indexOf("/protocols/") >= 0 || /\/soils-urban\.json$/.test(url.pathname))) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }   // v581: the 2014 urban soils too
    return res;
  })));
});
