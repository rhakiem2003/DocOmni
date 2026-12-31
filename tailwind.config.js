/** @type {import('tailwindcss').Config} */
module.exports = {
  content: {
    relative: true,
    files: ['./index.html']
  },
  theme: {
    extend: {
      spacing: { 18: '4.5rem' },
      colors: {
        slate: {
          50: '#f6f8fb',
          100: '#eef2f7',
          200: '#dce3ed',
          300: '#c3cedd',
          400: '#64748b',
          500: '#526071',
          600: '#334155',
          700: '#dce3ed',
          800: '#dce3ed',
          900: '#ffffff',
          950: '#f3f6fa'
        },
        indigo: {
          50: '#eff6ff',
          100: '#dbeafe',
          200: '#bfdbfe',
          300: '#93c5fd',
          400: '#1d4ed8',
          500: '#2563eb',
          600: '#1d4ed8',
          700: '#1e40af',
          800: '#1e3a8a',
          900: '#172554'
        },
        violet: {
          50: '#eef2ff',
          100: '#e0e7ff',
          200: '#c7d2fe',
          300: '#a5b4fc',
          400: '#4338ca',
          500: '#4f46e5',
          600: '#4338ca',
          700: '#3730a3',
          800: '#312e81',
          900: '#1e1b4b'
        },
        emerald: {
          50: '#ecfdf5',
          100: '#d1fae5',
          200: '#a7f3d0',
          300: '#047857',
          400: '#059669',
          500: '#059669',
          600: '#047857',
          700: '#065f46',
          800: '#064e3b',
          900: '#022c22',
          950: '#ecfdf5'
        },
        teal: {
          50: '#f0fdfa',
          100: '#ccfbf1',
          200: '#99f6e4',
          300: '#0f766e',
          400: '#0d9488',
          500: '#0d9488',
          600: '#0f766e',
          700: '#115e59',
          800: '#134e4a',
          900: '#134e4a',
          950: '#f0fdfa'
        },
        amber: {
          300: '#b45309',
          400: '#b45309',
          500: '#d97706',
          600: '#b45309',
          700: '#92400e',
          800: '#78350f',
          900: '#451a03'
        },
        rose: {
          100: '#881337',
          200: '#9f1239',
          300: '#be123c',
          400: '#e11d48',
          500: '#e11d48',
          600: '#be123c',
          700: '#9f1239',
          800: '#881337',
          900: '#4c0519',
          950: '#fff1f2'
        },
        red: {
          300: '#b91c1c',
          400: '#dc2626',
          500: '#ef4444',
          600: '#dc2626',
          700: '#b91c1c'
        }
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Consolas', 'Liberation Mono', 'monospace']
      },
      boxShadow: {
        sm: '0 1px 2px rgba(15, 23, 42, 0.06)',
        md: '0 2px 8px rgba(15, 23, 42, 0.07)',
        lg: '0 4px 14px rgba(15, 23, 42, 0.08)',
        xl: '0 8px 24px rgba(15, 23, 42, 0.09)',
        '2xl': '0 14px 36px rgba(15, 23, 42, 0.12)'
      }
    }
  },
  plugins: []
};
