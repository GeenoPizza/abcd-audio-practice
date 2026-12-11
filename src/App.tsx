import { useEffect, useRef, useState } from 'react';
import { Download, Music2, Pause, Play, Repeat2, RotateCcw, Upload } from 'lucide-react';
import { SoundTouchNode, processOffline } from '@soundtouchjs/audio-worklet';
import processorUrl from '@soundtouchjs/audio-worklet/processor?url';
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

function waveColor(index: number, total: number) {
  const stops = [
    { at: 0, color: [136, 167, 208] },
    { at: 0.34, color: [194, 182, 138] },
    { at: 0.67, color: [217, 168, 138] },
    { at: 1, color: [138, 183, 170] },
  ];
  const position = total > 1 ? index / (total - 1) : 0;
  const next = stops.findIndex(stop => stop.at >= position);
  const right = stops[Math.max(1, next)];
  const left = stops[Math.max(0, next - 1)];
  const amount = (position - left.at) / (right.at - left.at || 1);
  const rgb = left.color.map((value, channel) => Math.round(value + (right.color[channel] - value) * amount));
  return `rgb(${rgb.join(',')})`;
}

function encodeWav(buffer: AudioBuffer) {
  const channels = buffer.numberOfChannels;
  const frames = buffer.length;
  const blockAlign = channels * 2;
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

export default function App() {
  const [fileName, setFileName] = useState('');
  const [waveform, setWaveform] = useState<number[]>([]);
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [pitch, setPitch] = useState(0);
  const [loop, setLoop] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');

  const audioRef = useRef<HTMLAudioElement>(null);
  const waveformRef = useRef<HTMLDivElement>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const soundTouchRef = useRef<SoundTouchNode | null>(null);
  const sourceBufferRef = useRef<AudioBuffer | null>(null);
  const objectUrlRef = useRef('');
  const dragRef = useRef<DragHandle>(null);
  const workletReadyRef = useRef(false);

  useEffect(() => () => {
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    audioContextRef.current?.close();
  }, []);

  const ensureAudioEngine = async () => {
    if (!audioRef.current) throw new Error('Player audio non disponibile.');
    let context = audioContextRef.current;
    if (!context) {
      context = new AudioContext();
      audioContextRef.current = context;
    }
    if (!workletReadyRef.current) {
      await SoundTouchNode.register(context, processorUrl);
      workletReadyRef.current = true;
    }
    if (!mediaSourceRef.current) {
      const source = context.createMediaElementSource(audioRef.current);
      const processor = new SoundTouchNode({ context });
      source.connect(processor);
      processor.connect(context.destination);
      mediaSourceRef.current = source;
      soundTouchRef.current = processor;
      audioRef.current.preservesPitch = false;
    }
    return context;
  };

  const applyAudioSettings = (nextSpeed: number, nextPitch: number) => {
    const audio = audioRef.current;
    const processor = soundTouchRef.current;
    if (audio) audio.playbackRate = nextSpeed;
    if (processor) {
      processor.playbackRate.value = nextSpeed;
      processor.pitchSemitones.value = nextPitch;
    }
  };

  useEffect(() => {
    applyAudioSettings(speed, pitch);
  }, [speed, pitch]);

  const loadFile = async (selected?: File) => {
    if (!selected) return;
    if (!selected.type.startsWith('audio/')) {
      setError('Scegli un file audio valido.');
      return;
    }
    setLoading(true);
    setError('');
    setPlaying(false);
    try {
      const context = await ensureAudioEngine();
      const decoded = await context.decodeAudioData(await selected.arrayBuffer());
      const nextUrl = URL.createObjectURL(selected);
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = nextUrl;
      sourceBufferRef.current = decoded;
      setFileName(selected.name);
      setWaveform(makeWaveform(decoded));
      setDuration(decoded.duration);
      setStart(0);
      setEnd(decoded.duration);
      setCurrentTime(0);
      setSpeed(1);
      setPitch(0);
      setLoop(true);
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.currentTime = 0;
      }
      applyAudioSettings(1, 0);
      setAudioSource(nextUrl);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Non riesco a leggere questo file. Prova con MP3 o WAV.');
    } finally {
      setLoading(false);
    }
  };

  const [audioSource, setAudioSource] = useState('');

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
    if (dragRef.current || !duration) return;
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
    if (!audio || !audioSource) return;
    if (!audio.paused) {
      audio.pause();
      setPlaying(false);
      return;
    }
    try {
      const context = await ensureAudioEngine();
      if (context.state === 'suspended') await context.resume();
      if (audio.currentTime < start || audio.currentTime >= end) audio.currentTime = start;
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
        if (!audio.paused) audio.play().catch(() => setPlaying(false));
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

  const downloadPassage = async () => {
    const source = sourceBufferRef.current;
    if (!source || exporting) return;
    setExporting(true);
    setError('');
    try {
      const firstFrame = Math.max(0, Math.floor(start * source.sampleRate));
      const lastFrame = Math.min(source.length, Math.ceil(end * source.sampleRate));
      const frameCount = Math.max(1, lastFrame - firstFrame);
      const segment = new AudioBuffer({
        numberOfChannels: source.numberOfChannels,
        length: frameCount,
        sampleRate: source.sampleRate,
      });
      for (let channel = 0; channel < source.numberOfChannels; channel++) {
        segment.copyToChannel(source.getChannelData(channel).slice(firstFrame, lastFrame), channel);
      }
      const processed = await processOffline({
        input: segment,
        processorUrl,
        playbackRate: speed,
        pitchSemitones: pitch,
      });
      const blob = encodeWav(processed);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const baseName = fileName.replace(/\.[^.]+$/, '') || 'passaggio';
      anchor.href = url;
      anchor.download = `${baseName}-looplab.wav`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
      setError(e instanceof Error ? `Esportazione non riuscita: ${e.message}` : 'Esportazione non riuscita. Riprova.');
    } finally {
      setExporting(false);
    }
  };

  const startPct = duration ? (start / duration) * 100 : 0;
  const endPct = duration ? (end / duration) * 100 : 100;
  const playPct = duration ? (currentTime / duration) * 100 : 0;

  return (
    <main className="studio-shell">
      <header className="studio-header">
        <div className="brand-title" aria-label="LoopLab">
          <span className="brand-loop">Loop</span><span className="brand-lab">Lab</span>
        </div>
        <p>Il tuo spazio per studiare ogni passaggio · <a href="https://batterista.online" target="_blank" rel="noreferrer">Batterista Online</a></p>
      </header>

      <section className="studio-card">
        {!fileName ? (
          <label className="upload-zone">
            <input type="file" accept="audio/*" onChange={event => loadFile(event.target.files?.[0])} />
            <span className="upload-symbol"><Upload size={23} /></span>
            <strong>{loading ? 'Caricamento…' : 'Carica una canzone'}</strong>
            <span>Seleziona un file audio dal tuo dispositivo</span>
            <span className="upload-cta">Scegli file</span>
            <small>Il file resta sul tuo dispositivo</small>
          </label>
        ) : (
          <>
            <div className="track-row">
              <div className="track-symbol"><Music2 size={20} /></div>
              <div className="track-meta">
                <strong title={fileName}>{fileName}</strong>
                <span>{formatTime(duration)}</span>
              </div>
              <label className="change-track">
                <input type="file" accept="audio/*" onChange={event => loadFile(event.target.files?.[0])} />
                Cambia brano
              </label>
            </div>

            <div className="wave-heading">
              <div>
                <span className="section-kicker">IL TUO PASSAGGIO</span>
                <p>Sposta A e B per delimitare la sezione da ripetere</p>
              </div>
              <button className="subtle-button" onClick={resetRange}><RotateCcw size={14} /> Tutto</button>
            </div>

            <div
              ref={waveformRef}
              className="waveform"
              onPointerDown={handleWaveformPointerDown}
              onPointerMove={updateMarker}
              onPointerUp={() => { dragRef.current = null; }}
              onPointerCancel={() => { dragRef.current = null; }}
            >
              <div className="wave-track">
                <div className="wave-bars">
                  {waveform.map((height, index) => (
                    <i key={index} style={{ height: `${Math.max(5, height * 100)}%`, backgroundColor: waveColor(index, waveform.length) }} className="wave-bar" />
                  ))}
                </div>
                <div className="wave-dim" style={{ left: 0, width: `${startPct}%` }} />
                <div className="wave-dim" style={{ left: `${endPct}%`, right: 0 }} />
                <div className="loop-region" style={{ left: `${startPct}%`, width: `${Math.max(0, endPct - startPct)}%` }} />
                <div className="playhead" style={{ left: `${playPct}%` }} />
                <button className="wave-marker marker-start" style={{ left: `${startPct}%` }} onPointerDown={event => beginMarkerDrag('start', event)} aria-label="Sposta inizio A"><span>A</span></button>
                <button className="wave-marker marker-end" style={{ left: `${endPct}%` }} onPointerDown={event => beginMarkerDrag('end', event)} aria-label="Sposta fine B"><span>B</span></button>
              </div>
            </div>

            <div className="range-readout">
              <div><span>INIZIO A</span><strong>{formatTime(start)}</strong></div>
              <div className="range-line" />
              <div className="range-end"><span>FINE B</span><strong>{formatTime(end)}</strong></div>
            </div>

            <div className="transport-row">
              <button className="play-button" onClick={togglePlayback}>
                {playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
                {playing ? 'Pausa' : 'Riproduci'}
              </button>
              <button className={`loop-button ${loop ? 'active' : ''}`} onClick={() => setLoop(value => !value)} aria-pressed={loop}>
                <Repeat2 size={17} /> Loop {loop ? 'attivo' : 'disattivato'}
              </button>
            </div>

            <div className="adjustments">
              <section className="adjustment-card">
                <div className="control-label">
                  <div><span className="section-kicker">VELOCITÀ</span><small>Più lento o più veloce</small></div>
                  <strong>{Math.round(speed * 100)}<small>%</small></strong>
                </div>
                <input className="studio-slider speed-slider" type="range" min="0.5" max="1.5" step="0.01" value={speed} onChange={event => setSpeed(Number(event.target.value))} />
                <div className="slider-foot"><span>50%</span><button onClick={() => setSpeed(1)}>Originale</button><span>150%</span></div>
              </section>
              <section className="adjustment-card">
                <div className="control-label">
                  <div><span className="section-kicker">INTONAZIONE</span><small>Alza o abbassa la tonalità</small></div>
                  <strong className="pitch-value">{pitch > 0 ? '+' : ''}{pitch}<small> st</small></strong>
                </div>
                <input className="studio-slider pitch-slider" type="range" min="-12" max="12" step="1" value={pitch} onChange={event => setPitch(Number(event.target.value))} />
                <div className="slider-foot"><span>−12</span><button onClick={() => setPitch(0)}>Originale</button><span>+12</span></div>
              </section>
            </div>

            <div className="export-row">
              <div><strong>Ti serve questo passaggio?</strong><span>Scaricalo con velocità e intonazione applicate.</span></div>
              <button className="download-button" onClick={downloadPassage} disabled={exporting}>
                <Download size={16} /> {exporting ? 'Esportazione…' : 'Scarica passaggio'}
              </button>
            </div>
            {error && <p className="error-note">{error}</p>}
          </>
        )}
        <audio ref={audioRef} src={audioSource || undefined} onTimeUpdate={onTimeUpdate} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
      </section>

      <footer className="studio-footer">LoopLab <span>·</span> uno strumento gratuito di <a href="https://batterista.online" target="_blank" rel="noreferrer">Batterista Online</a></footer>
    </main>
  );
}
