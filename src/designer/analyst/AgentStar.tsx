// The page agent's mark: a large four-point star with a small one beside it. Solid, in the current colour, so it
// reads at 14-18px where a line icon's detail blurs.
export function AgentStar({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M9.5 4.5 Q10.6 12.4 18.5 13.5 Q10.6 14.6 9.5 22.5 Q8.4 14.6 0.5 13.5 Q8.4 12.4 9.5 4.5 Z" />
      <path d="M19 1 Q19.5 4.5 23 5 Q19.5 5.5 19 9 Q18.5 5.5 15 5 Q18.5 4.5 19 1 Z" />
    </svg>
  );
}
