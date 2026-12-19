/** System audio gaps are advisory: native backends may omit PCM during silence. */
export const PCM_RECEIPT_POLICY = { gapAfterMs: 10_000, checkEveryMs: 1000 } as const;

/** AVFoundation sends continuous mic samples, including digital silence. */
export const MIC_RECEIPT_POLICY = { gapAfterMs: 2000, checkEveryMs: 250 } as const;

export type PcmReceipt =
  | { status: "awaiting" | "receiving" | "gap"; lastReceiptAt: number }
  | { status: "ended" };

export function beginPcmReceipt(now: number): PcmReceipt {
  return { status: "awaiting", lastReceiptAt: now };
}

export function receivePcm(state: PcmReceipt, byteLength: number, now: number): PcmReceipt {
  if (state.status === "ended" || byteLength === 0) return state;
  return { status: "receiving", lastReceiptAt: now };
}

export function checkPcmReceipt(
  state: PcmReceipt,
  now: number,
  gapAfterMs: number = PCM_RECEIPT_POLICY.gapAfterMs,
): PcmReceipt {
  if (state.status === "ended" || state.status === "gap") return state;
  if (now - state.lastReceiptAt < gapAfterMs) return state;
  return { status: "gap", lastReceiptAt: state.lastReceiptAt };
}
