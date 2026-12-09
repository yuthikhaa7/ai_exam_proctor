"use client";

import React from "react";
import Link from "next/link";
import { useAuth } from "@/lib/auth";
import { ThemeToggleButton } from "@/lib/theme";
import { ShieldCheck, LogOut, User as UserIcon } from "lucide-react";

export function Navbar() {
  const { user, logout } = useAuth();

  return (
    <header className="bg-white/95 dark:bg-[#13221d]/95 backdrop-blur-md border-b border-[#dfe8e4] dark:border-[#1e352e] sticky top-0 z-30 shadow-sm">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-3">
        <div className="flex items-center space-x-3 min-w-0">
          <div className="w-10 h-10 rounded-2xl bg-[#154c3c] dark:bg-[#1e6b54] flex items-center justify-center text-white shadow-sm flex-shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <Link
              href="/"
              className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0] tracking-tight flex items-center gap-2 truncate"
            >
              ExamProctor
              <span className="text-[11px] px-2.5 py-0.5 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] font-semibold border border-[#cbe5dc] dark:border-[#1e352e]">
                AI Proctor
              </span>
            </Link>
            <p className="text-xs text-slate-500 dark:text-slate-400 hidden sm:block">
              Automated Examination &amp; Assessment
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
          <ThemeToggleButton />

          {user ? (
            <>
              <div className="flex items-center space-x-2 text-sm bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] py-1.5 px-3 rounded-full">
                <UserIcon className="w-4 h-4 text-[#154c3c] dark:text-[#34d399]" />
                <span className="font-medium text-slate-700 dark:text-[#eaf4f0] hidden md:inline">
                  {user.name}
                </span>
                <span
                  className={`text-[11px] px-2.5 py-0.5 rounded-full uppercase font-bold tracking-wider ${
                    user.role === "admin"
                      ? "bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e]"
                      : user.role === "examiner"
                      ? "bg-[#e3f1ec] dark:bg-[#1e6b54]/40 text-[#154c3c] dark:text-[#34d399]"
                      : "bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399]"
                  }`}
                >
                  {user.role}
                </span>
              </div>

              <button
                onClick={logout}
                className="flex items-center space-x-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-[#e56b55] dark:hover:text-[#e56b55] transition-colors px-3 py-1.5 rounded-full hover:bg-[#e56b55]/10"
                title="Logout"
              >
                <LogOut className="w-4 h-4" />
                <span className="hidden sm:inline">Logout</span>
              </button>
            </>
          ) : (
            <div className="flex items-center space-x-2">
              <Link
                href="/login"
                className="text-sm font-medium text-slate-700 dark:text-slate-200 hover:text-[#154c3c] dark:hover:text-[#34d399] px-3 py-1.5 rounded-full"
              >
                Sign In
              </Link>
              <Link
                href="/register"
                className="text-sm font-semibold bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] dark:hover:bg-[#154c3c] text-white px-4 py-2 rounded-full transition-colors shadow-sm"
              >
                Register
              </Link>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
