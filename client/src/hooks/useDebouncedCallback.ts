import { useEffect, useMemo, useRef } from "react";

export type DebouncedFunction<T extends unknown[]> = ((...args: T) => void) & {
  cancel: () => void;
};

export function useDebouncedCallback<T extends unknown[]>(
  fn: (...args: T) => void,
  delay: number,
): DebouncedFunction<T> {
  const fnRef = useRef(fn);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Keep the latest function without recreating the debounced callback
    fnRef.current = fn;
  }, [fn]);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };
  }, []);

  return useMemo(() => {
    const cancel = () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };

    const debounced = ((...args: T) => {
      cancel();
      timeoutRef.current = setTimeout(() => {
        timeoutRef.current = null;
        fnRef.current(...args);
      }, delay);
    }) as DebouncedFunction<T>;

    debounced.cancel = cancel;

    return debounced;
  }, [delay]);
}
