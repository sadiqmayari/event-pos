import { defineConfig, minimal2023Preset } from '@vite-pwa/assets-generator/config'

// The icon is a teal rounded square: fill the iPhone and maskable (Android) backgrounds with the same teal
// so no white corners show when the phone crops the icon.
export default defineConfig({
  preset: {
    ...minimal2023Preset,
    apple: { sizes: [180], padding: 0.1, resizeOptions: { background: '#0f766e' } },
    maskable: { sizes: [512], padding: 0.3, resizeOptions: { background: '#0f766e' } },
  },
  images: ['public/favicon.svg'],
})
