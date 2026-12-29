// 内联 SVG 图标集（stroke 线性，统一 1.75 粗细）。禁止 emoji，一律用图标。
import { useId, type SVGProps } from "react";

export interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number;
}

function base({ size = 18, ...rest }: IconProps) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.75,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
    ...rest,
  };
}

export function LockIcon(props: IconProps) {
  return <svg {...base(props)}>
    <rect x="5" y="10" width="14" height="11" rx="2" />
    <path d="M8 10V7a4 4 0 0 1 8 0v3M12 15v2" />
  </svg>;
}

// 朱笔记胜，白笔记看破。两笔隔空回旋，淡墨托出纸上的白。
const foam = "M2.2 13.2Q4.9 15.3 9.6 14.2C14.4 12.9 15.7 16.1 12.7 18.3C9.6 20.3 4.7 18.3 2.2 13.2ZM6.2 19.4Q10.2 21.2 14.4 19Q11.3 22.2 6.2 19.4ZM16.5 15.6Q18.7 12.8 19.7 13.9Q20 15.1 16.5 15.6Z";

export function ChapterMarkIcon({ victory, insight, brush = foam, ...props }: IconProps & {
  victory: boolean; insight: boolean; brush?: string;
}) {
  const id = useId();
  return <svg {...base(props)} stroke="none" overflow="visible">
    <defs>
      <linearGradient id={id + "-red"} gradientUnits="userSpaceOnUse" x1="5" x2="11" y1="2" y2="20">
        <stop stopColor="#c9654d" stopOpacity=".12" />
        <stop offset=".55" stopColor="#c24b32" stopOpacity=".7" />
        <stop offset="1" stopColor="#9d3020" />
      </linearGradient>
      <linearGradient id={id + "-white"} gradientUnits="userSpaceOnUse" x1="5" x2="11" y1="2" y2="20">
        <stop stopColor="#fffefa" stopOpacity=".15" />
        <stop offset=".56" stopColor="#fff" />
      </linearGradient>
      <filter id={id + "-ink"} x="-55%" y="-55%" width="210%" height="210%">
        <feGaussianBlur stdDeviation="1.65" result="wash" />
        <feTurbulence type="fractalNoise" baseFrequency=".26" seed="4" numOctaves="3" result="grain" />
        <feDisplacementMap in="wash" in2="grain" scale="3.2" xChannelSelector="R" yChannelSelector="G" />
      </filter>
    </defs>
    {insight && <g transform="rotate(180 12 12)">
      <path d={brush} fill="#463c32" opacity=".76" filter={"url(#" + id + "-ink)"} />
      <path d={brush} fill={"url(#" + id + "-white)"} />
    </g>}
    {victory && <g>
      <path d={brush} fill={"url(#" + id + "-red)"} />
    </g>}
  </svg>;
}

export function PlusIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function EyeIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function EyeOffIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M9.88 9.88a3 3 0 1 0 4.24 4.24" />
      <path d="M10.73 5.08A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a13.2 13.2 0 0 1-1.67 2.68" />
      <path d="M6.61 6.61A13.5 13.5 0 0 0 2 12s3.5 7 10 7a9.74 9.74 0 0 0 5.39-1.61" />
      <path d="M2 2l20 20" />
    </svg>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M3 6h18" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
    </svg>
  );
}

export function PencilIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" />
    </svg>
  );
}

export function LogoutIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <path d="M16 17l5-5-5-5" />
      <path d="M21 12H9" />
    </svg>
  );
}

export function GearIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h0a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55h0a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v0a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1z" />
    </svg>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

export function XIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

export function ChevronLeftIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

export function UsersIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
      <path d="M16 4.5a3.5 3.5 0 0 1 0 7" />
      <path d="M18.5 20a6.5 6.5 0 0 0-3.5-5.8" />
    </svg>
  );
}

export function TargetIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
      <circle cx="12" cy="12" r="1.4" />
    </svg>
  );
}

export function BarChart3Icon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 19V5M4 19h17" />
      <path d="M8 16v-5M13 16V7M18 16v-9" />
    </svg>
  );
}

export function BookIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </svg>
  );
}

export function TestTubeIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M10 2v6L4.5 18a2.5 2.5 0 0 0 2.2 3.8h10.6A2.5 2.5 0 0 0 19.5 18L14 8V2" />
      <path d="M8.5 2h7" />
      <path d="M7.5 14h9" />
    </svg>
  );
}

export function ScrollIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M5 3h12a3 3 0 0 1 3 3v1H5V3a2 2 0 0 1 2-2h8" />
      <path d="M5 3v15a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />
      <path d="M5 18H4a2 2 0 0 0 0 4h14" />
      <path d="M8 8h8M8 12h5" />
    </svg>
  );
}

export function RefreshIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </svg>
  );
}

export function ShieldIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 3 5 6v5c0 4.5 3 8.2 7 10 4-1.8 7-5.5 7-10V6z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

export function UserRoundIcon(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="12" cy="7.5" r="3.5" />
      <path d="M4.5 21a7.5 7.5 0 0 1 15 0" />
    </svg>
  );
}
