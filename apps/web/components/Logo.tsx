/** Lensmon AI mark: an eye whose iris is a camera lens, crossed by a scan line. */
export function LogoMark({ size = 32, className = "" }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true" className={className}>
      <rect x="1" y="1" width="38" height="38" rx="10" fill="#1b1d22" stroke="#5b78ff" strokeOpacity=".45" />
      <path d="M5.5 20C9.2 13.6 14.3 10.5 20 10.5S30.8 13.6 34.5 20C30.8 26.4 25.7 29.5 20 29.5S9.2 26.4 5.5 20Z" stroke="#eceef1" strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx="20" cy="20" r="6.2" stroke="#5b78ff" strokeWidth="2" />
      <circle cx="20" cy="20" r="2.6" fill="#8094ff" />
      <circle cx="22.2" cy="17.8" r="0.9" fill="#eceef1" />
      <path d="M8 20h4M28 20h4" stroke="#5b78ff" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function Logo({ size = 32, tagline = false, taglineClass = "text-ink-300", aiClass = "text-accent-400" }: { size?: number; tagline?: boolean; taglineClass?: string; aiClass?: string }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <LogoMark size={size} />
      <span className="flex flex-col leading-none">
        <span className="font-semibold tracking-[0.14em] text-[15px] text-current">
          LENSMON<span className={aiClass}> AI</span>
        </span>
        {tagline && <span className={`mt-1 text-[10px] font-medium tracking-[0.2em] ${taglineClass}`}>SEE • DETECT • PROTECT</span>}
      </span>
    </span>
  );
}
