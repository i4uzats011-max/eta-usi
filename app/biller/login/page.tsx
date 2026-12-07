'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { FileSpreadsheet, Lock, User, Eye, EyeOff, ArrowRight, ShieldAlert, CheckCircle2 } from 'lucide-react';
import {
  saveMobileSession,
  clearMobileSession,
  verifyOrRestoreAuthSession,
  saveRememberedUid,
  getRememberedUid,
  storeBrowserCredential,
} from '@/lib/mobileBridge';

export default function BillerLoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loggedOutNotice, setLoggedOutNotice] = useState(false);
  const router = useRouter();

  // Check existing session / auto-login on mobile
  useEffect(() => {
    let isMounted = true;
    if (typeof window !== 'undefined') {
      const savedUid = getRememberedUid('biller');
      if (savedUid) setUsername(savedUid);
      const search = new URLSearchParams(window.location.search);
      if (search.get('logged_out') === 'true' || search.get('logout') === 'true') {
        clearMobileSession();
        setLoggedOutNotice(true);
        return;
      }
      if (sessionStorage.getItem('user_logged_out') === 'true') {
        return;
      }
    }

    verifyOrRestoreAuthSession().then((sess) => {
      if (isMounted && sess.authenticated && sess.role) {
        if (sess.role === 'biller' || sess.role === 'developer' || sess.role === 'admin') {
          window.location.href = '/biller';
        }
      }
    });

    return () => {
      isMounted = false;
    };
  }, [router]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError(null);

    const cleanUsername = username.trim();
    if (!cleanUsername) {
      setError('Please enter your Biller username.');
      setIsLoading(false);
      return;
    }

    if (!password) {
      setError('Please enter your password.');
      setIsLoading(false);
      return;
    }

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: cleanUsername, password }),
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        setError(data.error || 'Invalid credentials. Please verify username and password.');
        setIsLoading(false);
        return;
      }

      // Save persistent session & remember UID/credentials for browser password manager
      saveRememberedUid('biller', cleanUsername);
      await storeBrowserCredential(cleanUsername, password, data.user?.name || cleanUsername);
      try {
        await saveMobileSession(data.token, data.role || 'biller', cleanUsername);
      } catch (err) {
        console.warn('Failed to save mobile session bridge:', err);
      }

      // Redirect directly to Biller Portal with full page session activation
      window.location.href = '/biller';
    } catch (err: any) {
      setError(err?.message || 'Login network error. Please try again.');
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-center items-center px-4 py-8 sm:px-6 lg:px-8 text-slate-100 selection:bg-amber-500 selection:text-slate-950">
      {/* Background Ambience */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden">
        <div className="absolute top-1/4 left-1/2 -translate-x-1/2 w-96 h-96 bg-amber-500/10 rounded-full blur-3xl" />
        <div className="absolute bottom-1/4 left-1/2 -translate-x-1/2 w-80 h-80 bg-orange-600/10 rounded-full blur-3xl" />
      </div>

      <div className="relative w-full max-w-md space-y-6">
        {/* Brand / Portal Header */}
        <div className="text-center space-y-3">
          <div className="inline-flex p-4 bg-gradient-to-br from-amber-500 to-yellow-600 rounded-3xl text-slate-950 font-black shadow-2xl shadow-amber-500/25 ring-4 ring-amber-500/20">
            <FileSpreadsheet className="w-8 h-8" />
          </div>
          <div>
            <span className="px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-amber-500/15 border border-amber-500/30 text-amber-300 inline-block mb-1.5">
              Official Biller Portal
            </span>
            <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
              US INTERNATIONAL
            </h1>
            <p className="text-xs text-slate-400 mt-1">
              Billing Management, Invoices &amp; Government E-Way Bill System
            </p>
          </div>
        </div>

        {/* Login Card */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl backdrop-blur-xl space-y-5">
          {loggedOutNotice && (
            <div className="p-3 bg-blue-950/60 border border-blue-500/40 rounded-2xl text-blue-300 text-xs flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0" />
              <span>You have been logged out safely.</span>
            </div>
          )}

          {error && (
            <div className="p-3 bg-red-950/70 border border-red-500/50 rounded-2xl text-red-300 text-xs flex items-center space-x-2 animate-shake">
              <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <form method="post" autoComplete="on" onSubmit={handleLogin} className="space-y-4">
            {/* Username Input */}
            <div>
              <label htmlFor="biller-username" className="text-xs font-bold text-slate-300 block mb-1.5">
                Biller Username <span className="text-amber-400">*</span>
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
                  <User className="w-4 h-4 text-slate-400" />
                </div>
                <input
                  id="biller-username"
                  name="username"
                  type="text"
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Enter Biller username (e.g. biller)"
                  className="w-full pl-10 pr-4 py-3.5 sm:py-3 bg-slate-950 border border-slate-700 focus:border-amber-400 focus:ring-2 focus:ring-amber-500/30 rounded-2xl text-base sm:text-sm text-white placeholder-slate-500 outline-none transition touch-manipulation font-medium"
                  required
                  autoFocus
                />
              </div>
            </div>

            {/* Password Input */}
            <div>
              <label htmlFor="biller-password" className="text-xs font-bold text-slate-300 block mb-1.5">
                Password <span className="text-amber-400">*</span>
              </label>
              <div className="relative">
                <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
                  <Lock className="w-4 h-4 text-slate-400" />
                </div>
                <input
                  id="biller-password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter your password"
                  className="w-full pl-10 pr-12 py-3.5 sm:py-3 bg-slate-950 border border-slate-700 focus:border-amber-400 focus:ring-2 focus:ring-amber-500/30 rounded-2xl text-base sm:text-sm text-white placeholder-slate-500 outline-none transition touch-manipulation font-medium"
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute inset-y-0 right-0 pr-3.5 pl-2 flex items-center text-slate-400 hover:text-white touch-manipulation"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {/* Submit Button */}
            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-4 sm:py-3.5 px-4 rounded-2xl bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 hover:from-amber-400 hover:to-yellow-400 disabled:opacity-50 text-slate-950 font-black text-sm sm:text-base transition shadow-xl shadow-amber-500/25 flex items-center justify-center space-x-2 cursor-pointer active:scale-[0.98] touch-manipulation"
            >
              <span>{isLoading ? 'Signing in...' : 'Sign In to Biller Portal'}</span>
              <ArrowRight className="w-4 h-4 stroke-[3]" />
            </button>
          </form>

          {/* Quick Links */}
          <div className="pt-2 border-t border-slate-800 text-center">
            <span className="text-[11px] text-slate-400">Other Portals: </span>
            <Link
              href="/sales/login"
              className="text-[11px] font-bold text-amber-400 hover:underline mx-1"
            >
              Sales
            </Link>
            <span className="text-slate-600">•</span>
            <Link
              href="/operations/login"
              className="text-[11px] font-bold text-amber-400 hover:underline mx-1"
            >
              Operations
            </Link>
            <span className="text-slate-600">•</span>
            <Link
              href="/clearance/login"
              className="text-[11px] font-bold text-sky-400 hover:underline mx-1"
            >
              Clearance Desk
            </Link>
            <span className="text-slate-600">•</span>
            <Link
              href="/admin/login"
              className="text-[11px] font-bold text-amber-400 hover:underline mx-1"
            >
              Admin
            </Link>
          </div>
        </div>

        {/* Footer info */}
        <p className="text-center text-[10px] text-slate-500">
          US International Cargo &bull; Secured with End-to-End Encryption
        </p>
      </div>
    </div>
  );
}
