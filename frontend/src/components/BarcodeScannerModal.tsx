import { useEffect, useRef, useState } from "react";
import { Camera, ScanBarcode } from "lucide-react";
import { scanVideo, startVideoStream, stopVideoStream } from "../scanner";
import { AlertBanner, Button, Modal } from "./ui/primitives";

interface BarcodeScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
}

export function BarcodeScannerModal({ open, onClose, onDetected }: BarcodeScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const onDetectedRef = useRef(onDetected);
  const onCloseRef = useRef(onClose);
  onDetectedRef.current = onDetected;
  onCloseRef.current = onClose;

  const [cameraReady, setCameraReady] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const videoEl = videoRef.current;
    if (!open) {
      stopVideoStream(videoEl);
      setCameraReady(false);
      setError(null);
      return;
    }
    if (!videoEl) return;
    let active = true;
    setError(null);
    void startVideoStream(videoEl)
      .then(() => {
        if (active) setCameraReady(true);
      })
      .catch((err: unknown) => {
        if (active) {
          setCameraReady(false);
          setError(err instanceof Error ? err.message : "Unable to access camera.");
        }
      });

    return () => {
      active = false;
      stopVideoStream(videoEl);
      setCameraReady(false);
    };
  }, [open]);

  // Continuous auto-scan loop while camera feed is ready (absorbs manual shutter timing friction).
  useEffect(() => {
    if (!open || !cameraReady) return;
    let cancelled = false;
    let busy = false;

    const timer = window.setInterval(() => {
      if (cancelled || busy || !videoRef.current) return;
      busy = true;
      void scanVideo(videoRef.current)
        .then((code) => {
          if (!cancelled && code) {
            cancelled = true;
            onDetectedRef.current(code);
            onCloseRef.current();
          }
        })
        .catch(() => {
          // Ignore transient frame-read errors during continuous auto-scan.
        })
        .finally(() => {
          busy = false;
        });
    }, 350);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [open, cameraReady]);

  const handleCapture = async () => {
    if (!videoRef.current) return;
    setScanning(true);
    setError(null);
    try {
      const code = await scanVideo(videoRef.current);
      if (!code) {
        setError("No barcode detected. Center the barcode in the frame and hold steady.");
        return;
      }
      onDetected(code);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to read barcode.");
    } finally {
      setScanning(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Scan Item Barcode"
      description="Center the barcode inside the frame — scanning happens automatically."
    >
      <div className="space-y-4">
        <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-xl border border-zinc-800 bg-black">
          <video
            ref={videoRef}
            className="h-full w-full object-cover"
            playsInline
            muted
            autoPlay
          />
          {!cameraReady && !error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-zinc-950/80 text-zinc-300">
              <Camera className="h-7 w-7 animate-pulse text-amber-400" aria-hidden="true" />
              <span className="text-xs">Starting rear camera...</span>
            </div>
          )}
          <div className="pointer-events-none absolute inset-6 rounded-lg border-2 border-dashed border-amber-400/70" />
          {cameraReady && (
            <div
              role="status"
              className="pointer-events-none absolute bottom-2.5 left-1/2 -translate-x-1/2 rounded-full bg-zinc-950/85 px-3 py-1 text-xs font-medium text-amber-300"
            >
              Auto-scanning for barcode...
            </div>
          )}
        </div>

        {error && (
          <AlertBanner variant="error" onDismiss={() => setError(null)}>
            {error}
          </AlertBanner>
        )}

        <div className="flex items-center justify-between gap-3">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={!cameraReady || scanning}
            aria-busy={scanning}
            onClick={() => void handleCapture()}
          >
            <ScanBarcode className="h-4 w-4" aria-hidden="true" />
            {scanning ? "Reading..." : "Capture Now"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
