import { useEffect, useRef, useState } from 'react';
import { useMotionCover } from '../../hooks/useMotionCover.js';
import { useOptionalTheme } from '../../context/ThemeContext.jsx';

export function AnimatedCover({
  albumId,
  coverSrc,
  alt = '',
  variant = 'square',
  className = '',
  imgClassName = '',
  videoClassName = '',
  enabled = true,
  paused = false,
  onImageLoad,
  onVideoStateChange,
  draggable = false,
}) {
  const themeCtx = useOptionalTheme();
  const allowMotion = enabled && (themeCtx ? themeCtx.animatedCovers : true);
  const { videoUrl, isTall } = useMotionCover(albumId, { variant, enabled: allowMotion });
  const videoRef = useRef(null);
  const [readyUrl, setReadyUrl] = useState(null);
  const [failedUrl, setFailedUrl] = useState(null);

  const videoReady = Boolean(videoUrl && readyUrl === videoUrl);
  const videoFailed = Boolean(videoUrl && failedUrl === videoUrl);

  useEffect(() => {
    onVideoStateChange?.({ active: Boolean(videoUrl && videoReady && !videoFailed), isTall });
  }, [videoUrl, videoReady, videoFailed, isTall, onVideoStateChange]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoUrl || videoFailed) return undefined;

    const syncPlayback = () => {
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (paused || hidden) {
        video.pause();
      } else {
        video.play?.().catch(() => {});
      }
    };

    syncPlayback();
    document.addEventListener('visibilitychange', syncPlayback);
    return () => {
      document.removeEventListener('visibilitychange', syncPlayback);
      try { video.pause?.(); } catch {}
    };
  }, [videoUrl, paused, videoFailed]);

  const showVideo = Boolean(videoUrl && !videoFailed);

  return (
    <div className={`animated-cover ${videoReady && showVideo ? 'is-playing' : ''} ${className}`}>
      {coverSrc && (
        <img
          src={coverSrc}
          alt={alt}
          onLoad={onImageLoad}
          className={`animated-cover-img ${imgClassName}`}
          draggable={draggable}
        />
      )}
      {showVideo && (
        <video
          ref={videoRef}
          key={videoUrl}
          src={videoUrl}
          autoPlay={!paused}
          loop
          muted
          playsInline
          preload="auto"
          aria-hidden="true"
          tabIndex={-1}
          onCanPlay={() => {
            setReadyUrl(videoUrl);
            if (!paused && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) {
              videoRef.current?.play?.().catch(() => {});
            }
          }}
          onPlaying={() => setReadyUrl(videoUrl)}
          onError={() => {
            setFailedUrl(videoUrl);
            setReadyUrl(null);
          }}
          className={`animated-cover-video ${videoReady ? 'is-visible' : ''} ${videoClassName}`}
        />
      )}
    </div>
  );
}
