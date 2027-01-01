import { defineConfig } from 'vite'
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

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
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
