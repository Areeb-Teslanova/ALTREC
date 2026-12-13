/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          950: '#070b14',
          900: '#0a0f1c',
          850: '#0d1424',
          800: '#111a2e',
          750: '#16213a',
          700: '#1c2947',
        },
        accent: { DEFAULT: '#38bdf8', dim: '#0e7490' },
        danger: { DEFAULT: '#ef4444', soft: '#f87171' },
        warn: { DEFAULT: '#f59e0b', soft: '#fbbf24' },
        ok: { DEFAULT: '#10b981', soft: '#34d399' },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['JetBrains Mono', 'SFMono-Regular', 'Consolas', 'monospace'],
      },
      boxShadow: {
        glow: '0 0 24px rgba(56,189,248,0.14)',
        'glow-red': '0 0 26px rgba(239,68,68,0.18)',
      },
      animation: {
        'pulse-slow': 'pulse 2.6s cubic-bezier(0.4,0,0.6,1) infinite',
        'fade-in': 'fadeIn .35s ease-out',
      },
      keyframes: {
        fadeIn: { from: { opacity: 0, transform: 'translateY(4px)' }, to: { opacity: 1, transform: 'none' } },
      },
    },
  },
  plugins: [],
}
