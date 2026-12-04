import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), {
    name:'funix-tv-route',
    configureServer(server){
      server.middlewares.use((req,_res,next)=>{
        if(req.url==='/tv/1')req.url='/tv01.html'
        next()
      })
    },
  }],
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
})
