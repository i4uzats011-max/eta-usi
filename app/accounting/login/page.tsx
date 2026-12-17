'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Calculator,
  Lock,
  ShieldAlert,
  User,
  Eye,
  EyeOff,
  ArrowRight,
  CheckCircle2,
} from 'lucide-react';
import {
  saveMobileSession,
  clearMobileSession,
  verifyOrRestoreAuthSession,
  saveRememberedUid,
  getRememberedUid,
  storeBrowserCredential,
} from '@/lib/mobileBridge';

export default function AccountingLoginPage() {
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
      const savedUid = getRememberedUid('accounting');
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
        if (
          sess.role === 'accountant' ||
          sess.role === 'developer' ||
          (sess.role === 'admin' && sess.adminAccessGranted)
        ) {
          router.replace('/accounting');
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
      setError('Please enter your Accounting username');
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
        body: JSON.stringify({
          username: cleanUsername,
          password,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Login failed: Invalid username or password');
      }

      const allowed =
        data.role === 'accountant' ||
        data.role === 'developer' ||
        (data.role === 'admin' && data.adminAccessGranted);

      if (!allowed) {
        throw new Error(
          'This account does not have Accounting Profile permission. Log in with an Accountant or Developer account.'
        );
      }

      if (typeof window !== 'undefined') {
        sessionStorage.removeItem('user_logged_out');
      }
      saveRememberedUid('accounting', cleanUsername);
      await storeBrowserCredential(cleanUsername, password, data.user?.name || cleanUsername);
      if (data.token) {
        await saveMobileSession(data.token, data.role || 'accountant', data);
      }

      router.push('/accounting');
      router.refresh();
    } catch (err: any) {
      setError(err.message || 'Invalid username or password');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-slate-900/90 border border-slate-800 rounded-3xl shadow-2xl overflow-hidden backdrop-blur-md">
        <div className="p-7 text-center bg-slate-950/80 border-b border-slate-800">
          <div className="inline-flex p-3 bg-indigo-500/15 text-indigo-400 rounded-2xl border border-indigo-500/30 mb-3 shadow-md">
            <Calculator className="w-8 h-8 text-indigo-400" />
          </div>
          <div className="flex items-center justify-center space-x-1.5 mb-1">
            <span className="font-black text-lg tracking-tight text-white">US INTERNATIONAL</span>
            <span className="font-black text-lg tracking-tight text-indigo-400">ACCOUNTING</span>
          </div>
          <div className="inline-flex items-center space-x-1 px-3 py-0.5 rounded-full bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-[11px] font-semibold mt-1">
            <span>Mobile-Primary Ledgers • Receipt Mapping • WhatsApp</span>
          </div>
        </div>

        <form method="post" autoComplete="on" onSubmit={handleLogin} className="p-7 space-y-4">
          {loggedOutNotice && (
            <div className="p-3.5 rounded-2xl bg-emerald-950/70 border border-emerald-600/60 text-emerald-300 text-xs flex items-center space-x-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Logged out successfully. You can sign in below.</span>
            </div>
          )}

          {error && (
            <div className="p-3.5 rounded-2xl bg-rose-950/60 border border-rose-800 text-rose-300 text-xs flex items-start space-x-2.5">
              <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
              Accountant Username
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5" />
              <input
                type="text"
                name="username"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="e.g. accountant"
                className="w-full pl-10 pr-4 py-3 rounded-xl bg-slate-950 border border-slate-800 text-white placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
              Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-3.5" />
              <input
                type={showPassword ? 'text' : 'password'}
                name="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full pl-10 pr-11 py-3 rounded-xl bg-slate-950 border border-slate-800 text-white placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3.5 top-3 text-slate-400 hover:text-white"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="w-full py-3.5 px-4 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold text-sm shadow-lg shadow-indigo-950/60 transition flex items-center justify-center space-x-2 disabled:opacity-50 cursor-pointer"
          >
            <span>{isLoading ? 'Signing in...' : 'Open Accounting Profile'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>

          <div className="pt-2 text-center">
            <Link href="/" className="text-xs text-slate-400 hover:text-indigo-300 transition">
              ← Back to Public Cargo Tracker
            </Link>
          </div>
        </form>
      </div>
    </div>
  );
}
