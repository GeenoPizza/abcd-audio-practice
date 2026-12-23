import { useEffect, useRef, useState } from 'react';
// Vercel production deployment trigger: navigation fix is already in this file.
import { Pause, Play, Upload, RotateCcw, Music2, Repeat2, Download } from 'lucide-react';
// @ts-ignore
import { SoundTouch, SimpleFilter } from 'soundtouchjs';
import './App.css';

type DragHandle = 'start' | 'end' | null;
type LameWindow = Window & { lamejs?: any };
const LOGO_URL = 'https://d1yei2z3i6k35z.cloudfront.net/11429636/698daa5c1a7f6_BO_logo_2022_transp.png';

const formatTime = (value: number) => {
  if (!Number.isFinite(value) || value < 0) value = 0;
  const minutes = Math.floor(value / 60);
  const seconds = Math.floor(value % 60);
  const tenths = Math.floor((value % 1) * 10);
  return minutes + ':' + String(seconds).padStart(2, '0') + '.' + tenths;
};

function makeWaveform(buffer: AudioBuffer, bars = 260) {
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
  return values.map(value => peak > 0 ? Math.max(0.045, value / peak) : 0.045);
}

function createSoundTouchFilter(buffer: AudioBuffer, startSeconds: number, endSeconds: number, tempo: number, pitch: number, shouldLoop: boolean, playFromSeconds = startSeconds) {
  const channels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const firstFrame = Math.max(0, Math.floor(startSeconds * sampleRate));
  const lastFrame = Math.min(buffer.length, Math.floor(endSeconds * sampleRate));
  const segmentFrames = Math.max(1, lastFrame - firstFrame);
  const initialFrame = Math.max(0, Math.min(segmentFrames - 1, Math.floor(playFromSeconds * sampleRate) - firstFrame));
  const soundtouch = new SoundTouch();
  soundtouch.tempo = tempo;
  soundtouch.pitch = Math.pow(2, pitch / 12);
  const channelData = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
  const source = {
    extract(target: Float32Array, requestedFrames: number, position: number) {
      let written = 0;
      for (let frame = 0; frame < requestedFrames; frame++) {
        let relativeFrame = initialFrame + position + frame;
        if (shouldLoop) relativeFrame %= segmentFrames;
        else if (relativeFrame >= segmentFrames) break;
        const absoluteFrame = firstFrame + relativeFrame;
        for (let channel = 0; channel < channels; channel++) {
          target[frame * channels + channel] = channelData[channel][absoluteFrame] || 0;
        }
        written++;
      }
      return written;
    },
  };
  return { soundtouch, filter: new SimpleFilter(source, soundtouch), channels };
}

function renderSelection(buffer: AudioBuffer, start: number, end: number, tempo: number, pitch: number) {
  const setup = createSoundTouchFilter(buffer, start, end, tempo, pitch, false);
  const chunks: Float32Array[] = [];
  const chunkFrames = 4096;
  let totalFrames = 0;
  let guard = 0;
  while (guard++ < 200000) {
    const chunk = new Float32Array(chunkFrames * setup.channels);
    const extracted = setup.filter.extract(chunk, chunkFrames);
    if (!extracted) break;
    chunks.push(chunk.slice(0, extracted * setup.channels));
    totalFrames += extracted;
  }
  if (!totalFrames) throw new Error('Il loop selezionato è vuoto.');
  const output = new AudioBuffer({ numberOfChannels: setup.channels, length: totalFrames, sampleRate: buffer.sampleRate });
  let offset = 0;
  for (const chunk of chunks) {
    const frames = chunk.length / setup.channels;
    for (let channel = 0; channel < setup.channels; channel++) {
      const target = output.getChannelData(channel);
      for (let frame = 0; frame < frames; frame++) target[offset + frame] = chunk[frame * setup.channels + channel];
    }
    offset += frames;
  }
  return output;
}

