const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export class ApiError extends Error {
  status: number;
  data: any;

  constructor(status: number, message: string, data?: any) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

const AUTH_TOKEN_KEY = "auth_token";
const SESSION_TOKEN_PREFIX = "exam_session_token_";
const SESSION_ID_PREFIX = "exam_session_id_";

export function getExamSessionTokenKey(examId: number): string {
  return `${SESSION_TOKEN_PREFIX}${examId}`;
}

export function getExamSessionIdKey(examId: number): string {
  return `${SESSION_ID_PREFIX}${examId}`;
}

export function getExamSessionToken(examId: number): string | null {
  if (typeof window === "undefined" || !Number.isFinite(examId)) return null;
  return sessionStorage.getItem(getExamSessionTokenKey(examId));
}

export function setExamSessionToken(examId: number, token: string): void {
  if (typeof window === "undefined" || !Number.isFinite(examId) || !token) return;
  sessionStorage.setItem(getExamSessionTokenKey(examId), token);
}

export function getExamSessionId(examId: number): number | null {
  if (typeof window === "undefined" || !Number.isFinite(examId)) return null;
  const raw = sessionStorage.getItem(getExamSessionIdKey(examId));
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function setExamSessionId(examId: number, sessionId: number): void {
  if (typeof window === "undefined" || !Number.isFinite(examId) || !Number.isFinite(sessionId)) return;
  sessionStorage.setItem(getExamSessionIdKey(examId), String(sessionId));
}

export function clearExamSessionToken(examId?: number): void {
  if (typeof window === "undefined") return;
  // Remove legacy global key if present
  localStorage.removeItem("active_exam_session_token");

  if (examId !== undefined && Number.isFinite(examId)) {
    sessionStorage.removeItem(getExamSessionTokenKey(examId));
    return;
  }

  // Clear all per-exam session tokens and IDs (e.g., on login/logout)
  const keysToRemove: string[] = [];
  for (let i = 0; i < sessionStorage.length; i++) {
    const key = sessionStorage.key(i);
    if (key && (key.startsWith(SESSION_TOKEN_PREFIX) || key.startsWith(SESSION_ID_PREFIX))) {
      keysToRemove.push(key);
    }
  }
  keysToRemove.forEach((key) => sessionStorage.removeItem(key));
}

interface FetchAuthConfig {
  examSessionId?: number;
  sessionTokenOverride?: string;
}

async function fetchWithAuth(
  endpoint: string,
  options: RequestInit = {},
  authConfig?: FetchAuthConfig
): Promise<any> {
  const headers: Record<string, string> = {
    ...((options.headers as Record<string, string>) || {}),
  };

  if (authConfig?.examSessionId !== undefined) {
    // Exam-session scoped endpoints MUST use this exam's session_token ONLY—never login access_token
    const sessionToken =
      authConfig.sessionTokenOverride || getExamSessionToken(authConfig.examSessionId);

    if (!sessionToken) {
      throw new ApiError(
        401,
        "Missing exam session token for this examination. Please start or resume the exam."
      );
    }

    headers["Authorization"] = `Bearer ${sessionToken}`;
    headers["x-session-token"] = sessionToken;
  } else {
    // Standard user endpoints MUST use the regular login access_token
    const token = typeof window !== "undefined" ? localStorage.getItem(AUTH_TOKEN_KEY) : null;
    if (token && !headers["Authorization"]) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }

  if (!(options.body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    ...options,
    headers,
  });

  if (!response.ok) {
    let errorDetail = "An error occurred";
    let errorData = null;
    try {
      errorData = await response.json();
      errorDetail = errorData.detail || errorData.message || JSON.stringify(errorData);
    } catch {
      errorDetail = response.statusText;
    }
    throw new ApiError(response.status, errorDetail, errorData);
  }

  if (response.status === 204) {
    return null;
  }

  return response.json();
}

export const api = {
  // Auth (standard user token)
  login: async (credentials: { email: string; password: string }) => {
    return fetchWithAuth("/auth/login", {
      method: "POST",
      body: JSON.stringify(credentials),
    });
  },

  register: async (data: { name: string; email: string; password: string }) => {
    return fetchWithAuth("/auth/register", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  getMe: async () => {
    return fetchWithAuth("/auth/me");
  },

  provisionUser: async (data: {
    name: string;
    email: string;
    password: string;
    role: string;
    bootstrap_secret: string;
  }) => {
    return fetchWithAuth("/auth/provision", {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  // Dashboards (standard user token)
  getStudentDashboard: async () => fetchWithAuth("/student/dashboard"),
  getExaminerDashboard: async () => fetchWithAuth("/examiner/dashboard"),
  getAdminDashboard: async () => fetchWithAuth("/admin/dashboard"),

  // Exams (standard user token)
  getExams: async (params?: { subject?: string; is_published?: boolean }) => {
    const query = new URLSearchParams();
    if (params?.subject) query.set("subject", params.subject);
    if (params?.is_published !== undefined) query.set("is_published", String(params.is_published));
    return fetchWithAuth(`/exams?${query.toString()}`);
  },

  getExam: async (id: number) => fetchWithAuth(`/exams/${id}`),

  createExam: async (examData: any) => {
    return fetchWithAuth("/exams", {
      method: "POST",
      body: JSON.stringify(examData),
    });
  },

  updateExam: async (id: number, examData: any) => {
    return fetchWithAuth(`/exams/${id}`, {
      method: "PUT",
      body: JSON.stringify(examData),
    });
  },

  configureExamQuestions: async (examId: number, config: any) => {
    return fetchWithAuth(`/exams/${examId}/questions`, {
      method: "POST",
      body: JSON.stringify(config),
    });
  },

  publishExamResults: async (examId: number) => {
    return fetchWithAuth(`/exams/${examId}/publish-results`, {
      method: "POST",
    });
  },

  unpublishExamResults: async (examId: number) => {
    return fetchWithAuth(`/exams/${examId}/unpublish-results`, {
      method: "POST",
    });
  },

  checkHealthLatency: async (): Promise<{ ok: boolean; latencyMs: number }> => {
    const start = performance.now();
    try {
      const res = await fetch(`${API_BASE_URL}/health`, { cache: "no-store" });
      const latencyMs = Math.round(performance.now() - start);
      return { ok: res.ok, latencyMs };
    } catch {
      return { ok: false, latencyMs: Math.round(performance.now() - start) };
    }
  },

  getPrecheckStatus: async (examId: number) => {
    return fetchWithAuth(`/exams/${examId}/precheck-status`);
  },

  // Start exam uses standard student access_token and returns session_token
  startExam: async (
    examId: number,
    payload?: { consent_accepted?: boolean; precheck_metadata?: any }
  ) => {
    return fetchWithAuth(`/exams/${examId}/start`, {
      method: "POST",
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
  },

  // Paper retrieval uses standard user access_token
  getPaper: async (examId: number, sessionId?: number) => {
    const url = sessionId ? `/exams/${examId}/sessions/${sessionId}/paper` : `/exams/${examId}/paper`;
    return fetchWithAuth(url);
  },

  // Examination Session Endpoints (STRICTLY per-exam session_token)
  getSessionStatus: async (examId: number, sessionTokenOverride?: string) => {
    return fetchWithAuth(`/exams/${examId}/session/status`, {}, {
      examSessionId: examId,
      sessionTokenOverride,
    });
  },

  getSavedAnswers: async (examId: number, sessionTokenOverride?: string) => {
    return fetchWithAuth(`/exams/${examId}/answers`, {}, {
      examSessionId: examId,
      sessionTokenOverride,
    });
  },

  saveAnswer: async (
    examId: number,
    answerData: {
      question_id: number;
      selected_options?: number[];
      answer_text?: string;
      client_timestamp?: string;
      time_spent_seconds?: number;
    },
    sessionTokenOverride?: string
  ) => {
    return fetchWithAuth(
      `/exams/${examId}/answers`,
      {
        method: "POST",
        body: JSON.stringify(answerData),
      },
      {
        examSessionId: examId,
        sessionTokenOverride,
      }
    );
  },

  uploadImageAnswer: async (
    examId: number,
    questionId: number,
    file: File,
    sessionTokenOverride?: string
  ) => {
    const formData = new FormData();
    formData.append("file", file);
    return fetchWithAuth(
      `/exams/${examId}/answers/${questionId}/image`,
      {
        method: "POST",
        body: formData,
      },
      {
        examSessionId: examId,
        sessionTokenOverride,
      }
    );
  },

  submitExam: async (
    examId: number,
    sessionTokenOverride?: string,
    submitPayload?: { client_submitted_at?: string; buffered_answers?: any[] }
  ) => {
    return fetchWithAuth(
      `/exams/${examId}/submit`,
      {
        method: "POST",
        ...(submitPayload ? { body: JSON.stringify(submitPayload) } : {}),
      },
      {
        examSessionId: examId,
        sessionTokenOverride,
      }
    );
  },

  sendProctorEvent: async (
    examId: number,
    eventData: {
      event_type: string;
      suspicion_points?: number;
      question_id?: number;
      event_metadata?: any;
    },
    sessionTokenOverride?: string
  ) => {
    return fetchWithAuth(
      `/exams/${examId}/proctor/events`,
      {
        method: "POST",
        body: JSON.stringify(eventData),
      },
      {
        examSessionId: examId,
        sessionTokenOverride,
      }
    );
  },

  // Questions Management (Examiner - standard user token)
  getQuestions: async (params?: { subject?: string; difficulty?: string; question_type?: string }) => {
    const query = new URLSearchParams();
    if (params?.subject) query.set("subject", params.subject);
    if (params?.difficulty) query.set("difficulty", params.difficulty);
    if (params?.question_type) query.set("question_type", params.question_type);
    return fetchWithAuth(`/questions?${query.toString()}`);
  },

  createQuestion: async (questionData: any) => {
    return fetchWithAuth("/questions", {
      method: "POST",
      body: JSON.stringify(questionData),
    });
  },

  updateQuestion: async (id: number, questionData: any) => {
    return fetchWithAuth(`/questions/${id}`, {
      method: "PUT",
      body: JSON.stringify(questionData),
    });
  },

  deleteQuestion: async (id: number) => {
    return fetchWithAuth(`/questions/${id}`, {
      method: "DELETE",
    });
  },

  // Proctoring Analytics (Examiner/Admin - standard user token)
  getProctorSummary: async (examId: number, sessionId: number) => {
    return fetchWithAuth(`/exams/${examId}/sessions/${sessionId}/proctor/summary`);
  },

  reviewProctorSession: async (
    examId: number,
    sessionId: number,
    data: { review_status: string; review_notes?: string }
  ) => {
    return fetchWithAuth(`/exams/${examId}/sessions/${sessionId}/proctor/review`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  listExamProctorSessions: async (examId: number) => {
    return fetchWithAuth(`/exams/${examId}/proctor/sessions`);
  },

  getExamAnalytics: async (examId: number) => {
    return fetchWithAuth(`/exams/${examId}/analytics`);
  },

  // Grading Queue & Review (Examiner/Admin - standard user token)
  getGradingQueue: async (params?: { exam_id?: number; filter_status?: string }) => {
    const query = new URLSearchParams();
    if (params?.exam_id) query.set("exam_id", String(params.exam_id));
    if (params?.filter_status) query.set("filter_status", params.filter_status);
    return fetchWithAuth(`/grading/queue?${query.toString()}`);
  },

  triggerSessionAiGrading: async (sessionId: number) => {
    return fetchWithAuth(`/grading/sessions/${sessionId}/evaluate-subjective`, {
      method: "POST",
    });
  },

  gradeQuestion: async (
    sessionId: number,
    questionId: number,
    data: {
      marks_awarded: number;
      feedback?: string;
      finalize?: boolean;
      rubric_scores?: any;
      diagram_annotations?: any;
      reason?: string;
    }
  ) => {
    return fetchWithAuth(`/grading/sessions/${sessionId}/questions/${questionId}/grade`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  getGradeAuditTrail: async (sessionId: number) => {
    return fetchWithAuth(`/grading/sessions/${sessionId}/audit-trail`);
  },

  // Re-evaluation Appeals (Student & Examiner)
  submitReevaluationRequest: async (
    examId: number,
    sessionId: number,
    data: { question_id: number; reason: string }
  ) => {
    return fetchWithAuth(`/exams/${examId}/sessions/${sessionId}/reevaluations`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  getSessionReevaluations: async (examId: number, sessionId: number) => {
    return fetchWithAuth(`/exams/${examId}/sessions/${sessionId}/reevaluations`);
  },

  getReevaluationQueue: async (params?: { exam_id?: number; status?: string }) => {
    const query = new URLSearchParams();
    if (params?.exam_id) query.set("exam_id", String(params.exam_id));
    if (params?.status) query.set("status", params.status);
    return fetchWithAuth(`/grading/reevaluations?${query.toString()}`);
  },

  resolveReevaluationRequest: async (
    requestId: number,
    data: { action: "approve" | "reject"; new_marks?: number; new_feedback?: string; resolution_notes: string }
  ) => {
    return fetchWithAuth(`/grading/reevaluations/${requestId}/resolve`, {
      method: "POST",
      body: JSON.stringify(data),
    });
  },

  // Student Results (standard user token)
  getStudentResults: async (examId: number, sessionId: number) => {
    return fetchWithAuth(`/exams/${examId}/sessions/${sessionId}/student-results`);
  },
};
