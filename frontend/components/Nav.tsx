'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';

type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: string;
  createdAt: string;
};

const links = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/request-service', label: 'Request service' },
  { href: '/test-tools', label: 'Test tools' },
];

export function Nav() {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<AuthUser | null>(null);

  useEffect(() => {
    let active = true;
    api<{ user: AuthUser }>('/api/auth/me')
      .then((data) => {
        if (active) setUser(data.user);
      })
      .catch(() => {
        if (active) setUser(null);
      });
    return () => {
      active = false;
    };
  }, [pathname]);

  async function handleLogout() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      // The local state is still cleared; the session may already be gone.
    }
    setUser(null);
    router.push('/');
    router.refresh();
  }

  return (
    <aside className="sidebar">
      <Link href="/" className="brand">
        <span className="brand-mark">P</span>
        <span>
          <strong>Prowider</strong>
          <small>Lead distribution</small>
        </span>
      </Link>
      {user ? (
        <nav aria-label="Main navigation">
          {links.map((link) => {
            const active = pathname === link.href || pathname.startsWith(`${link.href}/`);
            return (
              <Link
                key={link.href}
                href={link.href}
                className={active ? 'nav-link active' : 'nav-link'}
                aria-current={active ? 'page' : undefined}
              >
                {link.label}
              </Link>
            );
          })}
        </nav>
      ) : null}
      <nav aria-label="Account navigation" className="account-nav">
        <span className="nav-section-label">Account</span>
        {user ? (
          <>
            <Link
              href="/account"
              className={pathname === '/account' ? 'nav-link active' : 'nav-link'}
              aria-current={pathname === '/account' ? 'page' : undefined}
            >
              My account
            </Link>
            <span className="sidebar-user" title={user.email}>
              {user.email}
            </span>
            <button type="button" className="nav-link nav-button" onClick={handleLogout}>
              Sign out
            </button>
          </>
        ) : (
          <>
            <Link
              href="/login"
              className={pathname === '/login' ? 'nav-link active' : 'nav-link'}
              aria-current={pathname === '/login' ? 'page' : undefined}
            >
              Sign in
            </Link>
            <Link
              href="/register"
              className={pathname === '/register' ? 'nav-link active' : 'nav-link'}
              aria-current={pathname === '/register' ? 'page' : undefined}
            >
              Create account
            </Link>
          </>
        )}
      </nav>
      <p className="sidebar-note">
        Enquiries are distributed automatically to eligible providers using persistent allocation rules and
        monthly quotas.
      </p>
    </aside>
  );
}
