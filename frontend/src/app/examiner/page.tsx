"use client";

import React, { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { Navbar } from "@/components/Navbar";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import {
  formatISTDateTime,
  parseISTDateTimeLocalToISO,
  toISTDateTimeLocal,
} from "@/lib/date";
import {
  PlusCircle,
  CheckCircle,
  Sparkles,
  ShieldAlert,
  Loader2,
  Check,
  Image as ImageIcon,
  Square,
  MessageSquarePlus,
  Undo2,
  Trash2,
  Layers,
  Send,
  AlertTriangle,
  SlidersHorizontal,
  X,
  BarChart3,
  ExternalLink,
  Columns2,
  History,
  Scale,
  Clock,
  Lock,
} from "lucide-react";

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

type AnnotationBoxColor = "amber" | "emerald" | "coral";

interface HighlightBox {
  id: string;
  xPct: number;
  yPct: number;
  wPct: number;
  hPct: number;
  color: AnnotationBoxColor;
}

interface CommentPin {
  id: string;
  xPct: number;
  yPct: number;
  text: string;
}

interface ItemAnnotationState {
  boxes: HighlightBox[];
  pins: CommentPin[];
  history: Array<{ type: "box" | "pin"; id: string }>;
}

interface RubricScores {
  concept: number;
  methodology: number;
  completeness: number;
}

function getItemKey(item: { session_id: number; question_id: number }): string {
  return `${item.session_id}_${item.question_id}`;
}

function resolveUploadUrl(rawPath?: string | null): string | null {
  if (!rawPath) return null;
  if (rawPath.startsWith("http://") || rawPath.startsWith("https://") || rawPath.startsWith("data:")) {
    return rawPath;
  }
  const normalized = rawPath.replace(/\\/g, "/");
  const uploadsIdx = normalized.lastIndexOf("/uploads/");
  if (uploadsIdx >= 0) {
    return `${API_BASE_URL}${normalized.slice(uploadsIdx)}`;
  }
  if (normalized.startsWith("/")) {
    return `${API_BASE_URL}${normalized}`;
  }
  return `${API_BASE_URL}/${normalized}`;
}

function getDefaultRubric(maxMarks: number, initialTotal: number): RubricScores {
  const safeMax = Math.max(0.5, maxMarks || 1);
  const clamped = Math.min(safeMax, Math.max(0, initialTotal));
  const ratio = clamped / safeMax;
  const conceptMax = Number((safeMax * 0.4).toFixed(2));
  const methodMax = Number((safeMax * 0.35).toFixed(2));
  const completeMax = Number((safeMax - conceptMax - methodMax).toFixed(2));
  return {
    concept: Number((conceptMax * ratio).toFixed(2)),
    methodology: Number((methodMax * ratio).toFixed(2)),
    completeness: Number((completeMax * ratio).toFixed(2)),
  };
}

function serializeAnnotationFeedback(
  baseFeedback: string,
  annotations: ItemAnnotationState | undefined,
  extractedText?: string | null
): string {
  const cleanBase = (baseFeedback || "").trim();
  const boxes = annotations?.boxes || [];
  const pins = annotations?.pins || [];

  if (boxes.length === 0 && pins.length === 0) {
    return cleanBase;
  }

  const annotationPayload = {
    highlights: boxes.map((b) => ({
      color: b.color,
      x: Math.round(b.xPct),
      y: Math.round(b.yPct),
      w: Math.round(b.wPct),
      h: Math.round(b.hPct),
    })),
    pins: pins.map((p, idx) => ({
      pin: idx + 1,
      x: Math.round(p.xPct),
      y: Math.round(p.yPct),
      note: p.text || "(No note)",
    })),
    ocr_excerpt: extractedText ? extractedText.slice(0, 120) : undefined,
  };

  const pinSummary = pins
    .map((p, i) => `#${i + 1}: ${p.text.trim() || "Marked region"}`)
    .join("; ");
  const summaryLine = `[Image Annotations: ${boxes.length} highlight(s), ${pins.length} pin(s)${
    pinSummary ? ` — ${pinSummary}` : ""
  } | Data: ${JSON.stringify(annotationPayload)}]`;

  // Replace previous serialized annotation block if re-saved
  const stripped = cleanBase.replace(/\n*\[Image Annotations:[\s\S]*\]$/m, "").trim();
  return stripped ? `${stripped}\n\n${summaryLine}` : summaryLine;
}

function ImageAnnotationViewer({
  item,
  annotations,
  onChange,
}: {
  item: any;
  annotations: ItemAnnotationState;
  onChange: (next: ItemAnnotationState) => void;
}) {
  const [tool, setTool] = useState<"box" | "pin">("box");
  const [boxColor, setBoxColor] = useState<AnnotationBoxColor>("amber");
  const [imgLoadFailed, setImgLoadFailed] = useState(false);
  const [draftBox, setDraftBox] = useState<{
    startX: number;
    startY: number;
    currX: number;
    currY: number;
  } | null>(null);

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const imgUrl = resolveUploadUrl(item.image_path || item.thumbnail_path);

  useEffect(() => {
    setImgLoadFailed(false);
  }, [item.session_id, item.question_id, imgUrl]);

  const getRelativePct = (clientX: number, clientY: number) => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { xPct: 0, yPct: 0 };
    const xPct = Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100));
    const yPct = Math.min(100, Math.max(0, ((clientY - rect.top) / rect.height) * 100));
    return { xPct, yPct };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("[data-pin-control='true']")) return;
    const { xPct, yPct } = getRelativePct(e.clientX, e.clientY);

    if (tool === "pin") {
      const id = `pin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const newPin: CommentPin = { id, xPct, yPct, text: "" };
      onChange({
        boxes: annotations.boxes,
        pins: [...annotations.pins, newPin],
        history: [...annotations.history, { type: "pin", id }],
      });
      return;
    }

    setDraftBox({ startX: xPct, startY: yPct, currX: xPct, currY: yPct });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!draftBox || tool !== "box") return;
    const { xPct, yPct } = getRelativePct(e.clientX, e.clientY);
    setDraftBox({ ...draftBox, currX: xPct, currY: yPct });
  };

  const handleMouseUp = () => {
    if (!draftBox || tool !== "box") return;
    const xPct = Math.min(draftBox.startX, draftBox.currX);
    const yPct = Math.min(draftBox.startY, draftBox.currY);
    const wPct = Math.abs(draftBox.currX - draftBox.startX);
    const hPct = Math.abs(draftBox.currY - draftBox.startY);
    setDraftBox(null);

    if (wPct < 2 || hPct < 2) return;
    const id = `box_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const newBox: HighlightBox = { id, xPct, yPct, wPct, hPct, color: boxColor };
    onChange({
      boxes: [...annotations.boxes, newBox],
      pins: annotations.pins,
      history: [...annotations.history, { type: "box", id }],
    });
  };

  const handleUndo = () => {
    if (annotations.history.length === 0) return;
    const last = annotations.history[annotations.history.length - 1];
    onChange({
      boxes: last.type === "box" ? annotations.boxes.filter((b) => b.id !== last.id) : annotations.boxes,
      pins: last.type === "pin" ? annotations.pins.filter((p) => p.id !== last.id) : annotations.pins,
      history: annotations.history.slice(0, -1),
    });
  };

  const handleClear = () => {
    onChange({ boxes: [], pins: [], history: [] });
  };

  const updatePinText = (id: string, text: string) => {
    onChange({
      ...annotations,
      pins: annotations.pins.map((p) => (p.id === id ? { ...p, text } : p)),
    });
  };

  const boxColorClasses: Record<AnnotationBoxColor, string> = {
    amber: "bg-[#f5b82e]/30 border-[#f5b82e]",
    emerald: "bg-[#34d399]/30 border-[#154c3c] dark:border-[#34d399]",
    coral: "bg-[#e56b55]/30 border-[#e56b55]",
  };

  return (
    <div className="space-y-3">
      {/* Annotation Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setTool("box")}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition ${
              tool === "box"
                ? "bg-[#154c3c] dark:bg-[#1e6b54] text-white shadow-sm"
                : "bg-white dark:bg-[#13221d] text-slate-600 dark:text-slate-300 border border-[#dfe8e4] dark:border-[#1e352e]"
            }`}
          >
            <Square className="w-3.5 h-3.5" />
            Highlight Box
          </button>
          <button
            type="button"
            onClick={() => setTool("pin")}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 transition ${
              tool === "pin"
                ? "bg-[#154c3c] dark:bg-[#1e6b54] text-white shadow-sm"
                : "bg-white dark:bg-[#13221d] text-slate-600 dark:text-slate-300 border border-[#dfe8e4] dark:border-[#1e352e]"
            }`}
          >
            <MessageSquarePlus className="w-3.5 h-3.5" />
            Comment Pin
          </button>

          {tool === "box" && (
            <div className="flex items-center gap-1 ml-1 pl-2 border-l border-[#dfe8e4] dark:border-[#1e352e]">
              {(["amber", "emerald", "coral"] as AnnotationBoxColor[]).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setBoxColor(c)}
                  title={`Highlight color: ${c}`}
                  className={`w-5 h-5 rounded-full border-2 transition ${
                    c === "amber"
                      ? "bg-[#f5b82e]"
                      : c === "emerald"
                      ? "bg-[#34d399]"
                      : "bg-[#e56b55]"
                  } ${
                    boxColor === c
                      ? "border-[#0f241d] dark:border-white scale-110"
                      : "border-transparent opacity-70 hover:opacity-100"
                  }`}
                />
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleUndo}
            disabled={annotations.history.length === 0}
            className="px-3 py-1.5 rounded-full text-xs font-semibold bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] text-slate-600 dark:text-slate-300 hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] disabled:opacity-40 inline-flex items-center gap-1 transition"
          >
            <Undo2 className="w-3.5 h-3.5" />
            Undo
          </button>
          <button
            type="button"
            onClick={handleClear}
            disabled={annotations.boxes.length === 0 && annotations.pins.length === 0}
            className="px-3 py-1.5 rounded-full text-xs font-semibold bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] text-[#e56b55] hover:bg-[#e56b55]/10 disabled:opacity-40 inline-flex items-center gap-1 transition"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear
          </button>
        </div>
      </div>

      {/* Interactive Image Canvas */}
      <div
        ref={surfaceRef}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => draftBox && handleMouseUp()}
        className={`relative rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] bg-white dark:bg-[#09120f] overflow-hidden select-none min-h-[240px] flex items-center justify-center ${
          tool === "box" ? "cursor-crosshair" : "cursor-cell"
        }`}
      >
        {imgUrl && !imgLoadFailed ? (
          <img
            src={imgUrl}
            alt="Candidate handwritten answer"
            draggable={false}
            onError={() => setImgLoadFailed(true)}
            className="w-full max-h-[420px] object-contain pointer-events-none"
          />
        ) : (
          <div className="w-full p-6 text-left space-y-3 bg-[#f7faf9] dark:bg-[#0f1c17] min-h-[240px]">
            <div className="flex items-center gap-2.5 text-xs font-bold text-[#154c3c] dark:text-[#34d399]">
              <ImageIcon className="w-5 h-5" />
              <span>Handwritten Answer Sheet (Interactive Annotation Surface)</span>
            </div>
            <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 break-all">
              File: {item.image_path || item.thumbnail_path}
            </p>
            {item.extracted_text ? (
              <div className="p-3.5 rounded-xl bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap leading-relaxed">
                {item.extracted_text}
              </div>
            ) : (
              <p className="text-xs text-slate-500 dark:text-slate-400 italic">
                Drag to draw highlight boxes or click to place numbered comment pins anywhere on this sheet.
              </p>
            )}
          </div>
        )}

        {/* Saved Highlight Boxes */}
        {annotations.boxes.map((box) => (
          <div
            key={box.id}
            style={{
              left: `${box.xPct}%`,
              top: `${box.yPct}%`,
              width: `${box.wPct}%`,
              height: `${box.hPct}%`,
            }}
            className={`absolute border-2 rounded-md pointer-events-none ${boxColorClasses[box.color]}`}
          />
        ))}

        {/* In-progress Drag Box */}
        {draftBox && (
          <div
            style={{
              left: `${Math.min(draftBox.startX, draftBox.currX)}%`,
              top: `${Math.min(draftBox.startY, draftBox.currY)}%`,
              width: `${Math.abs(draftBox.currX - draftBox.startX)}%`,
              height: `${Math.abs(draftBox.currY - draftBox.startY)}%`,
            }}
            className={`absolute border-2 border-dashed rounded-md pointer-events-none ${boxColorClasses[boxColor]}`}
          />
        )}

        {/* Numbered Comment Pins */}
        {annotations.pins.map((pin, idx) => (
          <div
            key={pin.id}
            data-pin-control="true"
            style={{ left: `${pin.xPct}%`, top: `${pin.yPct}%` }}
            className="absolute -translate-x-1/2 -translate-y-1/2 z-10"
            title={pin.text || `Comment Pin #${idx + 1}`}
          >
            <div className="w-6 h-6 rounded-full bg-[#154c3c] dark:bg-[#34d399] text-white dark:text-[#09120f] text-[11px] font-bold flex items-center justify-center shadow-md border-2 border-white dark:border-[#09120f]">
              {idx + 1}
            </div>
          </div>
        ))}
      </div>

      {/* Editable Comment Pins List */}
      {annotations.pins.length > 0 && (
        <div className="space-y-2 p-3 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Comment Pins ({annotations.pins.length})
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {annotations.pins.map((pin, idx) => (
              <div key={pin.id} className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-full bg-[#154c3c] dark:bg-[#34d399] text-white dark:text-[#09120f] text-[10px] font-bold flex items-center justify-center flex-shrink-0">
                  {idx + 1}
                </span>
                <input
                  type="text"
                  value={pin.text}
                  onChange={(e) => updatePinText(pin.id, e.target.value)}
                  placeholder={`Note for pin #${idx + 1}...`}
                  className="flex-1 px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] text-xs text-[#0f241d] dark:text-[#eaf4f0] outline-none focus:ring-1 focus:ring-[#154c3c]"
                />
              </div>
            ))}
          </div>
        </div>
      )}

      {item.extracted_text && (
        <div className="text-xs text-slate-700 dark:text-slate-200 bg-[#f5b82e]/15 p-3 rounded-2xl border border-[#f5b82e]/40">
          <strong className="text-amber-900 dark:text-[#f5b82e]">Extracted OCR Text:</strong>{" "}
          {item.extracted_text}
        </div>
      )}
    </div>
  );
}

