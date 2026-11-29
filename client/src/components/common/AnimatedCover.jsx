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
  const [videoReady, setVideoReady] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);

  useEffect(() => {
    setVideoReady(false);
    setVideoFailed(false);
  }, [videoUrl]);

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
            setVideoReady(true);
            if (!paused && (typeof document === 'undefined' || document.visibilityState !== 'hidden')) {
              videoRef.current?.play?.().catch(() => {});
            }
          }}
          onPlaying={() => setVideoReady(true)}
          onError={() => {
            setVideoFailed(true);
            setVideoReady(false);
          }}
          className={`animated-cover-video ${videoReady ? 'is-visible' : ''} ${videoClassName}`}
        />
      )}
    </div>
  );
}
