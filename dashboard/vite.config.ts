import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Backend origin without the /api/v1 suffix, e.g. https://api.influverse.ch
  const backendOrigin = (env.VITE_API_URL || 'https://api.influverse.ch/api/v1').replace(/\/api\/v\d+\/?$/, '');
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
      // Vite blocks unknown Host headers (DNS-rebinding guard). IPs and localhost are always allowed;
      // domains must be listed. Extra ones: PREVIEW_ALLOWED_HOSTS=a.com,b.com in .env.
      allowedHosts: [
        'admin.influverse.ch',
        ...(env.PREVIEW_ALLOWED_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean),
      ],
      proxy: apiProxy,
    },
  };
});
