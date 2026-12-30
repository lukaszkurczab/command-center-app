import { tr } from "@command-center/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { IconButton } from "./ui.tsx";
import { call, onRuntimeNotification } from "./api.ts";
import { endpointer, rate, spoken, toWav } from "./speech-text.ts";
import { errorText } from "./texts.ts";

/** Read by the Mac's `say`, with the best Polish voice installed. Nothing leaves the computer. */
export function SpeakButton({ text }: { text: string }) {
  const id = useId();
  const [speaking, setSpeaking] = useState(false);
  const active = useRef(false);
  active.current = speaking;
  useEffect(() => {
    const subscription = onRuntimeNotification({ "speech.ended": (ended) => ended.id === id && setSpeaking(false) });
    return () => {
      void subscription.then((unsubscribe) => unsubscribe());
      if (active.current) void call("speech.stop", {});
    };
  }, []);
  const toggle = () => {
    setSpeaking(!speaking);
    void (speaking ? call("speech.stop", {}) : call("speech.speak", { id, text: spoken(text).slice(0, 100_000) })).catch(() => setSpeaking(false));
  };
  return <IconButton icon={speaking ? "stop" : "speaker"} label={speaking ? tr("Zatrzymaj", "Stop") : tr("Przeczytaj", "Read aloud")} className="speak" aria-pressed={speaking} onClick={toggle} />;
}

const maxMs = 3 * 60_000;

const base64 = (bytes: Uint8Array) => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};

/** Bars that move with the voice, newest on the right, so it is visible that the microphone hears. */
function Waves({ stream }: { stream: MediaStream }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    const levels: number[] = [];
    let last = 0;
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const c = canvas.current;
      if (!c || now - last < 60) return;
      last = now;
      analyser.getByteTimeDomainData(data);
      const rms = Math.sqrt(data.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / data.length);
      c.width = c.clientWidth * devicePixelRatio;
      c.height = c.clientHeight * devicePixelRatio;
      const step = 5 * devicePixelRatio;
      levels.push(rms);
      levels.splice(0, levels.length - Math.floor(c.width / step));
      const pen = c.getContext("2d")!;
      pen.fillStyle = getComputedStyle(c).color;
      levels.forEach((level, i) => {
        const height = Math.max(2 * devicePixelRatio, Math.min(1, level * 5) * c.height);
        pen.fillRect(c.width - (levels.length - i) * step, (c.height - height) / 2, 2.5 * devicePixelRatio, height);
      });
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      void context.close();
    };
  }, [stream]);
  return <canvas ref={canvas} className="waves" role="img" aria-label={tr("Poziom głosu: nagrywam", "Voice level: recording")} />;
}

/** Calls `onEnd` once, when the speaker pauses or says nothing. */
function listenForPause(stream: MediaStream, onEnd: (heard: boolean) => void): () => void {
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  context.createMediaStreamSource(stream).connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const decide = endpointer(performance.now());
  const timer = setInterval(() => {
    analyser.getByteTimeDomainData(data);
    const state = decide(Math.sqrt(data.reduce((sum, v) => sum + ((v - 128) / 128) ** 2, 0) / data.length), performance.now());
    if (state === "listen") return;
    clearInterval(timer);
    onEnd(state === "done");
  }, 100);
  return () => {
    clearInterval(timer);
    void context.close();
  };
}

/**
 * A conversation by turns: reads the answer, then listens until a pause and passes on what was said. Mounted while the
 * run waits for the owner; `onEnd` when there was nothing to hear or the microphone cannot be used.
 */
export function Conversation({ reply, onText, onEnd }: { reply: string; onText: (text: string) => void; onEnd: () => void }) {
  const id = useId();
  const [listening, setListening] = useState(false);
  useEffect(() => {
    let left = false;
    const subscription = onRuntimeNotification({ "speech.ended": (ended) => ended.id === id && !left && setListening(true) });
    const text = spoken(reply).slice(0, 100_000);
    void subscription.then(() => {
      if (left) return;
      if (!text) return setListening(true);
      return call("speech.speak", { id, text }).catch(() => setListening(true));
    });
    return () => {
      left = true;
      void call("speech.stop", {});
      void subscription.then((unsubscribe) => unsubscribe());
    };
  }, []);
  return listening
    ? <MicButton auto onText={onText} onSilence={onEnd} />
    : <button type="button" onClick={() => { void call("speech.stop", {}); setListening(true); }}>{tr("Przerwij i mów", "Interrupt and speak")}</button>;
}

/** With `auto` it starts by itself and stops on a pause; `onSilence` when nothing usable came out. */
export function MicButton({ onText, auto, onSilence }: { onText: (text: string) => void; auto?: boolean; onSilence?: () => void }) {
  const [state, setState] = useState<"idle" | "recording" | "reading">("idle");
  const [problem, setProblem] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const [live, setLive] = useState<MediaStream | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    if (auto) void start();
    return () => {
      // A conversation that was left must not send what it was still recording.
      gone.current = true;
      recorder.current?.stop();
    };
  }, []);

  const start = async () => {
    setProblem(null);
    try {
      const status = await call("speech.status", {});
      if (!status.ready) return setProblem(status.missing);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (auto && (gone.current || recorder.current)) return stream.getTracks().forEach((t) => t.stop());
      const chunks: Blob[] = [];
      const media = new MediaRecorder(stream);
      const limit = setTimeout(() => media.stop(), maxMs);
      let heard = true;
      const stopListening = auto ? listenForPause(stream, (spoke) => { heard = spoke; media.stop(); }) : null;
      media.ondataavailable = (e) => chunks.push(e.data);
      media.onstop = async () => {
        clearTimeout(limit);
        stream.getTracks().forEach((t) => t.stop());
        recorder.current = null;
        setLive(null);
        stopListening?.();
        if (auto && gone.current) return;
        if (!heard) return onSilence?.();
        setState("reading");
        try {
          const context = new AudioContext({ sampleRate: rate }); // decoding resamples to this rate
          const audio = await context.decodeAudioData(await new Blob(chunks).arrayBuffer());
          await context.close();
          const { text } = await call("speech.transcribe", { audio: base64(toWav(audio.getChannelData(0))) });
          if (auto && gone.current) return;
          if (text) onText(text);
          else onSilence?.();
        } catch (error) {
          setProblem(errorText(error));
        }
        setState("idle");
      };
      recorder.current = media;
      setLive(stream);
      media.start();
      setState("recording");
    } catch (error) {
      setProblem(error instanceof DOMException ? tr("Brak dostępu do mikrofonu (Ustawienia systemowe → Prywatność → Mikrofon).", "No access to the microphone (System Settings → Privacy → Microphone).") : errorText(error));
    }
  };

  return (
    <>
      {live && <Waves stream={live} />}
      <IconButton
        icon={state === "recording" ? "stop" : "mic"} label={state === "recording" ? tr("Stop", "Stop") : state === "reading" ? tr("Spisuję…", "Transcribing…") : tr("Dyktuj", "Dictate")} className="mic"
        aria-pressed={state === "recording"} aria-busy={state === "reading"} disabled={state === "reading"} title={state === "reading" ? tr("Spisuję…", "Transcribing…") : tr("Dyktuj (Whisper, lokalnie)", "Dictate (Whisper, on this Mac)")}
        onClick={() => (state === "recording" ? recorder.current?.stop() : void start())}
      />
      {problem && <small className="error">{problem}</small>}
    </>
  );
}
