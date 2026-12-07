import type React from "react";

export function Emblem({ small = false }: { small?: boolean }) {
  return (
    <svg
      className={small ? "emblem small" : "emblem"}
      viewBox="0 0 120 120"
      aria-label="Ordo Lucis Aeternae emblem"
    >
      <circle cx="60" cy="60" r="55" fill="none" stroke="currentColor" strokeWidth="1" />
      <circle
        cx="60"
        cy="60"
        r="48"
        fill="none"
        stroke="currentColor"
        strokeWidth=".4"
        strokeDasharray="2 3"
      />
      <path
        d="M60 15 70 43 100 36 79 59 98 83 68 77 60 107 52 77 22 83 41 59 20 36 50 43Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1"
      />
      <path
        d="M34 58 Q60 35 86 58 Q60 82 34 58Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <circle cx="60" cy="58" r="8" fill="currentColor" />
      <circle cx="57" cy="55" r="2" fill="#080808" />
      <path
        d="M70 86c12 1 15 10 7 14-6 3-13-2-9-7 3-4 10-2 8 2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function Button({
  children,
  ghost = false,
  onClick,
  disabled = false,
  type,
}: {
  children: React.ReactNode;
  ghost?: boolean;
  onClick?: () => void;
  disabled?: boolean;
  type?: "button" | "submit" | "reset";
}) {
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className={ghost ? "button ghost" : "button"}
    >
      {children}
      <span>↗</span>
    </button>
  );
}
