import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// Stable vendor chunks (v0.15.1 code-split): app-code releases don't re-hash
// these, so returning devices keep them cached across deploys. Route pages
// split automatically via the lazyWithRetry imports in App.tsx; the vendored
// Twemoji artwork (64 KB source, shared by several pages) gets its own
// once-cached chunk instead of being duplicated into page chunks.
function vendorChunk(id: string) {
  if (id.includes('node_modules')) {
    if (/node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) return 'react';
    if (/node_modules[\\/](framer-motion[\\/]|motion-)/.test(id)) return 'motion';
    if (/node_modules[\\/](@tanstack|axios|sonner)[\\/]/.test(id)) return 'data';
    // One shared chunk for the tree-shaken lucide icons: without this,
    // icons shared across page chunks get hoisted as ~40 micro-chunks
    // (0.1-1 KB each = pointless request spray).
    if (/node_modules[\\/]lucide-react[\\/]/.test(id)) return 'icons';
    return undefined; // everything else: rolldown decides (@sentry stays dynamic)
  }
  if (/src[\\/]data[\\/]twemoji-icons/.test(id)) return 'twemoji';
  return undefined;
}

/** Lists the files the service worker keeps for use without a connection (public/sw.js). */
function offlineFiles(): Plugin {
  return {
    name: 'offline-files',
    generateBundle(_options, bundle) {
      // Other alphabets come from the network when a name needs them.
      const files = Object.keys(bundle).filter((f) => !/\.map$|-(cyrillic|greek|vietnamese)[-.]/.test(f) && f.startsWith('assets/'));
      this.emitFile({ type: 'asset', fileName: 'offline-files.json', source: JSON.stringify(files.sort().map((f) => `/${f}`)) });
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), offlineFiles()],
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version),
  },
  build: {
    // Vite 8 raised its default to Chrome 111 / Safari 16.4. Keep the Vite 7
    // floor, so an older tablet does not lose the app in an update.
    target: ['chrome107', 'edge107', 'firefox104', 'safari16'],
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: vendorChunk, debugName: 'vendor' }],
        },
      },
    },
  },
  server: {
    proxy: {
      '/api': {
        target: 'https://kidschores.mrberns.tech:8443',
        changeOrigin: true,
        secure: false, // step-ca cert
      },
    },
  },
})
