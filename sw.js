const CACHE_NAME = "table-archive-reader-v315";
// 预缓存列表里的版本号必须与 index.html 引用的 ?v=N 保持一致（升版本时同步改）
const APP_VERSION = "315";
const APP_FILES = [
  "./",
  "./index.html",
  `./styles.css?v=${APP_VERSION}`,
  `./app.js?v=${APP_VERSION}`,
  "./manifest.webmanifest",
  "./icon-192.png",
  "./icon-512.png",
  "./data/documents.json",
  "./data/s_layouts.json",
  "./data/daily/latest.json",
  "./data/daily/ssq-latest.json",
  "./data/daily/ssq-history.json",
  "./data/daily/ssq-experts.json",
  "./data/daily/ssq-s9.json",
  "./data/predictions/latest.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith("table-archive-reader-") && key !== CACHE_NAME)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    throw error;
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) {
    fetch(request)
      .then((response) => {
        if (response && response.ok) {
          cache.put(request, response.clone());
        }
      })
      .catch(() => {});
    return cached;
  }
  const response = await fetch(request);
  if (response && response.ok) {
    cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) {
    return;
  }

  const isDocument = request.mode === "navigate" || request.destination === "document";
  const path = new URL(request.url).pathname;
  const isLiveData = path.endsWith("/data/documents.json")
    || path.endsWith("/data/daily/latest.json")
    || path.endsWith("/data/daily/ssq-latest.json")
    || path.endsWith("/data/daily/ssq-history.json")
    || path.endsWith("/data/daily/ssq-experts.json")
    || path.endsWith("/data/daily/ssq-s9.json")
    || path.endsWith("/data/daily/update-status.json")
    || path.endsWith("/data/version.json")
    || path.endsWith("/data/predictions/latest.json");
  event.respondWith(isDocument || isLiveData
    ? networkFirst(request)
    : staleWhileRevalidate(request));
});
