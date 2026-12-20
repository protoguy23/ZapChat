
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.zapchat.app',
  appName: 'ZapChat',
  webDir: 'public',
  server: {
    url: 'https://zapchat-4qn6.onrender.com',
    cleartext: false
  }
};

export default config;
