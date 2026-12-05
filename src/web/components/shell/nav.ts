import { BookOpenText, Broadcast, Handshake, Vault, type Icon } from "@phosphor-icons/react";

export interface NavItem {
  href: "/" | "/deals" | "/vault" | "/protocol";
  label: string;
  icon: Icon;
}

export const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Live", icon: Broadcast },
  { href: "/deals", label: "Deals", icon: Handshake },
  { href: "/vault", label: "Vault", icon: Vault },
  { href: "/protocol", label: "Protocol", icon: BookOpenText },
];
