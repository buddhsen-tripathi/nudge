import { Graph, Path, type Icon } from "@phosphor-icons/react";

export interface NavItem {
  href: "/" | "/market";
  label: string;
  icon: Icon;
}

/** Parties, tenders and indices open as side panels over either tab. */
export const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "Simulation", icon: Path },
  { href: "/market", label: "Market & memory", icon: Graph },
];
