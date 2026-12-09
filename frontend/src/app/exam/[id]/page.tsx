"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "@/lib/auth";
import { ThemeToggleButton } from "@/lib/theme";
import {
  api,
  ApiError,
  clearExamSessionToken,
  getExamSessionToken,
  setExamSessionId,
  setExamSessionToken,
} from "@/lib/api";
import { formatISTDateTime, parseServerTimestamp } from "@/lib/date";
import { PreExamReadinessGate } from "@/components/PreExamReadinessGate";
import {
  Clock,
  ShieldAlert,
  ShieldCheck,
  Camera,
  AlertTriangle,
  CheckCircle,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Send,
  Upload,
  Image as ImageIcon,
  Loader2,
  UserCheck,
  ArrowLeft,
  RefreshCw,
  Aperture,
  X,
  Eye,
  Users,
  WifiOff,
  Maximize2,
} from "lucide-react";

const ALLOWED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

type TrackingBadgeStatus =
  | "Initializing..."
  | "Face Verified"
  | "Gaze Alert"
  | "Multi-Face Alert"
  | "No Face Detected"
  | "Camera Blocked"
  | "Luminance Monitor";

interface StagedImageInfo {
  file: File;
  previewUrl: string;
  width?: number;
  height?: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function computeRemainingSecondsFromServer(data: {
  remaining_seconds?: unknown;
  expires_at?: string;
  server_time?: string;
}): number | null {
  if (typeof data.remaining_seconds === "number" && Number.isFinite(data.remaining_seconds)) {
    return Math.max(0, Math.floor(data.remaining_seconds));
  }
  const expDate = parseServerTimestamp(data.expires_at);
  const srvDate = parseServerTimestamp(data.server_time);
  if (expDate && srvDate) {
    const diffSec = Math.floor((expDate.getTime() - srvDate.getTime()) / 1000);
    if (Number.isFinite(diffSec)) {
      return Math.max(0, diffSec);
    }
  }
  return null;
}

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export default function ExamSessionPage() {
  const { id } = useParams();
  const examId = Number(id);
  const router = useRouter();
  const { user, isLoading: authLoading } = useAuth();

  // Session & Exam State
  const [exam, setExam] = useState<any>(null);
  const [session, setSession] = useState<any>(null);
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [questions, setQuestions] = useState<any[]>([]);
  const [answers, setAnswers] = useState<
    Record<
      number,
      {
        selected_options?: number[];
        answer_text?: string;
        image_path?: string;
        thumbnail_path?: string;
      }
    >
  >({});
  const [flaggedQuestions, setFlaggedQuestions] = useState<Set<number>>(new Set());
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isInitializing, setIsInitializing] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">("idle");

  // Timer State — null until /start resolves with an active in_progress session
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(null);
  const [isExpired, setIsExpired] = useState(false);

