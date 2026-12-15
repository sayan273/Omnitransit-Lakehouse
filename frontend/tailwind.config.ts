import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        ink: { 950: "#04050b", 900: "#080a14", 800: "#0d1020", 700: "#141831" },
        neon: {
          cyan: "#22d3ee",
          violet: "#a78bfa",
          emerald: "#34d399",
          rose: "#fb7185",
          amber: "#fbbf24",
        },
      },
      fontFamily: {
        sans: ["ui-sans-serif", "system-ui", "Segoe UI", "Roboto", "Helvetica", "Arial", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Cascadia Code", "Menlo", "Consolas", "monospace"],
      },
      boxShadow: {
        "glow-cyan": "0 0 24px -4px rgba(34,211,238,0.45)",
        "glow-violet": "0 0 24px -4px rgba(167,139,250,0.45)",
        "glow-emerald": "0 0 24px -4px rgba(52,211,153,0.45)",
      },
      keyframes: {
        pulseRing: {
          "0%": { transform: "scale(0.8)", opacity: "0.9" },
          "100%": { transform: "scale(2.2)", opacity: "0" },
        },
        scan: {
          "0%": { transform: "translateY(-100%)" },
          "100%": { transform: "translateY(100%)" },
        },
      },
      animation: {
        pulseRing: "pulseRing 1.8s ease-out infinite",
        scan: "scan 3s linear infinite",
      },
    },
  },
  plugins: [],
};

export default config;
