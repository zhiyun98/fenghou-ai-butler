import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // Electron 以 file:// 加载 dist/index.html，必须用相对路径
  base: './',
  plugins: [react()],
  server: {
    port: 5180,
    host: '127.0.0.1',
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    // 便于排查 Electron 生产环境问题，先不压缩混淆
    minify: false,
  },
})
