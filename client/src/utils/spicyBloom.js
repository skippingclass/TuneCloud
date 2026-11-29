/**
 * 1:1 JavaScript port of Spicy Lyrics Mobile's smooth playback clock and Bloom word-sweep physics:
 * - PlaybackClock (PlaybackClock.kt): 2-stage wall-clock anchor extrapolation + 300ms low-pass jitter filter.
 * - BloomMotion (BloomMotion.kt): continuous pixel-space light edge (`sweepEdges`), fixed-em soft fade (`0.882em`),
 *   exact per-word gradient stop mapping (`gradientPosition` + `wipeStops`), and closed-form damped spring `lift`.
 */

export const BLOOM = {
  POSITION_SHIFT_MS: 33.5,
  PROGRESS_POSITION_OFFSET_MS: 100,
  JITTER_RESYNC_THRESHOLD_MS: 500,
  JITTER_TIME_CONSTANT_MS: 300,
  FADE_EM: 0.882,
  RUSH_MS: 500,
  LIFT_EM: 0.0588,
  LIFT_OMEGA: 5.0,
  LIFT_DAMPING: 0.93,
};

/**
 * Smooths coarse HTMLMediaElement `currentTime` updates into a true 60/120fps monotonic clock.
 */
export class SpicyPlaybackClock {
  constructor() {
    this.reset();
  }

  reset() {
    this.anchorMs = 0;
    this.anchorAtMs = 0;
    this.lastMeasuredMs = Number.NEGATIVE_INFINITY;
    this.lastPlaybackSpeed = Number.NaN;
    this.predictedMs = 0;
    this.updatedAtMs = 0;
    this.initialized = false;
  }

  positionMs(measuredMs, isPlaying, playbackSpeed, nowMs, durationMs = 0) {
    const speed = Math.max(0, Number.isFinite(playbackSpeed) ? playbackSpeed : 1);
    const clamp = (pos) => (durationMs > 0 ? Math.max(0, Math.min(durationMs, pos)) : Math.max(0, pos));

    if (!isPlaying) {
      this.reset();
      return clamp(measuredMs);
    }

    if (Number.isNaN(this.lastPlaybackSpeed) || speed !== this.lastPlaybackSpeed) {
      this.initialized = false;
      this.anchorMs = measuredMs;
      this.anchorAtMs = nowMs;
      this.lastMeasuredMs = measuredMs;
      this.lastPlaybackSpeed = speed;
    } else if (this.lastMeasuredMs === Number.NEGATIVE_INFINITY || measuredMs !== this.lastMeasuredMs) {
      this.anchorMs = measuredMs;
      this.anchorAtMs = nowMs;
      this.lastMeasuredMs = measuredMs;
    }

    const extrapolated = this.anchorMs + Math.max(0, nowMs - this.anchorAtMs) * speed;

    if (!this.initialized) {
      this.predictedMs = extrapolated;
      this.updatedAtMs = nowMs;
      this.initialized = true;
      return clamp(this.predictedMs + BLOOM.PROGRESS_POSITION_OFFSET_MS);
    }

    const elapsed = Math.max(0, nowMs - this.updatedAtMs);
    let predicted = this.predictedMs + elapsed * speed;
    const error = extrapolated - predicted;

    if (Math.abs(error) > BLOOM.JITTER_RESYNC_THRESHOLD_MS) {
      predicted = extrapolated;
    } else {
      const alpha = 1 - Math.exp(-elapsed / BLOOM.JITTER_TIME_CONSTANT_MS);
      predicted += error * alpha;
    }

    this.predictedMs = Math.max(0, predicted);
    this.updatedAtMs = nowMs;
    return clamp(this.predictedMs + BLOOM.PROGRESS_POSITION_OFFSET_MS);
  }
}

export function bloomReach(letters, rowEnd) {
  if (rowEnd) return 1.0;
  return letters <= 2 ? 0.5 : 0.25;
}

/**
 * Computes the continuous pixel-space light edge for each word span along a line (BloomMotion.sweepEdges).
 * Each span: `{ x, w, reach, rowStart, rowEnd }`.
 */
