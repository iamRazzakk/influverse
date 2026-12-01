import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Backend origin without the /api/v1 suffix, e.g. http://2.24.156.101:5000
  const backendOrigin = (env.VITE_API_URL || 'http://2.24.156.101:5000/api/v1').replace(/\/api\/v\d+\/?$/, '');
  const apiProxy = {
    '/api/v1': { target: backendOrigin, changeOrigin: true, xfwd: true },
  };

  return {
    plugins: [react()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
    server: {
      port: 5173,
      // Listen on all interfaces so http://2.24.156.101:5173 works, not only localhost.
      host: true,
      open: false,
      // Same-origin API in dev → refresh cookie stays first-party, no CORS (see src/lib/api/baseApi.ts).
      proxy: apiProxy,
    },
    // `yarn preview` (production build): same rules as dev, so the command needs no flags.
    // Port can be changed with PREVIEW_PORT in .env.
    preview: {
      port: Number(env.PREVIEW_PORT) || 4173,
      host: true,
      proxy: apiProxy,
    },
  };
});
