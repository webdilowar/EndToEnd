import { KeyRound, Lock, ShieldCheck, X } from "lucide-react";
import type { ChatMessage } from "../types/chat";

interface SecurityModalProps {
  open: boolean;
  onClose: () => void;
  ownFingerprint: string;
  peerFingerprint: string | null;
  safetyCode: string | null;
  roomId: string | null;
  latestEncryptedMessage: ChatMessage | null;
}

export function SecurityModal({
  open,
  onClose,
  ownFingerprint,
  peerFingerprint,
  safetyCode,
  roomId,
  latestEncryptedMessage,
}: SecurityModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="security-modal-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <h2
              id="security-modal-title"
              className="text-lg font-semibold text-slate-900 dark:text-slate-100"
            >
              End-to-End Encryption Verification
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
            aria-label="Close security verification dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 space-y-5 text-sm">
          <p className="leading-relaxed text-slate-600 dark:text-slate-300">
            Keys are generated inside your browser for this session only and discarded when you
            switch strangers. The relay server only forwards encrypted bytes and cannot read your
            messages or vector graphics.
          </p>

          <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Key Agreement</span>
              <span className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                ECDH P-256 + HKDF-SHA256
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Message Cipher</span>
              <span className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                AES-256-GCM (96-bit IV)
              </span>
            </div>
            <div className="flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Your Key Fingerprint</span>
              <span className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                {ownFingerprint || "Generating..."}
              </span>
            </div>
            {peerFingerprint && (
              <div className="flex items-center justify-between gap-4">
                <span className="text-slate-500 dark:text-slate-400">Stranger Fingerprint</span>
                <span className="font-mono text-xs font-medium text-slate-900 dark:text-slate-100">
                  {peerFingerprint}
                </span>
              </div>
            )}
            {roomId && (
              <div className="flex items-center justify-between gap-4">
                <span className="text-slate-500 dark:text-slate-400">Room ID</span>
                <span className="max-w-[220px] truncate font-mono text-xs text-slate-700 dark:text-slate-300">
                  {roomId}
                </span>
              </div>
            )}
          </div>

          {safetyCode ? (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/30">
              <div className="flex items-center gap-2 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                <Lock className="h-3.5 w-3.5" />
                <span>Shared Safety Code</span>
              </div>
              <p className="mt-1.5 font-mono text-xl font-semibold tracking-wider text-emerald-950 dark:text-emerald-100">
                {safetyCode}
              </p>
              <p className="mt-1.5 text-xs text-emerald-800/80 dark:text-emerald-300/80">
                Compare this code with your chat partner. Identical codes confirm no intermediary
                altered your public keys.
              </p>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 rounded-lg border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
              <KeyRound className="h-4 w-4 shrink-0" />
              <span>Connect with a stranger to compute a shared room safety code.</span>
            </div>
          )}

          {latestEncryptedMessage?.wirePreview && (
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Last Relayed Wire Packet (Server View)
              </div>
              <div className="max-h-28 overflow-auto rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-300 dark:border-slate-800">
                <div>iv: {latestEncryptedMessage.wirePreview.iv}</div>
                <div className="mt-1 break-all">
                  ciphertext: {latestEncryptedMessage.wirePreview.ciphertext.slice(0, 180)}
                  {latestEncryptedMessage.wirePreview.ciphertext.length > 180 ? "…" : ""}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="mt-6 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
