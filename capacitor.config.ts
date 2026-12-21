import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'dev.pjcroft.koshirae',
  appName: 'Sumi',
  webDir: 'mobile/www',
  backgroundColor: '#e6e1d6',
  // 'http' scheme so calls to http:// endpoints (Ollama / LM Studio over
  // Tailscale or LAN) are not blocked as mixed content.
  server: { androidScheme: 'http', cleartext: true }
}
export default config
