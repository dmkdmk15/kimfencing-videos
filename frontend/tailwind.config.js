/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', "system-ui", "-apple-system", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "SFMono-Regular", "monospace"],
      },
      colors: {
        strip: {
          bg: "#F8F7F4",
          card: "#FFFFFF",
          ink: "#0F172A",
          muted: "#475569",
          hairline: "#E2E8F0",
          green: "#059669",
          red: "#E11D48",
          amber: "#D97706",
          blue: "#0369A1",
        },
      },
    },
  },
  plugins: [],
};
