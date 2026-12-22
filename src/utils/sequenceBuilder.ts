import {
  CaptionLine,
  GeneratedClip,
  SequenceImageItem,
  SequenceItem,
  SequenceVideoItem,
} from '../types/studio';
import { ExportSettings, fitSegmentsToTrimRange } from './exportPresets';
import { roundSeconds } from './time';

export interface AssembledTimelineEntry {
  kind: 'main' | 'image' | 'video';
  itemId: string;
  assembledStart: number;
  assembledEnd: number;
  /** Offset range within original clip [0, mainDuration] when kind === 'main'. */
  mainStart?: number;
  mainEnd?: number;
  showCaptionsDuring?: boolean;
}

export interface SplicedSequenceResult {
  items: SequenceItem[];
  timelineMap: AssembledTimelineEntry[];
  mainDuration: number;
  cutawayDuration: number;
  totalDuration: number;
  /** Captions remapped onto the final assembled [0, totalDuration] timeline. */
  assembledCaptions: CaptionLine[];
}

export function getInsertionDuration(item: SequenceItem): number {
  if (item.kind === 'image') {
    return Math.max(0.5, Number.isFinite(item.durationSec) ? item.durationSec : 2);
  }
  return Math.max(0.2, (Number.isFinite(item.endSec) ? item.endSec : 0) - (Number.isFinite(item.startSec) ? item.startSec : 0));
}

function getPositionedInsertAt(item: SequenceItem): number | null {
  const raw =
    item.kind === 'image'
      ? item.insertAtSec ?? item.insertAtOffsetSec ?? null
      : item.insertAtSec ?? null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  return null;
}

/**
 * Slices a main clip range [sliceRelStart, sliceRelEnd] along any per-cut framing segment
 * boundaries so every spliced SequenceVideoItem carries its exact framing mode, focusX,
 * split focus points, and vertical offsetY.
 */
function buildMainSlicesForRange(
  clip: GeneratedClip,
  sliceRelStart: number,
  sliceRelEnd: number,
  partIndex: number
): SequenceVideoItem[] {
  const clipStart = Math.max(0, clip.startSec);
  const clipEnd = Math.max(clipStart + 0.1, clip.endSec);
  const absStart = Math.max(clipStart, Math.min(clipEnd, clipStart + sliceRelStart));
  const absEnd = Math.max(absStart, Math.min(clipEnd, clipStart + sliceRelEnd));
  if (absEnd - absStart < 0.05) return [];

  const normalizedSegs = fitSegmentsToTrimRange(
    clip.settings.framingSegments,
    clipStart,
    clipEnd,
    clip.settings.focusX,
    clip.settings.framingMode
  );

  if (normalizedSegs.length === 0) {
    return [
      {
        id: `main-${clip.id}-p${partIndex}`,
        kind: 'video',
        slotId: 'slot-1',
        label: `${clip.title} (part ${partIndex + 1})`,
        startSec: roundSeconds(absStart),
        endSec: roundSeconds(absEnd),
        focusX: clip.settings.focusX,
        topFocusX: clip.settings.topFocusX ?? 25,
        bottomFocusX: clip.settings.bottomFocusX ?? 75,
        offsetY: clip.settings.offsetY ?? 0,
        mode: clip.settings.framingMode,
      },
    ];
  }

  const slices: SequenceVideoItem[] = [];
  normalizedSegs.forEach((seg, sIdx) => {
    const subStart = Math.max(absStart, seg.startSec);
    const subEnd = Math.min(absEnd, seg.endSec);
    if (subEnd - subStart < 0.05) return;
    slices.push({
      id: `main-${clip.id}-p${partIndex}-s${sIdx}`,
      kind: 'video',
      slotId: 'slot-1',
      label: `${clip.title} (part ${partIndex + 1})`,
      startSec: roundSeconds(subStart),
      endSec: roundSeconds(subEnd),
      focusX: seg.focusX,
      topFocusX: seg.topFocusX ?? 25,
      bottomFocusX: seg.bottomFocusX ?? 75,
      offsetY: seg.offsetY ?? clip.settings.offsetY ?? 0,
      mode: seg.mode,
    });
  });

  if (slices.length === 0) {
    const fallback = normalizedSegs[0];
    return [
      {
        id: `main-${clip.id}-p${partIndex}`,
        kind: 'video',
        slotId: 'slot-1',
        label: `${clip.title} (part ${partIndex + 1})`,
        startSec: roundSeconds(absStart),
        endSec: roundSeconds(absEnd),
        focusX: fallback.focusX,
        topFocusX: fallback.topFocusX ?? 25,
        bottomFocusX: fallback.bottomFocusX ?? 75,
        offsetY: fallback.offsetY ?? clip.settings.offsetY ?? 0,
        mode: fallback.mode,
      },
    ];
  }

  return slices;
}

