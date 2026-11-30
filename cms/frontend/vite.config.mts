import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  envDir: '..',
  plugins: [
    react({}),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'favicon.svg',
        'offline.html',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/icon-512-maskable.png',
        'icons/apple-touch-icon.png',
      ],
      manifest: {
        id: '/',
        name: 'Auto AdTech Display',
        short_name: 'Auto Display',
        description:
          'Auto AdTech full-screen vehicle display — Auto Number login, OTP, then /display signage',
        theme_color: '#050e0a',
        background_color: '#050e0a',
        display: 'standalone',
        orientation: 'portrait',
        // App root: login → OTP → /display (session resumes at /display after install)
        start_url: '/',
        scope: '/',
        lang: 'en',
        categories: ['business', 'productivity'],
        prefer_related_applications: false,
        launch_handler: {
          client_mode: ['navigate-existing', 'auto'],
        },
        icons: [
          {
            src: '/icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/icons/icon-512-maskable.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // App shell SPA navigations
        navigateFallback: '/index.html',
        // Never fall back navigations that look like API/auth
        navigateFallbackDenylist: [/^\/api\//],
        // Precache offline page + icons with the build
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2,webmanifest}'],
        // Do NOT cache OTP / auth / any API responses (sensitive)
        runtimeCaching: [
          {
            // Explicit NetworkOnly for all API — no OTP, tokens, or dashboard JSON in Cache Storage
            urlPattern: ({ url }) => url.pathname.startsWith('/api/'),
            handler: 'NetworkOnly',
          },
          {
            /*
              Phone / PWA: do NOT CacheFirst video.
              <video> uses Range requests; CacheFirst without range support returns
              broken responses → media_playback_error → black Display on tunnel HTTPS.
              NetworkOnly keeps same-origin /test-ad-*.mp4 playable through Cloudflare.
            */
            urlPattern: ({ request, url }) =>
              request.destination === 'video' ||
              /\.(mp4|webm|ogg|m4v)(\?|$)/i.test(url.pathname),
            handler: 'NetworkOnly',
          },
          {
            /*
              Campaign creatives live on Supabase (cross-origin). CacheFirst + SW
              often breaks those images → Display stays black after media_playback_error.
              Always network-fetch absolute http(s) creatives (image or video).
            */
            urlPattern: ({ url }) =>
              url.pathname.includes('/campaign-creatives/') ||
              url.pathname.includes('/storage/v1/object/') ||
              (/\.(jpe?g|png|gif|webp)(\?|$)/i.test(url.pathname) &&
                url.hostname.includes('supabase')),
            handler: 'NetworkOnly',
          },
          {
            // Same-origin icons / local images only
            urlPattern: ({ request, url }) =>
              (request.destination === 'image' ||
                url.pathname.startsWith('/icons/')) &&
              !url.pathname.includes('/campaign-creatives/') &&
              !url.pathname.includes('/storage/v1/object/') &&
              !/\.(mp4|webm|ogg|m4v)(\?|$)/i.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'cms-ad-media-images-v3',
              expiration: {
                maxEntries: 48,
                maxAgeSeconds: 60 * 60 * 24 * 7,
              },
            },
          },
        ],
        additionalManifestEntries: [
          { url: '/offline.html', revision: 'auto-cms-offline-1' },
        ],
      },
      // Dev SW on LAN phones often white-screens the Vite app (cached shell / module miss).
      // Keep PWA for production builds; disable service worker during `npm run dev`.
      devOptions: {
        enabled: false,
      },
      injectRegister: false,
    }),
  ],
  server: {
    host: '0.0.0.0',
    // Default 4173; override with --port / VITE_PORT (e.g. 3002) for tunnels.
    // Keep 4173 stable for phone LAN + Windows firewall rule "NiyoAds CMS Vite 4173".
    port: Number(process.env.VITE_PORT) || 4173,
    strictPort: true,
    // Allow Cloudflare quick tunnels / localtunnel / ngrok hostnames for phone HTTPS install
    allowedHosts: true,
    hmr: {
      // Phone/LAN: force HMR websocket to the Wi‑Fi IP (not localhost).
      host: process.env.VITE_HMR_HOST || '10.43.194.148',
      clientPort: Number(process.env.VITE_PORT) || 4173,
    },
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY ?? 'http://127.0.0.1:4100',
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: Number(process.env.VITE_PORT) || 4173,
    allowedHosts: true,
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY ?? 'http://127.0.0.1:4100',
        changeOrigin: true,
      },
    },
  },
});
