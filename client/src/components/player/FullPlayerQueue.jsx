import { useMemo, useState } from 'react';
import { Disc, GripVertical, ListMusic, Play, X } from 'lucide-react';
import { api } from '../../api.js';
import { usePlayer } from '../../context/PlayerContext.jsx';
import { queueSections } from './QueueDrawer.jsx';

function formatDuration(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function FullPlayerQueue() {
  const {
    queue,
    queueOrder,
    queueIndex,
    setQueueIndex,
    removeFromQueue,
    clearUpcoming,
    moveInQueue,
    shuffle,
  } = usePlayer();

  const [dragIndex, setDragIndex] = useState(null);
  const [dropIndex, setDropIndex] = useState(null);
  const { upcoming } = useMemo(() => queueSections(queueOrder, queueIndex), [queueOrder, queueIndex]);
  const remainingSec = useMemo(
    () => upcoming.reduce((sum, idx) => sum + (Number(queue[idx]?.duration) || 0), 0),
    [queue, upcoming]
  );

  return (
    <section className="full-player-queue" aria-label="Up next queue">
      <div className="full-player-queue-head">
        <div>
          <h3>Up next</h3>
          <span>
            {upcoming.length} {upcoming.length === 1 ? 'track' : 'tracks'}
            {remainingSec > 0 ? ` · ${formatDuration(remainingSec)}` : ''}
            {shuffle ? ' · Shuffled' : ''}
          </span>
        </div>
        {upcoming.length > 0 && (
          <button
            type="button"
            className="full-player-queue-clear"
            onClick={clearUpcoming}
          >
            Clear
          </button>
        )}
      </div>

      {upcoming.length === 0 ? (
        <div className="full-player-queue-empty">
          <ListMusic size={26} />
          <p>Queue is empty</p>
          <span>Add songs with “Play next” or “Add to queue”.</span>
        </div>
      ) : (
        <div className="full-player-queue-scroll">
          {upcoming.slice(0, 80).map((idx, pos) => {
            const track = queue[idx];
            if (!track) return null;
            const title = track.title || track.file_name || 'Untitled';
            const disabled = track.available === false;
            return (
              <div
                key={`${track.id}-${idx}`}
                className={`full-player-queue-row ${dragIndex === idx ? 'is-dragging' : ''} ${dropIndex === idx ? 'is-drop-target' : ''} ${disabled ? 'is-unavailable' : ''}`}
                draggable={!disabled}
                onDragStart={(e) => {
                  setDragIndex(idx);
                  e.dataTransfer?.setData('text/plain', String(idx));
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => { setDragIndex(null); setDropIndex(null); }}
                onDragOver={(e) => {
                  if (dragIndex !== null && dragIndex !== idx) {
                    e.preventDefault();
                    setDropIndex(idx);
                  }
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) setDropIndex(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragIndex !== null && dragIndex !== idx) moveInQueue(dragIndex, idx);
                  setDragIndex(null);
                  setDropIndex(null);
                }}
                onClick={() => {
                  if (!disabled) setQueueIndex(idx);
                }}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && !disabled) {
                    e.preventDefault();
                    setQueueIndex(idx);
                  }
                }}
              >
                <span className="full-player-queue-grip" aria-hidden="true">
                  <GripVertical size={13} />
                </span>
                <div className="full-player-queue-art">
                  {track.cover_path ? <img src={api.coverUrl(track.cover_path)} alt="" draggable="false" /> : <Disc size={18} />}
                  <span className="full-player-queue-play"><Play size={14} fill="currentColor" /></span>
                </div>
                <div className="full-player-queue-meta">
                  <span className="full-player-queue-title">{title}</span>
                  <span className="full-player-queue-artist">{track.artist || 'Unknown artist'}</span>
                </div>
                <span className="full-player-queue-dur">{formatDuration(track.duration)}</span>
                <button
                  type="button"
                  className="full-player-queue-remove"
                  aria-label={`Remove ${title} from queue`}
                  title="Remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    removeFromQueue(idx);
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            );
          })}
          {upcoming.length > 80 && (
            <p className="full-player-queue-more">+{upcoming.length - 80} more in queue</p>
          )}
        </div>
      )}
    </section>
  );
}
