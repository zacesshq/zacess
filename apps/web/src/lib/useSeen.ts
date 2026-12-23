import { useEffect, useReducer, useRef } from "react";

/**
 * The value as it was when the person last had the page in view. A screen reader speaks a live region only
 * while its page is in view. What changes on a hidden page therefore waits here and is heard on return.
 */
export function useSeen<T>(value: T): T {
  const seen = useRef(value);
  // a page put away for the back button is gone a moment before it counts as hidden
  const away = useRef(false);
  const [, look] = useReducer((count: number) => count + 1, 0);
  if (!document.hidden && !away.current) seen.current = value;
  useEffect(() => {
    const visible = () => { if (!document.hidden) look(); };
    const leave = () => { away.current = true; };
    const back = () => { away.current = false; visible(); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", back);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", back);
    };
  }, []);
  return seen.current;
}