export default function ExaminerPortalPage() {
  const { user, isLoading: authLoading } = useAuth();
  const router = useRouter();

  const [activeTab, setActiveTab] = useState<
    "exams" | "create_exam" | "questions" | "create_question" | "grading" | "proctoring" | "analytics"
  >("exams");
  const [exams, setExams] = useState<any[]>([]);
  const [questions, setQuestions] = useState<any[]>([]);
  const [gradingQueue, setGradingQueue] = useState<any[]>([]);
  const [proctorSessions, setProctorSessions] = useState<any[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  // Forms State
  const [examForm, setExamForm] = useState(() => ({
    title: "",
    subject: "Computer Science",
    duration: 60,
    total_questions: 2,
    start_time: toISTDateTimeLocal(),
    end_time: toISTDateTimeLocal(Date.now() + 86400000 * 7),
    randomize_questions: false,
    enable_negative_marking: true,
    enable_partial_marking: true,
    is_published: true,
    proctoring_settings: {
      webcam_required: true,
      clipboard_guard_enabled: true,
      audio_monitoring_enabled: true,
      max_warnings_per_activity: 3,
    },
  }));

  const [questionForm, setQuestionForm] = useState({
    subject: "Computer Science",
    question_text: "",
    question_type: "mcq",
    difficulty: "medium",
    marks: 4.0,
    negative_marks: 1.0,
    model_answer: "",
    options: [
      { option_text: "", is_correct: true },
      { option_text: "", is_correct: false },
    ],
  });

  // Grading State (keyed by `${session_id}_${question_id}`)
  const [selectedQuestionGroupId, setSelectedQuestionGroupId] = useState<number | null>(null);
  const [gradingMarks, setGradingMarks] = useState<Record<string, number>>({});
  const [rubricScores, setRubricScores] = useState<Record<string, RubricScores>>({});
  const [gradingFeedback, setGradingFeedback] = useState<Record<string, string>>({});
  const [gradingReasons, setGradingReasons] = useState<Record<string, string>>({});
  const [itemAnnotations, setItemAnnotations] = useState<Record<string, ItemAnnotationState>>({});
  const [sideBySideMode, setSideBySideMode] = useState<boolean>(false);
  const [highlightedGradingKey, setHighlightedGradingKey] = useState<string | null>(null);
  const [isSubmittingGrade, setIsSubmittingGrade] = useState<string | null>(null);
  const [isBulkSubmitting, setIsBulkSubmitting] = useState(false);
  const [bulkStatusBanner, setBulkStatusBanner] = useState<{
    tone: "mint" | "amber" | "coral";
    message: string;
  } | null>(null);

  // Proctoring Timeline & Human Review State
  const [inspectedSessionId, setInspectedSessionId] = useState<number | null>(null);
  const [proctorSummary, setProctorSummary] = useState<any | null>(null);
  const [loadingProctorSummary, setLoadingProctorSummary] = useState(false);
  const [reviewStatusInput, setReviewStatusInput] = useState<string>("pending_review");
  const [reviewNotesInput, setReviewNotesInput] = useState<string>("");
  const [savingProctorReview, setSavingProctorReview] = useState(false);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);

  // Analytics, Re-evaluation Appeals & Audit Trail State
  const [examAnalytics, setExamAnalytics] = useState<any | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [reevaluationQueue, setReevaluationQueue] = useState<any[]>([]);
  const [appealResolution, setAppealResolution] = useState<
    Record<number, { new_marks: string; new_feedback: string; resolution_notes: string }>
  >({});
  const [resolvingAppealId, setResolvingAppealId] = useState<number | null>(null);
  const [auditSessionId, setAuditSessionId] = useState<number | null>(null);
  const [gradeAuditLogs, setGradeAuditLogs] = useState<any[]>([]);
  const [loadingAuditLogs, setLoadingAuditLogs] = useState(false);

  // Publish Confirmation Modal State
  const [publishConfirmExam, setPublishConfirmExam] = useState<any | null>(null);
  const [isPublishingResults, setIsPublishingResults] = useState(false);

  useEffect(() => {
    if (!authLoading) {
      if (!user) {
        router.push("/login");
      } else if (user.role === "student") {
        router.push("/student");
      } else {
        loadData();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, authLoading, router]);

  const loadData = async () => {
    try {
      setLoading(true);
      const [examsData, questionsData, queueData] = await Promise.all([
        api.getExams().catch(() => []),
        api.getQuestions().catch(() => []),
        api.getGradingQueue().catch(() => []),
      ]);

      setExams(examsData || []);
      setQuestions(questionsData || []);
      setGradingQueue(queueData || []);

      if (examsData && examsData.length > 0 && !selectedExamId) {
        setSelectedExamId(examsData[0].id);
        loadProctorSessions(examsData[0].id);
        loadAnalyticsAndAppeals(examsData[0].id);
      }
    } catch (err) {
      console.error("Failed to load examiner data", err);
    } finally {
      setLoading(false);
    }
  };

  const loadProctorSessions = async (examId: number) => {
    try {
      const data = await api.listExamProctorSessions(examId);
      setProctorSessions(data || []);
      if (data && data.length > 0 && !auditSessionId) {
        loadSessionAuditTrail(data[0].session_id);
      }
    } catch {
      setProctorSessions([]);
    }
  };

  const loadAnalyticsAndAppeals = async (examId: number) => {
    try {
      setLoadingAnalytics(true);
      const [analyticsRes, appealsRes] = await Promise.all([
        api.getExamAnalytics(examId).catch(() => null),
        api.getReevaluationQueue({ exam_id: examId }).catch(() => []),
      ]);
      setExamAnalytics(analyticsRes);
      setReevaluationQueue(appealsRes || []);
    } finally {
      setLoadingAnalytics(false);
    }
  };

  const loadSessionAuditTrail = async (sessionId: number) => {
    try {
      setAuditSessionId(sessionId);
      setLoadingAuditLogs(true);
      const logs = await api.getGradeAuditTrail(sessionId);
      setGradeAuditLogs(logs || []);
    } catch {
      setGradeAuditLogs([]);
    } finally {
      setLoadingAuditLogs(false);
    }
  };

  const inspectProctorSession = async (examId: number, sessionId: number) => {
    try {
      setInspectedSessionId(sessionId);
      setJumpNotice(null);
      setLoadingProctorSummary(true);
      const summary = await api.getProctorSummary(examId, sessionId);
      setProctorSummary(summary);
      setReviewStatusInput(summary?.proctor_review_status || "pending_review");
      setReviewNotesInput(summary?.proctor_review_notes || "");
    } catch {
      setProctorSummary(null);
    } finally {
      setLoadingProctorSummary(false);
    }
  };

  const handleSaveProctorReview = async () => {
    if (!selectedExamId || !inspectedSessionId) return;
    try {
      setSavingProctorReview(true);
      const res = await api.reviewProctorSession(selectedExamId, inspectedSessionId, {
        review_status: reviewStatusInput,
        review_notes: reviewNotesInput,
      });
      setProctorSummary((prev: any) => (prev ? { ...prev, ...res } : prev));
      await loadProctorSessions(selectedExamId);
    } catch (err: any) {
      alert(err.message || "Failed to save proctor review");
    } finally {
      setSavingProctorReview(false);
    }
  };

  const handleJumpToQuestion = (sessionId: number, questionId: number) => {
    const key = `${sessionId}_${questionId}`;
    const inQueue = gradingQueue.some(
      (item) => item.session_id === sessionId && item.question_id === questionId
    );
    if (inQueue) {
      setSelectedQuestionGroupId(questionId);
      setHighlightedGradingKey(key);
      setActiveTab("grading");
      setBulkStatusBanner({
        tone: "amber",
        message: `Jumped from Integrity Timeline to Session #${sessionId}, Question #${questionId}.`,
      });
    } else {
      setJumpNotice(
        `Question #${questionId} in Session #${sessionId} is an objective/auto-graded item (not in the subjective grading queue). Check Analytics or Session Audit Trail.`
      );
      loadSessionAuditTrail(sessionId);
    }
  };

  const handleUnpublishResults = async (examId: number) => {
    try {
      await api.unpublishExamResults(examId);
      await loadData();
      await loadAnalyticsAndAppeals(examId);
    } catch (err: any) {
      alert(err.message || "Failed to unpublish results");
    }
  };

  const handleResolveAppeal = async (req: any, action: "approve" | "reject") => {
    const draft = appealResolution[req.id] || {
      new_marks: String(req.current_marks ?? 0),
      new_feedback: "",
      resolution_notes: action === "approve" ? "Marks adjusted on re-evaluation" : "Original grade upheld",
    };
    const notes = (draft.resolution_notes || "").trim();
    if (notes.length < 2) {
      alert("Please enter resolution notes before resolving this appeal.");
      return;
    }

    try {
      setResolvingAppealId(req.id);
      const parsedMarks = Number(draft.new_marks);
      await api.resolveReevaluationRequest(req.id, {
        action,
        new_marks:
          action === "approve" && Number.isFinite(parsedMarks) ? parsedMarks : undefined,
        new_feedback: draft.new_feedback?.trim() ? draft.new_feedback.trim() : undefined,
        resolution_notes: notes,
      });
      if (selectedExamId) {
        await loadAnalyticsAndAppeals(selectedExamId);
      }
      await loadSessionAuditTrail(req.session_id);
      const updatedQueue = await api.getGradingQueue();
      setGradingQueue(updatedQueue || []);
    } catch (err: any) {
      alert(err.message || "Failed to resolve re-evaluation appeal");
    } finally {
      setResolvingAppealId(null);
    }
  };

  // Group gradingQueue by question_id for Question-Grouped Review Mode
  const groupedQuestions = useMemo(() => {
    const map = new Map<
      number,
      {
        question_id: number;
        exam_id: number;
        exam_title: string;
        question_text: string;
        question_type: string;
        max_marks: number;
        model_answer: string | null;
        items: any[];
      }
    >();

    for (const item of gradingQueue) {
      if (!map.has(item.question_id)) {
        map.set(item.question_id, {
          question_id: item.question_id,
          exam_id: item.exam_id,
          exam_title: item.exam_title,
          question_text: item.question_text,
          question_type: item.question_type,
          max_marks: item.max_marks,
          model_answer: item.model_answer || null,
          items: [],
        });
      }
      map.get(item.question_id)!.items.push(item);
    }
    return Array.from(map.values());
  }, [gradingQueue]);

  useEffect(() => {
    if (groupedQuestions.length === 0) {
      setSelectedQuestionGroupId(null);
      return;
    }
    const stillExists = groupedQuestions.some(
      (g) => g.question_id === selectedQuestionGroupId
    );
    if (!stillExists) {
      setSelectedQuestionGroupId(groupedQuestions[0].question_id);
    }
  }, [groupedQuestions, selectedQuestionGroupId]);

  const activeQuestionGroup = useMemo(
    () => groupedQuestions.find((g) => g.question_id === selectedQuestionGroupId) || null,
    [groupedQuestions, selectedQuestionGroupId]
  );

  // Exam Creation
  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        ...examForm,
        start_time: parseISTDateTimeLocalToISO(examForm.start_time),
        end_time: parseISTDateTimeLocalToISO(examForm.end_time),
      };
      const created = await api.createExam(payload);

      const subjectQuestions = questions.filter(
        (q) => q.subject.toLowerCase() === examForm.subject.toLowerCase()
      );
      if (subjectQuestions.length > 0) {
        await api.configureExamQuestions(created.id, {
          question_ids: subjectQuestions.map((q) => q.id),
        });
      }

      alert("Examination created successfully!");
      setActiveTab("exams");
      loadData();
    } catch (err: any) {
      alert(err.message || "Failed to create exam");
    }
  };

  // Question Creation
  const handleCreateQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const isMcq =
        questionForm.question_type === "mcq" ||
        questionForm.question_type === "multi_select";
      const payload: any = {
        subject: questionForm.subject,
        question_text: questionForm.question_text,
        question_type: questionForm.question_type,
        difficulty: questionForm.difficulty,
        marks: Number(questionForm.marks),
        negative_marks: Number(questionForm.negative_marks),
        model_answer: questionForm.model_answer || null,
      };

      if (isMcq) {
        payload.options = questionForm.options.filter(
          (o) => o.option_text.trim().length > 0
        );
      }

      await api.createQuestion(payload);
      alert("Question created successfully and added to Question Bank!");
      setActiveTab("questions");
      loadData();
    } catch (err: any) {
      alert(err.message || "Failed to create question");
    }
  };

  const getInitialMarksForItem = (item: any): number => {
    const base = item.is_finalized
      ? item.examiner_marks_awarded
      : item.ai_suggested_marks ?? item.examiner_marks_awarded ?? 0;
    return Math.min(item.max_marks, Math.max(0, Number(base) || 0));
  };

  const getResolvedMarks = (item: any): number => {
    const key = getItemKey(item);
    if (gradingMarks[key] !== undefined) return gradingMarks[key];
    return getInitialMarksForItem(item);
  };

  const getResolvedFeedback = (item: any): string => {
    const key = getItemKey(item);
    if (gradingFeedback[key] !== undefined) return gradingFeedback[key];
    return item.examiner_feedback || item.ai_feedback || "";
  };

  const handleRubricChange = (
    item: any,
    criterion: keyof RubricScores,
    value: number
  ) => {
    const key = getItemKey(item);
    const current =
      rubricScores[key] ||
      getDefaultRubric(item.max_marks, getResolvedMarks(item));

    const conceptMax = Number((item.max_marks * 0.4).toFixed(2));
    const methodMax = Number((item.max_marks * 0.35).toFixed(2));
    const completeMax = Number((item.max_marks - conceptMax - methodMax).toFixed(2));
    const maxMap: RubricScores = {
      concept: conceptMax,
      methodology: methodMax,
      completeness: completeMax,
    };

    const clampedVal = Math.min(maxMap[criterion], Math.max(0, value));
    const updatedRubric: RubricScores = {
      ...current,
      [criterion]: clampedVal,
    };
    const summed = Math.min(
      item.max_marks,
      Math.max(
        0,
        Number(
          (
            updatedRubric.concept +
            updatedRubric.methodology +
            updatedRubric.completeness
          ).toFixed(2)
        )
      )
    );

    setRubricScores((prev) => ({ ...prev, [key]: updatedRubric }));
    setGradingMarks((prev) => ({ ...prev, [key]: summed }));
  };

  // Single-item grade submission
  const handleGradeItem = async (item: any) => {
    const key = getItemKey(item);
    try {
      setIsSubmittingGrade(key);
      setBulkStatusBanner(null);

      const marks = Math.min(item.max_marks, Math.max(0, Number(getResolvedMarks(item))));
      const baseFeedback = getResolvedFeedback(item);
      const activeAnn = itemAnnotations[key] || item.diagram_annotations || { boxes: [], pins: [], history: [] };
      const finalFeedback = serializeAnnotationFeedback(
        baseFeedback,
        activeAnn,
        item.extracted_text
      );
      const activeRubric =
        rubricScores[key] ||
        item.rubric_scores ||
        item.ai_rubric_scores ||
        getDefaultRubric(item.max_marks, marks);

      await api.gradeQuestion(item.session_id, item.question_id, {
        marks_awarded: marks,
        feedback: finalFeedback,
        finalize: true,
        rubric_scores: activeRubric,
        diagram_annotations:
          activeAnn.boxes?.length || activeAnn.pins?.length ? activeAnn : undefined,
        reason: gradingReasons[key]?.trim() || undefined,
      });

      setBulkStatusBanner({
        tone: "mint",
        message: `Finalized grade (${marks}/${item.max_marks}) for ${item.student_name}.`,
      });
      const updatedQueue = await api.getGradingQueue();
      setGradingQueue(updatedQueue || []);
      await loadSessionAuditTrail(item.session_id);
    } catch (err: any) {
      setBulkStatusBanner({
        tone: "coral",
        message: err.message || "Failed to save grading decision.",
      });
    } finally {
      setIsSubmittingGrade(null);
    }
  };

  // Bulk Grade Submission for active Question Group using Promise.allSettled
  const handleBulkGradeQuestion = async () => {
    if (!activeQuestionGroup || activeQuestionGroup.items.length === 0) return;

    setIsBulkSubmitting(true);
    setBulkStatusBanner(null);
    try {
      const results = await Promise.allSettled(
        activeQuestionGroup.items.map((item) => {
          const key = getItemKey(item);
          const marks = Math.min(
            item.max_marks,
            Math.max(0, Number(getResolvedMarks(item)))
          );
          const activeAnn =
            itemAnnotations[key] || item.diagram_annotations || { boxes: [], pins: [], history: [] };
          const finalFeedback = serializeAnnotationFeedback(
            getResolvedFeedback(item),
            activeAnn,
            item.extracted_text
          );
          const activeRubric =
            rubricScores[key] ||
            item.rubric_scores ||
            item.ai_rubric_scores ||
            getDefaultRubric(item.max_marks, marks);

          return api.gradeQuestion(item.session_id, item.question_id, {
            marks_awarded: marks,
            feedback: finalFeedback,
            finalize: true,
            rubric_scores: activeRubric,
            diagram_annotations:
              activeAnn.boxes?.length || activeAnn.pins?.length ? activeAnn : undefined,
            reason: gradingReasons[key]?.trim() || "Bulk question-grouped finalization",
          });
        })
      );

      const succeeded = results.filter((r) => r.status === "fulfilled").length;
      const failed = results.length - succeeded;

      if (failed === 0) {
        setBulkStatusBanner({
          tone: "mint",
          message: `Successfully finalized all ${succeeded} response(s) for Question #${activeQuestionGroup.question_id}.`,
        });
      } else {
        setBulkStatusBanner({
          tone: "amber",
          message: `Bulk grading finished: ${succeeded} finalized, ${failed} failed.`,
        });
      }

      const updatedQueue = await api.getGradingQueue();
      setGradingQueue(updatedQueue || []);
    } finally {
      setIsBulkSubmitting(false);
    }
  };

  const confirmPublishResults = async () => {
    if (!publishConfirmExam) return;
    try {
      setIsPublishingResults(true);
      await api.publishExamResults(publishConfirmExam.id);
      setPublishConfirmExam(null);
      await loadData();
    } catch (err: any) {
      alert(err.message || "Failed to publish results");
    } finally {
      setIsPublishingResults(false);
    }
  };

  const examGradingSummary = useMemo(() => {
    if (!publishConfirmExam) return { total: 0, graded: 0, ungraded: 0 };
    const examItems = gradingQueue.filter((q) => q.exam_id === publishConfirmExam.id);
    const graded = examItems.filter((q) => q.is_finalized).length;
    return {
      total: examItems.length,
      graded,
      ungraded: examItems.length - graded,
    };
  }, [publishConfirmExam, gradingQueue]);

  return (
    <div className="min-h-screen bg-[#eef3f1] dark:bg-[#09120f] flex flex-col">
      <Navbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full flex-1">
        {/* Examiner Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-7">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#0f241d] dark:text-[#eaf4f0] tracking-tight">
              Examiner &amp; Proctor Management Portal
            </h1>
            <p className="text-slate-600 dark:text-slate-400 text-sm mt-1">
              Author question banks, configure proctored exams, evaluate subjective AI answers, and audit session integrity.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setActiveTab("create_question")}
              className="py-2 px-4 bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] text-[#154c3c] dark:text-[#34d399] text-sm font-semibold rounded-full transition flex items-center gap-1.5 shadow-sm"
            >
              <PlusCircle className="w-4 h-4" />
              New Question
            </button>
            <button
              onClick={() => setActiveTab("create_exam")}
              className="py-2 px-4 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] dark:hover:bg-[#154c3c] text-white text-sm font-semibold rounded-full transition flex items-center gap-1.5 shadow-sm"
            >
              <PlusCircle className="w-4 h-4" />
              New Exam
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-2 border-b border-[#dfe8e4] dark:border-[#1e352e] pb-3 mb-6 overflow-x-auto">
          {[
            { id: "exams", label: `Examinations (${exams.length})` },
            { id: "questions", label: `Question Bank (${questions.length})` },
            { id: "grading", label: `Subjective Grading Queue (${gradingQueue.length})` },
            { id: "proctoring", label: "Proctoring Telemetry & Audit" },
            {
              id: "analytics",
              label: `Analytics, Appeals (${reevaluationQueue.filter((r) => r.status === "pending").length}) & Audit`,
            },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => {
                setActiveTab(tab.id as any);
                if (tab.id === "analytics" && selectedExamId) {
                  loadAnalyticsAndAppeals(selectedExamId);
                }
              }}
              className={`px-4 py-2 font-semibold text-sm rounded-full transition whitespace-nowrap ${
                activeTab === tab.id
                  ? "bg-[#154c3c] dark:bg-[#1e6b54] text-white shadow-sm"
                  : "text-slate-600 dark:text-slate-300 hover:text-[#154c3c] dark:hover:text-[#34d399] hover:bg-white dark:hover:bg-[#13221d]"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-12 text-center shadow-sm">
            <Loader2 className="w-7 h-7 animate-spin text-[#154c3c] dark:text-[#34d399] mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-600 dark:text-slate-300">
              Loading examiner workspace...
            </p>
          </div>
        ) : (
          <>
            {/* Tab 1: Examinations List */}
            {activeTab === "exams" && (
              <div className="space-y-4">
                {exams.map((ex) => {
                  const examQueueItems = gradingQueue.filter((q) => q.exam_id === ex.id);
                  const ungradedCount = examQueueItems.filter((q) => !q.is_finalized).length;

                  return (
                    <div
                      key={ex.id}
                      className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2 mb-2">
                          <span className="text-xs font-bold px-3 py-0.5 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] border border-[#cbe5dc] dark:border-[#1e352e]">
                            {ex.subject}
                          </span>
                          {ex.results_published ? (
                            <span className="text-xs font-bold px-3 py-0.5 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/40 text-[#154c3c] dark:text-[#34d399] inline-flex items-center gap-1">
                              <CheckCircle className="w-3.5 h-3.5" />
                              Results Published
                            </span>
                          ) : (
                            <span className="text-xs font-bold px-3 py-0.5 rounded-full bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e]">
                              Draft / Pending Publication
                            </span>
                          )}
                          {ungradedCount > 0 && (
                            <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#e56b55]/15 text-[#c84b36] dark:text-[#ffb4a6] tabular-nums">
                              {ungradedCount} Ungraded Subjective
                            </span>
                          )}
                        </div>
                        <h3 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                          {ex.title}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                          Duration: <strong>{ex.duration} mins</strong> | Negative Marking:{" "}
                          <strong>{ex.enable_negative_marking ? "Yes" : "No"}</strong> | Partial
                          Marking: <strong>{ex.enable_partial_marking ? "Yes" : "No"}</strong>
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                          Window: <strong>{formatISTDateTime(ex.start_time)}</strong> —{" "}
                          <strong>{formatISTDateTime(ex.end_time)}</strong>
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {!ex.results_published ? (
                          <button
                            onClick={() => setPublishConfirmExam(ex)}
                            className="py-2 px-4 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] dark:hover:bg-[#154c3c] text-white text-xs font-semibold rounded-full transition flex items-center gap-1.5 shadow-sm"
                          >
                            <Send className="w-3.5 h-3.5" />
                            Publish Results
                          </button>
                        ) : (
                          <button
                            onClick={() => handleUnpublishResults(ex.id)}
                            className="py-2 px-4 bg-[#f5b82e]/15 hover:bg-[#f5b82e]/25 text-amber-800 dark:text-[#f5b82e] border border-[#f5b82e]/50 text-xs font-semibold rounded-full transition flex items-center gap-1.5"
                          >
                            <Lock className="w-3.5 h-3.5" />
                            Unpublish
                          </button>
                        )}
                        <button
                          onClick={() => {
                            setSelectedExamId(ex.id);
                            loadProctorSessions(ex.id);
                            setActiveTab("proctoring");
                          }}
                          className="py-2 px-4 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] text-slate-700 dark:text-[#eaf4f0] text-xs font-semibold rounded-full transition flex items-center gap-1.5"
                        >
                          <ShieldAlert className="w-4 h-4 text-[#154c3c] dark:text-[#34d399]" />
                          Proctor Audit
                        </button>
                        <button
                          onClick={() => {
                            setSelectedExamId(ex.id);
                            loadAnalyticsAndAppeals(ex.id);
                            loadProctorSessions(ex.id);
                            setActiveTab("analytics");
                          }}
                          className="py-2 px-4 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] text-slate-700 dark:text-[#eaf4f0] text-xs font-semibold rounded-full transition flex items-center gap-1.5"
                        >
                          <BarChart3 className="w-4 h-4 text-[#154c3c] dark:text-[#34d399]" />
                          Diagnostics
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Tab 2: Create Exam Form */}
            {activeTab === "create_exam" && (
              <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 sm:p-8 max-w-2xl mx-auto shadow-sm">
                <h3 className="text-xl font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-6">
                  Create New Examination
                </h3>
                <form onSubmit={handleCreateExam} className="space-y-5">
                  <div>
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                      Exam Title
                    </label>
                    <input
                      type="text"
                      required
                      value={examForm.title}
                      onChange={(e) => setExamForm({ ...examForm, title: e.target.value })}
                      placeholder="e.g. Distributed Systems Midterm 2026"
                      className="w-full px-3.5 py-2.5 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm text-[#0f241d] dark:text-[#eaf4f0] outline-none focus:ring-2 focus:ring-[#154c3c]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                        Subject
                      </label>
                      <input
                        type="text"
                        required
                        value={examForm.subject}
                        onChange={(e) => setExamForm({ ...examForm, subject: e.target.value })}
                        className="w-full px-3.5 py-2.5 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm text-[#0f241d] dark:text-[#eaf4f0] outline-none focus:ring-2 focus:ring-[#154c3c]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                        Duration (minutes)
                      </label>
                      <input
                        type="number"
                        required
                        min={1}
                        value={examForm.duration}
                        onChange={(e) =>
                          setExamForm({ ...examForm, duration: Number(e.target.value) })
                        }
                        className="w-full px-3.5 py-2.5 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm text-[#0f241d] dark:text-[#eaf4f0] outline-none focus:ring-2 focus:ring-[#154c3c] tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                        Start Window (IST)
                      </label>
                      <input
                        type="datetime-local"
                        required
                        value={examForm.start_time}
                        onChange={(e) => setExamForm({ ...examForm, start_time: e.target.value })}
                        className="w-full px-3.5 py-2.5 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm text-[#0f241d] dark:text-[#eaf4f0] outline-none focus:ring-2 focus:ring-[#154c3c]"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                        End Window (IST)
                      </label>
                      <input
                        type="datetime-local"
                        required
                        value={examForm.end_time}
                        onChange={(e) => setExamForm({ ...examForm, end_time: e.target.value })}
                        className="w-full px-3.5 py-2.5 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm text-[#0f241d] dark:text-[#eaf4f0] outline-none focus:ring-2 focus:ring-[#154c3c]"
                      />
                    </div>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 -mt-2">
                    All scheduled windows are interpreted in Indian Standard Time (IST, Asia/Kolkata, +05:30).
                  </p>

                  <div className="space-y-3 pt-2">
                    <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-700 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={examForm.enable_negative_marking}
                        onChange={(e) =>
                          setExamForm({ ...examForm, enable_negative_marking: e.target.checked })
                        }
                        className="w-4 h-4 rounded accent-[#154c3c]"
                      />
                      <span>Enable Negative Marking</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-700 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={examForm.enable_partial_marking}
                        onChange={(e) =>
                          setExamForm({ ...examForm, enable_partial_marking: e.target.checked })
                        }
                        className="w-4 h-4 rounded accent-[#154c3c]"
                      />
                      <span>Support Partial Marking for Multi-Select Questions</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-700 dark:text-slate-200">
                      <input
                        type="checkbox"
                        checked={examForm.randomize_questions}
                        onChange={(e) =>
                          setExamForm({ ...examForm, randomize_questions: e.target.checked })
                        }
                        className="w-4 h-4 rounded accent-[#154c3c]"
                      />
                      <span>Randomize Question Order per Candidate</span>
                    </label>
                    <div className="pt-2 border-t border-[#dfe8e4] dark:border-[#1e352e] space-y-2.5">
                      <div className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Proctoring &amp; Integrity Guardrails
                      </div>
                      <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={examForm.proctoring_settings.webcam_required}
                          onChange={(e) =>
                            setExamForm({
                              ...examForm,
                              proctoring_settings: {
                                ...examForm.proctoring_settings,
                                webcam_required: e.target.checked,
                              },
                            })
                          }
                          className="w-4 h-4 rounded accent-[#154c3c]"
                        />
                        <span>Require Webcam Check-in &amp; On-Device Vision Monitoring</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={examForm.proctoring_settings.clipboard_guard_enabled}
                          onChange={(e) =>
                            setExamForm({
                              ...examForm,
                              proctoring_settings: {
                                ...examForm.proctoring_settings,
                                clipboard_guard_enabled: e.target.checked,
                              },
                            })
                          }
                          className="w-4 h-4 rounded accent-[#154c3c]"
                        />
                        <span>Enable Clipboard &amp; Shortcut Guardrails on Locked Questions</span>
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-700 dark:text-slate-200">
                        <input
                          type="checkbox"
                          checked={examForm.proctoring_settings.audio_monitoring_enabled}
                          onChange={(e) =>
                            setExamForm({
                              ...examForm,
                              proctoring_settings: {
                                ...examForm.proctoring_settings,
                                audio_monitoring_enabled: e.target.checked,
                              },
                            })
                          }
                          className="w-4 h-4 rounded accent-[#154c3c]"
                        />
                        <span>Enable Low-Noise Sustained Audio Anomaly Flagging</span>
                      </label>
                    </div>
                  </div>

                  <div className="flex justify-end gap-3 pt-4 border-t border-[#dfe8e4] dark:border-[#1e352e]">
                    <button
                      type="button"
                      onClick={() => setActiveTab("exams")}
                      className="py-2.5 px-5 border border-[#dfe8e4] dark:border-[#1e352e] rounded-full text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-[#f7faf9] dark:hover:bg-[#09120f] transition"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="py-2.5 px-6 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white rounded-full text-sm font-semibold transition shadow-sm"
                    >
                      Create Exam
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* Tab 3: Question Bank List */}
            {activeTab === "questions" && (
              <div className="space-y-4">
                {questions.map((q) => (
                  <div
                    key={q.id}
                    className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 shadow-sm"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold px-3 py-0.5 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399]">
                          {q.subject}
                        </span>
                        <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] text-slate-700 dark:text-slate-300 uppercase">
                          {q.question_type.replace(/_/g, " ")}
                        </span>
                        <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-[#f5b82e]/15 text-amber-800 dark:text-[#f5b82e] uppercase">
                          {q.difficulty}
                        </span>
                      </div>
                      <span className="text-xs font-bold text-slate-600 dark:text-slate-300 tabular-nums">
                        Marks: {q.marks} {q.negative_marks > 0 && `(-${q.negative_marks})`}
                      </span>
                    </div>

                    <p className="text-sm font-medium text-[#0f241d] dark:text-[#eaf4f0] mt-2">
                      {q.question_text}
                    </p>

                    {q.model_answer && (
                      <div className="mt-3 p-3 bg-[#f7faf9] dark:bg-[#09120f] rounded-2xl text-xs text-slate-600 dark:text-slate-300 border border-[#dfe8e4] dark:border-[#1e352e]">
                        <strong>Model Answer:</strong> {q.model_answer}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Tab 4: Create Question Form */}
            {activeTab === "create_question" && (
              <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 sm:p-8 max-w-2xl mx-auto shadow-sm">
                <h3 className="text-xl font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-6">
                  Create New Question
                </h3>
                <form onSubmit={handleCreateQuestion} className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                        Subject
                      </label>
                      <input
                        type="text"
                        required
                        value={questionForm.subject}
                        onChange={(e) =>
                          setQuestionForm({ ...questionForm, subject: e.target.value })
                        }
                        className="w-full px-3 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                        Type
                      </label>
                      <select
                        value={questionForm.question_type}
                        onChange={(e) =>
                          setQuestionForm({ ...questionForm, question_type: e.target.value })
                        }
                        className="w-full px-3 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm outline-none"
                      >
                        <option value="mcq">Single MCQ</option>
                        <option value="multi_select">Multi-Select</option>
                        <option value="short_answer">Short Answer</option>
                        <option value="long_answer">Long Answer</option>
                        <option value="image_upload">Handwritten Image Upload</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                        Difficulty
                      </label>
                      <select
                        value={questionForm.difficulty}
                        onChange={(e) =>
                          setQuestionForm({ ...questionForm, difficulty: e.target.value })
                        }
                        className="w-full px-3 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm outline-none"
                      >
                        <option value="easy">Easy</option>
                        <option value="medium">Medium</option>
                        <option value="hard">Hard</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                      Question Prompt
                    </label>
                    <textarea
                      rows={3}
                      required
                      value={questionForm.question_text}
                      onChange={(e) =>
                        setQuestionForm({ ...questionForm, question_text: e.target.value })
                      }
                      className="w-full px-3.5 py-2.5 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm outline-none"
                      placeholder="Enter the question text..."
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                        Max Marks
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min={0.5}
                        required
                        value={questionForm.marks}
                        onChange={(e) =>
                          setQuestionForm({ ...questionForm, marks: Number(e.target.value) })
                        }
                        className="w-full px-3 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm outline-none tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                        Negative Marks
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min={0.0}
                        value={questionForm.negative_marks}
                        onChange={(e) =>
                          setQuestionForm({
                            ...questionForm,
                            negative_marks: Number(e.target.value),
                          })
                        }
                        className="w-full px-3 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm outline-none tabular-nums"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1">
                      Model Answer (Used for AI grading &amp; OCR comparison)
                    </label>
                    <textarea
                      rows={2}
                      value={questionForm.model_answer}
                      onChange={(e) =>
                        setQuestionForm({ ...questionForm, model_answer: e.target.value })
                      }
                      placeholder="Reference answer or solution key..."
                      className="w-full px-3.5 py-2.5 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm outline-none"
                    />
                  </div>

                  {(questionForm.question_type === "mcq" ||
                    questionForm.question_type === "multi_select") && (
                    <div className="space-y-3 pt-2">
                      <div className="flex items-center justify-between">
                        <label className="text-sm font-medium text-slate-700 dark:text-slate-200">
                          Options
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            setQuestionForm({
                              ...questionForm,
                              options: [
                                ...questionForm.options,
                                { option_text: "", is_correct: false },
                              ],
                            })
                          }
                          className="text-xs text-[#154c3c] dark:text-[#34d399] font-semibold hover:underline"
                        >
                          + Add Option
                        </button>
                      </div>

                      {questionForm.options.map((opt, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <input
                            type={questionForm.question_type === "mcq" ? "radio" : "checkbox"}
                            name="correct_opt"
                            checked={opt.is_correct}
                            onChange={(e) => {
                              const updated = [...questionForm.options];
                              if (questionForm.question_type === "mcq") {
                                updated.forEach((o, i) => (o.is_correct = i === idx));
                              } else {
                                updated[idx].is_correct = e.target.checked;
                              }
                              setQuestionForm({ ...questionForm, options: updated });
                            }}
                            className="w-4 h-4 accent-[#154c3c]"
                          />
                          <input
                            type="text"
                            placeholder={`Option ${idx + 1}`}
                            value={opt.option_text}
                            onChange={(e) => {
                              const updated = [...questionForm.options];
                              updated[idx].option_text = e.target.value;
                              setQuestionForm({ ...questionForm, options: updated });
                            }}
                            className="flex-1 px-3 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm outline-none"
                          />
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex justify-end gap-3 pt-4 border-t border-[#dfe8e4] dark:border-[#1e352e]">
                    <button
                      type="button"
                      onClick={() => setActiveTab("questions")}
                      className="py-2.5 px-5 border border-[#dfe8e4] dark:border-[#1e352e] rounded-full text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-[#f7faf9] dark:hover:bg-[#09120f] transition"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="py-2.5 px-6 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white rounded-full text-sm font-semibold transition shadow-sm"
                    >
                      Save Question
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* Tab 5: Question-Grouped Subjective Grading Queue, Rubrics & Annotations */}
            {activeTab === "grading" && (
              <div className="space-y-5">
                <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 shadow-sm">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                    <div>
                      <h3 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0] flex items-center gap-2">
                        <Layers className="w-5 h-5 text-[#154c3c] dark:text-[#34d399]" />
                        Question-Grouped Subjective Grading Studio
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Review candidate responses sequentially by question with rubric scoring, AI suggestions, and handwritten image annotations.
                      </p>
                    </div>

                    {/* Quick Results Publication Control for active exam */}
                    {activeQuestionGroup && (() => {
                      const examObj = exams.find((ex) => ex.id === activeQuestionGroup.exam_id);
                      if (!examObj) return null;
                      return examObj.results_published ? (
                        <span className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] text-xs font-bold self-start sm:self-auto">
                          <CheckCircle className="w-3.5 h-3.5" />
                          Results Published
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setPublishConfirmExam(examObj)}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#f5b82e] hover:bg-[#e5a81f] text-[#0f241d] text-xs font-bold shadow-sm transition self-start sm:self-auto"
                        >
                          <Send className="w-3.5 h-3.5" />
                          Draft / Pending Publication → Publish Results
                        </button>
                      );
                    })()}
                  </div>

                  {/* Status Feedback Banner */}
                  {bulkStatusBanner && (
                    <div
                      className={`mb-4 p-3.5 rounded-2xl border text-xs font-semibold flex items-center justify-between gap-2 ${
                        bulkStatusBanner.tone === "mint"
                          ? "bg-[#e3f1ec] dark:bg-[#1e6b54]/30 border-[#cbe5dc] dark:border-[#1e352e] text-[#154c3c] dark:text-[#34d399]"
                          : bulkStatusBanner.tone === "amber"
                          ? "bg-[#f5b82e]/15 border-[#f5b82e]/50 text-amber-800 dark:text-[#f5b82e]"
                          : "bg-[#e56b55]/15 border-[#e56b55]/50 text-[#c84b36] dark:text-[#ffb4a6]"
                      }`}
                    >
                      <span>{bulkStatusBanner.message}</span>
                      <button
                        type="button"
                        onClick={() => setBulkStatusBanner(null)}
                        className="p-1 rounded-full hover:bg-black/10"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {groupedQuestions.length === 0 ? (
                    <div className="text-center py-12 text-slate-400">
                      <CheckCircle className="w-10 h-10 text-slate-300 dark:text-slate-600 mx-auto mb-2" />
                      <p className="font-semibold text-slate-600 dark:text-slate-300">
                        Grading queue is empty
                      </p>
                      <p className="text-xs">No subjective answers awaiting review.</p>
                    </div>
                  ) : (
                    <div className="space-y-6">
                      {/* Top Question Selector Strip */}
                      <div className="flex items-center gap-2 overflow-x-auto pb-2">
                        {groupedQuestions.map((grp, idx) => {
                          const isSelected = grp.question_id === activeQuestionGroup?.question_id;
                          const pendingInGroup = grp.items.filter((i) => !i.is_finalized).length;
                          return (
                            <button
                              key={grp.question_id}
                              type="button"
                              onClick={() => setSelectedQuestionGroupId(grp.question_id)}
                              className={`px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap transition flex items-center gap-2 border tabular-nums ${
                                isSelected
                                  ? "bg-[#154c3c] dark:bg-[#1e6b54] text-white border-transparent shadow-sm"
                                  : "bg-[#f7faf9] dark:bg-[#09120f] text-slate-700 dark:text-slate-300 border-[#dfe8e4] dark:border-[#1e352e] hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e]"
                              }`}
                            >
                              <span>
                                Q{idx + 1} ({grp.items.length}{" "}
                                {grp.items.length === 1 ? "response" : "responses"})
                              </span>
                              {pendingInGroup > 0 && (
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] ${
                                    isSelected
                                      ? "bg-[#f5b82e] text-[#0f241d]"
                                      : "bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e]"
                                  }`}
                                >
                                  {pendingInGroup} pending
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {activeQuestionGroup && (
                        <div className="space-y-5">
                          {/* Pinned Question Prompt & Model Answer Card */}
                          <div className="bg-gradient-to-br from-[#154c3c] to-[#0d3026] dark:from-[#13221d] dark:to-[#09120f] rounded-3xl p-5 sm:p-6 text-white border border-[#1e6b54]/50 shadow-sm space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-bold px-3 py-0.5 rounded-full bg-white/15 text-[#a7dfcb]">
                                  {activeQuestionGroup.exam_title}
                                </span>
                                <span className="text-xs font-bold px-3 py-0.5 rounded-full bg-[#34d399]/20 text-[#34d399] uppercase">
                                  {activeQuestionGroup.question_type.replace(/_/g, " ")}
                                </span>
                                <span className="text-xs font-bold text-[#f5b82e] tabular-nums">
                                  Max Marks: {activeQuestionGroup.max_marks}
                                </span>
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setSideBySideMode((v) => !v)}
                                  className={`py-2 px-4 rounded-full text-xs font-bold inline-flex items-center gap-1.5 border transition ${
                                    sideBySideMode
                                      ? "bg-white text-[#0f241d] border-white"
                                      : "bg-white/10 hover:bg-white/20 text-white border-white/25"
                                  }`}
                                >
                                  <Columns2 className="w-3.5 h-3.5" />
                                  {sideBySideMode ? "Stacked View" : "Side-by-Side Compare"}
                                </button>
                                <button
                                  type="button"
                                  onClick={handleBulkGradeQuestion}
                                  disabled={isBulkSubmitting}
                                  className="py-2 px-4 rounded-full bg-[#34d399] hover:bg-[#28b883] text-[#09120f] text-xs font-bold inline-flex items-center gap-1.5 shadow-sm transition disabled:opacity-60 self-start sm:self-auto"
                                >
                                  {isBulkSubmitting ? (
                                    <>
                                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                      Finalizing All...
                                    </>
                                  ) : (
                                    <>
                                      <CheckCircle className="w-3.5 h-3.5" />
                                      Finalize All Graded Answers for This Question
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>

                            <p className="text-sm sm:text-base font-semibold text-white leading-relaxed">
                              {activeQuestionGroup.question_text}
                            </p>

                            {activeQuestionGroup.model_answer && (
                              <div className="p-3.5 rounded-2xl bg-white/10 border border-white/15 text-xs text-[#e3f1ec]">
                                <strong className="text-[#34d399] uppercase tracking-wider text-[10px] block mb-0.5">
                                  Reference Model Answer
                                </strong>
                                {activeQuestionGroup.model_answer}
                              </div>
                            )}
                          </div>

                          {/* Sequential / Side-by-Side Student Responses for Active Question */}
                          <div className={sideBySideMode ? "grid grid-cols-1 xl:grid-cols-2 gap-4" : "space-y-5"}>
                            {activeQuestionGroup.items.map((item) => {
                              const itemKey = getItemKey(item);
                              const resolvedMarks = getResolvedMarks(item);
                              const resolvedFeedback = getResolvedFeedback(item);
                              const storedRubric = item.rubric_scores || item.ai_rubric_scores;
                              const rubric: RubricScores =
                                rubricScores[itemKey] ||
                                (storedRubric &&
                                typeof storedRubric.concept === "number" &&
                                typeof storedRubric.methodology === "number" &&
                                typeof storedRubric.completeness === "number"
                                  ? {
                                      concept: storedRubric.concept,
                                      methodology: storedRubric.methodology,
                                      completeness: storedRubric.completeness,
                                    }
                                  : getDefaultRubric(item.max_marks, resolvedMarks));
                              const conceptMax = Number((item.max_marks * 0.4).toFixed(2));
                              const methodMax = Number((item.max_marks * 0.35).toFixed(2));
                              const completeMax = Number(
                                (item.max_marks - conceptMax - methodMax).toFixed(2)
                              );
                              const annotations: ItemAnnotationState =
                                itemAnnotations[itemKey] ||
                                (item.diagram_annotations?.boxes || item.diagram_annotations?.pins
                                  ? {
                                      boxes: item.diagram_annotations.boxes || [],
                                      pins: item.diagram_annotations.pins || [],
                                      history: item.diagram_annotations.history || [],
                                    }
                                  : { boxes: [], pins: [], history: [] });

                              return (
                                <div
                                  key={itemKey}
                                  className={`border rounded-3xl p-5 sm:p-6 bg-[#f7faf9]/60 dark:bg-[#09120f]/60 space-y-4 ${
                                    highlightedGradingKey === itemKey
                                      ? "border-[#f5b82e] ring-2 ring-[#f5b82e]/50"
                                      : "border-[#dfe8e4] dark:border-[#1e352e]"
                                  }`}
                                >
                                  {/* Candidate Header */}
                                  <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-[#dfe8e4] dark:border-[#1e352e] gap-2">
                                    <div>
                                      <span className="text-sm font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                                        {item.student_name}
                                      </span>
                                      <span className="text-xs text-slate-500 dark:text-slate-400 ml-2">
                                        {item.student_email}
                                      </span>
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                      {item.evaluated_at && (
                                        <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                          Evaluated:{" "}
                                          {formatISTDateTime(item.evaluated_at, {
                                            includeSeconds: true,
                                          })}
                                        </span>
                                      )}
                                      {item.is_finalized ? (
                                        <span className="text-xs font-bold px-3 py-0.5 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/40 text-[#154c3c] dark:text-[#34d399]">
                                          Finalized ({item.examiner_marks_awarded}/{item.max_marks})
                                        </span>
                                      ) : (
                                        <span className="text-xs font-bold px-3 py-0.5 rounded-full bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e]">
                                          Pending Review
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {/* Candidate Submitted Response (Text or Interactive Image Annotation Viewer) */}
                                  <div>
                                    <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                                      Candidate Submission
                                    </p>
                                    {item.candidate_answer_text ? (
                                      <p className="text-sm text-[#0f241d] dark:text-[#eaf4f0] bg-white dark:bg-[#13221d] p-4 rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] whitespace-pre-wrap leading-relaxed">
                                        {item.candidate_answer_text}
                                      </p>
                                    ) : item.image_path || item.thumbnail_path ? (
                                      <ImageAnnotationViewer
                                        item={item}
                                        annotations={annotations}
                                        onChange={(next) =>
                                          setItemAnnotations((prev) => ({
                                            ...prev,
                                            [itemKey]: next,
                                          }))
                                        }
                                      />
                                    ) : (
                                      <p className="text-sm italic text-slate-400 bg-white dark:bg-[#13221d] p-4 rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e]">
                                        No answer submitted.
                                      </p>
                                    )}
                                  </div>

                                  {/* AI Evaluation Box */}
                                  {item.ai_suggested_marks !== null &&
                                    item.ai_suggested_marks !== undefined && (
                                      <div className="p-4 bg-[#e3f1ec]/60 dark:bg-[#1e6b54]/20 border border-[#cbe5dc] dark:border-[#1e352e] rounded-2xl text-xs space-y-1.5">
                                        <div className="flex items-center justify-between font-bold text-[#154c3c] dark:text-[#34d399]">
                                          <span className="flex items-center gap-1.5">
                                            <Sparkles className="w-4 h-4" />
                                            AI-Assisted Evaluation
                                          </span>
                                          <span className="tabular-nums">
                                            Suggested: {item.ai_suggested_marks} / {item.max_marks}
                                          </span>
                                        </div>
                                        {item.ai_justification && (
                                          <p className="text-slate-700 dark:text-slate-200">
                                            <strong>Justification:</strong> {item.ai_justification}
                                          </p>
                                        )}
                                        {item.ai_rubric_scores?.rationale && (
                                          <p className="text-slate-700 dark:text-slate-200">
                                            <strong>AI Rubric Draft:</strong>{" "}
                                            Concept {item.ai_rubric_scores.concept}/{item.ai_rubric_scores.concept_max} •{" "}
                                            Method {item.ai_rubric_scores.methodology}/{item.ai_rubric_scores.methodology_max} •{" "}
                                            Complete {item.ai_rubric_scores.completeness}/{item.ai_rubric_scores.completeness_max} —{" "}
                                            {item.ai_rubric_scores.rationale}
                                          </p>
                                        )}
                                        {item.ai_feedback && (
                                          <p className="text-slate-700 dark:text-slate-200">
                                            <strong>Guidance:</strong> {item.ai_feedback}
                                          </p>
                                        )}
                                      </div>
                                    )}

                                  {/* Structured Rubric Scoring */}
                                  <div className="p-4 rounded-2xl bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] space-y-3">
                                    <div className="flex items-center justify-between">
                                      <span className="text-xs font-bold text-[#0f241d] dark:text-[#eaf4f0] flex items-center gap-1.5">
                                        <SlidersHorizontal className="w-3.5 h-3.5 text-[#154c3c] dark:text-[#34d399]" />
                                        Rubric Breakdown (Auto-sums to Marks Awarded)
                                      </span>
                                      <span className="text-xs font-bold text-[#154c3c] dark:text-[#34d399] tabular-nums">
                                        Total: {resolvedMarks} / {item.max_marks}
                                      </span>
                                    </div>

                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                      {[
                                        {
                                          key: "concept" as const,
                                          label: "Concept Accuracy",
                                          max: conceptMax,
                                        },
                                        {
                                          key: "methodology" as const,
                                          label: "Methodology / Steps",
                                          max: methodMax,
                                        },
                                        {
                                          key: "completeness" as const,
                                          label: "Completeness",
                                          max: completeMax,
                                        },
                                      ].map((crit) => (
                                        <div
                                          key={crit.key}
                                          className="p-3 rounded-xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]"
                                        >
                                          <div className="flex justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5 tabular-nums">
                                            <span>{crit.label}</span>
                                            <span>
                                              {rubric[crit.key]} / {crit.max}
                                            </span>
                                          </div>
                                          <input
                                            type="range"
                                            min={0}
                                            max={crit.max}
                                            step={0.25}
                                            value={Math.min(crit.max, rubric[crit.key])}
                                            onChange={(e) =>
                                              handleRubricChange(
                                                item,
                                                crit.key,
                                                Number(e.target.value)
                                              )
                                            }
                                            className="w-full accent-[#154c3c] dark:accent-[#34d399] cursor-pointer"
                                          />
                                        </div>
                                      ))}
                                    </div>

                                    {/* Direct Numeric Override + Feedback + Finalize Button */}
                                    <div className="pt-3 border-t border-[#dfe8e4] dark:border-[#1e352e] flex flex-col sm:flex-row items-stretch sm:items-end justify-between gap-3">
                                      <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3 flex-1">
                                        <div>
                                          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                            Marks Awarded (Override)
                                          </label>
                                          <input
                                            type="number"
                                            step="0.25"
                                            min={0}
                                            max={item.max_marks}
                                            value={resolvedMarks}
                                            onChange={(e) => {
                                              const raw = Number(e.target.value);
                                              const clamped = Math.min(
                                                item.max_marks,
                                                Math.max(0, Number.isFinite(raw) ? raw : 0)
                                              );
                                              setGradingMarks((prev) => ({
                                                ...prev,
                                                [itemKey]: clamped,
                                              }));
                                            }}
                                            className="w-28 px-3 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-xl text-sm font-bold text-[#0f241d] dark:text-[#eaf4f0] tabular-nums outline-none focus:ring-2 focus:ring-[#154c3c]"
                                          />
                                        </div>
                                        <div className="flex-1">
                                          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                            Examiner Feedback
                                          </label>
                                          <input
                                            type="text"
                                            value={resolvedFeedback}
                                            onChange={(e) =>
                                              setGradingFeedback((prev) => ({
                                                ...prev,
                                                [itemKey]: e.target.value,
                                              }))
                                            }
                                            placeholder="Enter remarks..."
                                            className="w-full px-3 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-xl text-xs text-[#0f241d] dark:text-[#eaf4f0] outline-none focus:ring-2 focus:ring-[#154c3c]"
                                          />
                                        </div>
                                        <div className="sm:w-48">
                                          <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                                            Audit Reason (Optional)
                                          </label>
                                          <input
                                            type="text"
                                            value={gradingReasons[itemKey] || ""}
                                            onChange={(e) =>
                                              setGradingReasons((prev) => ({
                                                ...prev,
                                                [itemKey]: e.target.value,
                                              }))
                                            }
                                            placeholder="e.g. Verified rubric"
                                            className="w-full px-3 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-xl text-xs text-[#0f241d] dark:text-[#eaf4f0] outline-none focus:ring-2 focus:ring-[#154c3c]"
                                          />
                                        </div>
                                      </div>

                                      <button
                                        type="button"
                                        onClick={() => handleGradeItem(item)}
                                        disabled={isSubmittingGrade === itemKey || isBulkSubmitting}
                                        className="py-2 px-5 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] dark:hover:bg-[#154c3c] text-white rounded-full text-xs font-semibold transition flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-60"
                                      >
                                        {isSubmittingGrade === itemKey ? (
                                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                        ) : (
                                          <Check className="w-3.5 h-3.5" />
                                        )}
                                        Finalize Grade
                                      </button>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Tab 6: Proctoring Telemetry, Integrity Timeline & Human Review */}
            {activeTab === "proctoring" && (
              <div className="space-y-5">
                <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 shadow-sm">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                    <div>
                      <h3 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                        Session Integrity &amp; Proctoring Telemetry
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Automated signals are advisory indicators for human review — inspect per-activity warnings, event timelines, and record review status.
                      </p>
                    </div>
                    <select
                      value={selectedExamId || ""}
                      onChange={(e) => {
                        const id = Number(e.target.value);
                        setSelectedExamId(id);
                        setInspectedSessionId(null);
                        setProctorSummary(null);
                        loadProctorSessions(id);
                      }}
                      className="px-3.5 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-full text-xs font-semibold text-[#0f241d] dark:text-[#eaf4f0]"
                    >
                      {exams.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.title}
                        </option>
                      ))}
                    </select>
                  </div>

                  {proctorSessions.length === 0 ? (
                    <div className="text-center py-8 text-slate-400">
                      <p className="text-sm">No student sessions found for this examination.</p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-[#dfe8e4] dark:border-[#1e352e] text-slate-400 uppercase tracking-wider">
                            <th className="py-2.5 px-3">Session</th>
                            <th className="py-2.5 px-3">Candidate</th>
                            <th className="py-2.5 px-3">Status</th>
                            <th className="py-2.5 px-3">Session Log (IST)</th>
                            <th className="py-2.5 px-3">Suspicion Score</th>
                            <th className="py-2.5 px-3">Human Review</th>
                            <th className="py-2.5 px-3">Timeline</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#dfe8e4] dark:divide-[#1e352e]">
                          {proctorSessions.map((s) => {
                            const score = s.suspicion_score || 0;
                            const isHighRisk = score >= 50 || s.status === "terminated";
                            const isMediumRisk = score >= 20;
                            const warningCounts = s.proctor_warning_counts || {};

                            return (
                              <tr
                                key={s.session_id}
                                className="hover:bg-[#f7faf9] dark:hover:bg-[#09120f]/60 transition"
                              >
                                <td className="py-3 px-3 font-mono font-bold text-[#0f241d] dark:text-[#eaf4f0] tabular-nums">
                                  #{s.session_id}
                                </td>
                                <td className="py-3 px-3">
                                  <div className="font-semibold text-[#0f241d] dark:text-[#eaf4f0]">
                                    {s.student_name}
                                  </div>
                                  <div className="text-slate-400">{s.student_email}</div>
                                </td>
                                <td className="py-3 px-3 space-y-1">
                                  <span className="px-2.5 py-0.5 rounded-full uppercase text-[10px] font-bold bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] text-slate-700 dark:text-slate-300 inline-block">
                                    {s.status} / {s.submission_status}
                                  </span>
                                  {s.terminated_activity && (
                                    <div className="text-[10px] font-bold text-[#e56b55]">
                                      Limit: {s.terminated_activity.replace(/_/g, " ")}
                                    </div>
                                  )}
                                </td>
                                <td className="py-3 px-3 text-[11px] text-slate-600 dark:text-slate-300 space-y-0.5">
                                  <div>
                                    Started:{" "}
                                    {formatISTDateTime(s.started_at, { includeSeconds: true })}
                                  </div>
                                  <div>
                                    Submitted:{" "}
                                    {formatISTDateTime(s.submitted_at, { includeSeconds: true })}
                                  </div>
                                  {Object.keys(warningCounts).length > 0 && (
                                    <div className="flex flex-wrap gap-1 pt-0.5">
                                      {Object.entries(warningCounts).map(([act, cnt]) => (
                                        <span
                                          key={act}
                                          className="px-1.5 py-0.5 rounded bg-[#f5b82e]/15 text-amber-800 dark:text-[#f5b82e] text-[10px]"
                                        >
                                          {act.replace(/_/g, " ")}: {String(cnt)}/3
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </td>
                                <td className="py-3 px-3 tabular-nums">
                                  <span
                                    className={`font-bold ${
                                      isHighRisk
                                        ? "text-[#e56b55]"
                                        : isMediumRisk
                                        ? "text-amber-600 dark:text-[#f5b82e]"
                                        : "text-[#154c3c] dark:text-[#34d399]"
                                    }`}
                                  >
                                    {score} / 100
                                  </span>
                                  <div className="text-[11px] text-slate-500">
                                    {s.total_score !== null ? `${s.total_score} marks` : "In Progress"}
                                  </div>
                                </td>
                                <td className="py-3 px-3">
                                  <span
                                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold capitalize ${
                                      s.proctor_review_status === "flagged_confirmed"
                                        ? "bg-[#e56b55]/15 text-[#c84b36] dark:text-[#ffb4a6]"
                                        : s.proctor_review_status === "under_investigation"
                                        ? "bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e]"
                                        : s.proctor_review_status === "cleared"
                                        ? "bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399]"
                                        : "bg-slate-200/70 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                                    }`}
                                  >
                                    {(s.proctor_review_status || "pending_review").replace(/_/g, " ")}
                                  </span>
                                </td>
                                <td className="py-3 px-3">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      selectedExamId && inspectProctorSession(selectedExamId, s.session_id)
                                    }
                                    className="px-3 py-1.5 rounded-full bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white text-[11px] font-semibold inline-flex items-center gap-1 transition"
                                  >
                                    <Clock className="w-3 h-3" />
                                    Inspect
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                {/* Selected Candidate Integrity Timeline & Human Review Panel */}
                {inspectedSessionId && (
                  <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 shadow-sm space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#dfe8e4] dark:border-[#1e352e]">
                      <div>
                        <h4 className="text-base font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                          Objective Integrity Timeline — Session #{inspectedSessionId}
                        </h4>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Chronological telemetry events with question jump links and human review disposition.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setInspectedSessionId(null);
                          setProctorSummary(null);
                        }}
                        className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400"
                      >
                        Close Panel
                      </button>
                    </div>

                    {jumpNotice && (
                      <div className="p-3 rounded-2xl bg-[#f5b82e]/15 border border-[#f5b82e]/40 text-xs text-amber-800 dark:text-[#f5b82e]">
                        {jumpNotice}
                      </div>
                    )}

                    {loadingProctorSummary || !proctorSummary ? (
                      <div className="py-6 text-center text-xs text-slate-500">
                        <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" />
                        Loading integrity timeline...
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
                        {/* Left 2 cols: Chronological Timeline */}
                        <div className="lg:col-span-2 space-y-3">
                          <div className="flex flex-wrap gap-2 text-[11px]">
                            <span className="px-2.5 py-1 rounded-full bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
                              Consent:{" "}
                              <strong>
                                {proctorSummary.consent_accepted_at
                                  ? formatISTDateTime(proctorSummary.consent_accepted_at, {
                                      includeSeconds: true,
                                    })
                                  : "Not Recorded"}
                              </strong>
                            </span>
                            {proctorSummary.precheck_metadata?.liveness_method && (
                              <span className="px-2.5 py-1 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399]">
                                Liveness: {proctorSummary.precheck_metadata.liveness_method}
                              </span>
                            )}
                            {proctorSummary.precheck_metadata?.api_latency_ms !== undefined && (
                              <span className="px-2.5 py-1 rounded-full bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
                                Precheck RTT: {proctorSummary.precheck_metadata.api_latency_ms} ms
                              </span>
                            )}
                          </div>

                          {proctorSummary.events?.length === 0 ? (
                            <p className="text-xs text-slate-500 italic py-4">
                              No proctoring anomalies recorded for this session.
                            </p>
                          ) : (
                            <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                              {proctorSummary.events.map((ev: any) => (
                                <div
                                  key={ev.id}
                                  className="p-3 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                                >
                                  <div className="space-y-0.5">
                                    <div className="flex items-center gap-2">
                                      <span className="font-bold uppercase text-[11px] px-2 py-0.5 rounded-full bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e]">
                                        {ev.event_type.replace(/_/g, " ")}
                                      </span>
                                      <span className="text-[11px] text-slate-500 tabular-nums">
                                        {formatISTDateTime(ev.timestamp, { includeSeconds: true })}
                                      </span>
                                    </div>
                                    <div className="text-[11px] text-slate-600 dark:text-slate-300">
                                      Advisory weight: +{ev.suspicion_points}
                                      {ev.question_id ? ` • Question #${ev.question_id}` : ""}
                                      {ev.metadata?.mode ? ` • ${ev.metadata.mode}` : ""}
                                    </div>
                                  </div>

                                  {ev.question_id && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleJumpToQuestion(proctorSummary.session_id, ev.question_id)
                                      }
                                      className="px-3 py-1 rounded-full bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] text-[#154c3c] dark:text-[#34d399] text-[11px] font-semibold inline-flex items-center gap-1 hover:bg-[#e3f1ec] transition self-start sm:self-auto"
                                    >
                                      <ExternalLink className="w-3 h-3" />
                                      Jump to Q#{ev.question_id}
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Right col: Human Proctor Review */}
                        <div className="p-4 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] space-y-3 h-fit">
                          <div className="text-xs font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                            Human Integrity Review Disposition
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                              Review Status
                            </label>
                            <select
                              value={reviewStatusInput}
                              onChange={(e) => setReviewStatusInput(e.target.value)}
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] text-xs font-semibold outline-none"
                            >
                              <option value="pending_review">Pending Review</option>
                              <option value="cleared">Cleared (Valid Session)</option>
                              <option value="under_investigation">Under Investigation</option>
                              <option value="flagged_confirmed">Flagged Confirmed</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                              Reviewer Notes
                            </label>
                            <textarea
                              rows={3}
                              value={reviewNotesInput}
                              onChange={(e) => setReviewNotesInput(e.target.value)}
                              placeholder="Document human review findings..."
                              className="w-full p-2.5 rounded-xl bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] text-xs outline-none"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={handleSaveProctorReview}
                            disabled={savingProctorReview}
                            className="w-full py-2 rounded-full bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white text-xs font-semibold transition disabled:opacity-60"
                          >
                            {savingProctorReview ? "Saving..." : "Save Review Decision"}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Tab 7: Cohort & Question Analytics, Re-evaluation Appeals & Grade Audit Trail */}
            {activeTab === "analytics" && (
              <div className="space-y-6">
                {/* Exam Selector */}
                <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 shadow-sm">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
                    <div>
                      <h3 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0] flex items-center gap-2">
                        <BarChart3 className="w-5 h-5 text-[#154c3c] dark:text-[#34d399]" />
                        Cohort &amp; Question Diagnostics
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Score distribution, cohort percentiles, per-question accuracy, observed difficulty, and time spent.
                      </p>
                    </div>
                    <select
                      value={selectedExamId || ""}
                      onChange={(e) => {
                        const id = Number(e.target.value);
                        setSelectedExamId(id);
                        loadAnalyticsAndAppeals(id);
                        loadProctorSessions(id);
                      }}
                      className="px-3.5 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-full text-xs font-semibold text-[#0f241d] dark:text-[#eaf4f0]"
                    >
                      {exams.map((ex) => (
                        <option key={ex.id} value={ex.id}>
                          {ex.title}
                        </option>
                      ))}
                    </select>
                  </div>

                  {loadingAnalytics || !examAnalytics ? (
                    <div className="py-8 text-center text-xs text-slate-500">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" />
                      Loading exam diagnostics...
                    </div>
                  ) : (
                    <div className="space-y-6">
                      {/* KPI & Percentile Strip */}
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 tabular-nums text-xs">
                        <div className="p-3.5 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
                          <div className="text-slate-500">Submitted / Terminated</div>
                          <div className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                            {examAnalytics.session_counts?.submitted || 0}{" "}
                            <span className="text-xs text-[#e56b55]">
                              ({examAnalytics.session_counts?.terminated || 0} term.)
                            </span>
                          </div>
                        </div>
                        <div className="p-3.5 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
                          <div className="text-slate-500">Mean Score</div>
                          <div className="text-lg font-bold text-[#154c3c] dark:text-[#34d399]">
                            {examAnalytics.cohort_distribution?.mean_percentage ?? "—"}%
                          </div>
                        </div>
                        <div className="p-3.5 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
                          <div className="text-slate-500">Median (P50)</div>
                          <div className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                            {examAnalytics.cohort_distribution?.percentiles?.p50 ?? "—"}%
                          </div>
                        </div>
                        <div className="p-3.5 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
                          <div className="text-slate-500">P75 / P90</div>
                          <div className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                            {examAnalytics.cohort_distribution?.percentiles?.p75 ?? "—"}% /{" "}
                            {examAnalytics.cohort_distribution?.percentiles?.p90 ?? "—"}%
                          </div>
                        </div>
                        <div className="p-3.5 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
                          <div className="text-slate-500">Pass Rate (≥40%)</div>
                          <div className="text-lg font-bold text-[#154c3c] dark:text-[#34d399]">
                            {examAnalytics.cohort_distribution?.pass_rate_pct ?? "—"}%
                          </div>
                        </div>
                      </div>

                      {/* Score Distribution Histogram */}
                      <div className="p-4 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
                        <div className="text-xs font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-3">
                          Score Distribution Histogram
                        </div>
                        <div className="grid grid-cols-5 gap-3 items-end h-28">
                          {(examAnalytics.cohort_distribution?.histogram || []).map((b: any) => {
                            const maxBucket = Math.max(
                              1,
                              ...(examAnalytics.cohort_distribution?.histogram || []).map(
                                (x: any) => x.count
                              )
                            );
                            const pctH = Math.round((b.count / maxBucket) * 100);
                            return (
                              <div key={b.range} className="flex flex-col items-center gap-1 h-full justify-end">
                                <span className="text-[11px] font-bold text-[#154c3c] dark:text-[#34d399] tabular-nums">
                                  {b.count}
                                </span>
                                <div
                                  className="w-full max-w-[44px] rounded-t-xl bg-[#154c3c] dark:bg-[#34d399] transition-all"
                                  style={{ height: `${Math.max(8, pctH)}%` }}
                                />
                                <span className="text-[10px] text-slate-500 tabular-nums">{b.range}</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Per-Question Diagnostics Table */}
                      {(examAnalytics.question_diagnostics || []).length > 0 && (
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="border-b border-[#dfe8e4] dark:border-[#1e352e] text-slate-400 uppercase tracking-wider">
                                <th className="py-2 px-3">Question</th>
                                <th className="py-2 px-3">Type</th>
                                <th className="py-2 px-3">Config / Observed Difficulty</th>
                                <th className="py-2 px-3">Accuracy</th>
                                <th className="py-2 px-3">Avg Marks</th>
                                <th className="py-2 px-3">Avg Time Spent</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-[#dfe8e4] dark:divide-[#1e352e]">
                              {examAnalytics.question_diagnostics.map((qd: any) => (
                                <tr key={qd.question_id}>
                                  <td className="py-2.5 px-3 max-w-xs truncate font-medium text-[#0f241d] dark:text-[#eaf4f0]">
                                    Q#{qd.question_id}: {qd.question_text}
                                  </td>
                                  <td className="py-2.5 px-3 uppercase text-[11px] text-slate-500">
                                    {qd.question_type.replace(/_/g, " ")}
                                  </td>
                                  <td className="py-2.5 px-3 capitalize">
                                    {qd.configured_difficulty} →{" "}
                                    <strong className="text-[#154c3c] dark:text-[#34d399]">
                                      {qd.observed_difficulty}
                                    </strong>
                                  </td>
                                  <td className="py-2.5 px-3 font-bold tabular-nums">{qd.accuracy_pct}%</td>
                                  <td className="py-2.5 px-3 tabular-nums">
                                    {qd.average_marks} / {qd.max_marks}
                                  </td>
                                  <td className="py-2.5 px-3 tabular-nums">{qd.average_time_spent_seconds}s</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Re-evaluation Appeals Queue */}
                <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 shadow-sm space-y-4">
                  <div className="flex items-center gap-2">
                    <Scale className="w-5 h-5 text-[#154c3c] dark:text-[#34d399]" />
                    <h3 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                      Re-evaluation Appeals Queue ({reevaluationQueue.length})
                    </h3>
                  </div>

                  {reevaluationQueue.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4">
                      No re-evaluation requests submitted for this examination.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {reevaluationQueue.map((req) => {
                        const draft = appealResolution[req.id] || {
                          new_marks: String(req.current_marks ?? 0),
                          new_feedback: "",
                          resolution_notes: "",
                        };
                        return (
                          <div
                            key={req.id}
                            className="p-4 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] space-y-3 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <strong className="text-[#0f241d] dark:text-[#eaf4f0]">
                                  {req.student_name}
                                </strong>{" "}
                                • Session #{req.session_id} • Question #{req.question_id} (Current:{" "}
                                {req.current_marks}/{req.max_marks})
                              </div>
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                  req.status === "approved"
                                    ? "bg-[#e3f1ec] text-[#154c3c]"
                                    : req.status === "rejected"
                                    ? "bg-[#e56b55]/15 text-[#c84b36]"
                                    : "bg-[#f5b82e]/20 text-amber-800"
                                }`}
                              >
                                {req.status}
                              </span>
                            </div>
                            <p className="text-slate-600 dark:text-slate-300">
                              <strong>Candidate Reason:</strong> {req.reason}
                            </p>

                            {req.status === "pending" ? (
                              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 pt-2 border-t border-[#dfe8e4] dark:border-[#1e352e]">
                                <input
                                  type="number"
                                  step="0.25"
                                  min={0}
                                  max={req.max_marks}
                                  value={draft.new_marks}
                                  onChange={(e) =>
                                    setAppealResolution((prev) => ({
                                      ...prev,
                                      [req.id]: { ...draft, new_marks: e.target.value },
                                    }))
                                  }
                                  placeholder="New marks"
                                  className="px-3 py-1.5 rounded-xl bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e]"
                                />
                                <input
                                  type="text"
                                  value={draft.resolution_notes}
                                  onChange={(e) =>
                                    setAppealResolution((prev) => ({
                                      ...prev,
                                      [req.id]: { ...draft, resolution_notes: e.target.value },
                                    }))
                                  }
                                  placeholder="Resolution reason (required)..."
                                  className="sm:col-span-2 px-3 py-1.5 rounded-xl bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e]"
                                />
                                <div className="flex gap-1.5">
                                  <button
                                    type="button"
                                    disabled={resolvingAppealId === req.id}
                                    onClick={() => handleResolveAppeal(req, "approve")}
                                    className="flex-1 py-1.5 px-3 rounded-full bg-[#154c3c] text-white font-semibold"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    disabled={resolvingAppealId === req.id}
                                    onClick={() => handleResolveAppeal(req, "reject")}
                                    className="flex-1 py-1.5 px-3 rounded-full bg-[#e56b55] text-white font-semibold"
                                  >
                                    Reject
                                  </button>
                                </div>
                              </div>
                            ) : (
                              req.resolution_notes && (
                                <p className="text-slate-500">
                                  <strong>Resolution:</strong> {req.resolution_notes}
                                </p>
                              )
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Grade Audit Trail Viewer */}
                <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-6 shadow-sm space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <History className="w-5 h-5 text-[#154c3c] dark:text-[#34d399]" />
                      <h3 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                        Immutable Grade Audit Trail
                      </h3>
                    </div>
                    {proctorSessions.length > 0 && (
                      <select
                        value={auditSessionId || ""}
                        onChange={(e) => loadSessionAuditTrail(Number(e.target.value))}
                        className="px-3.5 py-2 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-full text-xs font-semibold"
                      >
                        {proctorSessions.map((s) => (
                          <option key={s.session_id} value={s.session_id}>
                            Session #{s.session_id} — {s.student_name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {loadingAuditLogs ? (
                    <div className="py-4 text-xs text-slate-500">Loading audit trail...</div>
                  ) : gradeAuditLogs.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">
                      No manual grade changes or appeals logged for the selected session yet.
                    </p>
                  ) : (
                    <div className="space-y-2 text-xs">
                      {gradeAuditLogs.map((log) => (
                        <div
                          key={log.id}
                          className="p-3 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                        >
                          <div>
                            <span className="font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                              Q#{log.question_id}
                            </span>{" "}
                            • <span className="capitalize">{log.action.replace(/_/g, " ")}</span> by{" "}
                            <strong>{log.actor_name}</strong>
                            {log.reason && (
                              <span className="text-slate-500"> — {log.reason}</span>
                            )}
                          </div>
                          <div className="tabular-nums text-slate-600 dark:text-slate-300 flex items-center gap-3">
                            <span>
                              {log.old_marks !== null ? log.old_marks : "—"} →{" "}
                              <strong className="text-[#154c3c] dark:text-[#34d399]">
                                {log.new_marks}
                              </strong>
                            </span>
                            <span className="text-[11px] text-slate-400">
                              {formatISTDateTime(log.created_at, { includeSeconds: true })}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </main>

      {/* Results Publication Confirmation Modal */}
      {publishConfirmExam && (
        <div className="fixed inset-0 bg-[#09120f]/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#13221d] rounded-3xl max-w-md w-full p-6 shadow-2xl border border-[#dfe8e4] dark:border-[#1e352e]">
            <div className="w-12 h-12 rounded-2xl bg-[#e3f1ec] dark:bg-[#1e6b54]/40 text-[#154c3c] dark:text-[#34d399] flex items-center justify-center mb-4">
              <Send className="w-6 h-6" />
            </div>
            <h3 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-1">
              Publish Official Examination Results?
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300 mb-4">
              Publishing <strong>{publishConfirmExam.title}</strong> will immediately release scorecards and cohort percentiles to all candidates.
            </p>

            <div className="bg-[#f7faf9] dark:bg-[#09120f] rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] p-4 mb-5 space-y-2 text-xs tabular-nums">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">
                  Subjective Queue Items:
                </span>
                <strong className="text-[#0f241d] dark:text-[#eaf4f0]">
                  {examGradingSummary.total}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Graded &amp; Finalized:</span>
                <strong className="text-[#154c3c] dark:text-[#34d399]">
                  {examGradingSummary.graded}
                </strong>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">Pending / Ungraded:</span>
                <strong
                  className={
                    examGradingSummary.ungraded > 0
                      ? "text-[#e56b55]"
                      : "text-[#154c3c] dark:text-[#34d399]"
                  }
                >
                  {examGradingSummary.ungraded}
                </strong>
              </div>
            </div>

            {examGradingSummary.ungraded > 0 && (
              <div className="mb-5 p-3 rounded-2xl bg-[#f5b82e]/15 border border-[#f5b82e]/50 text-xs text-amber-800 dark:text-[#f5b82e] flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                <span>
                  There are still {examGradingSummary.ungraded} ungraded subjective response(s). You can finalize them first or publish now.
                </span>
              </div>
            )}

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setPublishConfirmExam(null)}
                disabled={isPublishingResults}
                className="flex-1 py-2.5 border border-[#dfe8e4] dark:border-[#1e352e] rounded-full text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-[#f7faf9] dark:hover:bg-[#09120f] transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmPublishResults}
                disabled={isPublishingResults}
                className="flex-1 py-2.5 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white rounded-full text-xs font-semibold transition flex items-center justify-center gap-1.5"
              >
                {isPublishingResults ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Publishing...
                  </>
                ) : (
                  <>
                    <CheckCircle className="w-3.5 h-3.5" />
                    Confirm &amp; Publish
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
