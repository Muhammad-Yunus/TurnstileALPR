import { useEffect, useRef, useState } from 'react';
import { VideoOff24Regular } from '@fluentui/react-icons';
import { api } from '../lib/api';
import type { GateRecord } from '../../shared/types';

interface WebRtcPlayerProps {
  gate: GateRecord;
  activeFrameUrl?: string;
  rtspConnected: boolean;
  measuredFps: number;
  streamError?: string | null;
  zoomPct: number;
}

export function WebRtcPlayer({
  gate,
  activeFrameUrl,
  rtspConnected,
  measuredFps,
  streamError,
  zoomPct,
}: WebRtcPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [streamMode, setStreamMode] = useState<'whep' | 'mjpeg_fallback'>('mjpeg_fallback');
  const [webrtcActive, setWebrtcActive] = useState(false);
  const [clock, setClock] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let pc: RTCPeerConnection | null = null;

    const initWebRtc = async () => {
      try {
        setWebrtcActive(false);
        setStreamMode('mjpeg_fallback');

        if (!gate.webrtcUrl || typeof RTCPeerConnection === 'undefined') {
          await api.negotiateWebRtc(gate.id);
          return;
        }

        pc = new RTCPeerConnection();
        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.ontrack = (ev) => {
          if (videoRef.current && ev.streams[0]) {
            videoRef.current.srcObject = ev.streams[0];
            setWebrtcActive(true);
            setStreamMode('whep');
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        const res = await api.negotiateWebRtc(gate.id, offer.sdp);
        if (cancelled) return;

        if (res.mode === 'whep' && res.sdpAnswer) {
          await pc.setRemoteDescription({ type: 'answer', sdp: res.sdpAnswer });
        } else {
          pc.close();
          pc = null;
        }
      } catch {
        pc?.close();
        pc = null;
        if (!cancelled) setWebrtcActive(false);
      }
    };

    void initWebRtc();
    return () => {
      cancelled = true;
      pc?.close();
    };
  }, [gate.id, gate.webrtcUrl]);

  const [mjpegLoaded, setMjpegLoaded] = useState(false);

  const formattedClock = `${clock.getFullYear()}-${String(clock.getMonth() + 1).padStart(
    2,
    '0'
  )}-${String(clock.getDate()).padStart(2, '0')} ${clock.toLocaleTimeString('en-GB', {
    hour12: false,
  })}`;

  const showLiveMjpeg = !webrtcActive && rtspConnected && gate.status === 'ONLINE';
  const showLastCapture = !webrtcActive && Boolean(activeFrameUrl);

  useEffect(() => {
    setMjpegLoaded(false);
  }, [gate.id, showLiveMjpeg]);

  return (
    <div className="absolute inset-0 overflow-hidden bg-slate-950">
      <div
        className="w-full h-full transition-transform duration-200 ease-out relative"
        style={{ transform: `scale(${zoomPct / 100})` }}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`w-full h-full object-cover ${webrtcActive ? 'block' : 'hidden'}`}
        />

        {showLastCapture && (
          <img
            src={activeFrameUrl}
            alt={`${gate.code} latest captured RustFS frame`}
            referrerPolicy="no-referrer"
            className={`w-full h-full object-cover ${showLiveMjpeg ? '' : 'brightness-90'}`}
          />
        )}

        {showLiveMjpeg && (
          <img
            src={`/api/streams/${gate.id}/mjpeg`}
            alt={`${gate.code} ${gate.name} live RTSP stream`}
            referrerPolicy="no-referrer"
            onLoad={() => setMjpegLoaded(true)}
            className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-200 ${
              mjpegLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        )}

        {!webrtcActive && !showLiveMjpeg && !showLastCapture && (
          <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-slate-300 bg-slate-950 px-6 text-center">
            <VideoOff24Regular className="w-10 h-10 text-slate-400" />
            <div className="font-display font-semibold text-base text-white">
              RTSP Stream Disconnected ({gate.code})
            </div>
            <div className="font-mono-tabular text-xs text-slate-400 max-w-lg break-all">
              {streamError || `Awaiting stream from ${gate.rtspUrl}`}
            </div>
            <div className="text-xs text-slate-400 max-w-md">
              Connect a live RTSP camera / MediaMTX WHEP server, or click{' '}
              <strong className="text-white">+</strong> in the bottom dock to inspect a real
              vehicle image frame.
            </div>
          </div>
        )}
      </div>

      {/* Overhead scrim */}
      <div className="absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/50 via-black/18 to-transparent pointer-events-none" />

      {/* Overhead Stream Telemetry Banner */}
      <div className="absolute top-[74px] left-1/2 -translate-x-1/2 z-10 pointer-events-none">
        <div className="px-3 py-0.5 text-white font-mono-tabular text-[13px] tracking-[0.06em] flex items-center gap-2.5 whitespace-nowrap drop-shadow-[0_1px_5px_rgba(0,0,0,0.85)]">
          <span>
            CAM {String(gate.id).padStart(2, '0')} - {gate.name}
          </span>
          <span className="opacity-70">|</span>
          <span>
            {webrtcActive && streamMode === 'whep'
              ? 'WEBRTC LIVE'
              : showLiveMjpeg
                ? 'ALPR LIVE'
                : showLastCapture
                  ? 'ALPR CAPTURE'
                  : 'RTSP OFFLINE'}
          </span>
          {showLiveMjpeg && measuredFps > 0 && (
            <>
              <span className="opacity-70">|</span>
              <span>{measuredFps} FPS</span>
            </>
          )}
          <span className="opacity-70">|</span>
          <span className="inline-flex items-center gap-1.5">
            <span>REC</span>
            <span
              className={`w-2 h-2 rounded-full ${
                webrtcActive || showLiveMjpeg ? 'bg-rose-500 animate-pulse' : 'bg-rose-500/80'
              }`}
            />
          </span>
          <span className="opacity-70">|</span>
          <span>{formattedClock}</span>
        </div>
      </div>
    </div>
  );
}
