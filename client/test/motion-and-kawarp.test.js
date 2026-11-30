import './setup.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickMotionUrl } from '../src/hooks/useMotionCover.js';
import { kawarpBlurRgba, KawarpClock, KAWARP_BLUR_SIZE } from '../src/utils/kawarp.js';
import { parseEnhancedLrcWords, parseRichLines, groupWordTokens } from '../src/utils/lyrics.js';
import { SpicyPlaybackClock, sweepEdges, gradientPosition, wipeStops, bloomLift } from '../src/utils/spicyBloom.js';
import {
  clampCrossfade,
  consumeReloadResume,
  effectiveCrossfadeSeconds,
  equalPowerGains,
  writeReloadResume,
} from '../src/utils/playback.js';

test('pickMotionUrl selects square/tall variants with clean fallbacks', () => {
  assert.equal(pickMotionUrl(null, 'square'), null);
  assert.equal(pickMotionUrl({ available: false, squareUrl: '/a.mp4' }, 'square'), null);

  const both = { available: true, squareUrl: '/sq.mp4', tallUrl: '/tl.mp4' };
  assert.equal(pickMotionUrl(both, 'square'), '/sq.mp4');
  assert.equal(pickMotionUrl(both, 'tall'), '/tl.mp4');

  const squareOnly = { available: true, squareUrl: '/sq.mp4', tallUrl: null };
  assert.equal(pickMotionUrl(squareOnly, 'tall'), '/sq.mp4');
});

test('kawarpBlurRgba produces valid 128x128 RGBA output and softens harsh contrast', () => {
  const size = 16;
  const src = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const bright = x < size / 2;
      src[idx] = bright ? 250 : 10;
      src[idx + 1] = bright ? 40 : 20;
      src[idx + 2] = bright ? 80 : 220;
      src[idx + 3] = 255;
    }
  }

  const blurred = kawarpBlurRgba(src, size, size, { blurPasses: 8 });
  assert.equal(blurred.length, KAWARP_BLUR_SIZE * KAWARP_BLUR_SIZE * 4);

  // Center pixel should be a smooth mid-blend between left red and right blue halves.
  const centerIdx = (64 * KAWARP_BLUR_SIZE + 64) * 4;
  assert.ok(blurred[centerIdx] > 60 && blurred[centerIdx] < 210);
  assert.ok(blurred[centerIdx + 2] > 80 && blurred[centerIdx + 2] < 200);
  assert.equal(blurred[centerIdx + 3], 255);
});

test('KawarpClock eases speed between playing and paused, clamps large dt, and smoothly crossfades', () => {
  const clock = new KawarpClock({ playingSpeed: 1.5, pausedSpeed: 0.15, transitionDurationMs: 1000 });
  clock.setPlaying(true);

  const t1 = clock.tick(0.5); // clamped to 0.1s
  assert.ok(t1 > 0.14 && t1 <= 0.16);

  clock.setPlaying(false);
  for (let i = 0; i < 60; i++) clock.tick(0.016);
  assert.ok(clock.currentSpeed < 0.3, `Expected slowed speed, got ${clock.currentSpeed}`);

  clock.setPlaying(true);
  clock.setSpeedScale(2.0);
  assert.equal(clock.targetSpeed, 3.0);
  clock.setSpeedScale(1.0);

  assert.equal(clock.blendFactor(1000), 1);
  clock.startTransition(1000);
  assert.equal(clock.blendFactor(1000), 0);
  const mid = clock.blendFactor(1500);
  assert.ok(mid > 0.5 && mid < 1, `Expected ease-out > 0.5 at halfway, got ${mid}`);
  assert.equal(clock.blendFactor(2000), 1);
  assert.equal(clock.isTransitioning, false);
});

test('parseEnhancedLrcWords returns null for plain line-synced LRC and extracts real inline word timestamps', () => {
  const plainLrc = '[00:13.77] Why your ho askin\' why the two doors stand?\n[00:15.52] No, baby, I can\'t be your man';
  assert.equal(parseEnhancedLrcWords(plainLrc, 120), null);

  const enhancedLrc = '[00:01.00]<00:01.00>First <00:01.50>line <00:02.10>here <00:02.50>\n[00:03.00]Plain line';
  const map = parseEnhancedLrcWords(enhancedLrc, 10);
  assert.ok(map instanceof Map);
  const tokens = map.get(1000);
  assert.ok(Array.isArray(tokens));
  assert.equal(tokens.map((t) => t.text).join('').trim(), 'First line here');
  const words = tokens.filter((t) => t.isWord);
  assert.deepEqual(
    words.map((w) => ({ text: w.text, startMs: w.startMs, endMs: w.endMs })),
    [
      { text: 'First', startMs: 1000, endMs: 1500 },
      { text: 'line', startMs: 1500, endMs: 2100 },
      { text: 'here', startMs: 2100, endMs: 2500 },
    ]
  );
  assert.equal(map.get(3000), undefined);
});

