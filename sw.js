/* 바이쿱(bikecoop.or.kr) PWA 서비스워커
 * 전략: 같은 출처(GET·문서 내비게이션)는 네트워크 우선, 실패(오프라인) 시에만 캐시 폴백.
 * 외부 도메인(script.google.com, CDN, 폰트 등)·POST·API 요청은 가로채지 않고 그대로 통과시킨다.
 */
const CACHE_NAME = 'bikecoop-pwa-v10';
const CORE_ASSETS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/apple-touch-icon.png',
  '/logo.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key.startsWith('bikecoop-pwa-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

/* 가로채지 않을 요청인지 판정 */
function shouldBypass(request) {
  if (request.method !== 'GET') return true;
  if (request.headers.has('range')) return true;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return true;           // 외부 도메인 (script.google.com, CDN 등)
  if (url.pathname.startsWith('/api/')) return true;             // 동적 API 경로
  if (url.searchParams.has('action')) return true;               // 예약·조회 등 action 쿼리 요청
  return false;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (shouldBypass(request)) return;                             // 브라우저 기본 동작에 맡김

  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response && response.ok && response.type === 'basic') {
        const cache = await caches.open(CACHE_NAME);
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    } catch (err) {
      // 오프라인 등 네트워크 실패 시에만 캐시로 폴백
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const shell = (await cache.match('/index.html')) || (await cache.match('/'));
        if (shell) return shell;
      }
      return Response.error();
    }
  })());
});
