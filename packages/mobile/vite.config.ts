import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootPkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'),
) as { version?: string };
const appVersion = (process.env.VITE_APP_VERSION || rootPkg.version || '0.0.0').replace(/^v/i, '');

export default defineConfig({
  base: './',
  publicDir: path.resolve(__dirname, '../web/public'),
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'strip-web-only-pwa-files',
      closeBundle() {
        const distDir = path.resolve(__dirname, 'dist');
        for (const file of ['sw.js', 'manifest.webmanifest']) {
          const target = path.join(distDir, file);
          if (fs.existsSync(target)) {
            fs.rmSync(target, { force: true });
          }
        }
      },
    },
  ],
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
    'import.meta.env.VITE_MOBILE_BUILD': JSON.stringify('true'),
  },
  resolve: {
    alias: {
      '@miband-pulse/core': path.resolve(__dirname, '../core/src/index.ts'),
      '@miband-pulse/web/styles.css': path.resolve(__dirname, '../web/src/index.css'),
      '@miband-pulse/web': path.resolve(__dirname, '../web/src/index.ts'),
    },
  },
  server: {
    port: 5174,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'vendor-icons';
          }
          if (
            id.includes('node_modules/@capacitor') ||
            id.includes('node_modules/@capawesome') ||
            id.includes('node_modules/@aparajita') ||
            id.includes('node_modules/capacitor-')
          ) {
            return 'vendor-capacitor';
          }
          if (id.includes('/packages/core/src/analytics/') || id.includes('/packages/core/dist/analytics/')) {
            return 'core-analytics';
          }
          return undefined;
        },
      },
    },
  },
});
