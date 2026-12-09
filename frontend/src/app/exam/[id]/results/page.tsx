"use client";

import React, { useState, useEffect, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Navbar } from "@/components/Navbar";
import { useAuth } from "@/lib/auth";
import { api, getExamSessionId, getExamSessionToken, setExamSessionId } from "@/lib/api";
import { formatISTDateTime } from "@/lib/date";
import {
  CheckCircle,
  XCircle,
  HelpCircle,
  Clock,
  ArrowLeft,
  Loader2,
  TrendingUp,
  FileCheck,
  AlertCircle,
  Award,
  BarChart3,
  MessageSquareText,
  Sparkles,
  Target,
  Users,
} from "lucide-react";

const PASS_THRESHOLD_PCT = 40;

function isObjectiveType(qType: string): boolean {
  return ["mcq", "mcq_single", "multi_select", "mcq_multiple"].includes(
    (qType || "").toLowerCase()
  );
}

function formatQuestionTypeLabel(qType: string): string {
  const normalized = (qType || "").toLowerCase();
  if (normalized === "mcq" || normalized === "mcq_single") return "Single Choice MCQ";
  if (normalized === "multi_select" || normalized === "mcq_multiple") return "Multi-Select MCQ";
  if (normalized === "image_upload") return "Handwritten / OCR Upload";
  if (normalized === "short_answer" || normalized === "text") return "Short Answer";
  if (normalized === "long_answer" || normalized === "subjective") return "Long Answer";
  return qType.replace(/_/g, " ");
}

