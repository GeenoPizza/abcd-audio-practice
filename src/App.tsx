import { useEffect, useRef, useState } from 'react';
import * as Tone from 'tone';
import './App.css';

export default function App() {
  const [file, setFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState('');
  const [duration, setDuration] = useState(0);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [pitch, setPitch] = useState(0);
  const [loop, setLoop] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const playerRef = useRef<Tone.Player | null>(null);
  const pitchRef = useRef<Tone.PitchShift | null>(null);
  const stopTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!audioUrl) return;

    setLoading(true);
    const pitchShift = new Tone.PitchShift({ pitch: 0 }).toDestination();
    const player = new Tone.Player({
      url: audioUrl,
      loop: true,
      onload: () => {
        const length = player.buffer.duration;
        setDuration(length);
        setStart(0);
        setEnd(Math.min(20, length));
        setLoading(false);
      },
    });

    player.connect(pitchShift);
    playerRef.current = player;
    pitchRef.current = pitchShift;

    return () => {
      if (stopTimerRef.current !== null) window.clearTimeout(stopTimerRef.current);
      player.stop();
      player.dispose();
      pitchShift.dispose();
      URL.revokeObjectURL(audioUrl);
      playerRef.current = null;
      pitchRef.current = null;
    };
  }, [audioUrl]);

  useEffect(() => {
    if (playerRef.current) {
      playerRef.current.playbackRate = speed;
      playerRef.current.loop = loop;
      playerRef.current.loopStart = start;
      playerRef.current.loopEnd = Math.max(start + 0.1, end);
    }
    if (pitchRef.current) pitchRef.current.pitch = pitch - (12 * Math.log2(speed));
  }, [speed, pitch, loop, start, end]);

  useEffect(() => {
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    if (playing && !loop) {
      stopTimerRef.current = window.setTimeout(() => {
        playerRef.current?.stop();
        setPlaying(false);
      }, Math.max(100, ((end - start) / speed) * 1000));
    }
    return () => {
      if (stopTimerRef.current !== null) window.clearTimeout(stopTimerRef.current);
    };
  }, [playing, loop, start, end, speed]);

  const loadFile = (selected: File | undefined) => {
    if (!selected) return;
    if (!selected.type.startsWith('audio/')) {
      alert('Seleziona un file audio valido.');
      return;
    }
    setPlaying(false);
    playerRef.current?.stop();
    setDuration(0);
    setFile(selected);
    setAudioUrl(URL.createObjectURL(selected));
  };

  const togglePlayback = async () => {
    const player = playerRef.current;
    if (!player || !duration) return;
    await Tone.start();

    if (playing) {
      player.stop();
      setPlaying(false);
      return;
    }

    player.playbackRate = speed;
    player.loop = loop;
    player.loopStart = start;
    player.loopEnd = Math.max(start + 0.1, end);
    player.start(Tone.now(), start);
    setPlaying(true);
  };

  const reset = () => {
    playerRef.current?.stop();
    setPlaying(false);
    setStart(0);
    setEnd(duration);
  };

  const formatTime = (seconds: number) => {
    if (!Number.isFinite(seconds)) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${mins}:${String(secs).padStart(2, '0')}`;
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="https://www.batterista.online/" aria-label="Batterista Online">
          <span className="brand-mark">BO</span>
          <span>Batterista Online <b>Tools</b></span>
        </a>
        <span className="tool-label">STUDIO</span>
      </header>

      <section className="intro">
        <p className="eyebrow">STUDIA OGNI PASSAGGIO</p>
        <h1>Song Loop Player</h1>
        <p>Carica una canzone, seleziona il passaggio e ripetilo finché non viene come vuoi.</p>
      </section>

      {!file ? (
        <label className="upload-panel">
          <input
            type="file"
            accept="audio/*"
            onChange={(event) => loadFile(event.target.files?.[0])}
          />
          <span className="upload-icon">↑</span>
          <strong>Carica una canzone</strong>
          <span>MP3, WAV, M4A e altri formati audio supportati dal browser</span>
          <span className="upload-button">Scegli file</span>
        </label>
      ) : (
        <section className="player-panel">
          <div className="track-heading">
            <div className="track-icon">♫</div>
            <div className="track-info">
              <strong title={file.name}>{file.name}</strong>
              <span>{loading ? 'Caricamento…' : formatTime(duration)}</span>
            </div>
            <button className="text-button" onClick={() => {
              playerRef.current?.stop();
              setPlaying(false);
              setFile(null);
              setAudioUrl('');
              setDuration(0);
            }}>Cambia brano</button>
          </div>

          <div className="section-heading">
            <h2>1. Scegli il passaggio</h2>
            <button className="text-button" onClick={reset} disabled={loading}>Tutto il brano</button>
          </div>

          <div className="ab-grid">
            <label className="time-field">
              <span>INIZIO</span>
              <div><input type="number" min="0" max={Math.max(0, duration)} step="0.1" value={start}
                onChange={(e) => setStart(Math.min(Number(e.target.value), Math.max(0, end - 0.1)))} /><small>sec</small></div>
              <small>{formatTime(start)}</small>
            </label>
            <div className="range-divider">→</div>
            <label className="time-field">
              <span>FINE</span>
              <div><input type="number" min={Math.min(duration, start + 0.1)} max={duration} step="0.1" value={end}
                onChange={(e) => setEnd(Math.max(Number(e.target.value), start + 0.1))} /><small>sec</small></div>
              <small>{formatTime(end)}</small>
            </label>
          </div>

          <label className="loop-toggle">
            <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
            <span className="toggle-ui" />
            <span><strong>Ripeti in loop</strong><small>Riparte automaticamente dall'inizio del passaggio</small></span>
          </label>

          <div className="section-heading controls-heading">
            <h2>2. Regola l'audio</h2>
          </div>

          <div className="control-card">
            <div className="control-topline">
              <label htmlFor="speed">Velocità</label>
              <strong>{Math.round(speed * 100)}%</strong>
            </div>
            <input id="speed" className="slider" type="range" min="0.5" max="1.5" step="0.01"
              value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
            <div className="slider-labels"><span>50%</span><button onClick={() => setSpeed(1)}>Normale</button><span>150%</span></div>
          </div>

          <div className="control-card">
            <div className="control-topline">
              <label htmlFor="pitch">Intonazione</label>
              <strong>{pitch > 0 ? '+' : ''}{pitch} semitoni</strong>
            </div>
            <input id="pitch" className="slider" type="range" min="-12" max="12" step="1"
              value={pitch} onChange={(e) => setPitch(Number(e.target.value))} />
            <div className="slider-labels"><span>-12</span><button onClick={() => setPitch(0)}>Originale</button><span>+12</span></div>
          </div>

          <button className="play-button" onClick={togglePlayback} disabled={loading || !duration}>
            <span>{playing ? 'Ⅱ' : '▶'}</span>{playing ? 'Metti in pausa' : 'Riproduci passaggio'}
          </button>
          <p className="privacy-note">Il file audio viene elaborato direttamente nel browser e non viene caricato su un server.</p>
        </section>
      )}

      <footer>Uno strumento gratuito di <a href="https://www.batterista.online/">Batterista Online</a></footer>
    </main>
  );
}
