import { useState } from "react";

/**
 * True once after `value` changed, for state that follows what the page was sent. Set that state right
 * away, in the same render: React then renders again before anything is on the screen. In an effect the
 * old state would be there for a moment, next to the new props.
 */
export function useChanged(value: string): boolean {
  const [known, setKnown] = useState(value);
  if (value === known) return false;
  setKnown(value);
  return true;
}
