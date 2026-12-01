const fs = require('fs');
const path = require('path');

const indexPath = path.join(__dirname, '..', 'dist', 'index.html');

if (!fs.existsSync(indexPath)) {
  console.error('[inject-pwa] dist/index.html not found at:', indexPath);
  process.exit(1);
}

let html = fs.readFileSync(indexPath, 'utf8');

const pwaHeadTags = `
    <link rel="manifest" href="/manifest.json" />
    <meta name="application-name" content="DHORA" />
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="default" />
    <meta name="apple-mobile-web-app-title" content="DHORA" />
    <link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png" />
    <link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png" />
    <script>
      (function () {
        if (typeof window === 'undefined') return;
        window.__dhoraDeferredPrompt = null;
        window.addEventListener('beforeinstallprompt', function (e) {
          e.preventDefault();
          window.__dhoraDeferredPrompt = e;
          window.dispatchEvent(new CustomEvent('dhora-pwa-installable'));
        });
        window.addEventListener('appinstalled', function () {
          window.__dhoraDeferredPrompt = null;
          window.dispatchEvent(new CustomEvent('dhora-pwa-installed'));
        });
        if ('serviceWorker' in navigator) {
          window.addEventListener('load', function () {
            navigator.serviceWorker.register('/sw.js').catch(function (err) {
              console.warn('[DHORA PWA] ServiceWorker registration failed:', err);
            });
          });
        }
      })();
    </script>`;

if (!html.includes('rel="manifest"')) {
  html = html.replace('</head>', `${pwaHeadTags}\n  </head>`);
  fs.writeFileSync(indexPath, html, 'utf8');
  console.log('[inject-pwa] Injected PWA manifest, iOS meta tags, and SW registration into dist/index.html');
} else {
  console.log('[inject-pwa] PWA tags already present in dist/index.html');
}
