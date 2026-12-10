import { useEffect, useRef, useState } from 'react';
import { createKawarpRenderer, loadBlurredCoverPixels } from '../../utils/kawarp.js';
import { extractPalette } from '../../utils/palette.js';
import { prefersReducedMotion } from '../../hooks/useMotionCover.js';
import { useOptionalTheme } from '../../context/ThemeContext.jsx';

const VARIANT_OPTIONS = {
  full: {
    brightness: 0.62,
    postSaturation: 2.2,
    warpIntensity: 1.05,
  },
  mobile: {
    brightness: 0.58,
    postSaturation: 2.15,
    warpIntensity: 1.0,
  },
  panel: {
    brightness: 0.42,
    postSaturation: 1.9,
    warpIntensity: 0.9,
  },
};

export function KawarpAmbience({ coverUrl, isPlaying = true, variant = 'full', className = '' }) {
  const themeCtx = useOptionalTheme();
  const dynamicEnabled = (themeCtx ? themeCtx.dynamicBackground : true) && !prefersReducedMotion();
  const bgSpeed = themeCtx?.bgSpeed ?? 1.0;
  const bgIntensity = themeCtx?.bgIntensity ?? 90;

  const canvasRef = useRef(null);
  const rendererRef = useRef(null);
  const playingRef = useRef(isPlaying);
  const speedRef = useRef(bgSpeed);
  const intensityRef = useRef(bgIntensity);
  const [webglState, setWebglState] = useState(dynamicEnabled ? 'pending' : 'fallback');
  const [restoreSeq, setRestoreSeq] = useState(0);
  const [fallbackPalette, setFallbackPalette] = useState(null);
  const webglReady = webglState === 'ready';

  playingRef.current = isPlaying;
  speedRef.current = bgSpeed;
  intensityRef.current = bgIntensity;

  useEffect(() => {
    rendererRef.current?.setPlaying(isPlaying);
  }, [isPlaying]);

  useEffect(() => {
    rendererRef.current?.setSpeedScale(bgSpeed);
  }, [bgSpeed]);

  useEffect(() => {
    rendererRef.current?.setIntensityScale(bgIntensity / 100);
  }, [bgIntensity]);

  useEffect(() => {
    if (!dynamicEnabled) {
      rendererRef.current?.destroy({ releaseContext: true });
      rendererRef.current = null;
      setWebglState('fallback');
      return undefined;
    }

    const canvas = canvasRef.current;
    if (!canvas) {
      setWebglState('fallback');
      return undefined;
    }

    const opts = VARIANT_OPTIONS[variant] || VARIANT_OPTIONS.full;
    const renderer = createKawarpRenderer(canvas, opts);
    if (!renderer) {
      setWebglState('fallback');
      return undefined;
    }

    renderer.setPlaying(playingRef.current);
    renderer.setSpeedScale(speedRef.current);
    renderer.setIntensityScale(intensityRef.current / 100);
    rendererRef.current = renderer;
    setWebglState('ready');

    let rafId = 0;
    let contextLost = false;
    let lastTs = performance.now();

    const loop = (now) => {
      if (contextLost || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) {
        rafId = 0;
        return;
      }
      const dt = (now - lastTs) / 1000;
      lastTs = now;
      renderer.render(dt, now);
      rafId = requestAnimationFrame(loop);
    };

    const onVisibility = () => {
      if (!contextLost && document.visibilityState === 'visible' && !rafId) {
        lastTs = performance.now();
        rafId = requestAnimationFrame(loop);
      }
    };

    const onContextLost = (event) => {
      event.preventDefault();
      contextLost = true;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      setWebglState('fallback');
    };

    const onContextRestored = () => {
      setRestoreSeq((n) => n + 1);
    };

    rafId = requestAnimationFrame(loop);
    document.addEventListener('visibilitychange', onVisibility);
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      if (rafId) cancelAnimationFrame(rafId);
      if (!contextLost) {
        renderer.destroy({ releaseContext: !canvas.isConnected });
      }
      if (rendererRef.current === renderer) rendererRef.current = null;
      setWebglState('fallback');
    };
  }, [dynamicEnabled, variant, restoreSeq]);

  useEffect(() => {
    if (webglState === 'pending') return undefined;
    if (!coverUrl) {
      if (webglState === 'ready' && rendererRef.current) {
        rendererRef.current.clearTexture(performance.now());
      }
      setFallbackPalette(null);
      return undefined;
    }
    let active = true;

    if (webglState === 'ready' && rendererRef.current) {
      loadBlurredCoverPixels(coverUrl).then((pixels) => {
        if (active && pixels && rendererRef.current) {
          rendererRef.current.uploadBlurredPixels(pixels, performance.now());
        }
      });
    } else if (webglState === 'fallback') {
      extractPalette(coverUrl).then((colors) => {
        if (active) setFallbackPalette({ coverUrl, colors });
      });
    }

    return () => {
      active = false;
    };
  }, [coverUrl, webglState, restoreSeq]);

  const colors = fallbackPalette && fallbackPalette.coverUrl === coverUrl ? fallbackPalette.colors : null;

  return (
    <div
      className={`kawarp-ambience kawarp-ambience--${variant} ${dynamicEnabled ? 'is-dynamic' : 'is-static'} ${webglReady ? 'is-webgl' : ''} ${className}`}
      style={{
        '--art-color-1': colors?.[0] || 'var(--theme-primary)',
        '--art-color-2': colors?.[1] || 'var(--theme-secondary)',
        '--art-color-3': colors?.[2] || colors?.[0] || 'var(--theme-primary)',
      }}
      aria-hidden="true"
    >
      {dynamicEnabled && (
        <canvas
          ref={canvasRef}
          className="kawarp-canvas"
          width={300}
          height={150}
        />
      )}
      {!webglReady && (
        <div className={`kawarp-fallback-orbs ${isPlaying && dynamicEnabled ? 'is-flowing' : ''}`}>
          <i />
          <i />
          <i />
        </div>
      )}
      <div className="kawarp-scrim" />
    </div>
  );
}
