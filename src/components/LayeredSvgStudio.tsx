import { useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Download,
  Eye,
  EyeOff,
  Layers,
  Loader2,
  Send,
  Type,
  Upload,
  Wand2,
} from "lucide-react";
import {
  extractSvgStructure,
  recolorSvgLayer,
  reorderSvgLayer,
  sanitizeSvgMarkup,
  STARTER_LAYERED_SVGS,
  toggleSvgLayerVisibility,
  updateSvgTextContent,
} from "../lib/svgUtils";

interface LayeredSvgStudioProps {
  svgMarkup: string;
  onChangeSvg: (nextSvg: string) => void;
  onSendSvgToChat: (sanitizedSvg: string) => Promise<void>;
  isMatched: boolean;
  compact?: boolean;
}

export function LayeredSvgStudio({
  svgMarkup,
  onChangeSvg,
  onSendSvgToChat,
  isMatched,
  compact = false,
}: LayeredSvgStudioProps) {
  const [prompt, setPrompt] = useState(
    "Minimalist layered greeting badge with geometric signal waves and bold welcome text"
  );
  const [aspectRatio, setAspectRatio] = useState<"1:1" | "4:3" | "3:4" | "16:9">("4:3");
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewNote, setPreviewNote] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { sanitizedSvg, layers, texts } = useMemo(
    () => extractSvgStructure(svgMarkup),
    [svgMarkup]
  );

  async function handleGenerateAiSvg(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (trimmed.length < 3 || isGenerating) return;

    setIsGenerating(true);
    setErrorMsg(null);
    setPreviewNote(null);

    try {
      const res = await fetch("/api/svg/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: trimmed, aspectRatio }),
      });
      const data = (await res.json()) as { svg?: string; error?: string };

      if (!res.ok || !data.svg) {
        setErrorMsg(
          data.error || "Unable to generate layered SVG. Verify your API key in Settings > Secrets."
        );
        return;
      }

      const cleaned = sanitizeSvgMarkup(data.svg);
      if (!cleaned) {
        setErrorMsg("Generated SVG contained no valid vector elements.");
        return;
      }
      onChangeSvg(cleaned);
      setPreviewNote("Generated layered SVG via Nano Banana 3 and sanitized before mounting.");
    } catch {
      setErrorMsg("Network error while contacting the SVG generation server.");
    } finally {
      setIsGenerating(false);
    }
  }

  function handleUploadSvg(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 512 * 1024) {
      setErrorMsg("SVG file must be under 512 KB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === "string" ? reader.result : "";
      const cleaned = sanitizeSvgMarkup(raw);
      if (!cleaned || !cleaned.includes("<svg")) {
        setErrorMsg("Uploaded file does not contain valid SVG markup.");
        return;
      }
      setErrorMsg(null);
      setPreviewNote(`Imported ${file.name} and sanitized vector layers.`);
      onChangeSvg(cleaned);
    };
    reader.readAsText(file);
    e.target.value = "";
  }

  function handleExportSvg() {
    if (!sanitizedSvg) return;
    const blob = new Blob([sanitizedSvg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "twostranger-layered.svg";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  async function handleSend() {
    if (!sanitizedSvg || !isMatched || isSending) return;
    setIsSending(true);
    try {
      await onSendSvgToChat(sanitizedSvg);
    } finally {
      setIsSending(false);
    }
  }

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Editable Layer Studio
          </h2>
        </div>
        <div className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept=".svg,image/svg+xml"
            onChange={handleUploadSvg}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>Import</span>
          </button>
          <button
            type="button"
            onClick={handleExportSvg}
            disabled={!sanitizedSvg}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export .svg</span>
          </button>
        </div>
      </div>

      {/* Starter vector selector */}
      <div className="flex flex-wrap items-center gap-1.5">
        {STARTER_LAYERED_SVGS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            onClick={() => {
              setErrorMsg(null);
              setPreviewNote(null);
              onChangeSvg(sanitizeSvgMarkup(preset.svg));
            }}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-white dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            {preset.title}
          </button>
        ))}
      </div>

      {/* Nano Banana 3 generator */}
      <form onSubmit={handleGenerateAiSvg} className="space-y-2">
        <div className="flex gap-2">
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe a layered vector graphic..."
            maxLength={400}
            className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
          />
          <select
            value={aspectRatio}
            onChange={(e) =>
              setAspectRatio(e.target.value as "1:1" | "4:3" | "3:4" | "16:9")
            }
            aria-label="Aspect ratio"
            className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-xs text-slate-700 focus:border-blue-600 focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="1:1">1:1</option>
            <option value="4:3">4:3</option>
            <option value="3:4">3:4</option>
            <option value="16:9">16:9</option>
          </select>
        </div>
        <button
          type="submit"
          disabled={isGenerating || prompt.trim().length < 3}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200"
        >
          {isGenerating ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Wand2 className="h-3.5 w-3.5" />
          )}
          <span>{isGenerating ? "Generating Layered SVG..." : "Generate Layered SVG"}</span>
        </button>
      </form>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200"
        >
          {errorMsg}
        </div>
      )}

      {previewNote && !errorMsg && (
        <div className="text-xs text-slate-500 dark:text-slate-400">{previewNote}</div>
      )}

      {/* Sanitized Live SVG Canvas */}
      <div className="flex items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-100/70 p-3 dark:border-slate-800 dark:bg-slate-950/70">
        {sanitizedSvg ? (
          <div
            className={`flex w-full items-center justify-center [&>svg]:max-w-full [&>svg]:h-auto ${
              compact ? "[&>svg]:max-h-48" : "[&>svg]:max-h-64"
            }`}
            dangerouslySetInnerHTML={{ __html: sanitizedSvg }}
          />
        ) : (
          <div className="py-10 text-xs text-slate-500 dark:text-slate-400">
            Select a template or generate a layered SVG to begin editing.
          </div>
        )}
      </div>

      {/* Scrollable Layer Stack + Live Text Copy Controls */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        {/* <g> Layers */}
        <div>
          <div className="mb-2 flex items-center justify-between text-xs font-medium text-slate-700 dark:text-slate-300">
            <span>Vector Layers ({layers.length})</span>
            <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">
              Top of stack renders in front
            </span>
          </div>
          {layers.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No grouped layers detected.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-950/50">
              {[...layers].reverse().map((layer) => {
                const isFrontmost = layer.index === layers.length - 1;
                const isBackmost = layer.index === 0;
                return (
                  <div
                    key={`${layer.id}-${layer.index}`}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          onChangeSvg(toggleSvgLayerVisibility(sanitizedSvg, layer.index))
                        }
                        aria-label={`${layer.visible ? "Hide" : "Show"} ${layer.label}`}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                      >
                        {layer.visible ? (
                          <Eye className="h-3.5 w-3.5" />
                        ) : (
                          <EyeOff className="h-3.5 w-3.5 opacity-50" />
                        )}
                      </button>
                      <span
                        className={`truncate text-xs font-medium ${
                          layer.visible
                            ? "text-slate-800 dark:text-slate-200"
                            : "text-slate-400 line-through dark:text-slate-600"
                        }`}
                      >
                        {layer.label}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <label className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                        <span>Fill</span>
                        <input
                          type="color"
                          value={layer.fillColor}
                          onChange={(e) =>
                            onChangeSvg(
                              recolorSvgLayer(sanitizedSvg, layer.index, "fill", e.target.value)
                            )
                          }
                          aria-label={`Fill color for ${layer.label}`}
                          className="h-5 w-5 cursor-pointer rounded border border-slate-200 bg-transparent p-0 dark:border-slate-700"
                        />
                      </label>
                      <label className="flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400">
                        <span>Line</span>
                        <input
                          type="color"
                          value={layer.strokeColor}
                          onChange={(e) =>
                            onChangeSvg(
                              recolorSvgLayer(sanitizedSvg, layer.index, "stroke", e.target.value)
                            )
                          }
                          aria-label={`Stroke color for ${layer.label}`}
                          className="h-5 w-5 cursor-pointer rounded border border-slate-200 bg-transparent p-0 dark:border-slate-700"
                        />
                      </label>
                      <button
                        type="button"
                        disabled={isFrontmost}
                        onClick={() =>
                          onChangeSvg(reorderSvgLayer(sanitizedSvg, layer.index, "up"))
                        }
                        aria-label={`Move ${layer.label} forward`}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:text-slate-400 dark:hover:bg-slate-800"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={isBackmost}
                        onClick={() =>
                          onChangeSvg(reorderSvgLayer(sanitizedSvg, layer.index, "down"))
                        }
                        aria-label={`Move ${layer.label} backward`}
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:text-slate-400 dark:hover:bg-slate-800"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Live <text> Copy Editor */}
        {texts.length > 0 && (
          <div>
            <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
              <Type className="h-3.5 w-3.5" />
              <span>Editable Text Copy ({texts.length})</span>
            </div>
            <div className="space-y-2">
              {texts.map((item) => (
                <div key={`${item.label}-${item.index}`} className="flex items-center gap-2">
                  <span className="w-24 shrink-0 truncate font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {item.label}
                  </span>
                  <input
                    type="text"
                    value={item.content}
                    onChange={(e) =>
                      onChangeSvg(updateSvgTextContent(sanitizedSvg, item.index, e.target.value))
                    }
                    className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Send Encrypted Action */}
      <button
        type="button"
        onClick={handleSend}
        disabled={!isMatched || !sanitizedSvg || isSending}
        className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Send className="h-3.5 w-3.5" />
        <span>
          {isMatched ? "Send Encrypted Card to Stranger" : "Connect to a Stranger to Send"}
        </span>
      </button>
    </div>
  );
}
