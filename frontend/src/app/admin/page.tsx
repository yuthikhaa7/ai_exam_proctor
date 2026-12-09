"use client";

import React, { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Navbar } from "@/components/Navbar";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import {
  Users,
  Shield,
  FileText,
  UserPlus,
  Activity,
  CheckCircle,
  AlertCircle,
  Loader2,
} from "lucide-react";

export default function AdminPortalPage() {
  const { user, isLoading: authLoading } = useAuth();
  const router = useRouter();

  const [metrics, setMetrics] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  // Provisioning form
  const [provForm, setProvForm] = useState({
    name: "",
    email: "",
    password: "",
    role: "examiner",
    bootstrap_secret: "super-secret-admin-provision-key-change-in-production",
  });
  const [provStatus, setProvStatus] = useState<string | null>(null);
  const [provError, setProvError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!authLoading) {
      if (!user) {
        router.push("/login");
      } else if (user.role !== "admin") {
        router.push(user.role === "examiner" ? "/examiner" : "/student");
      } else {
        loadData();
      }
    }
  }, [user, authLoading, router]);

  const loadData = async () => {
    try {
      setLoading(true);
      const res = await api.getAdminDashboard();
      if (res) setMetrics(res.metrics);
    } catch (e) {
      console.error("Failed to load admin metrics", e);
    } finally {
      setLoading(false);
    }
  };

  const handleProvision = async (e: React.FormEvent) => {
    e.preventDefault();
    setProvStatus(null);
    setProvError(null);
    setIsSubmitting(true);

    try {
      await api.provisionUser(provForm);
      setProvStatus(`Successfully provisioned new ${provForm.role} account for ${provForm.email}`);
      setProvForm({
        name: "",
        email: "",
        password: "",
        role: "examiner",
        bootstrap_secret: "super-secret-admin-provision-key-change-in-production",
      });
      loadData();
    } catch (err: any) {
      setProvError(err.message || "Failed to provision user");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <Navbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full flex-1">
        <div className="mb-8">
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">
            System Administration Portal
          </h1>
          <p className="text-slate-500 text-sm mt-1">
            Global system monitoring, role provisioning, and platform security management.
          </p>
        </div>

        {/* System Metrics */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 mb-8">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
              <Users className="w-6 h-6" />
            </div>
            <div>
              <div className="text-2xl font-bold text-slate-900">{metrics?.total_users || 0}</div>
              <div className="text-xs text-slate-500">Registered Users</div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <FileText className="w-6 h-6" />
            </div>
            <div>
              <div className="text-2xl font-bold text-slate-900">{metrics?.total_exams || 0}</div>
              <div className="text-xs text-slate-500">Configured Examinations</div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <Activity className="w-6 h-6" />
            </div>
            <div>
              <div className="text-2xl font-bold text-slate-900">{metrics?.total_sessions || 0}</div>
              <div className="text-xs text-slate-500">Proctored Exam Sessions</div>
            </div>
          </div>
        </div>

        {/* Role Provisioning Section */}
        <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 max-w-xl shadow-sm">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-10 h-10 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center">
              <UserPlus className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900">Provision Privileged User</h2>
              <p className="text-xs text-slate-500">Create official Examiner or Administrator accounts with security key</p>
            </div>
          </div>

          {provStatus && (
            <div className="mb-4 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs flex items-center gap-2">
              <CheckCircle className="w-4 h-4 text-emerald-600" />
              <span>{provStatus}</span>
            </div>
          )}

          {provError && (
            <div className="mb-4 p-3 bg-red-50 border border-red-200 text-red-800 rounded-xl text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-red-600" />
              <span>{provError}</span>
            </div>
          )}

          <form onSubmit={handleProvision} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Full Name</label>
              <input
                type="text"
                required
                value={provForm.name}
                onChange={(e) => setProvForm({ ...provForm, name: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm outline-none"
                placeholder="Dr. Alan Turing"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Email</label>
              <input
                type="email"
                required
                value={provForm.email}
                onChange={(e) => setProvForm({ ...provForm, email: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm outline-none"
                placeholder="examiner@university.edu"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Password</label>
              <input
                type="password"
                required
                minLength={8}
                value={provForm.password}
                onChange={(e) => setProvForm({ ...provForm, password: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm outline-none"
                placeholder="••••••••••••"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Role</label>
                <select
                  value={provForm.role}
                  onChange={(e) => setProvForm({ ...provForm, role: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm outline-none"
                >
                  <option value="examiner">Examiner</option>
                  <option value="admin">Administrator</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Bootstrap Secret</label>
                <input
                  type="password"
                  required
                  value={provForm.bootstrap_secret}
                  onChange={(e) => setProvForm({ ...provForm, bootstrap_secret: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-2.5 bg-purple-600 hover:bg-purple-700 text-white font-semibold rounded-xl text-sm transition flex items-center justify-center gap-2 shadow-sm"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Provisioning...
                </>
              ) : (
                "Provision Account"
              )}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
}
