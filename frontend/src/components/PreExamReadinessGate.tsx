"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import {
  Camera,
  Mic,
  Monitor,
  Wifi,
  ShieldCheck,
  CheckCircle,
  AlertTriangle,
  Loader2,
  UserCheck,
  Activity,
  ArrowLeft,
  Lock,
} from "lucide-react";

interface PreExamReadinessGateProps {
  exam: any;
  user: any;
  onStartExam: (payload: { consent_accepted: boolean; precheck_metadata: any }) => Promise<void>;
}

export function PreExamReadinessGate({
  exam,
  user,
  onStartExam,
}: PreExamReadinessGateProps) {
  const proctoringSettings = exam?.proctoring_settings || {};
  const webcamRequired = proctoringSettings.webcam_required !== false;
  const audioEnabled = proctoringSettings.audio_monitoring_enabled !== false;

  const [cameraStatus, setCameraStatus] = useState<"checking" | "ready" | "denied">("checking");
  const [micStatus, setMicStatus] = useState<"checking" | "ready" | "unavailable" | "skipped">(
    audioEnabled ? "checking" : "skipped"
  );
  const [viewportInfo, setViewportInfo] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [apiReachable, setApiReachable] = useState<boolean | null>(null);

  // Liveness & Profile Check-in
  const [livenessStatus, setLivenessStatus] = useState<"pending" | "checking" | "verified">(
    "pending"
  );
  const [livenessMethod, setLivenessMethod] = useState<string>("frame_delta");
  const [livenessDeltaScore, setLivenessDeltaScore] = useState<number>(0);

  // Consent & Starting
  const [consentChecked, setConsentChecked] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const prevFrameRef = useRef<Uint8ClampedArray | null>(null);
  const livenessTimerRef = useRef<NodeJS.Timeout | null>(null);

  const stopPreviewMedia = useCallback(() => {
    if (livenessTimerRef.current) {
      clearInterval(livenessTimerRef.current);
      livenessTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (previewVideoRef.current) {
      previewVideoRef.current.srcObject = null;
    }
  }, []);

  const runSystemChecks = useCallback(async () => {
    // 1. Viewport check
    if (typeof window !== "undefined") {
      setViewportInfo({ width: window.innerWidth, height: window.innerHeight });
    }

    // 2. API latency check
    const health = await api.checkHealthLatency();
    setApiReachable(health.ok);
    setLatencyMs(health.latencyMs);

    // 3. Camera & optional Microphone permission check
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraStatus("denied");
      if (audioEnabled) setMicStatus("unavailable");
      return;
    }

    try {
      const videoStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 240 } },
        audio: false,
      });
      streamRef.current = videoStream;
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = videoStream;
        await previewVideoRef.current.play().catch(() => {});
      }
      setCameraStatus("ready");
    } catch {
      setCameraStatus("denied");
    }

    if (audioEnabled) {
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        micStream.getTracks().forEach((t) => t.stop());
        setMicStatus("ready");
      } catch {
        setMicStatus("unavailable");
      }
    }
  }, [audioEnabled]);

  useEffect(() => {
    runSystemChecks();
    return () => {
      stopPreviewMedia();
    };
  }, [runSystemChecks, stopPreviewMedia]);

  // Basic liveness check via frame-delta motion verification
  const startLivenessCheck = useCallback(() => {
    if (cameraStatus !== "ready") {
      setLivenessMethod("manual_attestation_fallback");
      setLivenessStatus("verified");
      return;
    }

    setLivenessStatus("checking");
    prevFrameRef.current = null;
    let ticks = 0;

    if (livenessTimerRef.current) clearInterval(livenessTimerRef.current);
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 36;
    const ctx = canvas.getContext("2d");

    livenessTimerRef.current = setInterval(() => {
      ticks += 1;
      const video = previewVideoRef.current;
      if (video && ctx && video.readyState >= 2 && video.videoWidth > 0) {
        ctx.drawImage(video, 0, 0, 48, 36);
        const frame = ctx.getImageData(0, 0, 48, 36).data;
        if (prevFrameRef.current) {
          let diffSum = 0;
          for (let i = 0; i < frame.length; i += 4) {
            diffSum +=
              Math.abs(frame[i] - prevFrameRef.current[i]) +
              Math.abs(frame[i + 1] - prevFrameRef.current[i + 1]) +
              Math.abs(frame[i + 2] - prevFrameRef.current[i + 2]);
          }
          const avgDelta = diffSum / ((frame.length / 4) * 3);
          setLivenessDeltaScore(Number(avgDelta.toFixed(2)));
          if (avgDelta >= 1.2 || ticks >= 4) {
            if (livenessTimerRef.current) clearInterval(livenessTimerRef.current);
            setLivenessMethod(avgDelta >= 1.2 ? "frame_delta_motion" : "camera_feed_verified");
            setLivenessStatus("verified");
          }
        }
        prevFrameRef.current = new Uint8ClampedArray(frame);
      } else if (ticks >= 4) {
        if (livenessTimerRef.current) clearInterval(livenessTimerRef.current);
        setLivenessMethod("camera_stream_fallback");
        setLivenessStatus("verified");
      }
    }, 500);
  }, [cameraStatus]);

  const viewportAdequate = viewportInfo.width >= 320 && viewportInfo.height >= 320;
  const cameraReadyOrOptional = cameraStatus === "ready" || !webcamRequired;
  const canStart =
    apiReachable === true &&
    viewportAdequate &&
    livenessStatus === "verified" &&
    consentChecked &&
    cameraReadyOrOptional &&
    !starting;

  const handleProceed = async () => {
    setStartError(null);
    setStarting(true);
    try {
      stopPreviewMedia();
      await onStartExam({
        consent_accepted: true,
        precheck_metadata: {
          camera_status: cameraStatus,
          mic_status: micStatus,
          viewport: viewportInfo,
          api_latency_ms: latencyMs,
          liveness_verified: livenessStatus === "verified",
          liveness_method: livenessMethod,
          liveness_delta_score: livenessDeltaScore,
          checked_at: new Date().toISOString(),
        },
      });
    } catch (err: any) {
      setStarting(false);
      setStartError(err?.message || "Failed to start examination session.");
    }
  };

  return (
    <div className="min-h-screen bg-[#eef3f1] dark:bg-[#09120f] py-8 px-4 flex items-center justify-center">
      <div className="max-w-3xl w-full bg-white dark:bg-[#13221d] rounded-3xl border border-[#dfe8e4] dark:border-[#1e352e] shadow-sm p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#dfe8e4] dark:border-[#1e352e]">
          <div>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider px-3 py-1 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399]">
              <ShieldCheck className="w-3.5 h-3.5" />
              Pre-Exam Readiness &amp; Verification
            </span>
            <h1 className="text-xl sm:text-2xl font-bold text-[#0f241d] dark:text-[#eaf4f0] mt-2">
              {exam?.title}
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Timer has not started yet. Complete system checks, liveness check-in, and consent to begin.
            </p>
          </div>
          <Link
            href="/student"
            className="text-xs font-semibold text-[#154c3c] dark:text-[#34d399] hover:underline inline-flex items-center gap-1 self-start sm:self-auto"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Back
          </Link>
        </div>

        {/* 1. System Readiness Checks */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="p-3.5 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
            <div className="flex items-center justify-between mb-1">
              <span className="font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Camera className="w-3.5 h-3.5 text-[#154c3c] dark:text-[#34d399]" /> Camera
              </span>
              {cameraStatus === "ready" ? (
                <CheckCircle className="w-4 h-4 text-[#154c3c] dark:text-[#34d399]" />
              ) : cameraStatus === "checking" ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-amber-500" />
              )}
            </div>
            <div className="font-bold text-[#0f241d] dark:text-[#eaf4f0] capitalize">
              {cameraStatus === "ready"
                ? "Active & Permitted"
                : cameraStatus === "checking"
                ? "Checking..."
                : webcamRequired
                ? "Blocked / Unavailable"
                : "Optional (Skipped)"}
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
            <div className="flex items-center justify-between mb-1">
              <span className="font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Mic className="w-3.5 h-3.5 text-[#154c3c] dark:text-[#34d399]" /> Microphone
              </span>
              {micStatus === "ready" ? (
                <CheckCircle className="w-4 h-4 text-[#154c3c] dark:text-[#34d399]" />
              ) : micStatus === "checking" ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-400" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-slate-400" />
              )}
            </div>
            <div className="font-bold text-[#0f241d] dark:text-[#eaf4f0] capitalize">
              {micStatus === "ready"
                ? "Permitted (Low-Noise)"
                : micStatus === "skipped"
                ? "Disabled by Exam"
                : "Unavailable (Non-blocking)"}
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
            <div className="flex items-center justify-between mb-1">
              <span className="font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Monitor className="w-3.5 h-3.5 text-[#154c3c] dark:text-[#34d399]" /> Viewport
              </span>
              <CheckCircle className="w-4 h-4 text-[#154c3c] dark:text-[#34d399]" />
            </div>
            <div className="font-bold text-[#0f241d] dark:text-[#eaf4f0] tabular-nums">
              {viewportInfo.width} × {viewportInfo.height} px
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
            <div className="flex items-center justify-between mb-1">
              <span className="font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                <Wifi className="w-3.5 h-3.5 text-[#154c3c] dark:text-[#34d399]" /> API Latency
              </span>
              {apiReachable ? (
                <CheckCircle className="w-4 h-4 text-[#154c3c] dark:text-[#34d399]" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-[#e56b55]" />
              )}
            </div>
            <div className="font-bold text-[#0f241d] dark:text-[#eaf4f0] tabular-nums">
              {apiReachable === null
                ? "Testing..."
                : apiReachable
                ? `Reachable (${latencyMs} ms)`
                : "Unreachable"}
            </div>
          </div>
        </div>

        {/* 2. Profile Check-in & Liveness Verification */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-center p-4 rounded-2xl bg-[#f7faf9] dark:bg-[#09120f] border border-[#dfe8e4] dark:border-[#1e352e]">
          <div className="relative rounded-2xl overflow-hidden bg-black aspect-video flex items-center justify-center border border-[#dfe8e4] dark:border-[#1e352e]">
            <video
              ref={previewVideoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover transform -scale-x-100"
            />
            {cameraStatus !== "ready" && (
              <div className="absolute inset-0 bg-[#09120f]/80 flex flex-col items-center justify-center text-center p-4 text-white">
                <Camera className="w-7 h-7 text-[#f5b82e] mb-2" />
                <p className="text-xs font-semibold">
                  {webcamRequired
                    ? "Camera permission is required for proctored exams."
                    : "Camera unavailable; fallback verification enabled."}
                </p>
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-bold text-[#154c3c] dark:text-[#34d399]">
              <UserCheck className="w-4 h-4" />
              Candidate Profile Check-In
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
              <div>
                Name: <strong className="text-[#0f241d] dark:text-[#eaf4f0]">{user?.name}</strong>
              </div>
              <div>
                Email: <strong className="text-[#0f241d] dark:text-[#eaf4f0]">{user?.email}</strong>
              </div>
            </div>

            <div className="pt-2 border-t border-[#dfe8e4] dark:border-[#1e352e] space-y-2">
              <p className="text-xs text-slate-600 dark:text-slate-300">
                Complete a quick liveness check (blink or turn your head slightly in front of the camera).
              </p>

              {livenessStatus === "verified" ? (
                <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#e3f1ec] dark:bg-[#1e6b54]/30 text-[#154c3c] dark:text-[#34d399] text-xs font-bold">
                  <CheckCircle className="w-3.5 h-3.5" />
                  Liveness Verified ({livenessMethod.replace(/_/g, " ")})
                </div>
              ) : (
                <button
                  type="button"
                  onClick={startLivenessCheck}
                  disabled={livenessStatus === "checking" || (cameraStatus === "denied" && webcamRequired)}
                  className="py-2 px-4 rounded-full bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition"
                >
                  {livenessStatus === "checking" ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Verifying Liveness...
                    </>
                  ) : (
                    <>
                      <Activity className="w-3.5 h-3.5" />
                      Run Liveness Check
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>

        {/* 3. Consent & Telemetry Disclosure */}
        <div className="p-4 rounded-2xl border border-[#dfe8e4] dark:border-[#1e352e] bg-[#f7faf9]/80 dark:bg-[#09120f]/80 space-y-3 text-xs text-slate-600 dark:text-slate-300">
          <div className="font-bold text-[#0f241d] dark:text-[#eaf4f0] flex items-center gap-1.5">
            <Lock className="w-4 h-4 text-[#154c3c] dark:text-[#34d399]" />
            Telemetry Disclosure &amp; Integrity Rules
          </div>
          <ul className="list-disc pl-5 space-y-1.5 leading-relaxed">
            <li>
              <strong>On-Device Processing Only:</strong> Webcam frames and optional microphone audio levels are processed locally in your browser. Raw video and audio streams are never uploaded or recorded.
            </li>
            <li>
              <strong>Logged Integrity Telemetry:</strong> Compact JSON event markers (event type, timestamp, and active question ID) for tab switches, window focus loss, fullscreen exits, face/gaze alerts, and sustained audio anomalies are logged for human examiner review.
            </li>
            <li>
              <strong>Per-Activity 3-Warning Policy:</strong> The first violation displays a clear warning modal; subsequent events are logged quietly. Reaching <strong>3 warnings for any single activity</strong> automatically ends the exam and saves your work.
            </li>
          </ul>

          <label className="flex items-start gap-2.5 pt-2 cursor-pointer text-[#0f241d] dark:text-[#eaf4f0] font-semibold">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#154c3c]"
            />
            <span>
              I have read the on-device proctoring disclosure and agree to the examination integrity rules.
            </span>
          </label>
        </div>

        {startError && (
          <div className="p-3 rounded-2xl bg-[#e56b55]/15 border border-[#e56b55]/40 text-xs font-semibold text-[#c84b36] dark:text-[#ffb4a6]">
            {startError}
          </div>
        )}

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Duration: <strong>{exam?.duration} minutes</strong> • Clipboard guardrails:{" "}
            <strong>{proctoringSettings.clipboard_guard_enabled === false ? "Relaxed" : "Enabled"}</strong>
          </span>
          <button
            type="button"
            onClick={handleProceed}
            disabled={!canStart}
            className="w-full sm:w-auto py-3 px-7 rounded-full bg-[#154c3c] hover:bg-[#0e382c] dark:bg-[#1e6b54] text-white text-sm font-bold shadow-sm transition disabled:opacity-50 inline-flex items-center justify-center gap-2"
          >
            {starting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Starting Session...
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4" />
                Begin Timed Examination
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
