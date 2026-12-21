"use client";

import { useEffect, useRef, useState } from "react";
import type { MediaCover } from "@/lib/types";
import { captureFrame, prepareCoverImage, uploadMedia } from "@/lib/upload-client";

/** Aantal voorbeeldbeelden onder de video. */
const FRAMES = 8;

const fmt = (s: number) => {
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
};

/** Zet de video op `t` en wacht tot het beeld er echt staat. */
function seek(v: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (err?: string) => {
      clearTimeout(timer);
      v.removeEventListener("seeked", ok);
      v.removeEventListener("error", fail);
      if (err) reject(new Error(err));
      else resolve();
    };
    const ok = () => done();
    const fail = () => done("video niet leesbaar");
    const timer = setTimeout(() => done("video laden duurt te lang"), 15_000);
    v.addEventListener("seeked", ok);
    v.addEventListener("error", fail);
    v.currentTime = t;
  });
}

/**
 * Thumbnail kiezen voor een video: een beeld uit de video of een eigen
 * afbeelding. Uploadt meteen; `onChange` krijgt pas iets als de URL er is.
 * Geef een `key` met de video-URL mee, dan begint een andere video schoon.
 */
export default function CoverPicker({
  src,
  cover,
  onChange,
  onBusy,
}: {
  src: string;
  cover: MediaCover | null;
  onChange: (c: MediaCover | null) => void;
  onBusy?: (busy: boolean) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [strip, setStrip] = useState<{ t: number; img: string }[]>([]);
  const [busy, setBusyState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // blob:-URL's (net gekozen bestand) hebben geen CORS nodig, Blob-opslag wel.
  const crossOrigin = src.startsWith("blob:") ? undefined : ("anonymous" as const);

  const setBusy = (b: boolean) => {
    setBusyState(b);
    onBusy?.(b);
  };

  useEffect(() => () => abortRef.current?.abort(), []);

  /* Voorbeeldbeelden, verspreid over de video, uit een eigen verborgen speler. */
  useEffect(() => {
    let stop = false;
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    if (crossOrigin) v.crossOrigin = crossOrigin;
    v.onloadeddata = async () => {
      const canvas = document.createElement("canvas");
      const scale = 160 / Math.max(v.videoWidth, v.videoHeight);
      canvas.width = Math.round(v.videoWidth * scale);
      canvas.height = Math.round(v.videoHeight * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx || !Number.isFinite(v.duration)) return;
      try {
        for (let i = 0; i < FRAMES && !stop; i++) {
          const t = (v.duration * (i + 0.5)) / FRAMES;
          await seek(v, t);
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const img = canvas.toDataURL("image/jpeg", 0.7);
          if (!stop) setStrip((s) => [...s.filter((x) => x.t !== t), { t, img }]);
        }
      } catch {
        // Zonder voorbeeldbeelden werkt de schuifbalk nog gewoon.
      }
    };
    v.src = src;
    return () => {
      stop = true;
      v.onloadeddata = null;
      v.removeAttribute("src");
      v.load();
    };
  }, [src, crossOrigin]);

  const goTo = (t: number) => {
    setTime(t);
    if (videoRef.current) videoRef.current.currentTime = t;
  };

  const save = async (make: () => Promise<{ blob: Blob; offsetMs?: number }>) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    setError(null);
    try {
      const { blob, offsetMs } = await make();
      const url = await uploadMedia(
        { blob, mime: "image/jpeg", ext: "jpg" },
        () => {},
        ctrl.signal,
      );
      if (!ctrl.signal.aborted) onChange({ url, ...(offsetMs === undefined ? {} : { offsetMs }) });
    } catch (e) {
      if (!ctrl.signal.aborted) {
        setError(`Thumbnail opslaan mislukt: ${e instanceof Error ? e.message : "onbekende fout"}`);
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  };

  const pickFrame = () =>
    save(async () => {
      const v = videoRef.current;
      if (!v || !v.videoWidth) throw new Error("video is nog niet geladen");
      v.pause();
      // Niet op het allerlaatste moment: TikTok weigert een tijdstip na het einde.
      const t = Math.max(0, Math.min(v.currentTime, v.duration - 0.1));
      await seek(v, t);
      return { blob: await captureFrame(v), offsetMs: Math.floor(t * 1000) };
    });

  const pickImage = (file: File) =>
    save(async () => {
      const v = videoRef.current;
      return { blob: await prepareCoverImage(file, (v?.videoWidth || 9) / (v?.videoHeight || 16)) };
    });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start gap-3">
        <figure className="w-28 shrink-0">
          <video
            ref={videoRef}
            src={src}
            crossOrigin={crossOrigin}
            muted
            playsInline
            preload="auto"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              setDuration(Number.isFinite(v.duration) ? v.duration : 0);
              if (cover?.offsetMs !== undefined) goTo(cover.offsetMs / 1000);
            }}
            onError={() => setError("Deze video kan de browser niet tonen. Kies een eigen afbeelding.")}
            className="max-h-52 w-full rounded-lg border border-border bg-black object-contain"
          />
          <figcaption className="mt-1 text-[11px] text-muted">Video op {fmt(time)}</figcaption>
        </figure>
        <figure className="w-28 shrink-0">
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={cover.url}
              alt="Gekozen thumbnail"
              className="max-h-52 w-full rounded-lg border-2 border-brand bg-black object-contain"
            />
          ) : (
            <div className="flex aspect-[9/16] max-h-52 w-full items-center justify-center rounded-lg border-2 border-dashed border-border p-2 text-center text-[11px] text-muted">
              Nog geen thumbnail gekozen
            </div>
          )}
          <figcaption className="mt-1 text-[11px] text-muted">
            {!cover
              ? "Het kanaal kiest zelf"
              : cover.offsetMs === undefined
                ? "Eigen afbeelding"
                : `Thumbnail op ${fmt(cover.offsetMs / 1000)}`}
          </figcaption>
        </figure>
      </div>

      {strip.length > 0 && (
        <div className="flex gap-1 overflow-x-auto">
          {strip.map((f) => (
            <button
              key={f.t}
              type="button"
              onClick={() => goTo(f.t)}
              aria-label={`Ga naar ${fmt(f.t)}`}
              className={`h-16 shrink-0 overflow-hidden rounded border-2 transition ${
                Math.abs(f.t - time) < 0.05 ? "border-brand" : "border-transparent hover:border-border"
              }`}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={f.img} alt="" className="h-full" />
            </button>
          ))}
        </div>
      )}

      {duration > 0 && (
        <input
          type="range"
          min={0}
          max={Math.max(0, duration - 0.1)}
          step={0.05}
          value={time}
          onChange={(e) => goTo(Number(e.target.value))}
          aria-label="Moment in de video"
          className="w-full accent-brand"
        />
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void pickFrame()}
          disabled={busy || !duration}
          className="rounded-md bg-brand px-2.5 py-1.5 text-xs font-semibold text-white transition hover:bg-brand/90 disabled:opacity-50"
        >
          {busy ? "Opslaan…" : "Gebruik dit beeld"}
        </button>
        <label
          className={`cursor-pointer rounded-md border border-border bg-surface-2/60 px-2.5 py-1.5 text-xs transition hover:border-brand ${
            busy ? "pointer-events-none opacity-50" : ""
          }`}
        >
          Eigen afbeelding
          <input
            type="file"
            accept="image/jpeg,image/png,image/heic"
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void pickImage(file);
            }}
          />
        </label>
        {cover && !busy && (
          <button
            type="button"
            onClick={() => onChange(null)}
            className="text-xs text-muted hover:text-red-600"
          >
            Weghalen
          </button>
        )}
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
