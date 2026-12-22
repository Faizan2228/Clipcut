import React from 'react';
import { Heart, MessageCircle, MoreHorizontal, Music2, Search, Share2 } from 'lucide-react';
import type { SafeZonePlatform } from '../utils/exportPresets';

interface SafeZoneOverlayProps {
  platform: SafeZonePlatform;
}

const PLATFORM_LABELS: Record<Exclude<SafeZonePlatform, 'off'>, string> = {
  shorts: 'YouTube Shorts safe zone',
  reels: 'Instagram Reels safe zone',
  tiktok: 'TikTok safe zone',
};

export function SafeZoneOverlay({ platform }: SafeZoneOverlayProps) {
  if (platform === 'off') return null;

  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 pointer-events-none select-none overflow-hidden"
    >
      {/* Top header UI zone */}
      <div className="absolute inset-x-0 top-0 h-[13%] bg-gradient-to-b from-rose-500/20 to-rose-500/5 border-b border-dashed border-rose-300/60 px-3 pt-2 flex items-start justify-between text-white/85">
        <span className="text-[10px] font-medium tracking-tight drop-shadow">
          {PLATFORM_LABELS[platform]}
        </span>
        <div className="flex items-center gap-2 opacity-80">
          <Search className="w-3.5 h-3.5" />
          <MoreHorizontal className="w-3.5 h-3.5" />
        </div>
      </div>

      {/* Right engagement buttons column */}
      <div className="absolute right-2 bottom-[22%] w-9 py-2 rounded-lg bg-rose-500/20 border border-dashed border-rose-300/60 flex flex-col items-center gap-2.5 text-white/85">
        <div className="flex flex-col items-center gap-0.5">
          <Heart className="w-3.5 h-3.5" />
          <span className="text-[8px] font-mono tabular-nums">12K</span>
        </div>
        <div className="flex flex-col items-center gap-0.5">
          <MessageCircle className="w-3.5 h-3.5" />
          <span className="text-[8px] font-mono tabular-nums">340</span>
        </div>
        <div className="flex flex-col items-center gap-0.5">
          <Share2 className="w-3.5 h-3.5" />
          <span className="text-[8px] font-mono">Share</span>
        </div>
      </div>

      {/* Bottom caption / @handle / audio UI zone */}
      <div className="absolute inset-x-0 bottom-0 h-[20%] bg-gradient-to-t from-rose-500/25 to-rose-500/10 border-t border-dashed border-rose-300/60 px-3 py-2 flex flex-col justify-end gap-1 text-white/90">
        <div className="text-[10px] font-semibold leading-none drop-shadow">@channel_handle</div>
        <div className="text-[9px] text-white/75 truncate max-w-[78%] leading-tight">
          Caption text &amp; hashtags sit inside this masked zone
        </div>
        <div className="flex items-center gap-1 text-[8px] text-white/70">
          <Music2 className="w-2.5 h-2.5 shrink-0" />
          <span className="truncate">Original sound · Safe zone preview only</span>
        </div>
      </div>
    </div>
  );
}
