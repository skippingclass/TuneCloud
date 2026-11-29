import { useEffect, useState } from 'react';
import { api } from '../api.js';

const motionMetaCache = new Map();
const motionInFlight = new Map();

export function clearMotionCoverCache() {
  motionMetaCache.clear();
  motionInFlight.clear();
}

export function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function pickMotionUrl(meta, variant = 'square') {
  if (!meta?.available) return null;
  if (variant === 'tall') {
    return meta.tallUrl || meta.squareUrl || null;
  }
  return meta.squareUrl || meta.tallUrl || null;
}

async function fetchAlbumMotionMeta(albumId) {
  if (motionMetaCache.has(albumId)) {
    return motionMetaCache.get(albumId);
  }
  if (motionInFlight.has(albumId)) {
    return motionInFlight.get(albumId);
  }
  const promise = api
    .albumMotionCover(albumId)
    .then((data) => {
      const normalized = {
        available: Boolean(data?.available),
        squareUrl: data?.squareUrl || null,
        tallUrl: data?.tallUrl || null,
      };
      motionMetaCache.set(albumId, normalized);
      return normalized;
    })
    .catch(() => ({ available: false, squareUrl: null, tallUrl: null }))
    .finally(() => {
      motionInFlight.delete(albumId);
    });

  motionInFlight.set(albumId, promise);
  return promise;
}

export function useMotionCover(albumId, { variant = 'square', enabled = true } = {}) {
  const numericId = Number(albumId);
  const validId = Number.isSafeInteger(numericId) && numericId > 0 ? numericId : null;
  const active = Boolean(enabled && validId && !prefersReducedMotion());

  const [meta, setMeta] = useState(() =>
    active && motionMetaCache.has(validId) ? motionMetaCache.get(validId) : null
  );

  useEffect(() => {
    if (!active) {
      setMeta(null);
      return undefined;
    }
    if (motionMetaCache.has(validId)) {
      setMeta(motionMetaCache.get(validId));
      return undefined;
    }
    setMeta(null);
    let cancelled = false;
    fetchAlbumMotionMeta(validId).then((result) => {
      if (!cancelled) setMeta(result);
    });
    return () => {
      cancelled = true;
    };
  }, [active, validId]);

  const videoUrl = active ? pickMotionUrl(meta, variant) : null;
  const isTall = Boolean(active && variant === 'tall' && meta?.tallUrl && videoUrl === meta.tallUrl);

  return {
    videoUrl,
    isTall,
    available: Boolean(videoUrl),
  };
}