  // Precheck Gate, Offline Draft Buffering & Termination State
  const [showPrecheckGate, setShowPrecheckGate] = useState(false);
  const [terminatedState, setTerminatedState] = useState<{
    activity_type: string;
    reason: string;
    warning_counts: Record<string, number>;
    session_id?: number;
  } | null>(null);
  const [warningCountsByActivity, setWarningCountsByActivity] = useState<Record<string, number>>({});
  const [isOffline, setIsOffline] = useState(false);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);

  // Proctoring & Webcam State
  const [webcamActive, setWebcamActive] = useState(false);
  const [webcamPermissionDenied, setWebcamPermissionDenied] = useState(false);
  const [trackingBadge, setTrackingBadge] = useState<TrackingBadgeStatus>("Initializing...");
  const [proctorWarning, setProctorWarning] = useState<string | null>(null);
  const [subtleToast, setSubtleToast] = useState<string | null>(null);
  const [warningCount, setWarningCount] = useState(0);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Image Answer Studio State
  const [stagedImages, setStagedImages] = useState<Record<number, StagedImageInfo>>({});
  const [uploadedPreviews, setUploadedPreviews] = useState<Record<number, string>>({});
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [cameraOpenForQ, setCameraOpenForQ] = useState<number | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Refs for stable callbacks & single-execution guards
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const captureVideoRef = useRef<HTMLVideoElement | null>(null);
  const captureStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioCheckIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const heartbeatTimerRef = useRef<NodeJS.Timeout | null>(null);
  const faceCheckIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const toastTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const sessionTokenRef = useRef<string | null>(null);
  const sessionRef = useRef<any>(null);
  const examRef = useRef<any>(null);
  const activeQuestionIdRef = useRef<number | null>(null);
  const questionTimeSpentRef = useRef<Record<number, number>>({});
  const wasFullscreenRef = useRef<boolean>(false);
  const targetEndMsRef = useRef<number | null>(null);
  const autoSubmittedRef = useRef<boolean>(false);
  const isSubmittingRef = useRef<boolean>(false);
  const hasShownFirstWarningRef = useRef<boolean>(false);
  const lastBlurAtRef = useRef<number>(0);

  // TFJS Detector Refs & Telemetry Summary Ref
  const faceDetectorRef = useRef<any>(null);
  const faceMeshRef = useRef<any>(null);
  const proctorEngineRef = useRef<"tfjs" | "fallback">("tfjs");
  const isInferringRef = useRef<boolean>(false);
  const proctorHeartbeatSummaryRef = useRef<{
    tracking_status: TrackingBadgeStatus;
    face_count: number;
  }>({
    tracking_status: "Initializing...",
    face_count: 0,
  });

  const stopCaptureCamera = useCallback(() => {
    if (captureStreamRef.current) {
      captureStreamRef.current.getTracks().forEach((track) => track.stop());
      captureStreamRef.current = null;
    }
    if (captureVideoRef.current) {
      captureVideoRef.current.srcObject = null;
    }
    setCameraOpenForQ(null);
    setCameraError(null);
  }, []);

  const cleanupSession = useCallback(() => {
    if (heartbeatTimerRef.current) {
      clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
    if (faceCheckIntervalRef.current) {
      clearInterval(faceCheckIntervalRef.current);
      faceCheckIntervalRef.current = null;
    }
    if (audioCheckIntervalRef.current) {
      clearInterval(audioCheckIntervalRef.current);
      audioCheckIntervalRef.current = null;
    }
    if (audioStreamRef.current) {
      audioStreamRef.current.getTracks().forEach((track) => track.stop());
      audioStreamRef.current = null;
    }
    if (audioContextRef.current) {
      try {
        audioContextRef.current.close();
      } catch {
        // ignore close error
      }
      audioContextRef.current = null;
    }
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current);
      toastTimeoutRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore close errors
      }
      wsRef.current = null;
    }
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach((track) => track.stop());
      videoRef.current.srcObject = null;
    }
    stopCaptureCamera();
    if (faceDetectorRef.current?.dispose) {
      try {
        faceDetectorRef.current.dispose();
      } catch {
        // ignore disposal errors
      }
      faceDetectorRef.current = null;
    }
    if (faceMeshRef.current?.dispose) {
      try {
        faceMeshRef.current.dispose();
      } catch {
        // ignore disposal errors
      }
      faceMeshRef.current = null;
    }
  }, [stopCaptureCamera]);

  const routeToResults = useCallback(
    (sessionId?: number) => {
      cleanupSession();
      clearExamSessionToken(examId);
      if (sessionId) {
        setExamSessionId(examId, sessionId);
        router.replace(`/exam/${examId}/results?sessionId=${sessionId}`);
      } else {
        router.replace(`/exam/${examId}/results`);
      }
    },
    [cleanupSession, examId, router]
  );

  const handleAutoSubmitOnExpiry = useCallback(async () => {
    if (autoSubmittedRef.current || isSubmittingRef.current) return;
    const activeToken = sessionTokenRef.current || getExamSessionToken(examId);
    const activeSession = sessionRef.current;

    if (!activeToken || !activeSession || activeSession.session_status !== "in_progress") {
      return;
    }

    autoSubmittedRef.current = true;
    isSubmittingRef.current = true;
    setIsExpired(true);
    setIsSubmitting(true);

    try {
      await api.submitExam(examId, activeToken);
    } catch (e) {
      console.error("Auto-submit failed or already finalized:", e);
    } finally {
      routeToResults(activeSession.session_id);
    }
  }, [examId, routeToResults]);

  const getDraftStorageKey = useCallback(
    (sessionId: number) => `exam_drafts_${examId}_${sessionId}`,
    [examId]
  );

  const loadLocalDrafts = useCallback(
    (sessionId: number): Record<number, any> => {
      if (typeof window === "undefined") return {};
      try {
        const raw = localStorage.getItem(getDraftStorageKey(sessionId));
        return raw ? JSON.parse(raw) : {};
      } catch {
        return {};
      }
    },
    [getDraftStorageKey]
  );

  const persistLocalDraft = useCallback(
    (
      sessionId: number,
      questionId: number,
      payload: { selected_options?: number[]; answer_text?: string },
      dirty: boolean
    ) => {
      if (typeof window === "undefined") return;
      try {
        const current = loadLocalDrafts(sessionId);
        current[questionId] = {
          question_id: questionId,
          ...payload,
          client_timestamp: new Date().toISOString(),
          time_spent_seconds: questionTimeSpentRef.current[questionId] || 0,
          dirty,
        };
        localStorage.setItem(getDraftStorageKey(sessionId), JSON.stringify(current));
        const dirtyCount = Object.values(current).filter((d: any) => d?.dirty).length;
        setPendingSyncCount(dirtyCount);
      } catch {
        // ignore storage quota errors
      }
    },
    [getDraftStorageKey, loadLocalDrafts]
  );

  const flushLocalDrafts = useCallback(
    async (sessionId: number, activeToken: string): Promise<any[]> => {
      const drafts = loadLocalDrafts(sessionId);
      const dirtyItems = Object.values(drafts).filter((d: any) => d?.dirty);
      if (dirtyItems.length === 0) return [];

      const unsynced: any[] = [];
      for (const item of dirtyItems as any[]) {
        try {
          await api.saveAnswer(
            examId,
            {
              question_id: item.question_id,
              selected_options: item.selected_options,
              answer_text: item.answer_text,
              client_timestamp: item.client_timestamp,
              time_spent_seconds: item.time_spent_seconds,
            },
            activeToken
          );
          drafts[item.question_id] = { ...item, dirty: false };
        } catch {
          unsynced.push({
            question_id: item.question_id,
            selected_options: item.selected_options,
            answer_text: item.answer_text,
            client_timestamp: item.client_timestamp,
            time_spent_seconds: item.time_spent_seconds,
          });
        }
      }
      if (typeof window !== "undefined") {
        try {
          localStorage.setItem(getDraftStorageKey(sessionId), JSON.stringify(drafts));
        } catch {
          // ignore
        }
      }
      setPendingSyncCount(unsynced.length);
      return unsynced;
    },
    [examId, getDraftStorageKey, loadLocalDrafts]
  );

  const handleProctorTermination = useCallback(
    (payload: {
      activity_type?: string | null;
      reason?: string | null;
      warning_counts?: Record<string, number>;
    }) => {
      const activeSession = sessionRef.current;
      const activeToken = sessionTokenRef.current || getExamSessionToken(examId);
      if (activeSession?.session_id && activeToken) {
        flushLocalDrafts(activeSession.session_id, activeToken).catch(() => {});
      }
      if (activeSession) {
        sessionRef.current = { ...activeSession, session_status: "terminated", submission_status: "submitted" };
      }
      isSubmittingRef.current = true;
      autoSubmittedRef.current = true;
      setProctorWarning(null);
      setSubtleToast(null);
      setShowSubmitModal(false);
      cleanupSession();
      clearExamSessionToken(examId);
      setTerminatedState({
        activity_type: payload.activity_type || "proctoring_violation",
        reason: payload.reason || "proctor_threshold_exceeded",
        warning_counts: payload.warning_counts || {},
        session_id: activeSession?.session_id,
      });
    },
    [cleanupSession, examId, flushLocalDrafts]
  );

  // First-Violation Modal Rule: block modal only on the first violation; subtle toast thereafter
  const triggerProctorWarning = useCallback((message: string) => {
    setWarningCount((c) => c + 1);
    if (!hasShownFirstWarningRef.current) {
      hasShownFirstWarningRef.current = true;
      setProctorWarning(message);
    } else {
      setSubtleToast(message);
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
      toastTimeoutRef.current = setTimeout(() => {
        setSubtleToast(null);
      }, 4500);
    }
  }, []);

  const handleProctorOutcome = useCallback(
    (outcome: any) => {
      if (!outcome) return;
      if (outcome.proctor_warning_counts) {
        setWarningCountsByActivity(outcome.proctor_warning_counts);
        const total = Object.values(outcome.proctor_warning_counts as Record<string, number>).reduce(
          (acc, v) => acc + Number(v || 0),
          0
        );
        setWarningCount(total);
      }
      if (outcome.session_terminated) {
        handleProctorTermination({
          activity_type: outcome.terminated_activity || outcome.activity_type || outcome.event_type,
          reason: outcome.termination_reason,
          warning_counts: outcome.proctor_warning_counts,
        });
      }
    },
    [handleProctorTermination]
  );

  const sendProctorTelemetry = useCallback(
    (eventType: string, metadata: any = {}, suspicionPoints = 5) => {
      const activeToken = sessionTokenRef.current || getExamSessionToken(examId);
      const activeSession = sessionRef.current;

      // Never send proctor events before an active session token exists or after submission/termination
      if (
        !activeToken ||
        !activeSession ||
        activeSession.session_status !== "in_progress" ||
        isSubmittingRef.current ||
        autoSubmittedRef.current
      ) {
        return;
      }

      const enrichedMeta = {
        ...metadata,
        session_id: activeSession.session_id,
        question_id: metadata?.question_id ?? activeQuestionIdRef.current ?? undefined,
        client_timestamp: metadata?.client_timestamp || new Date().toISOString(),
      };

      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: "event",
            event_type: eventType,
            suspicion_points: suspicionPoints,
            question_id: enrichedMeta.question_id,
            metadata: enrichedMeta,
          })
        );
      } else {
        api
          .sendProctorEvent(
            examId,
            {
              event_type: eventType,
              suspicion_points: suspicionPoints,
              question_id: enrichedMeta.question_id,
              event_metadata: enrichedMeta,
            },
            activeToken
          )
          .then((res) => handleProctorOutcome(res))
          .catch(() => {});
      }
    },
    [examId, handleProctorOutcome]
  );

  const runLuminanceFallbackCheck = useCallback(
    (
      video: HTMLVideoElement,
      canvas: HTMLCanvasElement,
      counters: { noFace: number }
    ) => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      canvas.width = 64;
      canvas.height = 48;
      ctx.drawImage(video, 0, 0, 64, 48);

      const frameData = ctx.getImageData(0, 0, 64, 48);
      let brightnessSum = 0;
      for (let i = 0; i < frameData.data.length; i += 4) {
        brightnessSum +=
          (frameData.data[i] + frameData.data[i + 1] + frameData.data[i + 2]) / 3;
      }
      const avgBrightness = brightnessSum / (frameData.data.length / 4);

      if (avgBrightness < 10) {
        counters.noFace++;
        setTrackingBadge("No Face Detected");
        proctorHeartbeatSummaryRef.current = {
          tracking_status: "No Face Detected",
          face_count: 0,
        };
        if (counters.noFace >= 3) {
          triggerProctorWarning(
            "Camera appears covered or obstructed. Ensure your face is clearly visible."
          );
          sendProctorTelemetry(
            "no_face",
            { duration_seconds: counters.noFace * 2, mode: "luminance_fallback" },
            10
          );
        }
      } else {
        counters.noFace = 0;
        setTrackingBadge("Luminance Monitor");
        proctorHeartbeatSummaryRef.current = {
          tracking_status: "Luminance Monitor",
          face_count: 1,
        };
      }
    },
    [sendProctorTelemetry, triggerProctorWarning]
  );

  const startFaceDetectionLoop = useCallback(async () => {
    if (faceCheckIntervalRef.current) clearInterval(faceCheckIntervalRef.current);

    // Attempt client-side TensorFlow.js + MediaPipe FaceDetector & FaceMesh initialization
    try {
      const tf = await import("@tensorflow/tfjs");
      await tf.setBackend("webgl");
      await tf.ready();

      const [faceDetection, faceLandmarksDetection] = await Promise.all([
        import("@tensorflow-models/face-detection"),
        import("@tensorflow-models/face-landmarks-detection"),
      ]);

      const [detector, meshDetector] = await Promise.all([
        faceDetection.createDetector(
          faceDetection.SupportedModels.MediaPipeFaceDetector,
          {
            runtime: "tfjs",
            modelType: "short",
            maxFaces: 5,
          }
        ),
        faceLandmarksDetection.createDetector(
          faceLandmarksDetection.SupportedModels.MediaPipeFaceMesh,
          {
            runtime: "tfjs",
            refineLandmarks: false,
            maxFaces: 2,
          }
        ),
      ]);

      faceDetectorRef.current = detector;
      faceMeshRef.current = meshDetector;
      proctorEngineRef.current = "tfjs";
      setTrackingBadge("Face Verified");
      proctorHeartbeatSummaryRef.current = {
        tracking_status: "Face Verified",
        face_count: 1,
      };
    } catch (err) {
      console.warn(
        "TFJS/WebGL FaceDetector initialization failed, falling back to luminance monitoring:",
        err
      );
      proctorEngineRef.current = "fallback";
      setTrackingBadge("Luminance Monitor");
    }

    const counters = {
      noFace: 0,
      gazeAway: 0,
      multiFaceCooldown: 0,
    };

    faceCheckIntervalRef.current = setInterval(async () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (
        !video ||
        !canvas ||
        video.paused ||
        video.ended ||
        video.readyState < 2 ||
        video.videoWidth === 0 ||
        isInferringRef.current
      ) {
        return;
      }

      if (
        proctorEngineRef.current === "fallback" ||
        !faceDetectorRef.current ||
        !faceMeshRef.current
      ) {
        runLuminanceFallbackCheck(video, canvas, counters);
        return;
      }

      isInferringRef.current = true;
      try {
        // Draw video frame onto hidden canvas for clean inference
        canvas.width = video.videoWidth || 320;
        canvas.height = video.videoHeight || 240;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        const faces = await faceDetectorRef.current.estimateFaces(canvas, {
          flipHorizontal: false,
        });

        // 1. Face Absent (no_face): 0 faces for 3 consecutive checks -> suspicion_points: 10
        if (!faces || faces.length === 0) {
          counters.noFace++;
          counters.gazeAway = 0;
          counters.multiFaceCooldown = 0;
          setTrackingBadge("No Face Detected");
          proctorHeartbeatSummaryRef.current = {
            tracking_status: "No Face Detected",
            face_count: 0,
          };

          if (counters.noFace >= 3 && counters.noFace % 3 === 0) {
            triggerProctorWarning(
              "No face detected in webcam view. Please stay centered in front of your camera."
            );
            sendProctorTelemetry(
              "no_face",
              {
                duration_seconds: counters.noFace * 2,
                consecutive_checks: counters.noFace,
                engine: "tfjs_mediapipe",
              },
              10
            );
          }
          return;
        }

        // 2. Multiple Faces (multiple_faces): faces.length > 1 -> suspicion_points: 20
        if (faces.length > 1) {
          counters.noFace = 0;
          counters.gazeAway = 0;
          setTrackingBadge("Multi-Face Alert");
          proctorHeartbeatSummaryRef.current = {
            tracking_status: "Multi-Face Alert",
            face_count: faces.length,
          };

          if (counters.multiFaceCooldown === 0) {
            triggerProctorWarning(
              "Multiple faces detected in the camera frame. Only the registered candidate may be present."
            );
            sendProctorTelemetry(
              "multiple_faces",
              { face_count: faces.length, engine: "tfjs_mediapipe" },
              20
            );
            counters.multiFaceCooldown = 2;
          } else {
            counters.multiFaceCooldown--;
          }
          return;
        }

        // Single face present -> check FaceMesh gaze/head pose
        counters.noFace = 0;
        counters.multiFaceCooldown = 0;

        const meshFaces = await faceMeshRef.current.estimateFaces(canvas, {
          flipHorizontal: false,
        });

        if (meshFaces && meshFaces.length > 0 && meshFaces[0].keypoints?.length >= 455) {
          const kp = meshFaces[0].keypoints;
          const noseTip = kp[1] || kp[4];
          const leftEyeOuter = kp[33];
          const rightEyeOuter = kp[263];
          const leftEar = kp[234];
          const rightEar = kp[454];
          const forehead = kp[10];
          const chin = kp[152];

          if (
            noseTip &&
            leftEyeOuter &&
            rightEyeOuter &&
            leftEar &&
            rightEar &&
            forehead &&
            chin
          ) {
            const eyeMidX = (leftEyeOuter.x + rightEyeOuter.x) / 2;
            const eyeMidY = (leftEyeOuter.y + rightEyeOuter.y) / 2;
            const eyeSpan = Math.max(
              1,
              Math.hypot(rightEyeOuter.x - leftEyeOuter.x, rightEyeOuter.y - leftEyeOuter.y)
            );
            const earMidX = (leftEar.x + rightEar.x) / 2;
            const earSpan = Math.max(1, Math.abs(rightEar.x - leftEar.x));
            const faceHeight = Math.max(
              1,
              Math.hypot(chin.x - forehead.x, chin.y - forehead.y)
            );

            const yawRatio = Math.abs(noseTip.x - eyeMidX) / eyeSpan;
            const earYawRatio = Math.abs(noseTip.x - earMidX) / earSpan;
            const pitchRatio = (noseTip.y - eyeMidY) / faceHeight;

            const isGazeDeviated =
              yawRatio > 0.34 ||
              earYawRatio > 0.28 ||
              pitchRatio < 0.01 ||
              pitchRatio > 0.37;

            if (isGazeDeviated) {
              counters.gazeAway++;
              setTrackingBadge("Gaze Alert");
              proctorHeartbeatSummaryRef.current = {
                tracking_status: "Gaze Alert",
                face_count: 1,
              };

              // 3. Gaze Away sustained for 3 consecutive checks -> suspicion_points: 8
              if (counters.gazeAway >= 3 && counters.gazeAway % 3 === 0) {
                triggerProctorWarning(
                  "Sustained gaze deviation detected. Please keep your focus on the examination screen."
                );
                sendProctorTelemetry(
                  "gaze_deviation",
                  {
                    reason: "gaze_away",
                    yaw_ratio: Number(yawRatio.toFixed(3)),
                    ear_yaw_ratio: Number(earYawRatio.toFixed(3)),
                    pitch_ratio: Number(pitchRatio.toFixed(3)),
                    duration_seconds: counters.gazeAway * 2,
                    engine: "tfjs_facemesh",
                  },
                  8
                );
              }
              return;
            }
          }
        }

        counters.gazeAway = 0;
        setTrackingBadge("Face Verified");
        proctorHeartbeatSummaryRef.current = {
          tracking_status: "Face Verified",
          face_count: 1,
        };
      } catch (err) {
        console.warn("Face inference cycle fallback:", err);
        proctorEngineRef.current = "fallback";
        runLuminanceFallbackCheck(video, canvas, counters);
      } finally {
        isInferringRef.current = false;
      }
    }, 2000);
  }, [runLuminanceFallbackCheck, sendProctorTelemetry, triggerProctorWarning]);

  const startAudioAnomalyMonitor = useCallback(
    async (examObj: any) => {
      if (examObj?.proctoring_settings?.audio_monitoring_enabled === false) return;
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
      if (typeof window === "undefined" || !window.AudioContext) return;

      try {
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        audioStreamRef.current = micStream;
        const ctx = new window.AudioContext();
        audioContextRef.current = ctx;
        const source = ctx.createMediaStreamSource(micStream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        source.connect(analyser);

        const dataArray = new Uint8Array(analyser.frequencyBinCount);
        let sustainedSpeechChecks = 0;

        if (audioCheckIntervalRef.current) clearInterval(audioCheckIntervalRef.current);
        audioCheckIntervalRef.current = setInterval(() => {
          if (isSubmittingRef.current || autoSubmittedRef.current) return;
          analyser.getByteTimeDomainData(dataArray);
          let sumSq = 0;
          for (let i = 0; i < dataArray.length; i++) {
            const norm = (dataArray[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / dataArray.length);
          // Low-noise sustained threshold: ignore brief spikes; require 3 consecutive 2s checks
          if (rms > 0.085) {
            sustainedSpeechChecks += 1;
            if (sustainedSpeechChecks >= 3 && sustainedSpeechChecks % 3 === 0) {
              triggerProctorWarning(
                "Sustained voice or audio anomaly detected. Please maintain a quiet examination environment."
              );
              sendProctorTelemetry(
                "voice_detected",
                {
                  rms_level: Number(rms.toFixed(3)),
                  sustained_seconds: sustainedSpeechChecks * 2,
                  mode: "web_audio_rms",
                },
                10
              );
            }
          } else {
            sustainedSpeechChecks = 0;
          }
        }, 2000);
      } catch {
        // Optional audio monitoring: gracefully skip if mic denied/absent
      }
    },
    [sendProctorTelemetry, triggerProctorWarning]
  );

  const setupWebcam = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setWebcamPermissionDenied(true);
      setTrackingBadge("Camera Blocked");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 240 } },
        audio: false,
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
        setWebcamActive(true);
        startFaceDetectionLoop();
      } else {
        stream.getTracks().forEach((t) => t.stop());
      }
    } catch (err) {
      console.warn("Webcam access rejected:", err);
      setWebcamPermissionDenied(true);
      setTrackingBadge("Camera Blocked");
      sendProctorTelemetry(
        "unauthorized_device",
        { reason: "Webcam access denied by candidate" },
        20
      );
    }
  }, [sendProctorTelemetry, startFaceDetectionLoop]);

  const connectProctorWebSocket = useCallback(
    (sessionId: number, token: string) => {
      const wsUrl = `${
        process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:8000"
      }/ws/proctor/${sessionId}?token=${encodeURIComponent(token)}`;
      try {
        const ws = new WebSocket(wsUrl);
        wsRef.current = ws;

        ws.onopen = () => {
          heartbeatTimerRef.current = setInterval(() => {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(
                JSON.stringify({
                  type: "heartbeat",
                  tracking_status: proctorHeartbeatSummaryRef.current.tracking_status,
                  face_count: proctorHeartbeatSummaryRef.current.face_count,
                  proctor_engine: proctorEngineRef.current,
                  active_question_id: activeQuestionIdRef.current,
                  elapsed_seconds: 10,
                  client_timestamp: new Date().toISOString(),
                })
              );
            }
          }, 10000);
        };

        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data);
            if (msg.type === "error" && msg.code === "CONCURRENT_SESSION_DETECTED") {
              triggerProctorWarning(
                "Duplicate active examination session detected. Another tab or device has opened this exam."
              );
            } else if (msg.type === "event_ack") {
              handleProctorOutcome(msg);
            } else if (msg.type === "session_terminated") {
              handleProctorTermination({
                activity_type: msg.activity_type,
                reason: msg.termination_reason,
                warning_counts: msg.proctor_warning_counts,
              });
            }
          } catch {
            // ignore non-JSON frames
          }
        };

        ws.onclose = () => {
          if (heartbeatTimerRef.current) {
            clearInterval(heartbeatTimerRef.current);
            heartbeatTimerRef.current = null;
          }
        };
      } catch (e) {
        console.warn("WebSocket proctoring connection failed", e);
      }
    },
    [handleProctorOutcome, handleProctorTermination, triggerProctorWarning]
  );

  // Start or resume the active timed exam session
  const beginActiveSession = useCallback(
    async (
      precheckPayload?: { consent_accepted: boolean; precheck_metadata: any },
      examDataOverride?: any
    ) => {
      try {
        setIsInitializing(true);
        setShowPrecheckGate(false);
        setInitError(null);
        autoSubmittedRef.current = false;
        isSubmittingRef.current = false;

        // Request fullscreen cleanly on user-initiated start
        if (precheckPayload && typeof document !== "undefined" && document.documentElement.requestFullscreen) {
          try {
            await document.documentElement.requestFullscreen();
            wasFullscreenRef.current = true;
          } catch {
            // Non-blocking if browser disallows fullscreen
          }
        }

        const startRes = await api.startExam(examId, precheckPayload);
        if (startRes?.session_id) {
          setExamSessionId(examId, startRes.session_id);
        }

        if (startRes.session_status === "terminated") {
          handleProctorTermination({
            activity_type: startRes.terminated_activity,
            reason: startRes.termination_reason,
            warning_counts: startRes.proctor_warning_counts,
          });
          return;
        }

        // Already-completed guard: route cleanly to results without calling /submit
        if (
          startRes.session_status === "completed" ||
          startRes.session_status === "timed_out" ||
          startRes.submission_status === "submitted"
        ) {
          routeToResults(startRes.session_id);
          return;
        }

        if (!startRes.session_token || startRes.session_status !== "in_progress") {
          throw new Error("Unable to establish an active examination session.");
        }

        // Persist per-exam session_token in sessionStorage + React state/ref BEFORE session-scoped API calls
        setExamSessionToken(examId, startRes.session_token);
        sessionTokenRef.current = startRes.session_token;
        sessionRef.current = startRes;
        setSessionToken(startRes.session_token);
        setSession(startRes);

        const initialCounts = startRes.proctor_warning_counts || {};
        setWarningCountsByActivity(initialCounts);
        const totalWarnings = Object.values(initialCounts as Record<string, number>).reduce(
          (acc, v) => acc + Number(v || 0),
          0
        );
        setWarningCount(totalWarnings);
        if (totalWarnings > 0) {
          hasShownFirstWarningRef.current = true;
        }

        const initialRemaining = computeRemainingSecondsFromServer(startRes);
        if (initialRemaining === null) {
          throw new Error("Invalid server timer response. Please try refreshing.");
        }
        if (initialRemaining <= 0) {
          targetEndMsRef.current = Date.now();
          setRemainingSeconds(0);
          setIsInitializing(false);
          await handleAutoSubmitOnExpiry();
          return;
        }

        targetEndMsRef.current = Date.now() + initialRemaining * 1000;
        setRemainingSeconds(initialRemaining);

        if (startRes.paper?.questions) {
          setQuestions(startRes.paper.questions);
        } else {
          const paperRes = await api.getPaper(examId, startRes.session_id);
          setQuestions(paperRes.questions || []);
        }

        // Restore saved server answers and merge any dirty local buffered drafts
        const map: Record<number, any> = {};
        try {
          const savedAnswers = await api.getSavedAnswers(examId, startRes.session_token);
          for (const a of savedAnswers) {
            map[a.question_id] = {
              selected_options: a.selected_options || [],
              answer_text: a.answer_text || "",
              image_path: a.image_path || null,
              thumbnail_path: a.thumbnail_path || null,
            };
          }
        } catch (e) {
          console.warn("Could not restore saved answers", e);
        }

        const localDrafts = loadLocalDrafts(startRes.session_id);
        for (const [qIdStr, draft] of Object.entries(localDrafts)) {
          const qId = Number(qIdStr);
          if (draft?.dirty) {
            map[qId] = {
              ...map[qId],
              selected_options: draft.selected_options ?? map[qId]?.selected_options,
              answer_text: draft.answer_text ?? map[qId]?.answer_text,
            };
          }
        }
        setAnswers(map);

        connectProctorWebSocket(startRes.session_id, startRes.session_token);
        setupWebcam();
        startAudioAnomalyMonitor(examDataOverride || examRef.current);
        flushLocalDrafts(startRes.session_id, startRes.session_token).catch(() => {});
      } catch (err: any) {
        console.error("Initialization error:", err);
        if (err instanceof ApiError && err.status === 400 && err.message.includes("submitted")) {
          routeToResults();
          return;
        }
        setInitError(err.message || "Failed to initialize examination.");
      } finally {
        setIsInitializing(false);
      }
    },
    [
      connectProctorWebSocket,
      examId,
      flushLocalDrafts,
      handleAutoSubmitOnExpiry,
      handleProctorTermination,
      loadLocalDrafts,
      routeToResults,
      setupWebcam,
      startAudioAnomalyMonitor,
    ]
  );

  // 1. Initialize Examination (Precheck Gate before starting new timed session)
  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      router.push("/login");
      return;
    }
    if (!Number.isFinite(examId) || examId <= 0) {
      setInitError("Invalid examination ID.");
      setIsInitializing(false);
      return;
    }

    let cancelled = false;

    const initializeExam = async () => {
      try {
        setIsInitializing(true);
        setInitError(null);

        const [examData, precheck] = await Promise.all([
          api.getExam(examId),
          api.getPrecheckStatus(examId).catch(() => null),
        ]);
        if (cancelled) return;
        setExam(examData);
        examRef.current = examData;

        if (precheck?.session_status === "terminated") {
          handleProctorTermination({
            activity_type: precheck.terminated_activity,
            reason: precheck.termination_reason,
            warning_counts: precheck.proctor_warning_counts,
          });
          setIsInitializing(false);
          return;
        }

        if (
          precheck?.session_status === "completed" ||
          precheck?.session_status === "timed_out" ||
          precheck?.submission_status === "submitted"
        ) {
          routeToResults(precheck.session_id);
          return;
        }

        if (precheck?.has_session && precheck?.session_status === "in_progress") {
          await beginActiveSession(undefined, examData);
          return;
        }

        // Fresh attempt: display Pre-Exam Readiness, Liveness & Consent Gate before starting timer
        setShowPrecheckGate(true);
        setIsInitializing(false);
      } catch (err: any) {
        if (cancelled) return;
        setInitError(err.message || "Failed to load examination details.");
        setIsInitializing(false);
      }
    };

    initializeExam();

    return () => {
      cancelled = true;
      cleanupSession();
    };
  }, [
    user,
    authLoading,
    examId,
    router,
    beginActiveSession,
    cleanupSession,
    handleProctorTermination,
    routeToResults,
  ]);

  // 2. Countdown Timer + Server Status Sync (only active once session_token & in_progress session exist)
  useEffect(() => {
    if (
      isInitializing ||
      !session ||
      !sessionToken ||
      session.session_status !== "in_progress" ||
      session.submission_status === "submitted" ||
      targetEndMsRef.current === null
    ) {
      return;
    }

    const tick = () => {
      if (targetEndMsRef.current === null || autoSubmittedRef.current || isSubmittingRef.current) {
        return;
      }
      const nextRemaining = Math.max(0, Math.ceil((targetEndMsRef.current - Date.now()) / 1000));
      setRemainingSeconds(nextRemaining);
      if (nextRemaining <= 0) {
        handleAutoSubmitOnExpiry();
      }
    };

    tick();
    const countdownInterval = setInterval(tick, 1000);

    // Periodic server sync every 30s using GET /exams/{id}/session/status with session_token
    const syncInterval = setInterval(async () => {
      if (autoSubmittedRef.current || isSubmittingRef.current) return;
      const activeToken = sessionTokenRef.current || getExamSessionToken(examId);
      if (!activeToken) return;

      try {
        const statusRes = await api.getSessionStatus(examId, activeToken);
        if (statusRes.session_status === "terminated") {
          handleProctorTermination({
            activity_type: statusRes.terminated_activity,
            reason: statusRes.termination_reason,
            warning_counts: statusRes.proctor_warning_counts,
          });
          return;
        }
        if (
          statusRes.session_status === "completed" ||
          statusRes.session_status === "timed_out" ||
          statusRes.submission_status === "submitted"
        ) {
          routeToResults(statusRes.session_id);
          return;
        }

        if (statusRes.proctor_warning_counts) {
          setWarningCountsByActivity(statusRes.proctor_warning_counts);
        }

        const serverRemaining = computeRemainingSecondsFromServer(statusRes);
        if (serverRemaining !== null) {
          targetEndMsRef.current = Date.now() + serverRemaining * 1000;
          setRemainingSeconds(serverRemaining);
          if (serverRemaining <= 0) {
            handleAutoSubmitOnExpiry();
          }
        }
      } catch (err) {
        // Ignore transient network errors; countdown continues safely from last server sync
        console.warn("Session status sync skipped:", err);
      }
    }, 30000);

    return () => {
      clearInterval(countdownInterval);
      clearInterval(syncInterval);
    };
  }, [isInitializing, session, sessionToken, examId, handleAutoSubmitOnExpiry, routeToResults]);

  // Track active question ID & per-question elapsed seconds
  useEffect(() => {
    const activeQ = questions[currentIndex];
    activeQuestionIdRef.current = activeQ?.id ?? null;
    if (!activeQ || isInitializing || !session || session.session_status !== "in_progress") return;

    const secTimer = setInterval(() => {
      if (isSubmittingRef.current || autoSubmittedRef.current) return;
      const qid = activeQuestionIdRef.current;
      if (qid) {
        questionTimeSpentRef.current[qid] = (questionTimeSpentRef.current[qid] || 0) + 1;
      }
    }, 1000);
    return () => clearInterval(secTimer);
  }, [questions, currentIndex, isInitializing, session]);

  // Connectivity & Local Draft Auto-Sync Listener
  useEffect(() => {
    if (typeof window === "undefined") return;
    setIsOffline(!navigator.onLine);

    const handleOnline = () => {
      setIsOffline(false);
      const activeSession = sessionRef.current;
      const activeToken = sessionTokenRef.current || getExamSessionToken(examId);
      if (activeSession?.session_id && activeToken && activeSession.session_status === "in_progress") {
        flushLocalDrafts(activeSession.session_id, activeToken);
      }
    };
    const handleOffline = () => setIsOffline(true);

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    const retryInterval = setInterval(() => {
      if (navigator.onLine) {
        const activeSession = sessionRef.current;
        const activeToken = sessionTokenRef.current || getExamSessionToken(examId);
        if (activeSession?.session_id && activeToken && activeSession.session_status === "in_progress") {
          flushLocalDrafts(activeSession.session_id, activeToken);
        }
      }
    }, 10000);

    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      clearInterval(retryInterval);
    };
  }, [examId, flushLocalDrafts]);

  // 3. Browser-Side Proctoring Deterrents (active only when session is in_progress)
  useEffect(() => {
    if (isInitializing || !session || session.session_status !== "in_progress") {
      return;
    }

    const handleVisibilityChange = () => {
      if (document.hidden) {
        triggerProctorWarning(
          "Tab switch detected. Navigating away from the examination window is logged."
        );
        sendProctorTelemetry("tab_switch", { timestamp: new Date().toISOString() }, 15);
      }
    };

    const handleWindowBlur = () => {
      const nowMs = Date.now();
      if (nowMs - lastBlurAtRef.current < 800) return;
      lastBlurAtRef.current = nowMs;
      triggerProctorWarning(
        "Window focus lost. Please stay focused on the examination screen."
      );
      sendProctorTelemetry("window_blur", { event: "window_blur" }, 10);
    };

    const handleFullscreenChange = () => {
      if (document.fullscreenElement) {
        wasFullscreenRef.current = true;
      } else if (wasFullscreenRef.current) {
        wasFullscreenRef.current = false;
        triggerProctorWarning(
          "Fullscreen mode exited. Please remain in fullscreen during the examination."
        );
        sendProctorTelemetry("full_screen_exit", { event: "fullscreen_exit" }, 10);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", handleWindowBlur);
    document.addEventListener("fullscreenchange", handleFullscreenChange);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", handleWindowBlur);
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, [isInitializing, session, sendProctorTelemetry, triggerProctorWarning]);

  // Stop capture camera when switching away from an image_upload question
  useEffect(() => {
    if (cameraOpenForQ !== null) {
      const activeQ = questions[currentIndex];
      if (!activeQ || activeQ.id !== cameraOpenForQ) {
        stopCaptureCamera();
      }
    }
    setImageError(null);
  }, [currentIndex, questions, cameraOpenForQ, stopCaptureCamera]);

  // 4. Answer Saving Logic with Local Draft Buffering (strictly uses per-exam session_token)
  const saveAnswerData = useCallback(
    async (
      questionId: number,
      payload: { selected_options?: number[]; answer_text?: string }
    ) => {
      const activeToken = sessionTokenRef.current || getExamSessionToken(examId);
      const activeSession = sessionRef.current;
      if (!activeToken || isSubmittingRef.current || isExpired) return;

      const sessionId = activeSession?.session_id;
      const clientTs = new Date().toISOString();
      const timeSpent = questionTimeSpentRef.current[questionId] || 0;

      if (sessionId) {
        persistLocalDraft(sessionId, questionId, payload, true);
      }

      try {
        setSaveStatus("saving");
        await api.saveAnswer(
          examId,
          {
            question_id: questionId,
            ...payload,
            client_timestamp: clientTs,
            time_spent_seconds: timeSpent,
          },
          activeToken
        );
        if (sessionId) {
          persistLocalDraft(sessionId, questionId, payload, false);
        }
        setIsOffline(false);
        setSaveStatus("saved");
        setTimeout(() => setSaveStatus("idle"), 2000);
      } catch (e) {
        setSaveStatus("idle");
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          setIsOffline(true);
        }
        console.error("Auto-save buffered locally:", e);
      }
    },
    [examId, isExpired, persistLocalDraft]
  );

  const handleOptionChange = useCallback(
    async (questionId: number, optionId: number, isMulti: boolean) => {
      let updated: number[] = [];
      setAnswers((prev) => {
        const current = prev[questionId]?.selected_options || [];
        if (isMulti) {
          updated = current.includes(optionId)
            ? current.filter((id) => id !== optionId)
            : [...current, optionId];
        } else {
          updated = [optionId];
        }
        return {
          ...prev,
          [questionId]: {
            ...prev[questionId],
            selected_options: updated,
          },
        };
      });

      saveAnswerData(questionId, { selected_options: updated });
    },
    [saveAnswerData]
  );

  // Keyboard shortcuts (A/B/C/D) for MCQ & Multi-Select when not typing in inputs
  useEffect(() => {
    const activeQ = questions[currentIndex];
    if (!activeQ) return;
    const isMcq =
      activeQ.question_type === "mcq" ||
      activeQ.question_type === "mcq_single" ||
      activeQ.question_type === "multi_select" ||
      activeQ.question_type === "mcq_multiple";
    if (!isMcq || !activeQ.options?.length) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toUpperCase();
      const idx = ["A", "B", "C", "D", "E", "F"].indexOf(key);
      if (idx >= 0 && idx < activeQ.options.length) {
        const isMulti =
          activeQ.question_type === "multi_select" ||
          activeQ.question_type === "mcq_multiple";
        handleOptionChange(activeQ.id, activeQ.options[idx].id, isMulti);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [questions, currentIndex, handleOptionChange]);

  const handleTextAnswerChange = (questionId: number, text: string) => {
    setAnswers((prev) => ({
      ...prev,
      [questionId]: {
        ...prev[questionId],
        answer_text: text,
      },
    }));
  };

  const handleTextAnswerBlur = (questionId: number) => {
    const text = answers[questionId]?.answer_text || "";
    saveAnswerData(questionId, { answer_text: text });
  };

  // Image Studio Helpers
  const stageImageFile = useCallback((questionId: number, file: File) => {
    setImageError(null);
    if (!ALLOWED_IMAGE_MIMES.has(file.type)) {
      setImageError(
        `Unsupported file format (${file.type || "unknown"}). Please upload PNG, JPEG, or WebP.`
      );
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setImageError(
        `File is ${formatBytes(file.size)}, which exceeds the 5.00 MB limit.`
      );
      return;
    }

    const previewUrl = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      setStagedImages((prev) => {
        if (prev[questionId]?.previewUrl) {
          URL.revokeObjectURL(prev[questionId].previewUrl);
        }
        return {
          ...prev,
          [questionId]: {
            file,
            previewUrl,
            width: img.naturalWidth,
            height: img.naturalHeight,
          },
        };
      });
    };
    img.onerror = () => {
      setStagedImages((prev) => ({
        ...prev,
        [questionId]: { file, previewUrl },
      }));
    };
    img.src = previewUrl;
  }, []);

  const clearStagedImage = (questionId: number) => {
    setStagedImages((prev) => {
      const existing = prev[questionId];
      if (existing?.previewUrl) {
        URL.revokeObjectURL(existing.previewUrl);
      }
      const next = { ...prev };
      delete next[questionId];
      return next;
    });
    setImageError(null);
  };

  const openCaptureCamera = async (questionId: number) => {
    setCameraError(null);
    setImageError(null);
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraError("Camera capture is not supported in this browser.");
      return;
    }

    stopCaptureCamera();
    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }
      captureStreamRef.current = stream;
      setCameraOpenForQ(questionId);
      setTimeout(() => {
        if (captureVideoRef.current) {
          captureVideoRef.current.srcObject = stream;
          captureVideoRef.current.play().catch(() => {});
        }
      }, 50);
    } catch {
      setCameraError("Unable to access camera. Check browser permissions or upload a file instead.");
    }
  };

  const snapPhotoFromCamera = (questionId: number) => {
    const vid = captureVideoRef.current;
    if (!vid || vid.videoWidth === 0 || vid.videoHeight === 0) {
      setCameraError("Camera viewfinder is still initializing. Please wait a moment.");
      return;
    }

    const tempCanvas = document.createElement("canvas");
    tempCanvas.width = vid.videoWidth;
    tempCanvas.height = vid.videoHeight;
    const ctx = tempCanvas.getContext("2d");
    if (!ctx) return;

    ctx.drawImage(vid, 0, 0, tempCanvas.width, tempCanvas.height);
    tempCanvas.toBlob(
      (blob) => {
        if (!blob) {
          setCameraError("Failed to capture photo from camera.");
          return;
        }
        const capturedFile = new File([blob], `capture_q${questionId}.jpg`, {
          type: "image/jpeg",
        });
        stopCaptureCamera();
        stageImageFile(questionId, capturedFile);
      },
      "image/jpeg",
      0.92
    );
  };

  const confirmAndUploadStagedImage = async (questionId: number) => {
    const staged = stagedImages[questionId];
    if (!staged) return;
    const activeToken = sessionTokenRef.current || getExamSessionToken(examId);
    if (!activeToken) {
      setImageError("Missing active exam session token. Please refresh the page.");
      return;
    }

    try {
      setIsUploadingImage(true);
      setSaveStatus("saving");
      setImageError(null);
      const res = await api.uploadImageAnswer(examId, questionId, staged.file, activeToken);

      setAnswers((prev) => ({
        ...prev,
        [questionId]: {
          ...prev[questionId],
          image_path: res.image_path || undefined,
          thumbnail_path: res.thumbnail_path || undefined,
        },
      }));
      setUploadedPreviews((prev) => ({
        ...prev,
        [questionId]: staged.previewUrl,
      }));
      setStagedImages((prev) => {
        const next = { ...prev };
        delete next[questionId];
        return next;
      });
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2000);
    } catch (err: any) {
      setSaveStatus("idle");
      setImageError(err.message || "Failed to upload image answer");
    } finally {
      setIsUploadingImage(false);
    }
  };

  const toggleFlagQuestion = (questionId: number) => {
    setFlaggedQuestions((prev) => {
      const next = new Set(prev);
      if (next.has(questionId)) next.delete(questionId);
      else next.add(questionId);
      return next;
    });
  };

  const handleFinalSubmit = async () => {
    if (isSubmittingRef.current) return;
    const activeToken = sessionTokenRef.current || getExamSessionToken(examId);
    if (!activeToken) {
      alert("Missing exam session token. Cannot submit.");
      return;
    }

    try {
      isSubmittingRef.current = true;
      setIsSubmitting(true);
      let unsyncedDrafts: any[] = [];
      if (session?.session_id) {
        unsyncedDrafts = await flushLocalDrafts(session.session_id, activeToken);
      }
      await api.submitExam(examId, activeToken, {
        client_submitted_at: new Date().toISOString(),
        buffered_answers: unsyncedDrafts.length > 0 ? unsyncedDrafts : undefined,
      });
      if (session?.session_id && typeof window !== "undefined") {
        localStorage.removeItem(getDraftStorageKey(session.session_id));
      }
      routeToResults(session?.session_id);
    } catch (err: any) {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
      alert(err.message || "Submission failed");
    }
  };

  if (isInitializing) {
    return (
      <div className="min-h-screen bg-[#eef3f1] dark:bg-[#09120f] flex flex-col items-center justify-center p-6">
        <div className="bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] rounded-3xl p-8 max-w-md w-full text-center shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-[#154c3c] dark:bg-[#1e6b54] text-white flex items-center justify-center mx-auto mb-4 shadow-sm">
            <Loader2 className="w-6 h-6 animate-spin" />
          </div>
          <h2 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0]">
            Initializing ExamProctor Session...
          </h2>
          <p className="text-slate-500 dark:text-slate-400 text-sm mt-1.5">
            Verifying security credentials, readiness status, and server timer
          </p>
        </div>
      </div>
    );
  }

  if (terminatedState) {
    const formattedActivity = terminatedState.activity_type.replace(/_/g, " ");
    return (
      <div className="min-h-screen bg-[#eef3f1] dark:bg-[#09120f] flex flex-col items-center justify-center p-6">
        <div className="bg-white dark:bg-[#13221d] border border-[#e56b55]/50 rounded-3xl p-8 max-w-lg w-full text-center shadow-lg">
          <div className="w-16 h-16 rounded-2xl bg-[#e56b55]/15 text-[#e56b55] flex items-center justify-center mx-auto mb-4">
            <ShieldAlert className="w-8 h-8" />
          </div>
          <span className="inline-block px-3 py-1 rounded-full bg-[#e56b55]/15 text-[#c84b36] dark:text-[#ffb4a6] text-xs font-bold uppercase tracking-wider mb-3">
            Session Auto-Terminated
          </span>
          <h2 className="text-2xl font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-2">
            Exam Ended — Proctoring Limit Reached
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300 mb-5 leading-relaxed">
            Your examination session was automatically terminated because the maximum warning limit (3 warnings) was reached for:{" "}
            <strong className="text-[#c84b36] dark:text-[#ffb4a6] uppercase">{formattedActivity}</strong>.
            Your saved answers have been preserved for grading and human review.
          </p>

          {Object.keys(terminatedState.warning_counts || {}).length > 0 && (
            <div className="bg-[#f7faf9] dark:bg-[#09120f] rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] p-4 mb-6 text-left text-xs space-y-2">
              <div className="font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider text-[11px]">
                Recorded Activity Counts
              </div>
              {Object.entries(terminatedState.warning_counts).map(([act, cnt]) => (
                <div key={act} className="flex justify-between items-center tabular-nums">
                  <span className="capitalize text-slate-700 dark:text-slate-200">
                    {act.replace(/_/g, " ")}
                  </span>
                  <span
                    className={`font-bold px-2.5 py-0.5 rounded-full ${
                      act === terminatedState.activity_type
                        ? "bg-[#e56b55]/20 text-[#c84b36] dark:text-[#ffb4a6]"
                        : "bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                    }`}
                  >
                    {cnt} / 3
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              href="/student"
              className="py-2.5 px-6 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white font-semibold text-sm rounded-full transition inline-flex items-center justify-center gap-2 shadow-sm"
            >
              <ArrowLeft className="w-4 h-4" />
              Return to Dashboard
            </Link>
            <Link
              href={`/exam/${examId}/results${terminatedState.session_id ? `?sessionId=${terminatedState.session_id}` : ""}`}
              className="py-2.5 px-6 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] text-slate-700 dark:text-[#eaf4f0] font-semibold text-sm rounded-full transition inline-flex items-center justify-center"
            >
              View Submission Status
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (showPrecheckGate && exam) {
    return (
      <PreExamReadinessGate
        exam={exam}
        user={user}
        onStartExam={async (payload) => {
          await beginActiveSession(payload, exam);
        }}
      />
    );
  }

  if (initError || !session || remainingSeconds === null) {
    return (
      <div className="min-h-screen bg-[#eef3f1] dark:bg-[#09120f] flex flex-col items-center justify-center p-6">
        <div className="bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] rounded-3xl p-8 max-w-md w-full text-center shadow-sm">
          <div className="w-14 h-14 rounded-2xl bg-[#f5b82e]/15 text-amber-700 dark:text-[#f5b82e] flex items-center justify-center mx-auto mb-4">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-2">
            Unable to Start Examination
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300 mb-6">
            {initError || "This examination session is not currently available."}
          </p>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              href="/student"
              className="py-2.5 px-5 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white font-semibold text-sm rounded-full transition inline-flex items-center justify-center gap-2 shadow-sm"
            >
              <ArrowLeft className="w-4 h-4" />
              Return to Dashboard
            </Link>
            <Link
              href={`/exam/${examId}/results`}
              className="py-2.5 px-5 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] text-slate-700 dark:text-[#eaf4f0] font-semibold text-sm rounded-full transition inline-flex items-center justify-center"
            >
              View Results
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const currentQ = questions[currentIndex];
  const isTimeUrgent = remainingSeconds <= 300;
  const isTimeCritical = remainingSeconds <= 60;

  const attemptedCount = questions.filter((q) => {
    const a = answers[q.id];
    return (
      (a?.selected_options && a.selected_options.length > 0) ||
      (a?.answer_text && a.answer_text.trim().length > 0) ||
      a?.image_path
    );
  }).length;
  const progressPct = questions.length > 0 ? Math.round((attemptedCount / questions.length) * 100) : 0;

  const stagedForCurrent = currentQ ? stagedImages[currentQ.id] : undefined;
  const uploadedPreviewForCurrent = currentQ ? uploadedPreviews[currentQ.id] : undefined;

  const trackingBadgeColor =
    trackingBadge === "Face Verified" || trackingBadge === "Luminance Monitor"
      ? "bg-[#34d399]/20 text-[#34d399] border-[#34d399]/40"
      : trackingBadge === "Gaze Alert"
      ? "bg-[#f5b82e]/25 text-[#f5b82e] border-[#f5b82e]/50"
      : trackingBadge === "Multi-Face Alert" ||
        trackingBadge === "No Face Detected" ||
        trackingBadge === "Camera Blocked"
      ? "bg-[#e56b55]/25 text-[#ffb4a6] border-[#e56b55]/50"
      : "bg-white/15 text-white/90 border-white/25";

  const clipboardGuardEnabled = exam?.proctoring_settings?.clipboard_guard_enabled !== false;

  const isTypingOrUploadElement = (target: EventTarget | null) => {
    const el = target as HTMLElement | null;
    if (!el) return false;
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName === "INPUT") {
      const inp = el as HTMLInputElement;
      return inp.type === "file" || inp.type === "text" || inp.type === "search";
    }
    return el.isContentEditable;
  };

  return (
    <div
      className={`min-h-screen bg-[#eef3f1] dark:bg-[#09120f] flex flex-col ${
        clipboardGuardEnabled ? "select-none prevent-select" : ""
      }`}
      onContextMenu={(e) => {
        if (clipboardGuardEnabled && !isTypingOrUploadElement(e.target)) {
          e.preventDefault();
        }
      }}
      onCopy={(e) => {
        if (clipboardGuardEnabled && !isTypingOrUploadElement(e.target)) {
          e.preventDefault();
        }
      }}
      onCut={(e) => {
        if (clipboardGuardEnabled && !isTypingOrUploadElement(e.target)) {
          e.preventDefault();
        }
      }}
      onPaste={(e) => {
        if (clipboardGuardEnabled && !isTypingOrUploadElement(e.target)) {
          e.preventDefault();
        }
      }}
      onKeyDownCapture={(e) => {
        if (!clipboardGuardEnabled) return;
        const key = e.key.toLowerCase();
        const isDevtools = e.key === "F12" || ((e.ctrlKey || e.metaKey) && e.shiftKey && (key === "i" || key === "j"));
        const isCopyShortcut = (e.ctrlKey || e.metaKey) && (key === "c" || key === "x" || key === "u");
        if (isDevtools || (isCopyShortcut && !isTypingOrUploadElement(e.target))) {
          e.preventDefault();
        }
      }}
    >
      {/* Top Examination Bar */}
      <header className="bg-white/95 dark:bg-[#13221d]/95 backdrop-blur-md border-b border-[#dfe8e4] dark:border-[#1e352e] px-4 sm:px-6 py-3 flex items-center justify-between shadow-sm sticky top-0 z-20 gap-3">
        <div className="flex items-center space-x-3 min-w-0">
          <div className="w-9 h-9 rounded-2xl bg-[#154c3c] dark:bg-[#1e6b54] text-white flex items-center justify-center font-bold shadow-sm flex-shrink-0">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] border border-[#cbe5dc] dark:border-[#1e352e] flex-shrink-0">
                ExamProctor
              </span>
              <h1 className="text-sm sm:text-base font-bold text-[#0f241d] dark:text-[#eaf4f0] leading-tight truncate">
                {exam?.title}
              </h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
              Candidate: <strong className="text-slate-700 dark:text-slate-200">{user?.name}</strong>{" "}
              | Subject: {exam?.subject}
              {session?.expires_at && (
                <span className="hidden md:inline">
                  {" "}
                  | Ends: {formatISTDateTime(session.expires_at)}
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2 sm:space-x-3 flex-shrink-0">
          {/* Offline / Buffered Drafts / Auto-save badge */}
          <div className="hidden md:flex items-center text-xs font-semibold gap-2">
            {(isOffline || pendingSyncCount > 0) && (
              <span className="flex items-center text-amber-800 dark:text-[#f5b82e] bg-[#f5b82e]/20 px-3 py-1 rounded-full border border-[#f5b82e]/50 tabular-nums">
                <WifiOff className="w-3.5 h-3.5 mr-1.5" />
                {isOffline ? "Offline — Buffered" : `Syncing (${pendingSyncCount})`}
              </span>
            )}
            {saveStatus === "saving" && (
              <span className="flex items-center text-amber-700 dark:text-[#f5b82e] bg-[#f5b82e]/15 px-3 py-1 rounded-full border border-[#f5b82e]/40">
                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1.5" /> Saving...
              </span>
            )}
            {saveStatus === "saved" && (
              <span className="flex items-center text-[#154c3c] dark:text-[#34d399] bg-[#e3f1ec] dark:bg-[#1e6b54]/30 px-3 py-1 rounded-full border border-[#cbe5dc] dark:border-[#1e352e]">
                <CheckCircle className="w-3.5 h-3.5 mr-1.5" /> Saved
              </span>
            )}
          </div>

          {typeof document !== "undefined" && !document.fullscreenElement && (
            <button
              type="button"
              onClick={() => document.documentElement.requestFullscreen?.().catch(() => {})}
              title="Enter Fullscreen"
              className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full border border-[#dfe8e4] dark:border-[#1e352e] text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] transition"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          )}

          <ThemeToggleButton compact />

          {/* Countdown Timer */}
          <div
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-full font-mono text-sm font-bold border transition tabular-nums ${
              isTimeCritical
                ? "bg-red-50 dark:bg-red-950/60 text-red-700 dark:text-red-300 border-red-300 dark:border-red-700 animate-pulse"
                : isTimeUrgent
                ? "bg-[#f5b82e]/15 text-amber-800 dark:text-[#f5b82e] border-[#f5b82e]/60"
                : "bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] border-[#cbe5dc] dark:border-[#1e352e]"
            }`}
          >
            <Clock className="w-4 h-4" />
            <span>{formatCountdown(remainingSeconds)}</span>
          </div>

          {/* Finish & Submit Button */}
          <button
            onClick={() => setShowSubmitModal(true)}
            disabled={isSubmitting}
            className="py-2 px-4 sm:px-5 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] dark:hover:bg-[#154c3c] disabled:opacity-60 text-white rounded-full text-xs sm:text-sm font-semibold flex items-center gap-1.5 transition shadow-sm"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Submit</span>
          </button>
        </div>
      </header>

      {/* Main Workspace Layout */}
      <div className="flex-1 flex flex-col lg:flex-row max-w-7xl w-full mx-auto p-4 sm:p-6 gap-6">
        {/* Left: Active Question Canvas */}
        <main className="flex-1 bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-5 sm:p-8 flex flex-col justify-between shadow-sm">
          <div>
            {/* Smooth Exam Progress Bar */}
            <div className="mb-6">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5 tabular-nums">
                <span>Completion Progress</span>
                <span className="text-[#154c3c] dark:text-[#34d399]">
                  {attemptedCount} / {questions.length} Answered ({progressPct}%)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-[#eef3f1] dark:bg-[#09120f] overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#154c3c] to-[#34d399] transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>

            {currentQ ? (
              <div>
                {/* Question Header */}
                <div className="flex flex-wrap items-center justify-between pb-4 border-b border-[#dfe8e4] dark:border-[#1e352e] mb-6 gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold px-3 py-1 rounded-full bg-[#154c3c] dark:bg-[#1e6b54] text-white uppercase tabular-nums">
                      Question {currentIndex + 1} of {questions.length}
                    </span>
                    <span className="text-xs px-3 py-1 rounded-full bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] text-slate-600 dark:text-slate-300 font-semibold uppercase">
                      {currentQ.question_type.replace(/_/g, " ")}
                    </span>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-xs font-semibold text-slate-500 dark:text-slate-400 tabular-nums">
                      Marks:{" "}
                      <strong className="text-[#0f241d] dark:text-[#eaf4f0]">
                        {currentQ.marks}
                      </strong>
                      {exam?.enable_negative_marking && currentQ.negative_marks > 0 && (
                        <span className="text-[#e56b55] ml-1">(-{currentQ.negative_marks})</span>
                      )}
                    </span>

                    <button
                      onClick={() => toggleFlagQuestion(currentQ.id)}
                      className={`px-3 py-1.5 rounded-full border text-xs font-semibold flex items-center gap-1.5 transition ${
                        flaggedQuestions.has(currentQ.id)
                          ? "bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e] border-[#f5b82e]/60"
                          : "text-slate-600 dark:text-slate-300 hover:text-[#154c3c] border-[#dfe8e4] dark:border-[#1e352e] hover:bg-[#f7faf9] dark:hover:bg-[#09120f]"
                      }`}
                      title="Flag for review"
                    >
                      <Bookmark className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">
                        {flaggedQuestions.has(currentQ.id) ? "Flagged" : "Flag"}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Question Text */}
                <div className="mb-6">
                  <p className="text-base sm:text-lg font-medium text-[#0f241d] dark:text-[#eaf4f0] leading-relaxed whitespace-pre-wrap">
                    {currentQ.question_text}
                  </p>
                </div>

                {/* 1. Single-choice MCQ with Keyboard Shortcut Badges */}
                {(currentQ.question_type === "mcq" || currentQ.question_type === "mcq_single") && (
                  <div className="space-y-3">
                    {currentQ.options?.map((opt: any, optIdx: number) => {
                      const isSelected = (answers[currentQ.id]?.selected_options || []).includes(
                        opt.id
                      );
                      const keyLabel = String.fromCharCode(65 + optIdx);
                      return (
                        <label
                          key={opt.id}
                          onClick={() => handleOptionChange(currentQ.id, opt.id, false)}
                          className={`flex items-center p-4 rounded-2xl border cursor-pointer transition ${
                            isSelected
                              ? "bg-[#e3f1ec] dark:bg-[#1e6b54]/30 border-[#154c3c] dark:border-[#34d399] ring-1 ring-[#154c3c] dark:ring-[#34d399]"
                              : "bg-[#f7faf9]/60 dark:bg-[#09120f]/50 hover:bg-[#e3f1ec]/40 dark:hover:bg-[#1e352e]/40 border-[#dfe8e4] dark:border-[#1e352e]"
                          }`}
                        >
                          <input
                            type="radio"
                            name={`q_${currentQ.id}`}
                            checked={isSelected}
                            onChange={() => {}}
                            className="w-4 h-4 accent-[#154c3c] cursor-pointer flex-shrink-0"
                          />
                          <span
                            className={`ml-3 w-7 h-7 rounded-full text-xs font-bold flex items-center justify-center flex-shrink-0 border ${
                              isSelected
                                ? "bg-[#154c3c] dark:bg-[#34d399] text-white dark:text-[#09120f] border-transparent"
                                : "bg-white dark:bg-[#13221d] text-slate-600 dark:text-slate-300 border-[#dfe8e4] dark:border-[#1e352e]"
                            }`}
                          >
                            {keyLabel}
                          </span>
                          <span className="ml-3 text-sm text-[#0f241d] dark:text-[#eaf4f0] font-medium">
                            {opt.option_text}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {/* 2. Multi-Select MCQ with Keyboard Shortcut Badges */}
                {(currentQ.question_type === "multi_select" ||
                  currentQ.question_type === "mcq_multiple") && (
                  <div className="space-y-3">
                    <p className="text-xs text-[#154c3c] dark:text-[#34d399] font-semibold mb-1">
                      Select all that apply (shortcuts A–D supported):
                    </p>
                    {currentQ.options?.map((opt: any, optIdx: number) => {
                      const isSelected = (answers[currentQ.id]?.selected_options || []).includes(
                        opt.id
                      );
                      const keyLabel = String.fromCharCode(65 + optIdx);
                      return (
                        <label
                          key={opt.id}
                          onClick={() => handleOptionChange(currentQ.id, opt.id, true)}
                          className={`flex items-center p-4 rounded-2xl border cursor-pointer transition ${
                            isSelected
                              ? "bg-[#e3f1ec] dark:bg-[#1e6b54]/30 border-[#154c3c] dark:border-[#34d399] ring-1 ring-[#154c3c] dark:ring-[#34d399]"
                              : "bg-[#f7faf9]/60 dark:bg-[#09120f]/50 hover:bg-[#e3f1ec]/40 dark:hover:bg-[#1e352e]/40 border-[#dfe8e4] dark:border-[#1e352e]"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {}}
                            className="w-4 h-4 rounded accent-[#154c3c] cursor-pointer flex-shrink-0"
                          />
                          <span
                            className={`ml-3 w-7 h-7 rounded-full text-xs font-bold flex items-center justify-center flex-shrink-0 border ${
                              isSelected
                                ? "bg-[#154c3c] dark:bg-[#34d399] text-white dark:text-[#09120f] border-transparent"
                                : "bg-white dark:bg-[#13221d] text-slate-600 dark:text-slate-300 border-[#dfe8e4] dark:border-[#1e352e]"
                            }`}
                          >
                            {keyLabel}
                          </span>
                          <span className="ml-3 text-sm text-[#0f241d] dark:text-[#eaf4f0] font-medium">
                            {opt.option_text}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {/* 3. Short & Long Answer Textareas */}
                {(currentQ.question_type === "short_answer" ||
                  currentQ.question_type === "long_answer" ||
                  currentQ.question_type === "text" ||
                  currentQ.question_type === "subjective") && (
                  <div>
                    <textarea
                      rows={currentQ.question_type === "long_answer" ? 8 : 4}
                      value={answers[currentQ.id]?.answer_text || ""}
                      onChange={(e) => handleTextAnswerChange(currentQ.id, e.target.value)}
                      onBlur={() => handleTextAnswerBlur(currentQ.id)}
                      placeholder="Write your explanation or answer here..."
                      className="w-full p-4 bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e] rounded-2xl text-sm text-[#0f241d] dark:text-[#eaf4f0] placeholder-slate-400 focus:ring-2 focus:ring-[#154c3c] dark:focus:ring-[#34d399] focus:border-[#154c3c] outline-none transition"
                    />
                    <div className="flex justify-between items-center text-xs text-slate-500 dark:text-slate-400 mt-2 px-1 tabular-nums">
                      <span>
                        Words:{" "}
                        <strong className="text-[#0f241d] dark:text-[#eaf4f0]">
                          {(answers[currentQ.id]?.answer_text || "")
                            .trim()
                            .split(/\s+/)
                            .filter(Boolean).length}
                        </strong>
                      </span>
                      <span>Auto-saves on blur</span>
                    </div>
                  </div>
                )}

                {/* 4. Image-Based Answer Studio */}
                {currentQ.question_type === "image_upload" && (
                  <div className="space-y-4">
                    {/* Error banner */}
                    {(imageError || cameraError) && (
                      <div className="p-3.5 rounded-2xl bg-[#e56b55]/15 border border-[#e56b55]/40 text-xs font-semibold text-[#b83f29] dark:text-[#ffb4a6] flex items-center justify-between gap-2">
                        <span>{imageError || cameraError}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setImageError(null);
                            setCameraError(null);
                          }}
                          className="p-1 rounded-full hover:bg-black/10"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}

                    {/* Inline Camera Capture Viewfinder */}
                    {cameraOpenForQ === currentQ.id && (
                      <div className="rounded-2xl border border-[#154c3c] dark:border-[#34d399] bg-[#09120f] p-4 space-y-3">
                        <div className="flex items-center justify-between text-xs text-[#eaf4f0]">
                          <span className="font-bold flex items-center gap-1.5">
                            <Aperture className="w-4 h-4 text-[#34d399]" />
                            Answer Capture Viewfinder
                          </span>
                          <button
                            type="button"
                            onClick={stopCaptureCamera}
                            className="px-2.5 py-1 rounded-full bg-white/10 hover:bg-white/20 text-white text-xs font-semibold"
                          >
                            Cancel
                          </button>
                        </div>
                        <div className="relative rounded-xl overflow-hidden bg-black aspect-video max-h-72 mx-auto flex items-center justify-center">
                          <video
                            ref={captureVideoRef}
                            autoPlay
                            playsInline
                            muted
                            className="w-full h-full object-contain"
                          />
                        </div>
                        <div className="flex justify-center">
                          <button
                            type="button"
                            onClick={() => snapPhotoFromCamera(currentQ.id)}
                            className="py-2.5 px-6 rounded-full bg-[#34d399] hover:bg-[#28b883] text-[#09120f] font-bold text-xs inline-flex items-center gap-2 shadow-md transition"
                          >
                            <Camera className="w-4 h-4" />
                            Snap Photo
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Pre-Submission Preview & Confirm Stage */}
                    {stagedForCurrent ? (
                      <div className="rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] bg-[#f7faf9] dark:bg-[#09120f] p-5 space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[11px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e]">
                              Ready for Review
                            </span>
                            <p className="text-sm font-bold text-[#0f241d] dark:text-[#eaf4f0] truncate mt-1">
                              {stagedForCurrent.file.name}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                              Size: {formatBytes(stagedForCurrent.file.size)}
                              {stagedForCurrent.width && stagedForCurrent.height
                                ? ` • ${stagedForCurrent.width} × ${stagedForCurrent.height} px`
                                : ""}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => clearStagedImage(currentQ.id)}
                              disabled={isUploadingImage}
                              className="py-2 px-4 rounded-full border border-[#dfe8e4] dark:border-[#1e352e] bg-white dark:bg-[#13221d] text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] inline-flex items-center gap-1.5 transition"
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              Retake / Replace
                            </button>
                            <button
                              type="button"
                              onClick={() => confirmAndUploadStagedImage(currentQ.id)}
                              disabled={isUploadingImage}
                              className="py-2 px-5 rounded-full bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm transition disabled:opacity-60"
                            >
                              {isUploadingImage ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  Uploading...
                                </>
                              ) : (
                                <>
                                  <CheckCircle className="w-3.5 h-3.5" />
                                  Confirm &amp; Upload Answer
                                </>
                              )}
                            </button>
                          </div>
                        </div>

                        <div className="rounded-xl overflow-hidden border border-[#dfe8e4] dark:border-[#1e352e] bg-white dark:bg-[#13221d] p-2">
                          <img
                            src={stagedForCurrent.previewUrl}
                            alt="Pre-submission answer preview"
                            className="max-h-72 mx-auto rounded-lg object-contain"
                          />
                        </div>
                      </div>
                    ) : (
                      /* Drag-and-Drop + Camera Studio */
                      <div
                        onDragEnter={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDraggingOver(true);
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          if (!isDraggingOver) setIsDraggingOver(true);
                        }}
                        onDragLeave={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDraggingOver(false);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setIsDraggingOver(false);
                          const droppedFile = e.dataTransfer?.files?.[0];
                          if (droppedFile) {
                            stageImageFile(currentQ.id, droppedFile);
                          }
                        }}
                        className={`border-2 border-dashed rounded-3xl p-6 sm:p-8 text-center transition ${
                          isDraggingOver
                            ? "border-[#154c3c] dark:border-[#34d399] bg-[#e3f1ec] dark:bg-[#1e6b54]/30 scale-[1.01]"
                            : "border-[#dfe8e4] dark:border-[#1e352e] hover:border-[#154c3c]/60 dark:hover:border-[#34d399]/60 bg-[#f7faf9] dark:bg-[#09120f]"
                        }`}
                      >
                        <div className="w-12 h-12 rounded-2xl bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] flex items-center justify-center mx-auto mb-3">
                          <Upload className="w-6 h-6" />
                        </div>
                        <p className="text-sm font-bold text-[#0f241d] dark:text-[#eaf4f0]">
                          Drag &amp; drop your handwritten answer or diagram here
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 mb-5">
                          PNG, JPEG, or WebP up to 5 MB. Preview and confirm before final upload.
                        </p>

                        <div className="flex flex-wrap items-center justify-center gap-3">
                          <label className="inline-flex items-center px-5 py-2.5 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] dark:hover:bg-[#154c3c] text-white rounded-full text-xs font-semibold cursor-pointer shadow-sm transition">
                            <ImageIcon className="w-4 h-4 mr-2" />
                            Browse Image File
                            <input
                              type="file"
                              accept="image/png,image/jpeg,image/webp"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) stageImageFile(currentQ.id, file);
                                e.target.value = "";
                              }}
                            />
                          </label>

                          <button
                            type="button"
                            onClick={() => openCaptureCamera(currentQ.id)}
                            className="inline-flex items-center px-5 py-2.5 bg-white dark:bg-[#13221d] border border-[#dfe8e4] dark:border-[#1e352e] hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] text-[#154c3c] dark:text-[#34d399] rounded-full text-xs font-semibold shadow-sm transition"
                          >
                            <Camera className="w-4 h-4 mr-2" />
                            Capture via Camera
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Verified & Uploaded Thumbnail Card */}
                    {answers[currentQ.id]?.image_path && !stagedForCurrent && (
                      <div className="p-4 bg-[#e3f1ec] dark:bg-[#1e6b54]/25 border border-[#cbe5dc] dark:border-[#1e352e] rounded-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                          {uploadedPreviewForCurrent ? (
                            <img
                              src={uploadedPreviewForCurrent}
                              alt="Uploaded answer thumbnail"
                              className="w-16 h-16 rounded-xl object-cover border border-[#154c3c]/30 bg-white flex-shrink-0"
                            />
                          ) : (
                            <div className="w-12 h-12 rounded-xl bg-[#154c3c] text-white flex items-center justify-center flex-shrink-0">
                              <CheckCircle className="w-6 h-6" />
                            </div>
                          )}
                          <div>
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-[#154c3c] dark:bg-[#34d399] text-white dark:text-[#09120f] mb-1">
                              <CheckCircle className="w-3 h-3" />
                              Verified &amp; Uploaded
                            </span>
                            <p className="text-xs text-[#0f241d] dark:text-[#eaf4f0] font-medium">
                              Handwritten answer saved for automated OCR and examiner review.
                            </p>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <p className="text-slate-500">No question selected</p>
            )}
          </div>

          {/* Navigation Controls */}
          <div className="flex items-center justify-between pt-6 border-t border-[#dfe8e4] dark:border-[#1e352e] mt-8">
            <button
              onClick={() => setCurrentIndex((prev) => Math.max(0, prev - 1))}
              disabled={currentIndex === 0}
              className="py-2 px-5 rounded-full border border-[#dfe8e4] dark:border-[#1e352e] bg-[#f7faf9] dark:bg-[#09120f] text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-[#e3f1ec] dark:hover:bg-[#1e352e] disabled:opacity-40 transition flex items-center gap-1.5"
            >
              <ChevronLeft className="w-4 h-4" />
              Previous
            </button>

            <span className="text-xs text-slate-500 dark:text-slate-400 font-semibold tabular-nums">
              Attempted: {attemptedCount} / {questions.length}
            </span>

            <button
              onClick={() => setCurrentIndex((prev) => Math.min(questions.length - 1, prev + 1))}
              disabled={currentIndex === questions.length - 1}
              className="py-2 px-5 rounded-full bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] dark:hover:bg-[#154c3c] text-white text-sm font-semibold disabled:opacity-40 transition flex items-center gap-1.5 shadow-sm"
            >
              Next
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </main>

        {/* Right: Featured Dark-Forest Proctoring Card & Question Palette */}
        <aside className="w-full lg:w-80 flex flex-col gap-6">
          {/* Featured Dark-Forest Live Proctoring Card (no suspicion scores or raw logs exposed) */}
          <div className="bg-gradient-to-br from-[#154c3c] to-[#0b271f] dark:from-[#13221d] dark:to-[#09120f] rounded-3xl border border-[#1e6b54]/50 dark:border-[#1e352e] p-4 text-white shadow-md">
            <div className="flex items-center justify-between mb-3 gap-2">
              <span className="text-xs font-bold text-[#eaf4f0] flex items-center gap-1.5">
                <Camera className="w-4 h-4 text-[#34d399]" />
                Live AI Proctoring
              </span>
              <span
                className={`text-[11px] px-2.5 py-0.5 rounded-full font-bold border flex items-center gap-1.5 ${trackingBadgeColor}`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    trackingBadge === "Face Verified"
                      ? "bg-[#34d399] animate-pulse"
                      : trackingBadge === "Gaze Alert"
                      ? "bg-[#f5b82e]"
                      : trackingBadge === "Multi-Face Alert" ||
                        trackingBadge === "No Face Detected" ||
                        trackingBadge === "Camera Blocked"
                      ? "bg-[#e56b55]"
                      : "bg-white/70"
                  }`}
                />
                {trackingBadge}
              </span>
            </div>

            <div className="relative rounded-2xl overflow-hidden bg-[#09120f] aspect-video flex items-center justify-center border border-white/15">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-full object-cover transform -scale-x-100"
              />
              <canvas ref={canvasRef} className="hidden" />

              {/* Circular / Ring indicator overlay */}
              {webcamActive && !webcamPermissionDenied && (
                <div className="absolute top-2.5 left-2.5 w-7 h-7 rounded-full border-2 border-[#34d399]/80 bg-[#09120f]/60 flex items-center justify-center">
                  {trackingBadge === "Multi-Face Alert" ? (
                    <Users className="w-3.5 h-3.5 text-[#e56b55]" />
                  ) : trackingBadge === "Gaze Alert" ? (
                    <Eye className="w-3.5 h-3.5 text-[#f5b82e]" />
                  ) : (
                    <UserCheck className="w-3.5 h-3.5 text-[#34d399]" />
                  )}
                </div>
              )}

              {webcamPermissionDenied && (
                <div className="absolute inset-0 bg-red-950/85 flex flex-col items-center justify-center p-3 text-center text-white">
                  <ShieldAlert className="w-6 h-6 text-[#e56b55] mb-1" />
                  <p className="text-xs font-bold">Camera Blocked</p>
                  <p className="text-[10px] text-red-200">Please allow webcam access</p>
                </div>
              )}
            </div>

            {/* Subtle non-intrusive status toast for subsequent violations */}
            {subtleToast && (
              <div className="mt-3 px-3 py-2 rounded-xl bg-[#f5b82e]/15 border border-[#f5b82e]/40 text-[11px] text-[#fde6a8] font-medium flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-[#f5b82e] flex-shrink-0 mt-0.5" />
                <span>{subtleToast}</span>
              </div>
            )}

            <div className="mt-3 flex items-center justify-between text-[11px] text-[#b6d7cb]">
              <span className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-[#34d399]" />
                On-Device Vision Active
              </span>
              <span className="tabular-nums text-white/80">
                Notices: {warningCount}
              </span>
            </div>
            {Object.keys(warningCountsByActivity).length > 0 && (
              <div className="mt-2 pt-2 border-t border-white/10 flex flex-wrap gap-1.5">
                {Object.entries(warningCountsByActivity).map(([act, cnt]) => (
                  <span
                    key={act}
                    className={`text-[10px] px-2 py-0.5 rounded-full tabular-nums ${
                      Number(cnt) >= 2
                        ? "bg-[#e56b55]/30 text-[#ffb4a6]"
                        : "bg-white/10 text-[#d8ede5]"
                    }`}
                  >
                    {act.replace(/_/g, " ")}: {cnt}/3
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Question Palette */}
          <div className="bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] p-5 shadow-sm flex-1 flex flex-col">
            <h3 className="text-sm font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-3">
              Question Palette
            </h3>

            <div className="grid grid-cols-5 gap-2.5 mb-6 overflow-y-auto max-h-64 p-1">
              {questions.map((q, idx) => {
                const isCurrent = idx === currentIndex;
                const isFlagged = flaggedQuestions.has(q.id);
                const hasAnswer =
                  (answers[q.id]?.selected_options &&
                    answers[q.id].selected_options!.length > 0) ||
                  (answers[q.id]?.answer_text && answers[q.id].answer_text!.trim().length > 0) ||
                  answers[q.id]?.image_path;

                return (
                  <button
                    key={q.id}
                    onClick={() => setCurrentIndex(idx)}
                    className={`h-10 rounded-xl text-xs font-bold transition flex items-center justify-center relative tabular-nums ${
                      isCurrent
                        ? "ring-2 ring-[#154c3c] dark:ring-[#34d399] ring-offset-2 dark:ring-offset-[#13221d] bg-[#154c3c] dark:bg-[#34d399] text-white dark:text-[#09120f]"
                        : hasAnswer
                        ? "bg-[#e3f1ec] dark:bg-[#1e6b54] text-[#154c3c] dark:text-white border border-[#cbe5dc] dark:border-transparent"
                        : isFlagged
                        ? "bg-[#f5b82e]/20 text-amber-800 dark:text-[#f5b82e] border border-[#f5b82e]/60"
                        : "bg-[#f7faf9] dark:bg-[#09120f] text-slate-700 dark:text-slate-300 border border-[#dfe8e4] dark:border-[#1e352e] hover:bg-[#e3f1ec]/60 dark:hover:bg-[#1e352e]"
                    }`}
                  >
                    {idx + 1}
                    {isFlagged && !isCurrent && (
                      <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-[#f5b82e] rounded-full border border-white dark:border-[#13221d]" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Legend */}
            <div className="mt-auto pt-4 border-t border-[#dfe8e4] dark:border-[#1e352e] grid grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-300">
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-md bg-[#e3f1ec] dark:bg-[#1e6b54] border border-[#154c3c]/30" />
                <span>Answered</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-md bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]" />
                <span>Unanswered</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-md bg-[#f5b82e]" />
                <span>Flagged</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-md bg-[#154c3c] dark:bg-[#34d399]" />
                <span>Current</span>
              </div>
            </div>
          </div>
        </aside>
      </div>

      {/* Auto-Submit Expiry Overlay */}
      {isExpired && (
        <div className="fixed inset-0 bg-[#09120f]/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#13221d] rounded-3xl max-w-md w-full p-6 shadow-2xl border border-[#dfe8e4] dark:border-[#1e352e] text-center">
            <div className="w-12 h-12 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/40 text-[#154c3c] dark:text-[#34d399] flex items-center justify-center mx-auto mb-4">
              <Loader2 className="w-6 h-6 animate-spin" />
            </div>
            <h3 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-2">
              Time Expired
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Automatically submitting your examination answers and redirecting to your results...
            </p>
          </div>
        </div>
      )}

      {/* First-Violation Proctoring Warning Modal */}
      {proctorWarning && !isExpired && (
        <div className="fixed inset-0 bg-[#09120f]/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#13221d] rounded-3xl max-w-md w-full p-6 shadow-2xl border border-[#e56b55]/50">
            <div className="w-12 h-12 rounded-full bg-[#e56b55]/15 text-[#e56b55] flex items-center justify-center mx-auto mb-4">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h3 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0] text-center mb-2">
              Proctoring Security Notice
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 text-center mb-6">
              {proctorWarning}
            </p>
            <button
              onClick={() => setProctorWarning(null)}
              className="w-full py-2.5 bg-[#e56b55] hover:bg-[#cf5943] text-white rounded-full text-sm font-semibold transition"
            >
              I Understand &amp; Acknowledge
            </button>
          </div>
        </div>
      )}

      {/* Final Submission Confirmation Modal */}
      {showSubmitModal && !isExpired && (
        <div className="fixed inset-0 bg-[#09120f]/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#13221d] rounded-3xl max-w-md w-full p-6 shadow-2xl border border-[#dfe8e4] dark:border-[#1e352e]">
            <h3 className="text-lg font-bold text-[#0f241d] dark:text-[#eaf4f0] mb-2">
              Submit Final Examination?
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300 mb-4">
              Are you sure you want to finish your examination? Once submitted, no further changes
              can be made.
            </p>

            <div className="bg-[#f7faf9] dark:bg-[#09120f] p-4 rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] mb-6 space-y-2 text-sm text-slate-700 dark:text-slate-200 tabular-nums">
              <div className="flex justify-between">
                <span>Total Questions:</span>
                <strong>{questions.length}</strong>
              </div>
              <div className="flex justify-between">
                <span>Attempted:</span>
                <strong className="text-[#154c3c] dark:text-[#34d399]">{attemptedCount}</strong>
              </div>
              <div className="flex justify-between">
                <span>Unattempted:</span>
                <strong className="text-amber-600 dark:text-[#f5b82e]">
                  {questions.length - attemptedCount}
                </strong>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={() => setShowSubmitModal(false)}
                disabled={isSubmitting}
                className="flex-1 py-2.5 border border-[#dfe8e4] dark:border-[#1e352e] rounded-full text-sm font-semibold text-slate-700 dark:text-slate-200 hover:bg-[#f7faf9] dark:hover:bg-[#09120f] transition"
              >
                Continue Exam
              </button>
              <button
                onClick={handleFinalSubmit}
                disabled={isSubmitting}
                className="flex-1 py-2.5 bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white rounded-full text-sm font-semibold transition flex items-center justify-center gap-2"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Submitting...
                  </>
                ) : (
                  <>
                    <CheckCircle className="w-4 h-4" />
                    Confirm Submit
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
