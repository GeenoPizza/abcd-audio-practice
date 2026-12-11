import { useEffect, useRef, useState } from 'react';
import { Pause, Play, Upload, RotateCcw, Music2, Repeat2, SlidersHorizontal } from 'lucide-react';
// @ts-ignore
import { SoundTouch, SimpleFilter } from 'soundtouchjs';
import './App.css';

type DragHandle = 'start' | 'end' | null;

const formatTime = (value: number) => {
  if (!Number.isFinite(value) || value < 0) value = 0;
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60);
  const tenths = Math.floor((value % 1) * 10);
  return `${minutes}:${String(seconds).padStart(2, '0')}.${tenths}`;
};

function makeWaveform(buffer: AudioBuffer, bars = 240) {
  const data = buffer.getChannelData(0);
  const block = Math.max(1, Math.floor(data.length / bars));
  const values: number[] = [];
  let peak = 0;

  for (let i = 0; i < bars; i++) {
    const from = i * block;
    const to = Math.min(data.length, from + block);
    let sum = 0;
    for (let j = from; j < to; j++) sum += Math.abs(data[j]);
    const average = sum / Math.max(1, to - from);
    values.push(average);
    peak = Math.max(peak, average);
  }

  return values.map(value => peak > 0 ? Math.max(0.035, value / peak) : 0.035);
}

