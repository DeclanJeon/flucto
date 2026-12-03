import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { PROD_CSP } from './src/shared/contentSecurityPolicy.js';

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