/**
 * Remaps clip-relative caption lines [0, mainDuration] onto the final assembled timeline.
 * Splits captions that straddle a cutaway insertion into partA + (suppressed cutaway gap) + partB,
 * and shifts downstream captions forward by the cumulative duration of prior cutaways.
 */
export function remapCaptionsToAssembledTimeline(
  captions: CaptionLine[],
  timelineMap: AssembledTimelineEntry[],
  totalDuration: number
): CaptionLine[] {
  if (captions.length === 0 || timelineMap.length === 0) return [];
  const safeTotal = Math.max(0.1, totalDuration);
  const mainEntries = timelineMap.filter(
    (entry) =>
      entry.kind === 'main' &&
      typeof entry.mainStart === 'number' &&
      typeof entry.mainEnd === 'number' &&
      entry.mainEnd - entry.mainStart >= 0.05
  );

  const remapped: CaptionLine[] = [];

  for (const cap of captions) {
    const text = cap.text.trim();
    if (!text) continue;
    const rawStart = Number.isFinite(cap.startSec) ? cap.startSec : 0;
    const rawEnd = Number.isFinite(cap.endSec) ? cap.endSec : rawStart + 2;
    if (rawEnd - rawStart < 0.08) continue;

    let partIdx = 0;
    for (const seg of mainEntries) {
      const mStart = seg.mainStart!;
      const mEnd = seg.mainEnd!;
      const ovStart = Math.max(rawStart, mStart);
      const ovEnd = Math.min(rawEnd, mEnd);
      if (ovEnd - ovStart < 0.08) continue;

      const mappedStart = Math.max(0, Math.min(safeTotal, seg.assembledStart + (ovStart - mStart)));
      const mappedEnd = Math.max(
        mappedStart,
        Math.min(safeTotal, seg.assembledStart + (ovEnd - mStart))
      );
      if (mappedEnd - mappedStart < 0.08) continue;

      const shift = seg.assembledStart - mStart;
      const mappedWords =
        cap.words && cap.words.length > 0
          ? cap.words
              .filter((w) => w.endSec > ovStart + 0.01 && w.startSec < ovEnd - 0.01)
              .map((w) => {
                const ws = Math.max(mappedStart, Math.min(mappedEnd, w.startSec + shift));
                const we = Math.max(ws, Math.min(mappedEnd, w.endSec + shift));
                return {
                  word: w.word,
                  startSec: roundSeconds(ws),
                  endSec: roundSeconds(we),
                };
              })
          : undefined;

      // If a cutaway sits immediately after this part and explicitly keeps captions on,
      // extend/hold the caption across that cutaway window as requested.
      remapped.push({
        ...cap,
        id: partIdx === 0 ? cap.id : `${cap.id}-p${partIdx}`,
        startSec: roundSeconds(mappedStart),
        endSec: roundSeconds(mappedEnd),
        words: mappedWords && mappedWords.length > 0 ? mappedWords : undefined,
      });
      partIdx++;
    }

    // Hold caption during any cutaway that explicitly opted into showCaptionsDuring
    const holdCutaways = timelineMap.filter(
      (entry) =>
        entry.kind !== 'main' &&
        Boolean(entry.showCaptionsDuring) &&
        entry.assembledEnd - entry.assembledStart >= 0.08
    );
    for (const cut of holdCutaways) {
      const cutIdx = timelineMap.indexOf(cut);
      const prevMain = [...timelineMap.slice(0, cutIdx)].reverse().find((e) => e.kind === 'main');
      if (
        prevMain &&
        typeof prevMain.mainEnd === 'number' &&
        typeof prevMain.mainStart === 'number' &&
        rawStart < prevMain.mainEnd - 0.05 &&
        rawEnd > prevMain.mainEnd - 0.05
      ) {
        remapped.push({
          ...cap,
          id: `${cap.id}-hold-${cutIdx}`,
          startSec: roundSeconds(Math.max(0, Math.min(safeTotal, cut.assembledStart))),
          endSec: roundSeconds(Math.max(0, Math.min(safeTotal, cut.assembledEnd))),
          words: undefined,
        });
      }
    }
  }

  // If any cutaway explicitly opted into showCaptionsDuring, extend the immediately preceding
  // caption only? No — keep speaker captions clean & suppressed unless user adds a line there.
  // Sort and resolve tiny adjacent overlaps
  remapped.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const resolved: CaptionLine[] = [];
  for (const line of remapped) {
    const prev = resolved[resolved.length - 1];
    if (prev && line.startSec < prev.endSec) {
      if (line.startSec > prev.startSec + 0.08) {
        prev.endSec = line.startSec;
      } else {
        continue;
      }
    }
    resolved.push(line);
  }

  return resolved;
}