export function sweepEdges(spans, starts, ends, fade, t) {
  const n = spans.length;
  const edges = new Float64Array(n).fill(Number.NEGATIVE_INFINITY);
  const half = fade / 2;
  let reached = Number.NEGATIVE_INFINITY;
  let carried = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < n; i++) {
    const span = spans[i];
    if (!span) continue;
    const start = span.x - half;
    const from = span.rowStart ? start : Math.max(start, carried);
    const to = Math.max(from, span.x + span.w + fade * span.reach - half);
    carried = to;

    let at = Number.NEGATIVE_INFINITY;
    if (t >= ends[i]) {
      at = to;
      const lit = span.x + span.w + half;
      if (span.rowEnd && to < lit) {
        at = to + (lit - to) * Math.min(1, (t - ends[i]) / BLOOM.RUSH_MS);
      }
    } else if (t > starts[i]) {
      const share = (t - starts[i]) / Math.max(1, ends[i] - starts[i]);
      at = from + (to - from) * share;
    }

    edges[i] = at;
    if (at > reached) reached = at;
  }

  let before = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < n; i++) {
    const span = spans[i];
    if (!span) continue;
    if (span.rowStart) before = Number.NEGATIVE_INFINITY;
    const at = edges[i];
    if (t >= ends[i]) edges[i] = reached;
    else if (t <= starts[i]) edges[i] = before;
    if (at > before) before = at;
  }

  return edges;
}

/** Maps a pixel-space light edge to a word box's fill position (-50 fully dim .. 100 fully lit). */
export function gradientPosition(edge, x, width, fade) {
  if (!Number.isFinite(edge)) return -50;
  const rest = (width + fade / 2 - (edge - x)) / (width + fade);
  return Math.max(-50, Math.min(100, 100 - 150 * rest));
}

/** Returns `[stop1Frac, stop2Frac]` as fractions of `width` for a fixed-pixel soft edge `fade`. */
export function wipeStops(position, width, fade) {
  const w = Math.max(1, width);
  const start = ((position + 50) / 150) * (w + fade) - fade;
  return [start / w, (start + fade) / w];
}

/** Closed-form stiff, barely-underdamped spring lift (0 -> 1) matching BloomMotion.lift. */
export function bloomLift(elapsedMs) {
  if (elapsedMs <= 0) return 0;
  const t = elapsedMs / 1000;
  const decay = Math.exp(-BLOOM.LIFT_DAMPING * BLOOM.LIFT_OMEGA * t);
  if (decay < 1e-4) return 1;
  const wd = BLOOM.LIFT_OMEGA * Math.sqrt(1 - BLOOM.LIFT_DAMPING * BLOOM.LIFT_DAMPING);
  return 1 - decay * (Math.cos(wd * t) + ((BLOOM.LIFT_DAMPING * BLOOM.LIFT_OMEGA) / wd) * Math.sin(wd * t));
}

/**
 * Measures DOM word spans in a rendered lyric line to build continuous row-aware `spans`
 * for `sweepEdges`.
 */
export function measureWordSpans(wordEls, wordTokens) {
  const n = Math.min(wordEls.length, wordTokens.length);
  if (n === 0) return null;

  const rects = [];
  for (let i = 0; i < n; i++) {
    rects.push(wordEls[i].getBoundingClientRect());
  }

  // Group words into visual wrapped rows using vertical center proximity.
  const rowIds = new Array(n).fill(0);
  let currentRow = 0;
  let rowAnchorY = rects[0].top + rects[0].height / 2;
  for (let i = 1; i < n; i++) {
    const cy = rects[i].top + rects[i].height / 2;
    const threshold = Math.max(rects[i].height, rects[i - 1].height) * 0.55;
    if (Math.abs(cy - rowAnchorY) > threshold) {
      currentRow++;
      rowAnchorY = cy;
    }
    rowIds[i] = currentRow;
  }

  // Lay words end-to-end in continuous strip coordinates (matching BloomMotion.Span).
  const spans = new Array(n);
  let stripX = 0;
  for (let i = 0; i < n; i++) {
    const rowStart = i === 0 || rowIds[i] !== rowIds[i - 1];
    const rowEnd = i === n - 1 || rowIds[i] !== rowIds[i + 1];
    const width = Math.max(1, rects[i].width);
    const gap = !rowEnd ? Math.max(0, rects[i + 1].left - rects[i].right) : 0;
    const letters = String(wordTokens[i].text || '').replace(/[^\p{L}\p{N}]+/gu, '').length;

    spans[i] = {
      x: stripX,
      w: width + gap,
      boxW: width,
      reach: bloomReach(letters, rowEnd),
      rowStart,
      rowEnd,
    };
    stripX += width + gap;
  }

  const fontSize = parseFloat(getComputedStyle(wordEls[0]).fontSize) || 30;
  return {
    spans,
    fade: fontSize * BLOOM.FADE_EM,
    fontSize,
  };
}