function loadMp3Encoder() {
  return new Promise<any>((resolve, reject) => {
    const win = window as LameWindow;
    if (win.lamejs && win.lamejs.Mp3Encoder) { resolve(win.lamejs); return; }
    const existing = document.querySelector<HTMLScriptElement>('script[data-inloop-lame]');
    if (existing) {
      existing.addEventListener('load', () => resolve(win.lamejs));
      existing.addEventListener('error', () => reject(new Error('Non riesco a caricare il codificatore MP3.')));
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/lamejs@1.2.1/lame.min.js';
    script.async = true;
    script.dataset.inloopLame = 'true';
    script.onload = () => win.lamejs && win.lamejs.Mp3Encoder ? resolve(win.lamejs) : reject(new Error('Codificatore MP3 non disponibile.'));
    script.onerror = () => reject(new Error('Non riesco a caricare il codificatore MP3.'));
    document.head.appendChild(script);
  });
}

async function encodeMp3(buffer: AudioBuffer) {
  const lamejs = await loadMp3Encoder();
  const channels = Math.min(2, buffer.numberOfChannels);
  const encoder = new lamejs.Mp3Encoder(channels, buffer.sampleRate, 192);
  const left = buffer.getChannelData(0);
  const right = channels === 2 ? buffer.getChannelData(1) : null;
  const mp3Chunks: Uint8Array[] = [];
  for (let offset = 0; offset < buffer.length; offset += 1152) {
    const length = Math.min(1152, buffer.length - offset);
    const left16 = new Int16Array(length);
    const right16 = right ? new Int16Array(length) : null;
    for (let i = 0; i < length; i++) {
      const l = Math.max(-1, Math.min(1, left[offset + i]));
      left16[i] = l < 0 ? l * 32768 : l * 32767;
      if (right && right16) {
        const r = Math.max(-1, Math.min(1, right[offset + i]));
        right16[i] = r < 0 ? r * 32768 : r * 32767;
      }
    }
    const encoded = right16 ? encoder.encodeBuffer(left16, right16) : encoder.encodeBuffer(left16);
    if (encoded.length) mp3Chunks.push(new Uint8Array(encoded));
  }
  const last = encoder.flush();
  if (last.length) mp3Chunks.push(new Uint8Array(last));
  return new Blob(mp3Chunks, { type: 'audio/mpeg' });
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
  const [termsAccepted, setTermsAccepted] = useState(() => {
    try { return localStorage.getItem('bo_tools_terms_v1') === 'accepted'; }
    catch { return false; }
  });


  const bufferRef = useRef<AudioBuffer | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const filterRef = useRef<any>(null);
  const soundTouchRef = useRef<any>(null);
  const waveformRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragHandle>(null);
  const playingRef = useRef(false);
  const loopRef = useRef(true);
  const startRef = useRef(0);
  const endRef = useRef(0);
  const speedRef = useRef(1);
  const pitchRef = useRef(0);
  const baseOffsetRef = useRef(0);
  const startedAtRef = useRef(0);

  const currentOffset = () => {
    if (!playingRef.current || !contextRef.current) return baseOffsetRef.current;
    const elapsed = Math.max(0, contextRef.current.currentTime - startedAtRef.current) * speedRef.current;
    const length = Math.max(0.001, endRef.current - startRef.current);
    return loopRef.current
      ? startRef.current + ((baseOffsetRef.current - startRef.current + elapsed) % length)
      : Math.min(endRef.current, baseOffsetRef.current + elapsed);
  };

  const stopPlayback = () => {
    playingRef.current = false;
    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try { processorRef.current.disconnect(); } catch { /* already disconnected */ }
      processorRef.current = null;
    }
    filterRef.current = null;
    soundTouchRef.current = null;
    setPlaying(false);
  };

  const startPlayback = async (offset = startRef.current) => {
    const buffer = bufferRef.current;
    if (!buffer) return;
    let context = contextRef.current;
    if (!context || context.state === 'closed') {
      context = new AudioContext();
      contextRef.current = context;
    }
    await context.resume();
    stopPlayback();
    const safeOffset = Math.max(startRef.current, Math.min(offset, endRef.current - 0.02));
    const setup = createSoundTouchFilter(buffer, startRef.current, endRef.current, speedRef.current, pitchRef.current, loopRef.current, safeOffset);
    const processor = context.createScriptProcessor(4096, 0, setup.channels);
    filterRef.current = setup.filter;
    soundTouchRef.current = setup.soundtouch;
    processorRef.current = processor;
    processor.onaudioprocess = event => {
      const output = event.outputBuffer;
      const frameCount = output.length;
      const interleaved = new Float32Array(frameCount * setup.channels);
      const extracted = setup.filter.extract(interleaved, frameCount);
      for (let channel = 0; channel < setup.channels; channel++) {
        const channelData = output.getChannelData(channel);
        for (let frame = 0; frame < frameCount; frame++) {
          channelData[frame] = frame < extracted ? interleaved[frame * setup.channels + channel] : 0;
        }
      }
      if (!loopRef.current && extracted === 0) {
        window.setTimeout(() => {
          baseOffsetRef.current = endRef.current;
          stopPlayback();
          setCurrentTime(endRef.current);
        }, 0);
      }
    };
    processor.connect(context.destination);
    baseOffsetRef.current = safeOffset;
    startedAtRef.current = context.currentTime;
    playingRef.current = true;
    setCurrentTime(safeOffset);
    setPlaying(true);
  };

  useEffect(() => {
    const onSpacebar = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      event.preventDefault();
      void togglePlayback();
    };
    window.addEventListener('keydown', onSpacebar);
    return () => window.removeEventListener('keydown', onSpacebar);
  });

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (playingRef.current) setCurrentTime(currentOffset());
    }, 80);
    return () => window.clearInterval(timer);
  });

  useEffect(() => {
    startRef.current = start;
    endRef.current = end;
    loopRef.current = loop;
  }, [start, end, loop]);

  useEffect(() => {
    speedRef.current = speed;
    if (soundTouchRef.current) soundTouchRef.current.tempo = speed;
  }, [speed]);

  useEffect(() => {
    pitchRef.current = pitch;
    if (soundTouchRef.current) soundTouchRef.current.pitch = Math.pow(2, pitch / 12);
  }, [pitch]);

  useEffect(() => () => {
    stopPlayback();
    if (contextRef.current && contextRef.current.state !== 'closed') void contextRef.current.close();
  }, []);

  const loadFile = async (selected?: File) => {
    if (!selected) return;
    if (!selected.type.startsWith('audio/')) { setError('Scegli un file audio valido.'); return; }
    setLoading(true);
    setError('');
    stopPlayback();
    try {
      if (contextRef.current && contextRef.current.state !== 'closed') await contextRef.current.close();
      const context = new AudioContext();
      contextRef.current = context;
      const decoded = await context.decodeAudioData(await selected.arrayBuffer());
      bufferRef.current = decoded;
      setFileName(selected.name);
      setWaveform(makeWaveform(decoded, Math.min(260, Math.max(90, Math.round(window.innerWidth * 0.3)))));
      setDuration(decoded.duration);
      setStart(0);
      setEnd(decoded.duration);
      setCurrentTime(0);
      setSpeed(1);
      setPitch(0);
      setLoop(true);
      baseOffsetRef.current = 0;
      setLoading(false);
    } catch {
      setError('Non riesco a leggere questo file. Prova con un MP3 o WAV.');
      setLoading(false);
    }
  };

  const togglePlayback = async () => {
    if (!bufferRef.current || loading) return;
    if (playingRef.current) {
      baseOffsetRef.current = currentOffset();
      stopPlayback();
      setCurrentTime(baseOffsetRef.current);
    } else {
      await startPlayback(currentTime < start || currentTime >= end ? start : currentTime);
    }
  };

  const updateMarker = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || !waveformRef.current || !duration) return;
    const overlay = waveformRef.current.querySelector('.wave-overlay');
    if (!overlay) return;
    const rect = overlay.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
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
    const overlay = event.currentTarget.querySelector('.wave-overlay');
    if (!overlay) return;
    const rect = overlay.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
    const time = ratio * duration;
    if (playingRef.current) void startPlayback(time);
    else { baseOffsetRef.current = time; setCurrentTime(time); }
  };

  const resetRange = () => {
    setStart(0);
    setEnd(duration);
    baseOffsetRef.current = 0;
    setCurrentTime(0);
    if (playingRef.current) void startPlayback(0);
  };

  const changeSpeed = (value: number) => {
    const offset = currentOffset();
    baseOffsetRef.current = offset;
    startedAtRef.current = contextRef.current?.currentTime ?? 0;
    speedRef.current = value;
    if (soundTouchRef.current) soundTouchRef.current.tempo = value;
    setSpeed(value);
  };

  const changePitch = (value: number) => {
    pitchRef.current = value;
    if (soundTouchRef.current) soundTouchRef.current.pitch = Math.pow(2, value / 12);
    setPitch(value);
  };

  const changeLoop = () => {
    const offset = currentOffset();
    const next = !loopRef.current;
    loopRef.current = next;
    setLoop(next);
    if (playingRef.current) void startPlayback(offset);
  };

  const downloadLoop = async () => {
    const buffer = bufferRef.current;
    if (!buffer || exporting) return;
    setExporting(true);
    setError('');
    try {
      const rendered = renderSelection(buffer, start, end, speed, pitch);
      const mp3 = await encodeMp3(rendered);
      const blobUrl = URL.createObjectURL(mp3);
      const anchor = document.createElement('a');
      const cleanName = fileName.replace(/\.[^.]+$/, '').replace(/[^\w\-]+/g, '-');
      anchor.href = blobUrl;
      anchor.download = 'inLoop-' + (cleanName || 'loop') + '.mp3';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 30000);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Non riesco a creare il file MP3.');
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
        <a className="brand-lockup" href="https://www.batterista.online/" aria-label="Batterista Online">
          <img src={LOGO_URL} alt="Batterista Online" />
          <span><span className="brand-in">in</span><span className="brand-loop">Loop</span></span>
        </a>
        

      </header>
      <section className="studio-card">
        {!fileName ? (
          <label className="upload-zone upload-zone-compact">
            <input type="file" accept="audio/*" disabled={loading} onChange={event => loadFile(event.target.files?.[0])} />
            <span className="upload-symbol"><Upload size={25} /></span>
            <strong>{loading ? 'Caricamento del brano…' : 'Carica una canzone'}</strong>
            <span>Seleziona un file audio dal tuo dispositivo</span>
          </label>
        ) : (
          <div className="track-row">
            <div className="track-symbol"><Music2 size={21} /></div>
            <div className="track-meta"><strong title={fileName}>{fileName}</strong><span>{formatTime(duration)}</span></div>
            <label className="change-track"><input type="file" accept="audio/*" onChange={event => loadFile(event.target.files?.[0])} />Cambia brano</label>
          </div>
        )}
            <div className="wave-heading">
              <span className="section-kicker">SELEZIONA IL LOOP</span>
              <button className="subtle-button" onClick={resetRange} disabled={!fileName || loading}><RotateCcw size={15} /> Tutto il brano</button>
            </div>
            <div
              ref={waveformRef}
              className={'waveform' + (!fileName ? ' waveform-empty' : '')}
              onPointerDown={fileName ? handleWaveformPointerDown : undefined}
              onPointerMove={fileName ? updateMarker : undefined}
              onPointerUp={() => { dragRef.current = null; }}
              onPointerCancel={() => { dragRef.current = null; }}
              onLostPointerCapture={() => { dragRef.current = null; }}
            >
              <div className="wave-bars">
                {waveform.length ? waveform.map((height, index) => {
                  const pct = ((index + 0.5) / waveform.length) * 100;
                  const selected = pct >= startPct && pct <= endPct;
                  return <i key={index} style={{ height: Math.max(6, height * 100) + '%', animationDelay: (index * -0.055) + 's' }} className={selected ? 'wave-bar selected' : 'wave-bar'} />;
                }) : <span className="wave-empty-label">La forma d’onda apparirà qui</span>}
              </div>
              <div className="wave-overlay">
                <div className="wave-dim" style={{ left: 0, width: startPct + '%' }} />
                <div className="wave-dim" style={{ left: endPct + '%', right: 0 }} />
                <div className="loop-region" style={{ left: startPct + '%', width: Math.max(0, endPct - startPct) + '%' }} />
                <div className="playhead" style={{ left: playPct + '%' }} />
                <button disabled={!fileName || loading} className="wave-marker marker-start" style={{ left: startPct + '%' }} onPointerDown={event => beginMarkerDrag('start', event)} aria-label="Sposta inizio loop"><span>A</span></button>
                <button disabled={!fileName || loading} className="wave-marker marker-end" style={{ left: endPct + '%' }} onPointerDown={event => beginMarkerDrag('end', event)} aria-label="Sposta fine loop"><span>B</span></button>
              </div>
            </div>
            <div className="range-readout">
              <div><span>A · INIZIO</span><strong>{formatTime(start)}</strong></div>
              <div className="range-line" />
              <div className="range-end"><span>B · FINE</span><strong>{formatTime(end)}</strong></div>
            </div>
            <div className="transport-row">
              <button className="play-button" onClick={togglePlayback} disabled={!fileName || loading}>
                {playing ? <Pause size={21} fill="currentColor" /> : <Play size={21} fill="currentColor" />}
                {playing ? 'Pausa' : 'Riproduci'}
              </button>
              <button className={'loop-button ' + (loop ? 'active' : '')} onClick={changeLoop} aria-pressed={loop} disabled={!fileName || loading}>
                <Repeat2 size={18} /> {loop ? 'Loop attivo' : 'Loop disattivato'}
              </button>
            </div>
            <div className="audio-controls">
              <div className="control-card">
                <div className="control-label"><span>Velocità</span><strong>{Math.round(speed * 100)}%</strong></div>
                <input aria-label="Velocità" className="studio-slider speed-slider" type="range" min="0.5" max="1.5" step="0.01" value={speed} disabled={!fileName || loading} onChange={event => changeSpeed(Number(event.target.value))} />
                <div className="slider-foot"><span>50%</span><button disabled={!fileName || loading} onClick={() => changeSpeed(1)}>Originale</button><span>150%</span></div>
              </div>
              <div className="control-card">
                <div className="control-label"><span>Pitch</span><strong>{pitch > 0 ? '+' : ''}{pitch} st</strong></div>
                <input aria-label="Pitch" className="studio-slider pitch-slider" type="range" min="-12" max="12" step="1" value={pitch} disabled={!fileName || loading} onChange={event => changePitch(Number(event.target.value))} />
                <div className="slider-foot"><span>−12</span><button disabled={!fileName || loading} onClick={() => changePitch(0)}>Originale</button><span>+12</span></div>
              </div>
            </div>
            <button className="download-button" onClick={downloadLoop} disabled={!fileName || loading || exporting}>
              <Download size={19} /> {exporting ? 'Creo il file MP3…' : 'Scarica Loop'}
            </button>
            {error && <p className="error-note">{error}</p>}
      </section>
      <footer className="studio-footer">inLoop - uno strumento gratuito prodotto da <a href="https://www.batterista.online" target="_blank" rel="noreferrer">Batterista Online</a><br /><a className="bo-tools-back" href="https://www.batterista.online/tools" target="_top" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", margin: "12px auto 0", padding: "10px 18px", border: "1px solid rgba(53,224,193,.5)", borderRadius: "12px", background: "linear-gradient(135deg, rgba(53,224,193,.2), rgba(73,168,255,.13))", color: "#c8fff3", textDecoration: "none", fontSize: "13px", fontWeight: 750, letterSpacing: ".01em", boxShadow: "0 4px 16px rgba(0,0,0,.2)" }}>← Torna ai Tools</a></footer>
      {loading && fileName && <p className="status-note">Caricamento del brano…</p>}

      {!termsAccepted && (
        <div role="dialog" aria-modal="true" aria-labelledby="bo-terms-title" style={{ position: 'fixed', inset: 0, zIndex: 2147483000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, background: 'rgba(3,7,12,.82)', backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)', fontFamily: 'Inter, system-ui, -apple-system, Segoe UI, sans-serif' }}>
          <div style={{ width: 'min(100%, 440px)', padding: '25px 22px 21px', border: '1px solid rgba(92,218,199,.28)', borderRadius: 20, background: 'linear-gradient(155deg,#17232b 0%,#10161d 72%)', boxShadow: '0 24px 90px rgba(0,0,0,.55)', color: '#edf4f4' }}>
            <p style={{ margin: '0 0 10px', color: '#55dfc5', fontSize: 10, fontWeight: 800, letterSpacing: '.16em', textTransform: 'uppercase' }}>Batterista Online · Condizioni d'uso</p>
            <h2 id="bo-terms-title" style={{ margin: '0 0 12px', color: '#fff', fontSize: 26, lineHeight: 1.12, fontWeight: 800, letterSpacing: '-.035em' }}>Prima di iniziare</h2>
            <p style={{ margin: '0 0 15px', color: '#c5d0d2', fontSize: 14, lineHeight: 1.55 }}>Utilizzando inLoop accetti i Termini di utilizzo di Batterista Online. In sintesi:</p>
            <ul style={{ margin: '0 0 17px', paddingLeft: 19, color: '#dce5e6', fontSize: 13, lineHeight: 1.55 }}>
              <li style={{ margin: '7px 0' }}>Usa solo contenuti che hai creato o per i quali possiedi le autorizzazioni necessarie.</li>
              <li style={{ margin: '7px 0' }}>Se carichi o inserisci materiali di terzi, sei responsabile dei relativi diritti e del loro utilizzo.</li>
              <li style={{ margin: '7px 0' }}>Non utilizzare lo strumento per violare diritti d'autore o altri diritti di terzi.</li>
            </ul>
            <p style={{ margin: '0 0 10px', color: '#8f9fa3', fontSize: 11, lineHeight: 1.45 }}>La tua accettazione viene salvata su questo browser e non ti verrà richiesta a ogni visita.</p>
            <p style={{ margin: '0 0 17px', fontSize: 12, lineHeight: 1.4 }}><a href="https://www.batterista.online/tools#bo-open-terms" target="_blank" rel="noreferrer" style={{ color: '#55dfc5', textDecoration: 'underline', textUnderlineOffset: 3 }}>Leggi tutti i Termini e Condizioni</a></p>
            <button type="button" onClick={() => { try { localStorage.setItem('bo_tools_terms_v1', 'accepted'); } catch {} setTermsAccepted(true); }} style={{ display: 'block', width: '100%', minHeight: 48, border: 0, borderRadius: 12, background: 'linear-gradient(100deg,#35e0c1,#49a8ff)', color: '#071414', fontSize: 13, fontWeight: 800, letterSpacing: '.07em', cursor: 'pointer' }}>ACCETTO E CONTINUA</button>
          </div>
        </div>
      )}

    </main>
  );
}
