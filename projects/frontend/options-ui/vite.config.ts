import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { publicShellPwa } from './pwa-build';
export default defineConfig(({mode}) => {
 const env=loadEnv(mode,process.cwd(),'');
 const proxy={'/api':{target:env.SIXSEVEN_API_PROXY||'http://127.0.0.1:3000',changeOrigin:true}};
 return {
  plugins:[react(),publicShellPwa()],
  server:{port:5173,proxy},
  preview:{host:'127.0.0.1',port:4178,strictPort:true,proxy},
  test:{globals:true,environment:'jsdom',setupFiles:[],fileParallelism:false},
 };
});
