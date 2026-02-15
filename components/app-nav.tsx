"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [
  { href: "/arena", label: "Arena" },
  { href: "/brain", label: "Brain" },
  { href: "/settings", label: "Settings" },
  { href: "/ops", label: "Ops" },
];

export function AppNav(): JSX.Element {
  const pathname = usePathname();

  return (
    <nav className="nexus-nav" aria-label="Primary">
      <Link className="brand" href="/arena">
        NEXUS
      </Link>
      <div className="nav-links">
        {links.map((link) => {
          const active = pathname?.startsWith(link.href);
          return (
            <Link key={link.href} href={link.href} className={active ? "active" : ""}>
              {link.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
