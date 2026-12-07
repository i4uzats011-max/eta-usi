'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Lock, FileSpreadsheet, User, Eye, EyeOff, ArrowRight } from 'lucide-react';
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
  const router = useRouter();

  useEffect(() => {
    let isMounted = true;
    if (typeof window !== 'undefined') {
      const savedUid = getRememberedUid('clearance');
      if (savedUid) setUsername(savedUid);
      const search = new URLSearchParams(window.location.search);
      if (search.get('logged_out') === 'true' || search.get('logout') === 'true') {
        clearMobileSession();
        return;
      }
      if (sessionStorage.getItem('user_logged_out') === 'true') return;
    }

    verifyOrRestoreAuthSession().then((sess) => {
      if (isMounted && sess.authenticated && sess.role) {
        if (sess.role === 'clearance_user' || sess.role === 'developer') {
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
    if (!cleanUsername || !password) {
      setError('Please enter both username and password');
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
      if (res.ok && data.success) {
        saveRememberedUid('clearance', cleanUsername);
        await storeBrowserCredential(cleanUsername, password, data.user?.name || cleanUsername);
        await saveMobileSession(data.token, data.role || 'clearance_user', data);
        router.push(data.redirectTo || '/clearance');
      } else {
        setError(data.error || 'Authentication failed.');
      }
    } catch (err: any) {
      setError(err?.message || 'Network error during login.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col justify-center items-center px-4 relative overflow-hidden">
      <div className="max-w-md w-full space-y-6 bg-slate-900/90 backdrop-blur-md p-8 rounded-3xl border border-slate-800 shadow-2xl">
        <div className="text-center">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center text-cyan-400">
            <FileSpreadsheet className="w-7 h-7" />
          </div>
          <h1 className="mt-4 text-2xl font-bold text-white">Clearance Desk Login</h1>
          <p className="mt-1 text-xs text-slate-400">
            Automated Packing List, Commercial Invoice, Auto-Stamping &amp; ML Loading Plan
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/40 text-xs text-rose-300">
            {error}
          </div>
        )}

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Username</label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="clearance"
                className="w-full pl-9 pr-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white focus:border-cyan-500 outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Password</label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password"
                className="w-full pl-9 pr-10 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white focus:border-cyan-500 outline-none"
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
            className="w-full py-2.5 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-semibold rounded-xl text-sm flex items-center justify-center gap-2 transition"
          >
            <span>{isLoading ? 'Signing in...' : 'Sign In to Clearance Portal'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        <div className="text-center text-xs text-slate-500 pt-2 border-t border-slate-800">
          <Link href="/" className="hover:text-cyan-400">Back to Tracking Home</Link>
        </div>
      </div>
    </div>
  );
}
