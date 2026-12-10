import { useState, useEffect } from 'react';
import { useDialog } from '../../hooks/useDialog.js';
import { createPortal } from 'react-dom';
import { X, ExternalLink } from 'lucide-react';
import { api } from '../../api.js';
import { cssUrl, safeDisplayUrl } from '../../utils/css.js';
import { AnimatedCover } from '../common/AnimatedCover.jsx';

export function resolveCoverModalUrl(coverPath) {
  if (typeof coverPath !== 'string' || !coverPath.trim()) return null;
  const trimmed = coverPath.trim();
  if (/^(?:https?:|blob:|data:)/i.test(trimmed)) {
    return safeDisplayUrl(trimmed, { allowDataImage: true });
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return null;
  }
  const resolved = api.coverUrl(trimmed);
  return safeDisplayUrl(resolved);
}

export function computeCoverModalBoxStyle(dimensions) {
  const ratio =
    dimensions && dimensions.width > 0 && dimensions.height > 0
      ? Math.max(0.25, Math.min(4, dimensions.width / dimensions.height))
      : 1;
  const maxBoxW = 'min(88vw, 760px)';
  const maxBoxH = 'min(76vh, 760px)';
  const width = `min(${maxBoxW}, calc(${maxBoxH} * ${ratio}))`;
  const height = `min(${maxBoxH}, calc(${maxBoxW} / ${ratio}))`;
  return { width, height };
}

export function CoverModal({ albumId, coverPath, title, artist, year, onClose }) {
  const dialogRef = useDialog(true, onClose);
  const url = resolveCoverModalUrl(coverPath);
  const [dimensions, setDimensions] = useState(null);

  useEffect(() => {
    setDimensions(null);
  }, [url]);

  if (!url) return null;

  const boxStyle = computeCoverModalBoxStyle(dimensions);
  const metaParts = [
    artist,
    year ? String(year) : null,
    dimensions ? `${dimensions.width}×${dimensions.height}` : null,
  ].filter(Boolean);

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Album artwork"
      tabIndex={-1}
      className="fixed inset-0 z-[110] flex items-center justify-center p-4 sm:p-8 bg-black/85 backdrop-blur-2xl animate-fade-in select-none"
      onClick={onClose}
    >
      {/* Ambient background glow of the cover */}
      <div
        className="absolute inset-0 bg-cover bg-center opacity-25 filter blur-3xl pointer-events-none"
        style={{ backgroundImage: cssUrl(url) }}
      />

      {/* Main modal container */}
      <div
        className="relative z-10 flex flex-col items-center max-w-[92vw] max-h-[92vh]"
        style={{ width: boxStyle.width, minWidth: 'min(260px, 88vw)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top controls bar */}
        <div className="w-full flex items-center justify-between pb-3 sm:pb-4 text-white">
          <div className="min-w-0 pr-4">
            <h3 className="text-base sm:text-lg font-bold truncate tracking-tight">
              {title || 'Album Artwork'}
            </h3>
            {metaParts.length > 0 && (
              <p className="text-xs text-surface-400 truncate">
                {metaParts.join(' · ')}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!url.startsWith('data:') && (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Open full size"
                className="p-2 text-surface-300 hover:text-white glass-panel rounded-xl hover:bg-white/[0.08] transition-colors"
                title="Open full size"
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            )}

            <button
              onClick={onClose}
              aria-label="Close dialog"
              className="p-2 text-surface-300 hover:text-rose-400 glass-panel rounded-xl hover:bg-white/[0.08] transition-colors"
              title="Close (Esc)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Artwork Image — normalized viewport-fit frame for any cover resolution */}
        <div
          className="cover-modal-frame flex items-center justify-center shadow-glass-lg ring-1 ring-white/[0.12] bg-surface-950/80 overflow-hidden"
          style={boxStyle}
        >
          <AnimatedCover
            albumId={albumId}
            coverSrc={url}
            alt={title || 'Cover'}
            onImageLoad={(e) => {
              const { naturalWidth, naturalHeight } = e.currentTarget;
              if (naturalWidth > 0 && naturalHeight > 0) {
                setDimensions({ width: naturalWidth, height: naturalHeight });
              }
            }}
            className="w-full h-full"
            imgClassName="w-full h-full object-contain block"
            videoClassName="w-full h-full object-cover block"
          />
        </div>
      </div>
    </div>,
    document.body
  );
}
