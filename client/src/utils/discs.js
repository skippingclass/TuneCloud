/**
 * Groups album tracks by disc number for multi-disc presentation.
 * Preserves track order within each disc and extracts consensus disc subtitles
 * when present in `track.metadata.discSubtitle`.
 */
export function groupTracksByDisc(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return { discs: [], isMultiDisc: false };
  }

  const byDisc = new Map();
  for (const track of tracks) {
    const rawDisc = Number(track?.disc_number);
    const discNumber = Number.isInteger(rawDisc) && rawDisc > 0 ? rawDisc : 1;
    let entry = byDisc.get(discNumber);
    if (!entry) {
      entry = { discNumber, tracks: [], subtitleCounts: new Map(), duration: 0 };
      byDisc.set(discNumber, entry);
    }
    entry.tracks.push(track);
    entry.duration += Number(track?.duration) || 0;
    const subtitle = typeof track?.metadata?.discSubtitle === 'string' ? track.metadata.discSubtitle.trim() : '';
    if (subtitle) {
      entry.subtitleCounts.set(subtitle, (entry.subtitleCounts.get(subtitle) || 0) + 1);
    }
  }

  const discs = [...byDisc.values()]
    .sort((a, b) => a.discNumber - b.discNumber)
    .map((entry) => {
      let subtitle = null;
      let maxCount = 0;
      for (const [text, count] of entry.subtitleCounts.entries()) {
        if (count > maxCount) {
          maxCount = count;
          subtitle = text;
        }
      }
      return {
        discNumber: entry.discNumber,
        subtitle,
        tracks: entry.tracks,
        trackCount: entry.tracks.length,
        duration: entry.duration,
      };
    });

  const isMultiDisc = discs.length > 1 || (discs.length === 1 && discs[0].discNumber > 1);
  return { discs, isMultiDisc };
}
