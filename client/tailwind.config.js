/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        brand: {
          50: '#fff4ed',
          100: '#ffe6d5',
          500: '#f97316',
          600: '#ea580c',
          700: '#c2410c',
        },
        skylogin: '#87cefa',
      },
    },
  },
  plugins: [],
}
