import { useCallback, useEffect, useRef, useState } from "react";
import Modal from "./Modal";
import { decodeQrFromImageData } from "../qrDecode";

/**
 * A camera viewfinder that reports the first QR payload it reads.
 *
 * Mounted only while scanning -- `{open && <QrScanner .../>}` -- never
 * with an `open` prop it handles internally. That is deliberate: a
 * component that returns null does NOT run its effect cleanups, so
 * closing has to *be* unmounting for teardown to be structural rather
 * than something a future edit has to remember.
 *
 * The camera indicator staying lit after this closes would read, fairly,
 * as spyware. `stopCamera` is therefore called from every exit: a
 * successful read, the Cancel button, Escape via Modal, unmount, the tab
 * being hidden, and pagehide.
 */

type ScanError = "insecure" | "denied" | "no-camera" | "busy" | "unknown";
type Phase = "starting" | "scanning" | "paused" | "error";

/** Decode at ~6fps. Faster buys nothing at scanning distance and starves the main thread. */
const DECODE_INTERVAL_MS = 160;
/** Rear camera at scanning distance; 1080p costs 2.25x the pixels per frame for no gain. */
const VIDEO_CONSTRAINTS: MediaStreamConstraints = {
  video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
  audio: false,
};

const ERROR_COPY: Record<ScanError, string> = {
  insecure:
    "Camera scanning needs a secure (https) connection, and isn't available inside some in-app browsers. Upload a photo of the certificate instead.",
  denied:
    "Camera permission was denied. Allow camera access for this site in your browser settings, or upload a photo of the certificate instead.",
  "no-camera": "No camera was found on this device. Upload a photo of the certificate instead.",
  busy: "Your camera is being used by another app. Close that app and try again.",
  unknown: "Couldn't start the camera. Upload a photo of the certificate instead.",
};

function classifyError(err: unknown): ScanError {
  if (!(err instanceof DOMException)) return "unknown";
  switch (err.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "no-camera";
    case "NotReadableError":
    case "AbortError":
      return "busy";
    default:
      return "unknown";
  }
}

export default function QrScanner({ onResult, onClose }: { onResult: (payload: string) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastDecodeRef = useRef(0);
  // Guards against reporting a hit twice -- the loop can land a frame
  // while the teardown from the previous one is still unwinding.
  const doneRef = useRef(false);
  const [phase, setPhase] = useState<Phase>("starting");
  const [error, setError] = useState<ScanError | null>(null);
  const [slowHint, setSlowHint] = useState(false);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    // Safari keeps the recording indicator lit on a stopped stream until
    // the element lets go of it too.
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  useEffect(() => {
    // StrictMode mounts, cleans up, then remounts while getUserMedia is
    // still in flight. Without this flag the first stream resolves into a
    // dead closure and its camera never gets stopped.
    let cancelled = false;

    if (!window.isSecureContext || typeof navigator.mediaDevices?.getUserMedia !== "function") {
      setPhase("error");
      setError("insecure");
      return;
    }

    (async () => {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia(VIDEO_CONSTRAINTS);
      } catch (err) {
        // `ideal` shouldn't over-constrain, but some drivers still refuse
        // the size hints; a bare retry costs one round trip and rescues
        // laptops with only a front camera.
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        } catch {
          if (cancelled) return;
          setPhase("error");
          setError(classifyError(err));
          return;
        }
      }

      if (cancelled) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      // The OS pulled the camera out from under us (unplugged, or grabbed
      // by another app).
      stream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (doneRef.current) return;
        stopCamera();
        setPhase("error");
        setError("busy");
      });

      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      video.srcObject = stream;
      // Rejects with AbortError if the element is pulled mid-play, which
      // is a normal close, not a failure.
      await video.play().catch(() => {});
      if (cancelled) return;
      setPhase("scanning");

      const tick = async (now: number) => {
        if (cancelled || doneRef.current) return;
        rafRef.current = requestAnimationFrame(tick);
        if (now - lastDecodeRef.current < DECODE_INTERVAL_MS) return;
        lastDecodeRef.current = now;

        const el = videoRef.current;
        const canvas = canvasRef.current;
        if (!el || !canvas || el.readyState < 2 || el.videoWidth === 0) return;

        const scale = Math.min(1, 1280 / Math.max(el.videoWidth, el.videoHeight));
        const w = Math.round(el.videoWidth * scale);
        const h = Math.round(el.videoHeight * scale);
        if (canvas.width !== w) canvas.width = w;
        if (canvas.height !== h) canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(el, 0, 0, w, h);

        const payload = await decodeQrFromImageData(ctx.getImageData(0, 0, w, h).data, w, h);
        if (!payload || doneRef.current || cancelled) return;
        doneRef.current = true;
        // Stopped before the on-chain lookups, so the light goes out the
        // instant it locks on rather than several RPCs later.
        stopCamera();
        onResult(payload);
      };
      rafRef.current = requestAnimationFrame(tick);
    })();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [stopCamera, onResult]);

  // Hidden tab or a bfcache navigation: tear down one-way and offer an
  // explicit resume, rather than racing a re-acquire against a stream
  // that may be half stopped.
  useEffect(() => {
    const pause = () => {
      if (doneRef.current) return;
      stopCamera();
      setPhase((current) => (current === "error" ? current : "paused"));
    };
    const onVisibility = () => {
      if (document.hidden) pause();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", pause);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", pause);
    };
  }, [stopCamera]);

  // Some rear cameras focus at infinity and genuinely cannot read a code
  // held too close; say so rather than let it look broken.
  useEffect(() => {
    if (phase !== "scanning") return;
    const timer = window.setTimeout(() => setSlowHint(true), 12_000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  return (
    <Modal open onClose={onClose} title="Scan a certificate" className="modal-wide">
      <div className="qr-scanner">
        {phase === "error" && error ? (
          <p className="hint error">{ERROR_COPY[error]}</p>
        ) : phase === "paused" ? (
          <p className="hint">Scanning paused. Reopen the scanner to continue.</p>
        ) : (
          <>
            <div className="qr-scanner-stage">
              <video ref={videoRef} className="qr-scanner-video" playsInline muted autoPlay />
              <div className="qr-scanner-reticle" aria-hidden="true" />
            </div>
            <p className="hint qr-scanner-status">
              {phase === "starting"
                ? "Starting the camera…"
                : slowHint
                  ? "Hold the whole QR square inside the frame, around 20–30cm away."
                  : "Point the camera at the QR code on the certificate."}
            </p>
          </>
        )}
        <canvas ref={canvasRef} hidden />
        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
}
