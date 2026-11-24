import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'waterfish-local-invite',
      configureServer(server) {
        server.middlewares.use('/__waterfish/invite-origin', (request, response) => {
          const local = ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress ?? '');
          const urls = local ? server.resolvedUrls?.network ?? [] : [];
          const url = urls.find((candidate) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(new URL(candidate).hostname)) ?? urls[0];
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ origin: url && new URL(url).origin }));
        });
      },
    },
  ],
  root: 'client',
  server: {
    host: '0.0.0.0',
    proxy: {
      '/socket.io': { target: `http://127.0.0.1:${process.env.WATERFISH_PORT || 3001}`, ws: true },
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
});
