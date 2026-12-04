// A chat box's placeholder that cycles through what you can ask (Nimit, 2026-12-04: "Ask for a change", "Discuss new
// ideas"…), one every few seconds. Stays on the first line when the system asks for reduced motion.
import { useEffect, useState } from 'react';

export function useRotating(lines: string[], everyMs = 3200): string {
  const [i, setI] = useState(0);
  const key = lines.join('|');
  useEffect(() => {
    setI(0);
    if (lines.length < 2 || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const t = setInterval(() => setI((n) => (n + 1) % lines.length), everyMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, everyMs]);
  return lines[i % lines.length] ?? '';
}
