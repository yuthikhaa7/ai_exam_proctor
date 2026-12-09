import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/lib/auth";
import { ThemeProvider } from "@/lib/theme";

export const metadata: Metadata = {
  title: "ExamProctor — AI-Powered Examination & Proctoring Platform",
  description: "ExamProctor: AI-Based Examination Platform with Automated Proctoring & Candidate Performance Analysis",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="font-sans antialiased bg-[#eef3f1] dark:bg-[#09120f] text-slate-900 dark:text-[#eaf4f0]">
        <ThemeProvider>
          <AuthProvider>{children}</AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
