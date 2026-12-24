/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      colors: {
        brand: {
          50: '#eef4ff',
          100: '#dbe6ff',
          200: '#bdcfff',
          300: '#94aeff',
          400: '#6883ff',
          500: '#465efb',
          600: '#3140ef',
          700: '#2a33d4',
          800: '#262eab',
          900: '#252d87',
        },
      },
    },
  },
  plugins: [],
};
