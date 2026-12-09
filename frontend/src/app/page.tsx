"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { ShieldCheck, Loader2 } from "lucide-react";

export default function HomePage() {
  const { user, isLoading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!isLoading) {
      if (!user) {
        router.push("/login");
      } else if (user.role === "student") {
        router.push("/student");
      } else if (user.role === "examiner") {
        router.push("/examiner");
      } else if (user.role === "admin") {
        router.push("/admin");
      }
    }
  }, [user, isLoading, router]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50">
      <div className="text-center p-8">
        <div className="w-16 h-16 rounded-2xl bg-indigo-600 text-white flex items-center justify-center mx-auto mb-4 shadow-lg shadow-indigo-100">
          <ShieldCheck className="w-8 h-8" />
        </div>
        <h1 className="text-2xl font-bold text-slate-800 mb-2">ExamProctor</h1>
        <p className="text-slate-500 mb-6">AI-Based Automated Proctoring & Candidate Performance Analysis</p>
        <div className="flex items-center justify-center text-indigo-600 space-x-2">
          <Loader2 className="w-5 h-5 animate-spin" />
          <span className="text-sm font-medium">Loading session...</span>
        </div>
      </div>
    </div>
  );
}
