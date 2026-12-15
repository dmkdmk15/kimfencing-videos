interface CrossedFoilsIconProps {
  className?: string;
}

export function CrossedFoilsIcon({ className = "w-8 h-8" }: CrossedFoilsIconProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* Foil 1: bottom-left to top-right */}
      <line x1="7.2" y1="16.8" x2="20.4" y2="3.6" strokeWidth="1.4" />
      <circle cx="20.7" cy="3.3" r="0.9" fill="currentColor" stroke="none" />
      <path d="M 4.8 14.4 Q 8.7 15.3 9.6 19.2" strokeWidth="1.6" />
      <line x1="6.9" y1="17.1" x2="3.4" y2="20.6" strokeWidth="1.9" />

      {/* Foil 2: bottom-right to top-left */}
      <line x1="16.8" y1="16.8" x2="3.6" y2="3.6" strokeWidth="1.4" />
      <circle cx="3.3" cy="3.3" r="0.9" fill="currentColor" stroke="none" />
      <path d="M 19.2 14.4 Q 15.3 15.3 14.4 19.2" strokeWidth="1.6" />
      <line x1="17.1" y1="17.1" x2="20.6" y2="20.6" strokeWidth="1.9" />
    </svg>
  );
}
