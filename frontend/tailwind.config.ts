import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: "class",
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          50: "#e3f1ec",
          100: "#cbe5dc",
          500: "#1e6b54",
          600: "#154c3c",
          700: "#0e382c",
          900: "#09120f",
        },
        forest: {
          canvas: "#eef3f1",
          shell: "#f7faf9",
          border: "#dfe8e4",
          primary: "#154c3c",
          hover: "#0e382c",
          mint: "#e3f1ec",
          amber: "#f5b82e",
          coral: "#e56b55",
          darkCanvas: "#09120f",
          darkCard: "#13221d",
          darkBorder: "#1e352e",
          darkText: "#eaf4f0",
          darkAccent: "#1e6b54",
          emerald: "#34d399",
        },
      },
    },
  },
  plugins: [],
};
export default config;
