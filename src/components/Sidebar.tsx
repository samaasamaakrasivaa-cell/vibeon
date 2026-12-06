"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon } from "./Icon";
import type { IconName } from "./icon-paths";

export type NavItem = { href: string; label: string; icon: IconName; count?: number; unreadLabel?: string; lastMessage?: { at: string; label: string } | null; also?: string[] }; // also — ещё адреса, на которых пункт подсвечен

/** bottom — разделы внизу меню (о платформе, тарифы, поддержка) — прижаты к низу. */
export function Sidebar({ groups, footer, ariaLabel, bottom }: { groups: NavItem[][]; footer?: React.ReactNode; ariaLabel: string; bottom?: NavItem[] }) {
  const path = usePathname();
  const base = groups[0]?.[0]?.href;
  const hit = (href: string) => (href === base ? path === href : path === href || path.startsWith(href + "/"));
  const isActive = (href: string, also?: string[]) => hit(href) || !!also?.some(hit);
  return (
    <nav className="nav" aria-label={ariaLabel}>
      {groups.map((g, i) => (
        <div className="navgroup" key={i}>
          {g.map((it) => (
            <Link key={it.href} href={it.href} className="navb" aria-current={isActive(it.href, it.also) ? "page" : undefined}>
              <Icon name={it.icon} />
              <span className="label">{it.label}</span>
              {it.lastMessage && <time className="nav-chat-time" dateTime={it.lastMessage.at}>{it.lastMessage.label}</time>}
              {it.unreadLabel && <span className="chat-unread-dot nav-chat-dot" role="img" aria-label={it.unreadLabel} />}
              {!!it.count && <span className="count">{it.count}</span>}
            </Link>
          ))}
        </div>
      ))}
      {bottom && bottom.length > 0 && (
        <div className="navgroup navbottom">
          {bottom.map((it) => (
            <Link key={it.href} href={it.href} className="navb" aria-current={isActive(it.href, it.also) ? "page" : undefined}>
              <Icon name={it.icon} />
              <span className="label">{it.label}</span>
              {!!it.count && <span className="count">{it.count}</span>}
            </Link>
          ))}
        </div>
      )}
      {footer && <div className="navfoot">{footer}</div>}
    </nav>
  );
}
