import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./e2e',testMatch:'platform.spec.ts',use:{baseURL:'http://127.0.0.1:3109'},webServer:{command:'npx vite preview --host 127.0.0.1 --port 3109',url:'http://127.0.0.1:3109',reuseExistingServer:false}});
