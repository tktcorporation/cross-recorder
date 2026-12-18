import { AnimatePresence, motion } from "framer-motion";
import { Card, CardContent } from "../ui/card.js";
import { ChevronDownIcon } from "../ui/icons.js";
import { cn } from "@/lib/utils.js";
import {
  channelsLabel,
  formatDurationMs,
  formatFileSize,
  formatRecordedAt,
  trackKindLabel,
} from "@/lib/format.js";
import { ExpandedPlayer } from "./ExpandedPlayer.js";
import type { RecordingMetadata } from "@shared/types.js";

/**
 * 録音カードコンポーネント。ライブラリ画面でカードリストの1項目を表示する。
 *
 * 背景: ライブラリ画面では各録音をカード形式で一覧し、クリックで展開して
 * 波形再生 (ExpandedPlayer) を表示する。1度に1枚だけ展開される。
 *
 * 呼び出し元: LibraryView
 */

type Props = {
  recording: RecordingMetadata;
  isExpanded: boolean;
  onToggleExpand: () => void;
};

export function RecordingCard({
  recording,
  isExpanded,
  onToggleExpand,
}: Props) {
  const hasTracks = recording.tracks && recording.tracks.length > 0;

  return (
    <motion.div
      layout
      transition={{ type: "spring", stiffness: 300, damping: 30 }}
    >
      <Card
        className={cn(
          "overflow-hidden transition-all duration-200",
          isExpanded
            ? "border-playback/40 shadow-card-hover"
            : "hover:-translate-y-px hover:border-elevated hover:shadow-card-hover",
        )}
      >
        {/* クリック可能なヘッダー部分 */}
        <button
          type="button"
          className="w-full select-none p-3 text-left transition-colors hover:bg-elevated/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={onToggleExpand}
          aria-expanded={isExpanded}
        >
          <span className="flex items-center gap-2">
            <span
              className="min-w-0 flex-1 truncate text-sm font-medium"
              title={recording.fileName}
            >
              {recording.fileName}
            </span>
            <span className="text-xs tabular-nums text-playback">
              {formatDurationMs(recording.durationMs)}
            </span>
            <ChevronDownIcon
              className={cn(
                "h-4 w-4 text-muted-foreground transition-transform",
                isExpanded && "rotate-180",
              )}
            />
          </span>
          <span className="mt-1 block text-xs tabular-nums text-muted-foreground">
            {formatRecordedAt(recording.createdAt)} ·{" "}
            {formatFileSize(recording.fileSizeBytes)}
          </span>
          {(hasTracks || recording.meeting) && (
            <span className="mt-2 flex flex-wrap gap-1">
              {recording.meeting && (
                <span className="rounded bg-playback/10 px-1.5 py-0.5 text-[11px] font-medium text-playback">
                  Meeting · {recording.meeting.notes.length} {recording.meeting.notes.length === 1 ? "note" : "notes"}
                </span>
              )}
              {recording.tracks?.map((track) => (
                <span
                  key={track.trackKind}
                  className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-secondary-foreground"
                >
                  {trackKindLabel(track.trackKind)} ·{" "}
                  {channelsLabel(track.channels)}
                </span>
              ))}
            </span>
          )}
        </button>

        {/* 展開時のプレーヤー */}
        <AnimatePresence initial={false}>
          {isExpanded && (
            <motion.div
              key="expanded"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ type: "spring", stiffness: 300, damping: 30 }}
              className="overflow-hidden"
            >
              <CardContent className="border-t border-border p-4">
                <ExpandedPlayer recording={recording} />
              </CardContent>
            </motion.div>
          )}
        </AnimatePresence>
      </Card>
    </motion.div>
  );
}
