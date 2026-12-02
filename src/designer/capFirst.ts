// Chat boxes capitalise the first letter of a message as you type, as a phone keyboard does (Nimit, 2026-12-02).
// Only the very first character, and only a lower-case letter: anything typed after it is left alone.
export const capFirst = (v: string) => (/^[a-z]/.test(v) ? v[0].toUpperCase() + v.slice(1) : v);