test('SpicyPlaybackClock extrapolates smoothly between coarse audio ticks and snaps on seek', () => {
  const clock = new SpicyPlaybackClock();
  const p0 = clock.positionMs(1000, true, 1, 10000, 60000);
  assert.equal(p0, 1100); // +100ms lead
  // Same stale audio.currentTime 16ms later must still advance smoothly by 16ms!
  const p1 = clock.positionMs(1000, true, 1, 10016, 60000);
  assert.equal(Math.round(p1), 1116);
  const p2 = clock.positionMs(1000, true, 1, 10032, 60000);
  assert.equal(Math.round(p2), 1132);
  // Seek >500ms snaps cleanly
  const pSeek = clock.positionMs(20000, true, 1, 10048, 60000);
  assert.equal(Math.round(pSeek), 20100);
});

test('Spicy Bloom sweepEdges, wipeStops and bloomLift produce continuous pixel-aligned motion', () => {
  const spans = [
    { x: 0, w: 80, boxW: 72, reach: 0.25, rowStart: true, rowEnd: false },
    { x: 80, w: 60, boxW: 52, reach: 1.0, rowStart: false, rowEnd: true },
  ];
  const starts = [1000, 1400];
  const ends = [1400, 1900];
  const fade = 28;

  // Before start: unlit
  const before = sweepEdges(spans, starts, ends, fade, 900);
  assert.equal(gradientPosition(before[0], 0, 80, fade), -50);
  assert.equal(gradientPosition(before[1], 80, 60, fade), -50);

  // Mid first word: monotonic progress
  const mid1 = sweepEdges(spans, starts, ends, fade, 1200);
  const pos1 = gradientPosition(mid1[0], 0, 80, fade);
  assert.ok(pos1 > -50 && pos1 < 100);
  const [s1, s2] = wipeStops(pos1, 72, fade);
  assert.ok(s2 > s1);

  // After row end + rush: fully lit
  const after = sweepEdges(spans, starts, ends, fade, 2600);
  assert.equal(gradientPosition(after[0], 0, 80, fade), 100);
  assert.equal(gradientPosition(after[1], 80, 60, fade), 100);

  // Damped spring lift
  assert.equal(bloomLift(0), 0);
  const lMid = bloomLift(250);
  assert.ok(lMid > 0.3 && lMid < 1);
  assert.ok(bloomLift(2000) > 0.99);
});

test('parseRichLines and groupWordTokens preserve syllable partOfWord grouping, opposite alignment, background vocals and breaks', () => {
  const parsed = parseRichLines([
    {
      startMs: 1000,
      endMs: 2500,
      text: 'Bad romance',
      opposite: true,
      syllables: [
        { text: 'Bad', startMs: 1000, endMs: 1500 },
        { text: 'ro', startMs: 1500, endMs: 1900, partOfWord: true },
        { text: 'mance', startMs: 1900, endMs: 2500 },
      ],
      background: [{
        startMs: 2000,
        endMs: 3200,
        text: '(Ooh yeah)',
        syllables: [
          { text: '(Ooh', startMs: 2000, endMs: 2500 },
          { text: 'yeah)', startMs: 2500, endMs: 3200 },
        ],
      }],
    },
    {
      startMs: 8000,
      endMs: 10000,
      text: 'Next verse',
    },
  ], 30);

  assert.equal(parsed.lines.length, 2);
  assert.equal(parsed.lines[0].opposite, true);
  assert.equal(parsed.lines[0].background[0].text, '(Ooh yeah)');
  assert.equal(parsed.lines[0].background[0].wordTokens.filter(t => t.isWord).length, 2);
  // Line end extends to background end (3200ms) + 400ms release before the >1.8s instrumental gap.
  assert.equal(parsed.lines[0].endMs, 3600);

  const groups = groupWordTokens(parsed.lines[0].wordTokens);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].type, 'word');
  assert.equal(groups[0].token.text, 'Bad');
  assert.equal(groups[1].type, 'space');
  assert.equal(groups[2].type, 'group');
  assert.deepEqual(groups[2].tokens.map(t => t.text), ['ro', 'mance']);
});

test('equalPowerGains, crossfade guards, and F5 reload-resume tokens behave deterministically', () => {
  assert.equal(clampCrossfade(-5), 0);
  assert.equal(clampCrossfade(99), 12);
  assert.equal(effectiveCrossfadeSeconds(6, 10), 0); // short skit skips crossfade
  assert.equal(effectiveCrossfadeSeconds(6, 120), 6);

  const mid = equalPowerGains(0.5);
  // Constant perceived power: sin^2 + cos^2 == 1
  assert.ok(Math.abs(mid.inGain * mid.inGain + mid.outGain * mid.outGain - 1) < 1e-6);

  writeReloadResume('alice', 42, 37.45, 10000);
  // Non-reload navigation consumes and ignores token
  assert.equal(consumeReloadResume('alice', 42, { isReload: false, now: 11000 }), null);

  writeReloadResume('alice', 42, 37.45, 10000);
  // Valid reload within TTL restores exact position once
  assert.equal(consumeReloadResume('alice', 42, { isReload: true, now: 12000 }), 37.45);
  assert.equal(consumeReloadResume('alice', 42, { isReload: true, now: 12100 }), null);

  writeReloadResume('alice', 42, 37.45, 10000);
  // Expired token (>15s) is ignored
  assert.equal(consumeReloadResume('alice', 42, { isReload: true, now: 30000 }), null);
});
