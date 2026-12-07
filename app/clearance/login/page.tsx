'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Lock, ShieldAlert, FileSpreadsheet, User, Eye, EyeOff, ArrowRight, CheckCircle2 } from 'lucide-react';
import {
  saveMobileSession,
  clearMobileSession,
  verifyOrRestoreAuthSession,
  saveRememberedUid,
  getRememberedUid,
  storeBrowserCredential,
} from '@/lib/mobileBridge';

export default function ClearanceLoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loggedOutNotice, setLoggedOutNotice] = useState(false);
  const router = useRouter();

  useEffect(() => {
    let isMounted = true;
    if (typeof window !== 'undefined') {
      const savedUid = getRememberedUid('clearance');
      if (savedUid) setUsername(savedUid);
      const search = new URLSearchParams(window.location.search);
      if (search.get('logged_out') === 'true' || search.get('logout') === 'true') {
        clearMobileSession();
        setLoggedOutNotice(true);
        return;
      }
      if (sessionStorage.getItem('user_logged_out') === 'true') return;
    }

    verifyOrRestoreAuthSession().then((sess) => {
      if (isMounted && sess.authenticated && sess.role) {
        if (sess.role === 'clearance_user' || sess.role === 'developer' || (sess.role === 'admin' && sess.adminAccessGranted)) {
          router.replace('/clearance');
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
      setError('Please enter your clearance username');
      setIsLoading(false);
      return;
    }
    if (!password) {
      setError('Please enter your password');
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
        throw new Error(data.error || 'Authentication failed.');
      }
      const allowedRoles = ['clearance_user', 'developer', 'admin'];
      if (!allowedRoles.includes(data.role) || (data.role === 'admin' && !data.adminAccessGranted)) {
        throw new Error('This login is reserved exclusively for Clearance Users (or authorized Admin/Developer).');
      }
      saveRememberedUid('clearance', cleanUsername);
      await storeBrowserCredential(cleanUsername, password, data.user?.name || cleanUsername);
      await saveMobileSession(data.token, data.role || 'clearance_user', data);
      router.push('/clearance');
      router.refresh();
    } catch (err: any) {
      setError(err?.message || 'Network error during login.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-center items-center px-4 sm:px-6 lg:px-8 relative overflow-hidden">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-sky-950/30 via-slate-950 to-slate-950 z-0" />

      <div className="max-w-md w-full space-y-6 bg-slate-900/90 backdrop-blur-md p-8 rounded-3xl border border-slate-800 shadow-2xl relative z-10">
        <div className="text-center">
          <div className="mx-auto w-16 h-16 rounded-2xl bg-gradient-to-tr from-sky-600 to-cyan-500 flex items-center justify-center shadow-lg shadow-sky-900/50 mb-4">
            <FileSpreadsheet className="w-8 h-8 text-white" />
          </div>
          <h1 className="text-2xl font-black text-white tracking-tight">Clearance Desk Login</h1>
          <p className="mt-1 text-xs text-slate-400">
            Separate Clearance Portal — Auto Packing List, Commercial Invoice, Stamping &amp; ML Loading Plans
          </p>
          <span className="mt-2 inline-block px-2.5 py-0.5 rounded-full bg-sky-500/15 border border-sky-500/30 text-[10.5px] font-semibold text-sky-300">
            Access: Clearance User &amp; Developer Admin
          </span>
        </div>

        {loggedOutNotice && (
          <div className="p-3 bg-emerald-950/50 border border-emerald-700/60 rounded-xl text-emerald-200 text-xs flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Signed out cleanly from Clearance Portal.</span>
          </div>
        )}

        {error && (
          <div className="p-3 bg-rose-950/50 border border-rose-700/60 rounded-xl text-rose-200 text-xs flex items-center space-x-2">
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form method="post" autoComplete="on" onSubmit={handleLogin} className="space-y-4">
          <div>
            <label htmlFor="clearance-username" className="block text-xs font-semibold text-slate-300 mb-1">
              Clearance Username <span className="text-rose-400">*</span>
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5" />
              <input
                id="clearance-username"
                name="username"
                type="text"
                required
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. clearance"
                className="w-full pl-10 pr-3 py-2.5 bg-slate-950/70 border border-slate-700 rounded-xl text-xs text-white focus:border-sky-500 outline-none font-mono"
              />
            </div>
          </div>

          <div>
            <label htmlFor="clearance-password" className="block text-xs font-semibold text-slate-300 mb-1">
              Password <span className="text-rose-400">*</span>
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5" />
              <input
                id="clearance-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full pl-10 pr-10 py-2.5 bg-slate-950/70 border border-slate-700 rounded-xl text-xs text-white focus:border-sky-500 outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-3 text-slate-400 hover:text-white"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="w-full py-3 bg-gradient-to-r from-sky-600 to-cyan-600 hover:from-sky-500 hover:to-cyan-500 disabled:opacity-50 text-white font-bold rounded-xl text-xs shadow-lg shadow-sky-950/40 flex items-center justify-center gap-2 transition cursor-pointer"
          >
            <span>{isLoading ? 'Signing In...' : 'Sign In to Clearance Portal'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="pt-3 border-t border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <Link href="/" className="hover:text-cyan-400 transition">← Tracking Home</Link>
          <div className="flex items-center gap-2">
            <Link href="/sales/login" className="hover:text-emerald-400 transition">Sales</Link>
            <span>·</span>
            <Link href="/operations/login" className="hover:text-orange-400 transition">Operations</Link>
            <span>·</span>
            <Link href="/admin/login" className="hover:text-white transition">Admin</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
