import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      {
        name: 'serve-ffmpeg-core',
        configureServer(server) {
          const coreDir = path.resolve(__dirname, 'node_modules/@ffmpeg/core/dist/esm');
          server.middlewares.use('/ffmpeg', (req, res, next) => {
            const urlPath = (req.url || '').split('?')[0];
            if (urlPath === '/ffmpeg-core.js' || urlPath === '/ffmpeg-core.wasm') {
              const filePath = path.join(coreDir, urlPath.slice(1));
              if (fs.existsSync(filePath)) {
                res.setHeader(
                  'Content-Type',
                  urlPath.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8'
                );
                res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
                fs.createReadStream(filePath).pipe(res);
                return;
              }
            }
            next();
          });
        },
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const coreDir = path.resolve(__dirname, 'node_modules/@ffmpeg/core/dist/esm');
          const distFfmpegDir = path.resolve(__dirname, 'dist/ffmpeg');
          if (fs.existsSync(coreDir)) {
            fs.mkdirSync(distFfmpegDir, {recursive: true});
            for (const file of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) {
              const src = path.join(coreDir, file);
              if (fs.existsSync(src)) {
                fs.copyFileSync(src, path.join(distFfmpegDir, file));
              }
            }
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    // Exclude @ffmpeg/ffmpeg and @ffmpeg/util so worker relative URLs resolve cleanly.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
      exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
      },
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
