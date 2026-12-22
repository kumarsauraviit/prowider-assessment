'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const links = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/request-service', label: 'Request service' },
  { href: '/test-tools', label: 'Test tools' },
];

export function Nav() {
  const pathname = usePathname();
  return (
    <aside className="sidebar">
      <Link href="/" className="brand">
        <span className="brand-mark">P</span>
        <span>
          <strong>Prowider</strong>
          <small>Lead distribution</small>
        </span>
      </Link>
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
      <p className="sidebar-note">
        Enquiries are distributed automatically to eligible providers using persistent allocation rules and
        monthly quotas.
      </p>
    </aside>
  );
}
