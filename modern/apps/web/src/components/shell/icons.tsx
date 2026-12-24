/**
 * R24 P5.B — Iconos SVG inline usados por el AppShell / Sidebar.
 *
 * Todos monocromo `currentColor` para heredar el color del link. No se
 * importa ninguna libreria de icons para mantener el bundle liviano.
 */

import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement>;

const base = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

export function HomeIcon(p: IconProps) { return <svg {...base} {...p}><path d="M3 10.5l9-7.5 9 7.5V21a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1V10.5z" /></svg>; }
export function BoxIcon(p: IconProps) { return <svg {...base} {...p}><path d="M21 7.5l-9-4.5-9 4.5v9l9 4.5 9-4.5v-9z" /><path d="M3 7.5l9 4.5 9-4.5" /><path d="M12 12v9" /></svg>; }
export function UserIcon(p: IconProps) { return <svg {...base} {...p}><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></svg>; }
export function UsersIcon(p: IconProps) { return <svg {...base} {...p}><circle cx="9" cy="8" r="3.5" /><path d="M3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" /><circle cx="17" cy="9" r="2.5" /><path d="M15 20c0-2 1-3.5 3-4" /></svg>; }
export function ShoppingCartIcon(p: IconProps) { return <svg {...base} {...p}><path d="M3 4h2l2.4 11.4a2 2 0 0 0 2 1.6h8.2a2 2 0 0 0 2-1.6L21 8H6" /><circle cx="10" cy="20" r="1" /><circle cx="18" cy="20" r="1" /></svg>; }
export function BellIcon(p: IconProps) { return <svg {...base} {...p}><path d="M18 16V11a6 6 0 1 0-12 0v5l-2 3h16l-2-3z" /><path d="M10 20a2 2 0 0 0 4 0" /></svg>; }
export function MapIcon(p: IconProps) { return <svg {...base} {...p}><path d="M9 4L3 7v13l6-3 6 3 6-3V4l-6 3-6-3z" /><path d="M9 4v13M15 7v13" /></svg>; }
export function TruckIcon(p: IconProps) { return <svg {...base} {...p}><path d="M3 7h11v9H3zM14 10h4l3 3v3h-7" /><circle cx="7" cy="18" r="1.6" /><circle cx="17" cy="18" r="1.6" /></svg>; }
export function ClockIcon(p: IconProps) { return <svg {...base} {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>; }
export function ListIcon(p: IconProps) { return <svg {...base} {...p}><path d="M8 6h13M8 12h13M8 18h13" /><circle cx="4" cy="6" r="1" /><circle cx="4" cy="12" r="1" /><circle cx="4" cy="18" r="1" /></svg>; }
export function ShieldIcon(p: IconProps) { return <svg {...base} {...p}><path d="M12 3l8 3v6c0 4-3.5 7.5-8 9-4.5-1.5-8-5-8-9V6l8-3z" /></svg>; }
export function BuyerIcon(p: IconProps) { return <svg {...base} {...p}><path d="M4 8h16l-2 11H6L4 8z" /><path d="M8 8V5a4 4 0 0 1 8 0v3" /></svg>; }
export function ChartIcon(p: IconProps) { return <svg {...base} {...p}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></svg>; }
export function TargetIcon(p: IconProps) { return <svg {...base} {...p}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1.5" /></svg>; }
export function SearchIconShell(p: IconProps) { return <svg {...base} {...p}><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>; }
export function ExportIcon(p: IconProps) { return <svg {...base} {...p}><path d="M12 3v12M7 8l5-5 5 5" /><path d="M5 21h14" /></svg>; }
export function PlanIcon(p: IconProps) { return <svg {...base} {...p}><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>; }
export function CogIcon(p: IconProps) { return <svg {...base} {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.65 1.65 0 0 0-1.8-.3 1.65 1.65 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.65 1.65 0 0 0-1-1.5 1.65 1.65 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.65 1.65 0 0 0 .3-1.8 1.65 1.65 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.65 1.65 0 0 0 1.5-1 1.65 1.65 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.65 1.65 0 0 0 1.8.3h.1a1.65 1.65 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.65 1.65 0 0 0 1 1.5 1.65 1.65 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.65 1.65 0 0 0-.3 1.8v.1a1.65 1.65 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.65 1.65 0 0 0-1.5 1z" /></svg>; }
export function LogoutIcon(p: IconProps) { return <svg {...base} {...p}><path d="M16 17l5-5-5-5" /><path d="M21 12H9" /><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /></svg>; }
export function MenuIcon(p: IconProps) { return <svg {...base} {...p}><path d="M4 6h16M4 12h16M4 18h16" /></svg>; }
export function CloseIcon(p: IconProps) { return <svg {...base} {...p}><path d="M6 6l12 12M6 18L18 6" /></svg>; }