/**
 * Builds the pause-spliced sequence for a clip:
 * Main clip pauses at every positioned insertion's insertAtSec (partA → cutaway → partB),
 * extending total duration by each cutaway's durationSec instead of muting over the main clip.
 * Unpositioned insertions are placed before or after the main clip based on insertionPlacement.
 */
export function buildSplicedSequenceForClip(clip: GeneratedClip): SplicedSequenceResult {
  const mainDuration = Math.max(0.1, roundSeconds(clip.endSec - clip.startSec));

  // Pre-assembled merged clip: preserve items in order directly
  if (clip.captionsAreAssembled && clip.insertions.length > 0) {
    let cursor = 0;
    const timelineMap: AssembledTimelineEntry[] = [];
    for (const item of clip.insertions) {
      const dur = getInsertionDuration(item);
      timelineMap.push({
        kind: item.kind === 'image' ? 'image' : 'video',
        itemId: item.id,
        assembledStart: roundSeconds(cursor),
        assembledEnd: roundSeconds(cursor + dur),
        showCaptionsDuring: Boolean(item.showCaptionsDuring),
      });
      cursor += dur;
    }
    return {
      items: [...clip.insertions],
      timelineMap,
      mainDuration: cursor,
      cutawayDuration: 0,
      totalDuration: roundSeconds(cursor),
      assembledCaptions: clip.captions.map((c) => ({ ...c })),
    };
  }

  const positioned: { item: SequenceItem; insertAt: number; order: number }[] = [];
  const unpositioned: SequenceItem[] = [];

  clip.insertions.forEach((item, order) => {
    const at = getPositionedInsertAt(item);
    if (at !== null) {
      positioned.push({
        item,
        insertAt: Math.max(0, Math.min(mainDuration, at)),
        order,
      });
    } else {
      unpositioned.push(item);
    }
  });

  positioned.sort((a, b) => a.insertAt - b.insertAt || a.order - b.order);

  const items: SequenceItem[] = [];
  const timelineMap: AssembledTimelineEntry[] = [];
  let assembledCursor = 0;
  let cutawayDuration = 0;
  let partCounter = 0;

  const pushCutaway = (item: SequenceItem) => {
    const dur = getInsertionDuration(item);
    const cloned: SequenceItem =
      item.kind === 'image'
        ? ({ ...item, durationSec: dur } as SequenceImageItem)
        : ({ ...item } as SequenceVideoItem);
    items.push(cloned);
    timelineMap.push({
      kind: item.kind === 'image' ? 'image' : 'video',
      itemId: cloned.id,
      assembledStart: roundSeconds(assembledCursor),
      assembledEnd: roundSeconds(assembledCursor + dur),
      showCaptionsDuring: Boolean(item.showCaptionsDuring),
    });
    assembledCursor += dur;
    cutawayDuration += dur;
  };

  const pushMainRange = (relStart: number, relEnd: number) => {
    if (relEnd - relStart < 0.05) return;
    const slices = buildMainSlicesForRange(clip, relStart, relEnd, partCounter++);
    let relCursor = relStart;
    for (const slice of slices) {
      const sliceDur = Math.max(0.05, slice.endSec - slice.startSec);
      items.push(slice);
      timelineMap.push({
        kind: 'main',
        itemId: slice.id,
        assembledStart: roundSeconds(assembledCursor),
        assembledEnd: roundSeconds(assembledCursor + sliceDur),
        mainStart: roundSeconds(relCursor),
        mainEnd: roundSeconds(Math.min(mainDuration, relCursor + sliceDur)),
      });
      assembledCursor += sliceDur;
      relCursor += sliceDur;
    }
  };

  // Unpositioned insertions placed BEFORE main clip
  if (clip.insertionPlacement === 'before') {
    for (const item of unpositioned) {
      pushCutaway(item);
    }
  }

  // Main clip sliced around every positioned cutaway (pause & resume!)
  if (positioned.length === 0) {
    pushMainRange(0, mainDuration);
  } else {
    let mainCursor = 0;
    for (const entry of positioned) {
      if (entry.insertAt > mainCursor + 0.05) {
        pushMainRange(mainCursor, entry.insertAt);
        mainCursor = entry.insertAt;
      }
      pushCutaway(entry.item);
    }
    if (mainDuration > mainCursor + 0.05) {
      pushMainRange(mainCursor, mainDuration);
    }
  }

  // Unpositioned insertions placed AFTER main clip
  if (clip.insertionPlacement !== 'before') {
    for (const item of unpositioned) {
      pushCutaway(item);
    }
  }

  const totalDuration = roundSeconds(assembledCursor);
  const assembledCaptions = clip.captionsAreAssembled
    ? clip.captions.map((c) => ({ ...c }))
    : remapCaptionsToAssembledTimeline(clip.captions, timelineMap, totalDuration);

  return {
    items,
    timelineMap,
    mainDuration,
    cutawayDuration: roundSeconds(cutawayDuration),
    totalDuration,
    assembledCaptions,
  };
}

