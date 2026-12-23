import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 开发代理保留原始 Host（changeOrigin:false），使 Origin 与 Host 一致，
// 否则 protectWrite 的跨站校验会拒绝所有写请求（登录、提交任务、保存策略）。
export default defineConfig({
  plugins: [react(),tailwindcss()],
  server: { proxy: { '/api': { target: 'http://127.0.0.1:3001', changeOrigin: false } } },
});