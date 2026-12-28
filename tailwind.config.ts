import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      colors: {
        bg: { primary: '#080A0F', secondary: '#0F131C', card: '#131824', hover: '#1A2130' },
        border: { subtle: '#1E2638' },
      },
    },
  },
  plugins: [],
};
export default config;