/**
 * Returns the true final exported duration of a clip including all pause-spliced cutaways.
 */
export function computeClipAssembledDuration(clip: GeneratedClip): number {
  const mainDur = Math.max(0, clip.endSec - clip.startSec);
  const cutawayDur = clip.insertions.reduce((sum, item) => sum + getInsertionDuration(item), 0);
  return roundSeconds(mainDur + cutawayDur);
}

/**
 * Combines two clips (including any cutaways, framing segments, and captions inside either clip)
 * into a single normalized pair-merged GeneratedClip ready for clean concatenation.
 */
export function buildMergedClipFromPair(
  clipA: GeneratedClip,
  clipB: GeneratedClip,
  fallbackSettings?: ExportSettings
): GeneratedClip {
  const seqA = buildSplicedSequenceForClip(clipA);
  const seqB = buildSplicedSequenceForClip(clipB);
  const totalDuration = roundSeconds(seqA.totalDuration + seqB.totalDuration);

  const mergedCaptions: CaptionLine[] = [];
  if (clipA.burnCaptions && seqA.assembledCaptions.length > 0) {
    for (const c of seqA.assembledCaptions) {
      mergedCaptions.push({ ...c, id: `mA-${c.id}` });
    }
  }
  if (clipB.burnCaptions && seqB.assembledCaptions.length > 0) {
    for (const c of seqB.assembledCaptions) {
      mergedCaptions.push({
        ...c,
        id: `mB-${c.id}`,
        startSec: roundSeconds(c.startSec + seqA.totalDuration),
        endSec: roundSeconds(c.endSec + seqA.totalDuration),
      });
    }
  }

  const mergedSettings: ExportSettings = {
    ...(fallbackSettings ?? clipA.settings),
    ...clipA.settings,
    format: 'mp4',
    framingSegments: [],
  };

  // Clone sequence items with unique IDs and clear insertAtSec so they concatenate strictly in order
  const stripPosition = (item: SequenceItem, tag: string, idx: number): SequenceItem => {
    if (item.kind === 'image') {
      return {
        ...item,
        id: `${tag}-img-${idx}-${Date.now()}`,
        insertAtSec: null,
        insertAtOffsetSec: null,
      };
    }
    return {
      ...item,
      id: `${tag}-vid-${idx}-${Date.now()}`,
      insertAtSec: null,
    };
  };

  const mergedItems: SequenceItem[] = [
    ...seqA.items.map((it, idx) => stripPosition(it, 'mA', idx)),
    ...seqB.items.map((it, idx) => stripPosition(it, 'mB', idx)),
  ];

  const baseTitleA = clipA.title.slice(0, 22).trim();
  const baseTitleB = clipB.title.slice(0, 22).trim();

  return {
    id: `clip-merged-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    title: `Merged: ${baseTitleA} + ${baseTitleB}`,
    reason: `Combined ${seqA.totalDuration.toFixed(1)}s + ${seqB.totalDuration.toFixed(1)}s`,
    startSec: 0,
    endSec: totalDuration,
    settings: mergedSettings,
    captions: mergedCaptions,
    burnCaptions: mergedCaptions.length > 0,
    captionsAreAssembled: true,
    captionStyle: clipA.captionStyle ?? clipB.captionStyle,
    insertions: mergedItems,
    insertionPlacement: 'after',
    duckUnderlyingAudio: false,
    source: 'merged',
    createdAt: Date.now(),
  };
}
