import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

const PROD_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "img-src 'self' data: https:",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://api.github.com",
].join('; ');

// https://vitejs.dev/config/
export default defineConfig(({ command }) => ({
  plugins: [
    react(),
    ...(command === 'build'
      ? [
          {
            name: 'flucto-prod-csp',
            transformIndexHtml(html: string) {
              return html.replace(
                '<head>',
                `<head>\n    <meta http-equiv="Content-Security-Policy" content="${PROD_CSP}" />`,
              );
            },
          },
        ]
      : []),
  ],
  base: './',
  root: path.join(__dirname, 'src/renderer'),
  publicDir: 'public',
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
  },
}));
