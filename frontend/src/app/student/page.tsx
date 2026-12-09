"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Navbar } from "@/components/Navbar";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import { formatISTDateTime, parseServerTimestamp } from "@/lib/date";
import {
  BookOpen,
  Clock,
  Calendar,
  CheckCircle,
  AlertCircle,
  PlayCircle,
  Award,
  Loader2,
  FileText,
  Search,
} from "lucide-react";

export default function StudentDashboardPage() {
  const { user, isLoading: authLoading } = useAuth();
  const router = useRouter();

  const [exams, setExams] = useState<any[]>([]);
  const [metrics, setMetrics] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeTab, setActiveTab] = useState<"available" | "all">("available");

  useEffect(() => {
    if (!authLoading) {
      if (!user) {
        router.push("/login");
      } else if (user.role !== "student") {
        router.push(user.role === "examiner" ? "/examiner" : "/admin");
      } else {
        loadData();
      }
    }
  }, [user, authLoading, router]);

  const loadData = async () => {
    try {
      setLoading(true);
      const [dashData, examsData] = await Promise.all([
        api.getStudentDashboard().catch(() => null),
        api.getExams({ is_published: true }).catch(() => []),
      ]);

      if (dashData) setMetrics(dashData.metrics);
      setExams(examsData || []);
    } catch (err) {
      console.error("Failed to load student dashboard data", err);
    } finally {
      setLoading(false);
    }
  };

  if (authLoading || loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col">
        <Navbar />
        <div className="flex-1 flex items-center justify-center">
          <div className="flex items-center space-x-3 text-indigo-600">
            <Loader2 className="w-6 h-6 animate-spin" />
            <span className="font-medium text-slate-700">Loading candidate dashboard...</span>
          </div>
        </div>
      </div>
    );
  }

  const filteredExams = exams.filter((exam) => {
    const matchesSearch =
      exam.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      exam.subject.toLowerCase().includes(searchQuery.toLowerCase());
    return matchesSearch;
  });

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <Navbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full flex-1">
        {/* Welcome Banner */}
        <div className="bg-gradient-to-r from-indigo-700 via-indigo-600 to-indigo-800 rounded-3xl p-6 sm:p-8 text-white shadow-lg mb-8">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <span className="inline-block px-3 py-1 rounded-full bg-indigo-500/30 text-indigo-100 text-xs font-semibold tracking-wider uppercase mb-2 backdrop-blur-sm">
                Student Examination Portal
              </span>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
                Welcome back, {user?.name}!
              </h1>
              <p className="text-indigo-100 text-sm mt-1 max-w-xl">
                Access scheduled exams, automated proctoring verification, and detailed performance scorecards.
              </p>
            </div>

            <div className="flex items-center gap-4 bg-white/10 backdrop-blur-md py-3 px-5 rounded-2xl border border-white/20">
              <div className="text-center">
                <div className="text-2xl font-bold">{exams.length}</div>
                <div className="text-xs text-indigo-200">Published Exams</div>
              </div>
              <div className="w-px h-8 bg-white/20" />
              <div className="text-center">
                <div className="text-2xl font-bold">{metrics?.enrolled_exams || 0}</div>
                <div className="text-xs text-indigo-200">Attempted</div>
              </div>
            </div>
          </div>
        </div>

        {/* Search & Tabs */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div className="flex items-center space-x-2 border-b border-slate-200 pb-2 sm:pb-0">
            <button
              onClick={() => setActiveTab("available")}
              className={`px-4 py-2 font-medium text-sm rounded-xl transition ${
                activeTab === "available"
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
              }`}
            >
              Available Examinations ({exams.length})
            </button>
          </div>

          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
            <input
              type="text"
              placeholder="Search by subject or title..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-4 py-2 bg-white border border-slate-200 rounded-xl text-sm placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
            />
          </div>
        </div>

        {/* Exams Grid */}
        {filteredExams.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center">
            <BookOpen className="w-12 h-12 text-slate-300 mx-auto mb-3" />
            <h3 className="text-lg font-semibold text-slate-800">No examinations found</h3>
            <p className="text-sm text-slate-500 max-w-sm mx-auto mt-1">
              There are currently no published examinations matching your query. Check back later.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredExams.map((exam) => {
              const startDate = parseServerTimestamp(exam.start_time);
              const endDate = parseServerTimestamp(exam.end_time);
              const now = new Date();
              const isExpired = endDate ? now > endDate : false;
              const isUpcoming = startDate ? now < startDate : false;

              return (
                <div
                  key={exam.id}
                  className="bg-white rounded-2xl border border-slate-200 hover:border-indigo-300 transition-all p-6 shadow-sm hover:shadow-md flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-100">
                        {exam.subject}
                      </span>
                      {exam.results_published ? (
                        <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 flex items-center gap-1">
                          <CheckCircle className="w-3 h-3" /> Results Published
                        </span>
                      ) : isExpired ? (
                        <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600">
                          Closed
                        </span>
                      ) : isUpcoming ? (
                        <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-700">
                          Upcoming
                        </span>
                      ) : (
                        <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-700 flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" /> Live Now
                        </span>
                      )}
                    </div>

                    <h3 className="text-lg font-bold text-slate-900 mb-2 leading-snug">
                      {exam.title}
                    </h3>

                    <div className="space-y-2 text-xs text-slate-500 mb-6">
                      <div className="flex items-center gap-2">
                        <Clock className="w-4 h-4 text-slate-400 flex-shrink-0" />
                        <span className="tabular-nums">Duration: <strong className="text-slate-700">{exam.duration} minutes</strong></span>
                      </div>
                      <div className="flex items-center gap-2">
                        <FileText className="w-4 h-4 text-slate-400 flex-shrink-0" />
                        <span className="tabular-nums">Total Questions: <strong className="text-slate-700">{exam.total_questions || "Dynamic"}</strong></span>
                      </div>
                      <div className="flex items-start gap-2">
                        <Calendar className="w-4 h-4 text-slate-400 flex-shrink-0 mt-0.5" />
                        <div className="space-y-0.5">
                          <div>Starts: <strong className="text-slate-700">{formatISTDateTime(exam.start_time)}</strong></div>
                          <div>Ends: <strong className="text-slate-700">{formatISTDateTime(exam.end_time)}</strong></div>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 border-t border-slate-100 flex items-center gap-2">
                    <Link
                      href={`/exam/${exam.id}`}
                      className="flex-1 py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-medium text-sm rounded-xl text-center transition flex items-center justify-center gap-2 shadow-sm"
                    >
                      <PlayCircle className="w-4 h-4" />
                      Take Examination
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
