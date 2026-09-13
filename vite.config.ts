import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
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
