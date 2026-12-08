/** @type {import('tailwindcss').Config} */
module.exports = {
  content: {
    relative: true,
    files: ['./index.html']
  },
  theme: {
    extend: {
      spacing: { 18: '4.5rem' }
    }
  },
  plugins: []
};
