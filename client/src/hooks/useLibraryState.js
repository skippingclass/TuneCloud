import { useEffect, useRef, useState } from 'react';

function readStoredValue(key, fallback) {
  try {
    const stored = JSON.parse(sessionStorage.getItem(`tunecloud-view:${key}`));
    if (typeof stored !== typeof fallback) return fallback;
    if (typeof fallback === 'number' && (!Number.isFinite(stored) || stored < 1)) return fallback;
    return stored ?? fallback;
  } catch {
    return fallback;
  }
}

export function useLibraryState(key, fallback) {
  const [value, setValue] = useState(() => readStoredValue(key, fallback));
  const lastKeyRef = useRef(key);

  useEffect(() => {
    if (lastKeyRef.current !== key) {
      lastKeyRef.current = key;
      setValue(readStoredValue(key, fallback));
      return;
    }
    try {
      sessionStorage.setItem(`tunecloud-view:${key}`, JSON.stringify(value));
    } catch {}
  }, [key, value, fallback]);

  return [value, setValue];
}