function encodeWav(buffer: AudioBuffer) {
  const channels = buffer.numberOfChannels;
  const frames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const output = new ArrayBuffer(44 + frames * blockAlign);
  const view = new DataView(output);
  const write = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
  };

  write(0, 'RIFF');
  view.setUint32(4, 36 + frames * blockAlign, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, frames * blockAlign, true);

  let offset = 44;
  const channelData = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      const sample = Math.max(-1, Math.min(1, channelData[channel][frame]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([output], { type: 'audio/wav' });
}

/**
 * Render the complete track with SoundTouch. Tempo changes duration without
 * changing pitch; pitch is an independent optional parameter.
 */
function renderAudio(sourceBuffer: AudioBuffer, tempo: number, semitones: number) {
  const channels = sourceBuffer.numberOfChannels;
  const soundtouch = new SoundTouch();
  soundtouch.tempo = tempo;
  soundtouch.pitch = Math.pow(2, semitones / 12);

  const source = {
    extract(target: Float32Array, numFrames: number, position: number) {
      const available = Math.max(0, Math.min(numFrames, sourceBuffer.length - position));
      for (let frame = 0; frame < available; frame++) {
        for (let channel = 0; channel < channels; channel++) {
          target[frame * channels + channel] = sourceBuffer.getChannelData(channel)[position + frame] ?? 0;
        }
      }
      return available;
    },
  };

  const filter = new SimpleFilter(source, soundtouch);
  const chunks: Float32Array[] = [];
  const chunkFrames = 4096;
  let totalFrames = 0;
  let iterations = 0;

  while (iterations++ < 200000) {
    const chunk = new Float32Array(chunkFrames * channels);
    const extracted = filter.extract(chunk, chunkFrames);
    if (!extracted) break;
    chunks.push(chunk.slice(0, extracted * channels));
    totalFrames += extracted;
  }

  if (!totalFrames) throw new Error('Non è stato possibile elaborare questo file audio.');

  const rendered = new AudioBuffer({
    numberOfChannels: channels,
    length: totalFrames,
    sampleRate: sourceBuffer.sampleRate,
  });

  let frameOffset = 0;
  for (const chunk of chunks) {
    const frames = chunk.length / channels;
    for (let channel = 0; channel < channels; channel++) {
      const target = rendered.getChannelData(channel);
      for (let frame = 0; frame < frames; frame++) {
        target[frameOffset + frame] = chunk[frame * channels + channel];
      }
    }
    frameOffset += frames;
  }

  return rendered;
}

export default function App() {
  const [fileName, setFileName] = useState('');
  const [waveform, setWaveform] = useState<number[]>([]);
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [pitch, setPitch] = useState(0);
  const [showPitch, setShowPitch] = useState(false);
  const [loop, setLoop] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');

  const audioRef = useRef<HTMLAudioElement>(null);
  const waveformRef = useRef<HTMLDivElement>(null);
  const originalBufferRef = useRef<AudioBuffer | null>(null);
  const originalUrlRef = useRef('');
  const activeUrlRef = useRef('');
  const dragRef = useRef<DragHandle>(null);
  const processIdRef = useRef(0);
  const pendingSeekRef = useRef<number | null>(null);
  const resumeAfterProcessRef = useRef(false);

  useEffect(() => () => {
    processIdRef.current++;
    if (originalUrlRef.current) URL.revokeObjectURL(originalUrlRef.current);
    if (activeUrlRef.current && activeUrlRef.current !== originalUrlRef.current) {
      URL.revokeObjectURL(activeUrlRef.current);
    }
  }, []);

  const loadFile = async (selected?: File) => {
    if (!selected) return;
    if (!selected.type.startsWith('audio/')) {
      setError('Scegli un file audio valido.');
      return;
    }

    processIdRef.current++;
    setError('');
    setPlaying(false);
    setProcessing(true);

    try {
      const context = new AudioContext();
      const decoded = await context.decodeAudioData(await selected.arrayBuffer());
      await context.close();

      if (originalUrlRef.current) URL.revokeObjectURL(originalUrlRef.current);
      if (activeUrlRef.current && activeUrlRef.current !== originalUrlRef.current) {
        URL.revokeObjectURL(activeUrlRef.current);
      }

      const url = URL.createObjectURL(selected);
      originalBufferRef.current = decoded;
      originalUrlRef.current = url;
      activeUrlRef.current = url;
      setFileName(selected.name);
      setWaveform(makeWaveform(decoded));
      setDuration(decoded.duration);
      setStart(0);
      setEnd(decoded.duration);
      setCurrentTime(0);
      setSpeed(1);
      setPitch(0);
      setShowPitch(false);
      setLoop(true);
      setAudioSource(url);
    } catch (e) {
      setError('Non riesco a leggere questo file. Prova con un MP3 o WAV.');
    } finally {
      setProcessing(false);
    }
  };

  const [audioSource, setAudioSource] = useState('');

  useEffect(() => {
    if (!originalBufferRef.current || !originalUrlRef.current || !fileName) return;
    if (speed === 1 && pitch === 0) {
      const audio = audioRef.current;
      const oldDuration = duration || originalBufferRef.current.duration;
      const positionRatio = oldDuration > 0 ? (audio?.currentTime ?? currentTime) / oldDuration : 0;
      const startRatio = oldDuration > 0 ? start / oldDuration : 0;
      const endRatio = oldDuration > 0 ? end / oldDuration : 1;
      resumeAfterProcessRef.current = !!audio && !audio.paused;
      audio?.pause();
      setPlaying(false);
      pendingSeekRef.current = Math.min(originalBufferRef.current.duration, positionRatio * originalBufferRef.current.duration);
      setDuration(originalBufferRef.current.duration);
      setStart(startRatio * originalBufferRef.current.duration);
      setEnd(Math.max(startRatio * originalBufferRef.current.duration + 0.1, endRatio * originalBufferRef.current.duration));
      setCurrentTime(pendingSeekRef.current);
      const oldUrl = activeUrlRef.current;
      activeUrlRef.current = originalUrlRef.current;
      setAudioSource(originalUrlRef.current);
      if (oldUrl && oldUrl !== originalUrlRef.current) URL.revokeObjectURL(oldUrl);
      return;
    }

    const processId = ++processIdRef.current;
    const timer = window.setTimeout(async () => {
      const audio = audioRef.current;
      const oldDuration = duration || originalBufferRef.current!.duration;
      const positionRatio = oldDuration > 0 ? (audio?.currentTime ?? currentTime) / oldDuration : 0;
      const startRatio = oldDuration > 0 ? start / oldDuration : 0;
      const endRatio = oldDuration > 0 ? end / oldDuration : 1;
      resumeAfterProcessRef.current = !!audio && !audio.paused;
      audio?.pause();
      setPlaying(false);
      setProcessing(true);
      setError('');

      try {
        // Yield once so the processing state can render before the CPU-heavy render.
        await new Promise(resolve => window.setTimeout(resolve, 30));
        const rendered = renderAudio(originalBufferRef.current!, speed, pitch);
        if (processId !== processIdRef.current) return;

        const nextUrl = URL.createObjectURL(encodeWav(rendered));
        const previousUrl = activeUrlRef.current;
        activeUrlRef.current = nextUrl;
        const nextDuration = rendered.duration;
        pendingSeekRef.current = Math.min(nextDuration, positionRatio * nextDuration);
        setDuration(nextDuration);
        setStart(startRatio * nextDuration);
        setEnd(Math.max(startRatio * nextDuration + 0.1, endRatio * nextDuration));
        setCurrentTime(pendingSeekRef.current);
        setAudioSource(nextUrl);
        if (previousUrl && previousUrl !== originalUrlRef.current) URL.revokeObjectURL(previousUrl);
      } catch (e) {
        if (processId === processIdRef.current) setError('Problema durante il cambio di velocità o intonazione. Riprova con un file più corto.');
      } finally {
        if (processId === processIdRef.current) setProcessing(false);
      }
    }, 350);

    return () => window.clearTimeout(timer);
  // duration/start/end/currentTime are intentionally read when the user changes processing controls.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speed, pitch, fileName]);

  const onLoadedMetadata = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (pendingSeekRef.current !== null) {
      audio.currentTime = pendingSeekRef.current;
      pendingSeekRef.current = null;
    }
    if (resumeAfterProcessRef.current) {
      resumeAfterProcessRef.current = false;
      audio.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
  };

  const updateMarker = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !waveformRef.current || !duration) return;
    const rect = waveformRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const time = ratio * duration;
    if (dragRef.current === 'start') setStart(Math.min(time, end - 0.08));
    if (dragRef.current === 'end') setEnd(Math.max(time, start + 0.08));
  };

  const beginMarkerDrag = (which: Exclude<DragHandle, null>, event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = which;
    waveformRef.current?.setPointerCapture(event.pointerId);
  };

  const handleWaveformPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragRef.current || !duration || processing) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const time = ratio * duration;
    if (audioRef.current) {
      audioRef.current.currentTime = time;
      setCurrentTime(time);
    }
  };

  const togglePlayback = async () => {
    const audio = audioRef.current;
    if (!audio || processing || !audioSource) return;
    if (!audio.paused) {
      audio.pause();
      setPlaying(false);
      return;
    }
    if (audio.currentTime < start || audio.currentTime >= end) audio.currentTime = start;
    try {
      await audio.play();
      setPlaying(true);
    } catch {
      setError('Il browser non è riuscito ad avviare la riproduzione.');
    }
  };

  const onTimeUpdate = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.currentTime >= end) {
      if (loop) {
        audio.currentTime = start;
        if (audio.paused) audio.play().catch(() => setPlaying(false));
      } else {
        audio.pause();
        audio.currentTime = start;
        setPlaying(false);
      }
    }
    setCurrentTime(audio.currentTime);
  };

  const resetRange = () => {
    setStart(0);
    setEnd(duration);
    if (audioRef.current) audioRef.current.currentTime = 0;
    setCurrentTime(0);
  };

  const startPct = duration ? (start / duration) * 100 : 0;
  const endPct = duration ? (end / duration) * 100 : 100;
  const playPct = duration ? (currentTime / duration) * 100 : 0;

  return (
    <main className="studio-shell">
      <header className="studio-header">
        <div className="brand-title" aria-label="ABCD method audio">
          <span className="letter-a">A</span><span className="letter-b">B</span><span className="letter-c">C</span><span className="letter-d">D</span>
          <span className="brand-subtitle">method:audio</span>
        </div>
        <p>Prodotto da <a href="https://batterista.online" target="_blank" rel="noreferrer">Batterista Online</a></p>
      </header>

      <section className="studio-card">
        {!fileName ? (
          <label className="upload-zone">
            <input type="file" accept="audio/*" onChange={event => loadFile(event.target.files?.[0])} />
            <span className="upload-symbol"><Upload size={23} /></span>
            <strong>Carica una canzone</strong>
            <span>Trascina qui il tuo file oppure selezionalo dal dispositivo</span>
            <span className="upload-cta">Scegli file</span>
            <small>Il file resta sul tuo dispositivo</small>
          </label>
        ) : (
          <>
            <div className="track-row">
              <div className="track-symbol"><Music2 size={20} /></div>
              <div className="track-meta">
                <strong title={fileName}>{fileName}</strong>
                <span>{processing ? 'Elaborazione audio…' : formatTime(duration)}</span>
              </div>
              <label className="change-track">
                <input type="file" accept="audio/*" onChange={event => loadFile(event.target.files?.[0])} />
                Cambia brano
              </label>
            </div>

            <div className="wave-heading">
              <div>
                <span className="section-kicker">SELEZIONE LOOP</span>
                <p>Trascina i due marcatori per scegliere il passaggio</p>
              </div>
              <button className="subtle-button" onClick={resetRange}><RotateCcw size={14} /> Tutto</button>
            </div>

            <div
              ref={waveformRef}
              className={`waveform ${processing ? 'waveform-disabled' : ''}`}
              onPointerDown={handleWaveformPointerDown}
              onPointerMove={updateMarker}
              onPointerUp={() => { dragRef.current = null; }}
              onPointerCancel={() => { dragRef.current = null; }}
            >
              <div className="wave-bars">
                {waveform.map((height, index) => {
                  const pct = (index / Math.max(1, waveform.length - 1)) * 100;
                  const selected = pct >= startPct && pct <= endPct;
                  return <i key={index} style={{ height: `${Math.max(5, height * 100)}%` }} className={selected ? 'wave-bar selected' : 'wave-bar'} />;
                })}
              </div>
              <div className="wave-dim" style={{ left: 0, width: `${startPct}%` }} />
              <div className="wave-dim" style={{ left: `${endPct}%`, right: 0 }} />
              <div className="loop-region" style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }} />
              <div className="playhead" style={{ left: `${playPct}%` }} />
              <button className="wave-marker marker-start" style={{ left: `${startPct}%` }} onPointerDown={event => beginMarkerDrag('start', event)} aria-label="Sposta inizio loop"><span>A</span></button>
              <button className="wave-marker marker-end" style={{ left: `${endPct}%` }} onPointerDown={event => beginMarkerDrag('end', event)} aria-label="Sposta fine loop"><span>B</span></button>
            </div>

            <div className="range-readout">
              <div><span>INIZIO A</span><strong>{formatTime(start)}</strong></div>
              <div className="range-line" />
              <div className="range-end"><span>FINE B</span><strong>{formatTime(end)}</strong></div>
            </div>

            <div className="transport-row">
              <button className="play-button" onClick={togglePlayback} disabled={processing}>
                {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
                {playing ? 'Pausa' : 'Riproduci'}
              </button>
              <button className={`loop-button ${loop ? 'active' : ''}`} onClick={() => setLoop(value => !value)} aria-pressed={loop}>
                <Repeat2 size={17} /> Loop {loop ? 'attivo' : 'disattivato'}
              </button>
            </div>

            <div className="control-section">
              <div className="control-label">
                <div><span className="section-kicker">VELOCITÀ</span><small>Rallenta o accelera senza cambiare intonazione</small></div>
                <strong>{Math.round(speed * 100)}<small>%</small></strong>
              </div>
              <input className="studio-slider speed-slider" type="range" min="0.5" max="1.5" step="0.01" value={speed} onChange={event => setSpeed(Number(event.target.value))} disabled={processing} />
              <div className="slider-foot"><span>50%</span><button onClick={() => setSpeed(1)} disabled={processing}>Velocità originale</button><span>150%</span></div>
            </div>

            <div className="pitch-toggle-row">
              <button className="pitch-toggle" onClick={() => setShowPitch(value => !value)} aria-expanded={showPitch}>
                <SlidersHorizontal size={15} /> Intonazione <span>{showPitch ? '−' : '+'}</span>
              </button>
              {showPitch && <div className="pitch-control">
                <div className="control-label"><div><span className="section-kicker">PITCH</span><small>Regola l'intonazione indipendentemente dalla velocità</small></div><strong>{pitch > 0 ? '+' : ''}{pitch}<small> st</small></strong></div>
                <input className="studio-slider pitch-slider" type="range" min="-12" max="12" step="1" value={pitch} onChange={event => setPitch(Number(event.target.value))} disabled={processing} />
                <div className="slider-foot"><span>−12</span><button onClick={() => setPitch(0)} disabled={processing}>Originale</button><span>+12</span></div>
              </div>}
            </div>

            {processing && <div className="processing-note"><span className="processing-dot" /> Sto preparando l'audio con la nuova impostazione…</div>}
            {error && <p className="error-note">{error}</p>}
            <audio ref={audioRef} src={audioSource || undefined} onLoadedMetadata={onLoadedMetadata} onTimeUpdate={onTimeUpdate} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
          </>
        )}
      </section>

      <footer className="studio-footer">ABCD method:audio <span>·</span> uno strumento gratuito di <a href="https://batterista.online" target="_blank" rel="noreferrer">Batterista Online</a></footer>
    </main>
  );
}
