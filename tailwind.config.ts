import type { Config } from 'tailwindcss'

// Tailwind configuration for web-analytics-sdk
export default {
  content: ['./index.html', './src/**/*.{vue,js,ts,jsx,tsx}'],
  theme: {
    extend: {},
  },
  plugins: [],
} satisfies Config