export default function StudentResultsPage() {
  const { id } = useParams();
  const examId = Number(id);
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  const [resultData, setResultData] = useState<any>(null);
  const [sessionTimestamps, setSessionTimestamps] = useState<{
    started_at?: string;
    expires_at?: string;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reevaluations, setReevaluations] = useState<any[]>([]);
  const [auditTrail, setAuditTrail] = useState<any[]>([]);
  const [appealDraftQid, setAppealDraftQid] = useState<number | null>(null);
  const [appealReason, setAppealReason] = useState("");
  const [appealSubmitting, setAppealSubmitting] = useState(false);
  const [appealMessage, setAppealMessage] = useState<string | null>(null);

  const loadResults = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);

      // 1. Resolve session_id from query param or sessionStorage first
      const searchParams =
        typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
      const querySessionId = Number(searchParams?.get("sessionId"));
      let sessionId: number | null =
        Number.isFinite(querySessionId) && querySessionId > 0
          ? querySessionId
          : getExamSessionId(examId);

      // 2. If a per-exam session_token exists, try /session/status to get session_id & timestamps
      const sessionToken = getExamSessionToken(examId);
      if (sessionToken) {
        try {
          const statusRes = await api.getSessionStatus(examId, sessionToken);
          if (statusRes?.session_id) {
            sessionId = statusRes.session_id;
            setExamSessionId(examId, statusRes.session_id);
            setSessionTimestamps({
              started_at: statusRes.started_at,
              expires_at: statusRes.expires_at,
            });
          }
        } catch {
          // Session token may have expired after exam end; fall back cleanly to standard auth below
        }
      }

      // 3. Fallback: retrieve session_id via GET /exams/{id}/paper using standard login access_token
      if (!sessionId) {
        const paperRes = await api.getPaper(examId);
        if (paperRes?.session_id) {
          sessionId = paperRes.session_id;
          setExamSessionId(examId, paperRes.session_id);
        }
      }

      if (!sessionId) {
        throw new Error("No examination session found for this assessment.");
      }

      // 4. Fetch student results using standard login access_token
      const res = await api.getStudentResults(examId, sessionId);
      setResultData(res);
      if (res?.results_published) {
        const [revals, audits] = await Promise.all([
          api.getSessionReevaluations(examId, sessionId).catch(() => []),
          api.getGradeAuditTrail(sessionId).catch(() => []),
        ]);
        setReevaluations(revals || []);
        setAuditTrail(audits || []);
      }
    } catch (err: any) {
      console.error("Failed to fetch results", err);
      setError(err.message || "Failed to load examination results.");
    } finally {
      setLoading(false);
    }
  }, [examId]);

  useEffect(() => {
    if (!authLoading) {
      if (!user) {
        router.push("/login");
      } else {
        loadResults();
      }
    }
  }, [user, authLoading, loadResults, router]);

  if (authLoading || loading) {
    return (
      <div className="min-h-screen bg-[#eef3f1] dark:bg-[#09120f] flex flex-col">
        <Navbar />
        <div className="flex-1 flex items-center justify-center p-6">
          <div className="bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] rounded-3xl px-8 py-6 shadow-sm flex items-center space-x-3">
            <Loader2 className="w-6 h-6 animate-spin text-[#154c3c] dark:text-[#34d399]" />
            <span className="font-semibold text-slate-700 dark:text-[#eaf4f0]">
              Loading candidate performance report...
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (error || !resultData) {
    return (
      <div className="min-h-screen bg-[#eef3f1] dark:bg-[#09120f] flex flex-col">
        <Navbar />
        <div className="max-w-xl mx-auto px-4 py-16 text-center flex-1 flex items-center">
          <div className="bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] rounded-3xl p-8 shadow-sm w-full">
            <div className="w-14 h-14 rounded-2xl bg-[#f5b82e]/15 text-[#b47b09] dark:text-[#f5b82e] flex items-center justify-center mx-auto mb-4">
              <AlertCircle className="w-7 h-7" />
            </div>
            <h2 className="text-xl font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-2">
              Examination Submission Recorded
            </h2>
            <p className="text-slate-600 dark:text-slate-300 text-sm mb-6">
              {error || "Your submission has been safely recorded."}
            </p>
            <Link
              href="/student"
              className="py-2.5 px-6 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] dark:hover:bg-[#154c3c] text-white font-semibold text-sm rounded-full transition inline-flex items-center gap-2 shadow-sm"
            >
              <ArrowLeft className="w-4 h-4" />
              Return to Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Case 1: Evaluation in progress
  if (!resultData.results_published) {
    return (
      <div className="min-h-screen bg-[#eef3f1] dark:bg-[#09120f] flex flex-col">
        <Navbar />
        <main className="max-w-3xl mx-auto px-4 py-12 flex-1 w-full">
          <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-8 text-center shadow-sm">
            <div className="w-16 h-16 rounded-2xl bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] flex items-center justify-center mx-auto mb-4">
              <Clock className="w-8 h-8 animate-pulse" />
            </div>
            <span className="inline-block px-3.5 py-1 rounded-full bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e] text-xs font-bold uppercase tracking-wider mb-3">
              Evaluation In Progress
            </span>
            <h1 className="text-2xl font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-2">
              {resultData.exam_title}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 max-w-md mx-auto mb-6">
              Your examination answers have been securely submitted. Subjective answers and OCR
              handwritten submissions are currently undergoing AI evaluation and examiner review.
            </p>

            <div className="p-4 bg-[#f7faf9] dark:bg-[#09120f] rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] text-xs text-slate-600 dark:text-slate-300 max-w-sm mx-auto mb-8 text-left space-y-2.5">
              <div className="flex justify-between">
                <span>Session ID:</span>
                <strong className="tabular-nums text-[#0f241d] dark:text-[#eaf4f0]">
                  #{resultData.session_id}
                </strong>
              </div>
              {sessionTimestamps?.started_at && (
                <div className="flex justify-between gap-2">
                  <span>Started:</span>
                  <strong className="text-right text-[#0f241d] dark:text-[#eaf4f0]">
                    {formatISTDateTime(sessionTimestamps.started_at, { includeSeconds: true })}
                  </strong>
                </div>
              )}
              <div className="flex justify-between">
                <span>Publication Status:</span>
                <span className="text-amber-700 dark:text-[#f5b82e] font-semibold">
                  Pending Examiner Publication
                </span>
              </div>
            </div>

            <Link
              href="/student"
              className="py-2.5 px-6 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] dark:hover:bg-[#154c3c] text-white font-semibold text-sm rounded-full transition inline-flex items-center gap-2 shadow-sm"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to Dashboard
            </Link>
          </div>
        </main>
      </div>
    );
  }

  // Case 2: Results published
  const studentPct = Math.min(100, Math.max(0, Number(resultData.percentage || 0)));
  const isPass = studentPct >= PASS_THRESHOLD_PCT;
  const totalPossible = Number(resultData.total_marks_possible || 0);
  const cohortStats = resultData.cohort_stats || {};
  const hasPercentile =
    cohortStats.cohort_percentile !== null && cohortStats.cohort_percentile !== undefined;
  const cohortAvgPct =
    cohortStats.cohort_average !== null &&
    cohortStats.cohort_average !== undefined &&
    totalPossible > 0
      ? Math.min(100, Math.max(0, Math.round((cohortStats.cohort_average / totalPossible) * 1000) / 10))
      : null;
  const cohortHighPct =
    cohortStats.cohort_highest !== null &&
    cohortStats.cohort_highest !== undefined &&
    totalPossible > 0
      ? Math.min(100, Math.max(0, Math.round((cohortStats.cohort_highest / totalPossible) * 1000) / 10))
      : null;

  // Compute breakdown counts including partial credit explicitly
  const questionsList: any[] = resultData.questions || [];
  const fullCorrectCount = questionsList.filter((q) => q.status === "correct").length;
  const partialCount = questionsList.filter((q) => q.status === "partially_correct").length;
  const incorrectCount = questionsList.filter((q) => q.status === "incorrect").length;
  const unansweredCount = questionsList.filter((q) => q.status === "unanswered").length;
  const totalQ = Math.max(1, questionsList.length || resultData.total_questions || 1);

  // SVG Bell / Distribution curve coordinates (viewBox 0 0 600 180)
  const chartW = 600;
  const chartBaseY = 148;
  const meanX = ((cohortAvgPct ?? 58) / 100) * chartW;
  const sigma = 110;
  const curvePoints: string[] = [];
  for (let x = 0; x <= chartW; x += 12) {
    const z = (x - meanX) / sigma;
    const height = Math.exp(-0.5 * z * z) * 108;
    curvePoints.push(`${x},${(chartBaseY - height).toFixed(1)}`);
  }
  const linePath = `M ${curvePoints.join(" L ")}`;
  const areaPath = `${linePath} L ${chartW},${chartBaseY} L 0,${chartBaseY} Z`;

  const studentX = (studentPct / 100) * chartW;
  const studentZ = (studentX - meanX) / sigma;
  const studentCurveY = chartBaseY - Math.exp(-0.5 * studentZ * studentZ) * 108;
  const passX = (PASS_THRESHOLD_PCT / 100) * chartW;
  const avgX = cohortAvgPct !== null ? (cohortAvgPct / 100) * chartW : null;

  return (
    <div className="min-h-screen bg-[#eef3f1] dark:bg-[#09120f] flex flex-col">
      <Navbar />

      <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full flex-1 space-y-6">
        {/* Top Breadcrumb & Title */}
        <div>
          <Link
            href="/student"
            className="text-xs font-semibold text-[#154c3c] dark:text-[#34d399] hover:underline inline-flex items-center gap-1.5 transition mb-3"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Student Dashboard
          </Link>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <span className="inline-block text-xs font-bold px-3 py-1 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] border border-[#cbe5dc] dark:border-[#1e352e]">
                {resultData.subject}
              </span>
              <h1 className="text-2xl sm:text-3xl font-bold text-[#0f241d] dark:text-[#eaf4f0] mt-2 tracking-tight">
                {resultData.exam_title} — Official Scorecard
              </h1>
            </div>
            <span className="text-xs font-bold px-3.5 py-1.5 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/40 text-[#154c3c] dark:text-[#34d399] border border-[#cbe5dc] dark:border-[#1e352e] self-start sm:self-auto inline-flex items-center gap-1.5">
              <CheckCircle className="w-3.5 h-3.5" /> Published by Examiner
            </span>
          </div>
        </div>

        {/* Scorecard Hero Banner (Featured Dark Forest Card) */}
        <div className="bg-gradient-to-br from-[#154c3c] via-[#113d30] to-[#09120f] rounded-3xl p-6 sm:p-8 text-white shadow-lg border border-[#1e6b54]/40 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#a7dfcb] uppercase tracking-wider mb-2">
              <Award className="w-4 h-4 text-[#f5b82e]" />
              Total Score Awarded
            </div>
            <div className="flex items-baseline gap-3 tabular-nums">
              <span className="text-4xl sm:text-5xl font-black text-white tracking-tight">
                {resultData.total_score}
              </span>
              <span className="text-xl sm:text-2xl text-[#b6d7cb] font-semibold">
                / {resultData.total_marks_possible} Marks
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 mt-3">
              <span className="text-sm text-[#e3f1ec] tabular-nums">
                Overall Percentage: <strong className="text-white">{resultData.percentage}%</strong>
              </span>
              <span
                className={`text-xs font-bold px-3 py-0.5 rounded-full ${
                  isPass
                    ? "bg-[#34d399]/20 text-[#34d399] border border-[#34d399]/40"
                    : "bg-[#e56b55]/20 text-[#ffb4a6] border border-[#e56b55]/40"
                }`}
              >
                {isPass ? "Passed (≥ 40%)" : "Needs Improvement (< 40%)"}
              </span>
            </div>
          </div>

          {/* Cohort Percentile & Rank Pill Card */}
          <div className="bg-white/10 backdrop-blur-md p-5 rounded-2xl border border-white/15 text-center min-w-[220px]">
            <div className="flex items-center justify-center gap-1.5 text-xs text-[#b6d7cb] font-bold uppercase mb-1">
              <TrendingUp className="w-3.5 h-3.5 text-[#34d399]" /> Cohort Percentile
            </div>
            <div className="text-3xl font-black text-[#34d399] tabular-nums">
              {hasPercentile ? `${cohortStats.cohort_percentile}th` : `${studentPct}%`}
            </div>
            <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#09120f]/60 border border-white/15 text-xs text-[#eaf4f0] tabular-nums">
              <Users className="w-3.5 h-3.5 text-[#f5b82e]" />
              {cohortStats.cohort_rank
                ? `Rank #${cohortStats.cohort_rank} of ${cohortStats.total_candidates}`
                : `${cohortStats.total_candidates || 1} Candidate`}
            </div>
          </div>
        </div>

        {/* Cohort Percentile & Score Distribution Chart */}
        <section className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 sm:p-7 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
            <div>
              <h2 className="text-base sm:text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0] flex items-center gap-2">
                <BarChart3 className="w-5 h-5 text-[#154c3c] dark:text-[#34d399]" />
                Cohort Percentile &amp; Score Distribution
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Your performance benchmarked against class average and the {PASS_THRESHOLD_PCT}% pass threshold.
              </p>
            </div>

            {hasPercentile && (
              <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] text-xs font-bold tabular-nums self-start sm:self-auto">
                <Target className="w-3.5 h-3.5" />
                Top {Math.max(1, Math.round((100 - Number(cohortStats.cohort_percentile)) * 10) / 10)}% • #
                {cohortStats.cohort_rank} of {cohortStats.total_candidates}
              </span>
            )}
          </div>

          {/* Distribution SVG Curve */}
          <div className="relative bg-[#f7faf9] dark:bg-[#09120f] rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] p-4 sm:p-5 overflow-hidden">
            {/* Floating Tooltip Pin aligned horizontally with student's percentage */}
            <div className="relative h-8 mb-1">
              <div
                className="absolute -translate-x-1/2 top-0 z-10 whitespace-nowrap px-3 py-1 rounded-full bg-[#154c3c] dark:bg-[#34d399] text-white dark:text-[#09120f] text-[11px] font-bold shadow-md tabular-nums"
                style={{ left: `${Math.min(90, Math.max(10, studentPct))}%` }}
              >
                {hasPercentile
                  ? `${cohortStats.cohort_percentile}th Percentile (${studentPct}%)`
                  : `Your Score: ${studentPct}%`}
              </div>
            </div>

            <svg
              viewBox="0 0 600 175"
              className="w-full h-44 sm:h-48 overflow-visible"
              role="img"
              aria-label="Cohort score distribution chart"
            >
              <defs>
                <linearGradient id="forestDistGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#154c3c" stopOpacity="0.35" />
                  <stop offset="100%" stopColor="#34d399" stopOpacity="0.03" />
                </linearGradient>
              </defs>

              {/* Baseline */}
              <line
                x1="0"
                y1={chartBaseY}
                x2={chartW}
                y2={chartBaseY}
                stroke="currentColor"
                className="text-[#dfe8e4] dark:text-[#1e352e]"
                strokeWidth="1.5"
              />

              {/* Distribution Shaded Area & Curve */}
              <path d={areaPath} fill="url(#forestDistGrad)" />
              <path
                d={linePath}
                fill="none"
                stroke="#154c3c"
                className="dark:stroke-[#34d399]"
                strokeWidth="2.5"
                strokeLinecap="round"
              />

              {/* Pass Threshold Vertical Line (40%) */}
              <line
                x1={passX}
                y1="20"
                x2={passX}
                y2={chartBaseY}
                stroke="#f5b82e"
                strokeWidth="2"
                strokeDasharray="5 4"
              />
              <text
                x={passX + 5}
                y="32"
                fill="#d99a08"
                fontSize="11"
                fontWeight="700"
              >
                Pass {PASS_THRESHOLD_PCT}%
              </text>

              {/* Class Average Vertical Line */}
              {avgX !== null && (
                <>
                  <line
                    x1={avgX}
                    y1="36"
                    x2={avgX}
                    y2={chartBaseY}
                    stroke="#64748b"
                    strokeWidth="1.75"
                    strokeDasharray="4 4"
                  />
                  <text
                    x={Math.min(chartW - 88, Math.max(6, avgX + 5))}
                    y="48"
                    fill="#64748b"
                    fontSize="11"
                    fontWeight="600"
                  >
                    Avg {cohortAvgPct}%
                  </text>
                </>
              )}

              {/* Student Marker Pin */}
              <line
                x1={studentX}
                y1="14"
                x2={studentX}
                y2={chartBaseY}
                stroke="#e56b55"
                strokeWidth="2.5"
              />
              <circle
                cx={studentX}
                cy={studentCurveY}
                r="7"
                fill="#e56b55"
                stroke="#ffffff"
                strokeWidth="2.5"
              />

              {/* X-Axis Labels */}
              {[0, 20, 40, 60, 80, 100].map((tick) => (
                <text
                  key={tick}
                  x={tick === 0 ? 4 : tick === 100 ? chartW - 28 : (tick / 100) * chartW - 10}
                  y="168"
                  fill="currentColor"
                  className="text-slate-400 dark:text-slate-500"
                  fontSize="10"
                  fontWeight="600"
                >
                  {tick}%
                </text>
              ))}
            </svg>

            {/* Comparison KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 pt-4 border-t border-[#dfe8e4] dark:border-[#1e352e] tabular-nums">
              <div className="bg-white dark:bg-[#13221d] rounded-2xl p-3 border border-[#dfe8e4] dark:border-[#1e352e]">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Your Score
                </div>
                <div className="text-lg font-bold text-[#154c3c] dark:text-[#34d399]">
                  {studentPct}%
                </div>
              </div>
              <div className="bg-white dark:bg-[#13221d] rounded-2xl p-3 border border-[#dfe8e4] dark:border-[#1e352e]">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Class Average
                </div>
                <div className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                  {cohortAvgPct !== null ? `${cohortAvgPct}%` : "—"}
                </div>
              </div>
              <div className="bg-white dark:bg-[#13221d] rounded-2xl p-3 border border-[#dfe8e4] dark:border-[#1e352e]">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Pass Threshold
                </div>
                <div className="text-lg font-bold text-amber-600 dark:text-[#f5b82e]">
                  {PASS_THRESHOLD_PCT}%
                </div>
              </div>
              <div className="bg-white dark:bg-[#13221d] rounded-2xl p-3 border border-[#dfe8e4] dark:border-[#1e352e]">
                <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  Cohort Highest
                </div>
                <div className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                  {cohortHighPct !== null ? `${cohortHighPct}%` : "—"}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Question Performance Breakdown Summary + Segmented Strip */}
        <section className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 tabular-nums">
            <div className="bg-white dark:bg-[#13221d] rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] p-4 shadow-sm flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] flex items-center justify-center">
                <FileCheck className="w-5 h-5" />
              </div>
              <div>
                <div className="text-xl font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                  {resultData.total_questions}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Total Questions</div>
              </div>
            </div>

            <div className="bg-white dark:bg-[#13221d] rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] p-4 shadow-sm flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-100/80 dark:bg-emerald-900/30 text-emerald-700 dark:text-[#34d399] flex items-center justify-center">
                <CheckCircle className="w-5 h-5" />
              </div>
              <div>
                <div className="text-xl font-bold text-emerald-700 dark:text-[#34d399]">
                  {resultData.correct_questions}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Correct / Partial</div>
              </div>
            </div>

            <div className="bg-white dark:bg-[#13221d] rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] p-4 shadow-sm flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#e56b55]/15 text-[#e56b55] flex items-center justify-center">
                <XCircle className="w-5 h-5" />
              </div>
              <div>
                <div className="text-xl font-bold text-[#e56b55]">
                  {resultData.incorrect_questions}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Incorrect</div>
              </div>
            </div>

            <div className="bg-white dark:bg-[#13221d] rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] p-4 shadow-sm flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#f5b82e]/15 text-amber-700 dark:text-[#f5b82e] flex items-center justify-center">
                <HelpCircle className="w-5 h-5" />
              </div>
              <div>
                <div className="text-xl font-bold text-slate-700 dark:text-slate-200">
                  {resultData.unanswered_questions}
                </div>
                <div className="text-xs text-slate-500 dark:text-slate-400">Unanswered</div>
              </div>
            </div>
          </div>

          {/* Segmented Question-Analysis Strip */}
          <div className="bg-white dark:bg-[#13221d] rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-300 mb-2">
              <span>Question Accuracy Distribution</span>
              <span className="tabular-nums">
                {fullCorrectCount} Full • {partialCount} Partial • {incorrectCount} Incorrect •{" "}
                {unansweredCount} Skipped
              </span>
            </div>
            <div className="h-3 w-full rounded-full overflow-hidden bg-[#eef3f1] dark:bg-[#09120f] flex">
              {fullCorrectCount > 0 && (
                <div
                  style={{ width: `${(fullCorrectCount / totalQ) * 100}%` }}
                  className="bg-[#154c3c] dark:bg-[#34d399] transition-all"
                  title={`Correct: ${fullCorrectCount}`}
                />
              )}
              {partialCount > 0 && (
                <div
                  style={{ width: `${(partialCount / totalQ) * 100}%` }}
                  className="bg-[#f5b82e] transition-all"
                  title={`Partially Correct: ${partialCount}`}
                />
              )}
              {incorrectCount > 0 && (
                <div
                  style={{ width: `${(incorrectCount / totalQ) * 100}%` }}
                  className="bg-[#e56b55] transition-all"
                  title={`Incorrect: ${incorrectCount}`}
                />
              )}
              {unansweredCount > 0 && (
                <div
                  style={{ width: `${(unansweredCount / totalQ) * 100}%` }}
                  className="bg-slate-300 dark:bg-slate-700 transition-all"
                  title={`Unanswered: ${unansweredCount}`}
                />
              )}
            </div>
          </div>
        </section>

        {/* Detailed Questions List */}
        <section className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 sm:p-8 shadow-sm">
          <h2 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-6">
            Question-by-Question Assessment
          </h2>

          <div className="space-y-4">
            {questionsList.map((q: any) => {
              const isCorrect = q.status === "correct";
              const isPartial = q.status === "partially_correct";
              const isIncorrect = q.status === "incorrect";
              const objective = isObjectiveType(q.question_type);

              return (
                <div
                  key={q.question_id}
                  className="p-5 rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] bg-[#f7faf9]/60 dark:bg-[#09120f]/50 hover:border-[#154c3c]/40 dark:hover:border-[#34d399]/40 transition"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-[#dfe8e4] dark:border-[#1e352e] gap-2 mb-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold px-2.5 py-0.5 rounded-full bg-[#154c3c] dark:bg-[#1e6b54] text-white tabular-nums">
                        Q{q.sequence}
                      </span>
                      <span className="text-xs px-2.5 py-0.5 rounded-full bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] text-slate-700 dark:text-slate-200 font-semibold">
                        {formatQuestionTypeLabel(q.question_type)}
                      </span>
                      <span
                        className={`text-[11px] px-2.5 py-0.5 rounded-full font-semibold inline-flex items-center gap-1 ${
                          objective
                            ? "bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399]"
                            : "bg-[#f5b82e]/15 text-amber-800 dark:text-[#f5b82e]"
                        }`}
                      >
                        <Sparkles className="w-3 h-3" />
                        {objective ? "Objective Auto-Graded" : "Examiner / AI-OCR Evaluated"}
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      <span
                        className={`text-xs font-bold px-3 py-0.5 rounded-full ${
                          isCorrect
                            ? "bg-[#e3f1ec] dark:bg-[#1e6b54]/40 text-[#154c3c] dark:text-[#34d399]"
                            : isPartial
                            ? "bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e]"
                            : isIncorrect
                            ? "bg-[#e56b55]/15 text-[#c84b36] dark:text-[#ff9c8a]"
                            : "bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {isCorrect
                          ? "Correct"
                          : isPartial
                          ? "Partially Correct"
                          : isIncorrect
                          ? "Incorrect"
                          : "Unanswered"}
                      </span>

                      <span className="text-sm font-bold text-[#0f241d] dark:text-[#eaf4f0] tabular-nums">
                        {q.marks_awarded} / {q.max_marks} pts
                      </span>
                    </div>
                  </div>

                  <p className="text-sm font-medium text-[#0f241d] dark:text-[#eaf4f0] mb-3 leading-relaxed">
                    {q.question_text}
                  </p>

                  {q.feedback && (
                    <div className="p-3.5 rounded-xl bg-white dark:bg-[#13221d] text-xs text-slate-700 dark:text-slate-200 border border-[#dfe8e4] dark:border-[#1e352e] flex items-start gap-2.5">
                      <MessageSquareText className="w-4 h-4 text-[#154c3c] dark:text-[#34d399] flex-shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold text-[#154c3c] dark:text-[#34d399] uppercase tracking-wider text-[10px] block mb-0.5">
                          Examiner Feedback
                        </span>
                        <p className="leading-relaxed whitespace-pre-wrap">{q.feedback}</p>
                      </div>
                    </div>
                  )}

                  {/* Time Spent & Re-evaluation Appeal */}
                  {(() => {
                    const existingAppeal = reevaluations.find((r) => r.question_id === q.question_id);
                    const isDrafting = appealDraftQid === q.question_id;
                    return (
                      <div className="mt-3 pt-3 border-t border-[#dfe8e4] dark:border-[#1e352e] flex flex-col gap-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                            {q.time_spent_seconds > 0
                              ? `Time spent: ${q.time_spent_seconds}s`
                              : "Published official grade"}
                          </span>

                          {user?.role === "student" && !existingAppeal && !isDrafting && (
                            <button
                              type="button"
                              onClick={() => {
                                setAppealDraftQid(q.question_id);
                                setAppealReason("");
                                setAppealMessage(null);
                              }}
                              className="px-3 py-1 rounded-full border border-[#dfe8e4] dark:border-[#1e352e] bg-white dark:bg-[#13221d] text-[#154c3c] dark:text-[#34d399] font-semibold hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] transition"
                            >
                              Request Re-evaluation
                            </button>
                          )}
                        </div>

                        {existingAppeal && (
                          <div className="p-3 rounded-xl bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                                Re-evaluation Request
                              </span>
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                  existingAppeal.status === "approved"
                                    ? "bg-[#e3f1ec] text-[#154c3c] dark:bg-[#1e6b54]/40 dark:text-[#34d399]"
                                    : existingAppeal.status === "rejected"
                                    ? "bg-[#e56b55]/15 text-[#c84b36] dark:text-[#ffb4a6]"
                                    : "bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e]"
                                }`}
                              >
                                {existingAppeal.status}
                              </span>
                            </div>
                            <p className="text-slate-600 dark:text-slate-300">
                              <strong>Reason:</strong> {existingAppeal.reason}
                            </p>
                            {existingAppeal.resolution_notes && (
                              <p className="text-slate-600 dark:text-slate-300">
                                <strong>Examiner Resolution:</strong> {existingAppeal.resolution_notes}
                              </p>
                            )}
                          </div>
                        )}

                        {isDrafting && (
                          <div className="p-3 rounded-xl bg-white dark:bg-[#13221d] border border-[#154c3c]/30 space-y-2">
                            <textarea
                              rows={2}
                              value={appealReason}
                              onChange={(e) => setAppealReason(e.target.value)}
                              placeholder="Explain why you are requesting a re-evaluation for this question..."
                              className="w-full p-2.5 rounded-xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] text-xs outline-none focus:ring-1 focus:ring-[#154c3c]"
                            />
                            {appealMessage && (
                              <p className="text-[11px] text-[#e56b55] font-semibold">{appealMessage}</p>
                            )}
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setAppealDraftQid(null)}
                                className="px-3 py-1 rounded-full border border-[#dfe8e4] dark:border-[#1e352e] text-slate-600 dark:text-slate-300 font-semibold"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={appealSubmitting || appealReason.trim().length < 3}
                                onClick={async () => {
                                  try {
                                    setAppealSubmitting(true);
                                    setAppealMessage(null);
                                    const created = await api.submitReevaluationRequest(
                                      examId,
                                      resultData.session_id,
                                      { question_id: q.question_id, reason: appealReason.trim() }
                                    );
                                    setReevaluations((prev) => [created, ...prev]);
                                    setAppealDraftQid(null);
                                  } catch (err: any) {
                                    setAppealMessage(err.message || "Failed to submit appeal");
                                  } finally {
                                    setAppealSubmitting(false);
                                  }
                                }}
                                className="px-4 py-1 rounded-full bg-[#154c3c] dark:bg-[#1e6b54] text-white font-semibold disabled:opacity-50"
                              >
                                {appealSubmitting ? "Submitting..." : "Submit Appeal"}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              );
            })}
          </div>
        </section>

        {/* Grade Audit History (visible once published) */}
        {auditTrail.length > 0 && (
          <section className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 sm:p-8 shadow-sm">
            <h2 className="text-base font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-4">
              Grade Audit Trail
            </h2>
            <div className="space-y-2 text-xs">
              {auditTrail.map((entry) => (
                <div
                  key={entry.id}
                  className="p-3 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div>
                    <span className="font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                      Question #{entry.question_id}
                    </span>{" "}
                    • <span className="capitalize">{entry.action.replace(/_/g, " ")}</span> by{" "}
                    <strong>{entry.actor_name}</strong>
                    {entry.reason && (
                      <span className="text-slate-500 dark:text-slate-400"> — {entry.reason}</span>
                    )}
                  </div>
                  <div className="tabular-nums text-slate-600 dark:text-slate-300 flex items-center gap-3">
                    <span>
                      {entry.old_marks !== null ? entry.old_marks : "—"} →{" "}
                      <strong className="text-[#154c3c] dark:text-[#34d399]">{entry.new_marks}</strong>
                    </span>
                    <span className="text-[11px] text-slate-400">
                      {formatISTDateTime(entry.created_at, { includeSeconds: true })}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
