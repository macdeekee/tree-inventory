import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        forest: {
          50: "#f2f8f0",
          100: "#dcefd8",
          500: "#437f3f",
          700: "#2d5e2b",
          900: "#173617"
        },
        bark: "#4a3324"
      },
      boxShadow: {
        panel: "0 14px 40px rgba(23, 54, 23, 0.12)"
      }
    }
  },
  plugins: []
};

export default config;
