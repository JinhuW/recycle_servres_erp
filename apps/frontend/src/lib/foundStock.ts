// Found stock's qty field holds text, so it can sit empty while a number is
// retyped: snapping an empty field to 1 turned backspace-then-3 into 13.
// Null is a qty the server would refuse; the confirm button waits for one.
export function foundQty(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= 100000 ? n : null;
}
