(() => {
  if (window.__youtubeHindiVoiceAssistantLoaded) return;
  window.__youtubeHindiVoiceAssistantLoaded = true;

  const PAGE_SOURCE = 'youtube-hindi-voice-assistant-page';
  const CONTENT_SOURCE = 'youtube-hindi-voice-assistant-content';
  const DEFAULT_SETTINGS = {
    rateMultiplier: 1,
    volume: 1,
    autoMute: true,
    pauseForTranslation: true,
    syncTolerance: 0.8
  };

  const state = {
    enabled: false,
    settings: { ...DEFAULT_SETTINGS },
    pageState: null,
    videoId: '',
    cues: [],
    loadedFor: '',
    loadingFor: '',
    captionGeneration: 0,
    lastCaptionAttempt: 0,
    noTrackSince: 0,
    lastPrefetch: 0,
    nextCueIndex: 0,
    currentCue: -1,
    waiting: null,
    pausedForTranslation: false,
    mutedByExtension: false,
    lastTime: null,
    lastTick: 0,
    boundVideo: null,
    translationErrors: 0,
    noVoiceWarned: false,
    lastStatus: ''
  };

  const translationQueue = [];
  let activeTranslations = 0;
  const speech = window.speechSynthesis;

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function getVideo() {
    return document.querySelector('video.html5-main-video') || document.querySelector('video');
  }

  function getVideoIdFromLocation() {
    return new URLSearchParams(location.search).get('v') || '';
  }

  function sendRuntime(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(response);
        }
      });
    });
  }

  let captionRequestCounter = 0;
  const captionRequests = new Map();

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const message = event.data;
    if (message?.source !== PAGE_SOURCE || message.type !== 'CAPTION_FETCH_RESULT') return;
    const pending = captionRequests.get(message.requestId);
    if (!pending) return;
    captionRequests.delete(message.requestId);
    clearTimeout(pending.timer);
    if (message.ok && message.text?.trim()) pending.resolve(message.text);
    else pending.reject(new Error(message.error || 'Could not load subtitles in the YouTube page.'));
  });

  function fetchCaptionsInPage(url) {
    const requestId = `caption-${Date.now()}-${++captionRequestCounter}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        captionRequests.delete(requestId);
        reject(new Error('The YouTube page caption request timed out.'));
      }, 25000);
      captionRequests.set(requestId, { resolve, reject, timer });
      window.postMessage({
        source: CONTENT_SOURCE,
        type: 'FETCH_CAPTIONS',
        requestId,
        url
      }, '*');
    });
  }

  async function fetchCaptionText(url) {
    let lastError = new Error('The English subtitle track is empty.');

    try {
      const response = await sendRuntime({ type: 'FETCH_CAPTIONS', url });
      if (response?.ok && response.text?.trim()) {
        // An empty <timedtext><body></body></timedtext> response is still
        // non-empty text, so validate that it contains actual cues.
        if (parseCaptionTrack(response.text).length) return response.text;
        lastError = new Error('The English subtitle track is empty.');
      }
    } catch (error) {
      lastError = error;
    }

    try {
      const text = await fetchCaptionsInPage(url);
      if (parseCaptionTrack(text).length) return text;
      lastError = new Error('The English subtitle track is empty.');
    } catch (error) {
      lastError = error;
    }
    throw lastError;
  }

  function notifyPopup() {
    try {
      chrome.runtime.sendMessage({
        type: 'STATUS_UPDATE',
        status: state.lastStatus,
        enabled: state.enabled
      }, () => void chrome.runtime.lastError);
    } catch (_) {
      // The popup may be closed.
    }
  }

  function setStatus(text) {
    if (!text) return;
    const changed = text !== state.lastStatus;
    state.lastStatus = text;
    if (statusElement) {
      statusElement.textContent = text;
      statusElement.style.display = 'block';
    }
    if (changed) notifyPopup();
  }

  function updateToggle() {
    if (!toggleElement) return;
    toggleElement.textContent = state.enabled ? 'हिंदी सहायक रोकें' : 'हिंदी सहायक चालू करें';
    toggleElement.classList.toggle('active', state.enabled);
  }

  const host = document.createElement('div');
  host.id = 'youtube-hindi-voice-assistant-host';
  host.style.cssText = 'all:initial;position:fixed;right:16px;bottom:88px;z-index:2147483647;font-family:Arial,sans-serif;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; }
      button {
        border: 0; border-radius: 22px; padding: 10px 16px; cursor: pointer;
        color: #fff; background: #b3261e; font: 600 14px Arial, sans-serif;
        box-shadow: 0 2px 10px rgba(0,0,0,.3);
      }
      button.active { background: #137333; }
      #status, #caption {
        display: none; max-width: 290px; margin-top: 8px; padding: 9px 12px;
        border-radius: 8px; color: #fff; background: rgba(32,33,36,.94);
        font: 13px/1.4 Arial, sans-serif; box-shadow: 0 2px 10px rgba(0,0,0,.25);
      }
      #caption { font-size: 15px; font-weight: 600; }
    </style>
    <button id="toggle" type="button">हिंदी सहायक चालू करें</button>
    <div id="status" role="status"></div>
    <div id="caption" aria-live="polite"></div>
  `;
  const toggleElement = shadow.getElementById('toggle');
  const statusElement = shadow.getElementById('status');
  const captionElement = shadow.getElementById('caption');
  document.body.appendChild(host);

  function showStatusPanel(show) {
    statusElement.style.display = show && state.lastStatus ? 'block' : 'none';
    captionElement.style.display = show && captionElement.textContent ? 'block' : 'none';
  }

  function loadSettings() {
    chrome.storage.local.get('settings', (result) => {
      state.settings = { ...DEFAULT_SETTINGS, ...(result.settings || {}) };
      state.settings.rateMultiplier = clamp(Number(state.settings.rateMultiplier) || 1, 0.5, 2);
      state.settings.volume = clamp(Number(state.settings.volume), 0, 1);
      if (Number.isNaN(state.settings.volume)) state.settings.volume = 1;
      state.settings.syncTolerance = clamp(Number(state.settings.syncTolerance) || 0.8, 0.2, 2);
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    state.settings = { ...DEFAULT_SETTINGS, ...changes.settings.newValue };
  });

  function injectPageBridge() {
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('page-bridge.js');
    script.onload = () => {
      script.remove();
      window.postMessage({ source: CONTENT_SOURCE, type: 'REQUEST_STATE' }, '*');
    };
    (document.head || document.documentElement).appendChild(script);
  }

  function decodeEntities(value) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith('#x')) {
        const code = parseInt(lower.slice(2), 16);
        if (!Number.isFinite(code) || code < 0 || code > 0x10FFFF) return match;
        return String.fromCodePoint(code);
      }
      if (lower.startsWith('#')) {
        const code = parseInt(lower.slice(1), 10);
        if (!Number.isFinite(code) || code < 0 || code > 0x10FFFF) return match;
        return String.fromCodePoint(code);
      }
      return named[lower] || match;
    });
  }

  function cleanCaptionText(value) {
    return decodeEntities(value || '').replace(/\s+/g, ' ').trim();
  }

  function parseJsonCaptions(data) {
    if (!Array.isArray(data?.events)) return [];
    const cues = [];
    for (const event of data.events) {
      const start = Number(event.tOffsetMs) / 1000;
      const duration = Number(event.durMs) / 1000;
      const text = cleanCaptionText((event.segs || []).map((segment) => segment.utf8 || '').join(''));
      if (Number.isFinite(start) && Number.isFinite(duration) && duration > 0 && text) {
        cues.push({ start, end: start + duration, text });
      }
    }
    return cues.sort((a, b) => a.start - b.start || a.end - b.end);
  }

  function parseCaptionTrack(text) {
    const trimmed = text.trim();
    if (trimmed.startsWith('{')) {
      return parseJsonCaptions(JSON.parse(trimmed));
    }

    const documentXml = new DOMParser().parseFromString(text, 'application/xml');
    if (documentXml.getElementsByTagName('parsererror').length) {
      throw new Error('Could not parse the YouTube caption track.');
    }

    const cues = [];
    const seen = new Set();
    for (const paragraph of Array.from(documentXml.getElementsByTagName('p'))) {
      const start = Number(paragraph.getAttribute('t')) / 1000;
      const duration = Number(paragraph.getAttribute('d')) / 1000;
      const phraseNodes = Array.from(paragraph.children).filter((node) => node.tagName.toLowerCase() === 's');
      const rawText = phraseNodes.length
        ? phraseNodes.map((node) => node.textContent).join(' ')
        : paragraph.textContent;
      const cleanText = cleanCaptionText(rawText);
      if (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0 || !cleanText) continue;
      const key = `${start.toFixed(3)}|${cleanText}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cues.push({ start, end: start + duration, text: cleanText });
    }
    return cues.sort((a, b) => a.start - b.start || a.end - b.end);
  }

  function isEnglish(track) {
    return String(track?.languageCode || '').toLowerCase().startsWith('en');
  }

  function chooseEnglishTracks(pageState) {
    const tracks = Array.isArray(pageState?.tracks) ? pageState.tracks : [];
    const current = pageState?.currentTrack;
    const english = tracks
      .filter((track) => isEnglish(track) && track.baseUrl)
      .sort((a, b) => Number(a.kind === 'asr') - Number(b.kind === 'asr'));
    const candidates = isEnglish(current) && current.baseUrl ? [current, ...english] : english;
    const seen = new Set();
    return candidates.filter((track) => {
      if (!track?.baseUrl || seen.has(track.baseUrl)) return false;
      seen.add(track.baseUrl);
      return true;
    });
  }

  function findNextCueIndex(time) {
    let low = 0;
    let high = state.cues.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (state.cues[middle].start < time - 0.05) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  async function loadCaptions(pageState) {
    const videoId = pageState?.videoId || state.videoId || getVideoIdFromLocation();
    if (!videoId || !state.enabled) return;
    if (state.loadedFor === videoId && state.cues.length) return;
    if (state.loadingFor === videoId) return;

    const now = performance.now();
    if (now - state.lastCaptionAttempt < 2500) return;
    state.lastCaptionAttempt = now;
    state.loadingFor = videoId;
    state.videoId = videoId;
    state.pageState = pageState;
    const generation = ++state.captionGeneration;
    state.cues = [];
    state.nextCueIndex = 0;
    state.currentCue = -1;
    state.waiting = null;
    state.pausedForTranslation = false;
    translationQueue.length = 0;
    setStatus('Loading English subtitles…');
    showStatusPanel(true);

    const englishTracks = chooseEnglishTracks(pageState);
    if (!englishTracks.length) {
      state.loadingFor = '';
      const tracks = Array.isArray(pageState?.tracks) ? pageState.tracks : [];
      const hasUsableTracks = tracks.some((item) => item.baseUrl) || Boolean(pageState?.currentTrack?.baseUrl);
      if (!hasUsableTracks && !state.noTrackSince) state.noTrackSince = now;
      const waitExpired = state.noTrackSince && now - state.noTrackSince > 10000;
      if (!hasUsableTracks && !waitExpired) {
        setStatus('Looking for English subtitles… Turn on English subtitles (CC) on YouTube.');
        return;
      }
      state.noTrackSince = 0;
      disableAssistant('No English subtitles found. Turn on English subtitles (CC), then start again.');
      return;
    }

    try {
      let parsed = [];
      let lastError = new Error('The English subtitle track is empty.');
      for (const track of englishTracks) {
        if (generation !== state.captionGeneration || !state.enabled) return;
        try {
          const captionText = await fetchCaptionText(track.baseUrl);
          if (generation !== state.captionGeneration || !state.enabled) return;
          const candidate = parseCaptionTrack(captionText);
          if (candidate.length) {
            parsed = candidate;
            break;
          }
          lastError = new Error('The English subtitle track is empty.');
        } catch (error) {
          lastError = error;
        }
      }
      if (!parsed.length) throw lastError;
      if (generation !== state.captionGeneration || !state.enabled) return;

      state.cues = parsed.map((cue, index) => ({
        ...cue,
        index,
        hindi: '',
        translationState: 'pending'
      }));
      state.loadedFor = videoId;
      state.loadingFor = '';
      state.noTrackSince = 0;
      state.translationErrors = 0;
      state.nextCueIndex = findNextCueIndex(getVideo()?.currentTime || 0);
      state.lastTime = null;
      setStatus(`Hindi narration ready (${state.cues.length} subtitle cues).`);
      prefetchAround(getVideo()?.currentTime || 0);
    } catch (error) {
      if (generation !== state.captionGeneration) return;
      state.loadingFor = '';
      disableAssistant(`Subtitle error: ${error.message}`);
    }
  }

  function handlePageState(message) {
    if (!message?.videoId) return;
    const videoIdChanged = message.videoId !== state.videoId;
    state.pageState = message;
    if (videoIdChanged) {
      state.videoId = message.videoId;
      state.loadedFor = '';
      state.loadingFor = '';
      state.noTrackSince = 0;
      state.cues = [];
      state.captionGeneration++;
      state.nextCueIndex = 0;
      state.currentCue = -1;
      state.waiting = null;
      state.pausedForTranslation = false;
      translationQueue.length = 0;
      state.lastTime = null;
    }
    if (state.enabled) loadCaptions(message);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const message = event.data;
    if (message?.source === PAGE_SOURCE && message.type === 'PAGE_STATE') {
      handlePageState(message);
    }
  });

  function queueTranslation(cue) {
    if (!cue || cue.hindi || cue.translationState === 'loading' || cue.translationState === 'queued') return;
    if (cue.translationState === 'error') return;
    cue.translationState = 'queued';
    translationQueue.push(cue);
    pumpTranslationQueue();
  }

  function pumpTranslationQueue() {
    while (activeTranslations < 2 && translationQueue.length) {
      const cue = translationQueue.shift();
      if (!state.cues.includes(cue) || cue.hindi || cue.translationState === 'error') continue;
      cue.translationState = 'loading';
      activeTranslations++;
      const generation = state.captionGeneration;

      sendRuntime({ type: 'TRANSLATE', text: cue.text })
        .then((response) => {
          if (!response?.ok) throw new Error(response?.error || 'Translation failed.');
          if (generation !== state.captionGeneration) return;
          cue.hindi = response.translated;
          cue.translationState = 'done';
          state.translationErrors = 0;
          if (state.waiting?.cue === cue) setTimeout(tick, 0);
        })
        .catch((error) => {
          if (generation !== state.captionGeneration) return;
          cue.translationState = 'error';
          state.translationErrors++;
          if (state.waiting?.cue === cue) {
            const video = getVideo();
            state.waiting = null;
            state.pausedForTranslation = false;
            state.nextCueIndex = cue.index + 1;
            if (video && video.paused) video.play().catch(() => {});
            setStatus(`Hindi translation failed for one cue. ${error.message}`);
          } else {
            setStatus(`Hindi translation failed: ${error.message}`);
          }
          if (state.translationErrors >= 3 && state.enabled) {
            disableAssistant('Translation service is unavailable. Hindi narration stopped.');
          }
        })
        .finally(() => {
          activeTranslations--;
          pumpTranslationQueue();
        });
    }
  }

  function prefetchAround(time) {
    if (!state.enabled || !state.cues.length) return;
    const upcoming = state.cues
      .filter((cue) => !cue.hindi && cue.translationState !== 'error' && cue.start >= time - 1 && cue.start <= time + 90)
      .slice(0, 24);
    upcoming.forEach(queueTranslation);
  }

  function getHindiVoice() {
    if (!speech || typeof speech.getVoices !== 'function') return null;
    return speech.getVoices().find((voice) => String(voice.lang).toLowerCase().replace('_', '-').startsWith('hi')) || null;
  }

  function makeUtterance(text, video) {
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = getHindiVoice();
    utterance.lang = voice?.lang || 'hi-IN';
    if (voice) utterance.voice = voice;
    utterance.volume = state.settings.volume;
    utterance.rate = clamp((video?.playbackRate || 1) * state.settings.rateMultiplier, 0.1, 10);
    utterance.pitch = 1;
    utterance.onerror = (event) => {
      if (event.error !== 'canceled' && event.error !== 'interrupted') {
        setStatus(`Speech error: ${event.error}. Check your Hindi voice and browser audio.`);
      }
    };
    return utterance;
  }

  function warnIfNoHindiVoice() {
    if (state.noVoiceWarned || getHindiVoice()) return;
    state.noVoiceWarned = true;
    setStatus('No Hindi system voice found. Install a Hindi voice for correct pronunciation.');
  }

  function speakCue(cue, video) {
    if (!state.enabled || !cue?.hindi || !speech) return;
    warnIfNoHindiVoice();
    speech.cancel();
    const utterance = makeUtterance(cue.hindi, video);
    state.currentCue = cue.index;
    state.nextCueIndex = cue.index + 1;
    captionElement.textContent = cue.hindi;
    captionElement.style.display = 'block';
    speech.speak(utterance);
  }

  function testVoice() {
    if (!speech) {
      setStatus('Speech synthesis is not available in this browser.');
      return;
    }
    warnIfNoHindiVoice();
    speech.cancel();
    const utterance = makeUtterance('हिंदी भाषा में आप subtitles सुन सकते हैं।', getVideo());
    speech.speak(utterance);
    setStatus('Testing your Hindi voice…');
  }

  function controlYouTube(action) {
    window.postMessage({ source: CONTENT_SOURCE, type: 'CONTROL', action }, '*');
    const video = getVideo();
    if (video && action === 'mute') video.muted = true;
    if (video && action === 'unmute') video.muted = false;
  }

  function bindVideoEvents(video) {
    if (state.boundVideo === video) return;
    state.boundVideo = video;
    state.mutedByExtension = false;
    video.addEventListener('seeking', () => {
      if (!state.enabled) return;
      speech?.cancel();
      state.waiting = null;
      state.pausedForTranslation = false;
      state.nextCueIndex = findNextCueIndex(video.currentTime);
      state.currentCue = -1;
      state.lastTime = video.currentTime;
      state.lastTick = performance.now();
    });
    video.addEventListener('pause', () => {
      if (state.enabled && !state.waiting && !state.pausedForTranslation) speech?.pause();
    });
    video.addEventListener('play', () => {
      if (state.enabled && !state.waiting && !state.pausedForTranslation) speech?.resume();
    });
    video.addEventListener('ended', () => {
      speech?.cancel();
      state.waiting = null;
      state.pausedForTranslation = false;
      setStatus('Video ended. Hindi narration stopped.');
    });
  }

  function tick() {
    if (!host.isConnected && document.body) document.body.appendChild(host);
    if (!state.enabled) return;
    const video = getVideo();
    if (!video) return;
    bindVideoEvents(video);
    if (state.settings.autoMute && !video.muted && !state.mutedByExtension) {
      state.mutedByExtension = true;
      controlYouTube('mute');
    }

    const now = performance.now();
    const time = Number(video.currentTime) || 0;
    const playbackRate = Number(video.playbackRate) || 1;
    if (state.lastTime == null) {
      state.lastTime = time;
      state.lastTick = now;
    } else {
      const elapsed = (now - state.lastTick) / 1000;
      const expected = state.lastTime + elapsed * playbackRate;
      const jumpedBack = time < state.lastTime - 0.6;
      const jumped = Math.abs(time - expected) > 1.5;
      if (jumpedBack || jumped) {
        speech?.cancel();
        state.waiting = null;
        state.pausedForTranslation = false;
        state.nextCueIndex = findNextCueIndex(time);
        state.currentCue = -1;
      }
      state.lastTime = time;
      state.lastTick = now;
    }

    if (state.pageState && !state.cues.length && now - state.lastCaptionAttempt > 5000) {
      loadCaptions(state.pageState);
    }
    if (!state.cues.length) return;
    if (now - state.lastPrefetch > 4000) {
      prefetchAround(time);
      state.lastPrefetch = now;
    }

    if (state.waiting) {
      const cue = state.waiting.cue;
      if (!cue.hindi && now - state.waiting.startedAt > 20000) {
        state.waiting = null;
        state.pausedForTranslation = false;
        state.nextCueIndex = cue.index + 1;
        if (video.paused) video.play().catch(() => {});
        setStatus('Hindi translation timed out; skipped that cue.');
        return;
      }
      if (cue.hindi) {
        const shouldPlay = state.waiting.autoPlay;
        state.waiting = null;
        state.pausedForTranslation = false;
        state.lastTime = video.currentTime;
        state.lastTick = now;
        speakCue(cue, video);
        if (shouldPlay && video.paused) video.play().catch(() => {});
      }
      return;
    }

    if (video.paused) return;

    while (state.nextCueIndex < state.cues.length && state.cues[state.nextCueIndex].end < time - 0.25) {
      state.nextCueIndex++;
    }
    const cue = state.cues[state.nextCueIndex];
    if (!cue || time < cue.start - 0.05) return;

    const lateBy = time - cue.start;
    if (lateBy > state.settings.syncTolerance) {
      state.nextCueIndex++;
      if (cue.hindi) setStatus('Skipped a subtitle cue because the video was ahead.');
      return;
    }

    if (!cue.hindi) {
      queueTranslation(cue);
      if (state.settings.pauseForTranslation) {
        state.waiting = { cue, autoPlay: true, startedAt: performance.now() };
        state.pausedForTranslation = true;
        speech?.cancel();
        setStatus('Translating Hindi… video paused to keep sync.');
        video.pause();
      } else {
        state.nextCueIndex++;
      }
      return;
    }

    speakCue(cue, video);
  }

  async function enableAssistant() {
    if (state.enabled) return;
    if (!speech || typeof SpeechSynthesisUtterance === 'undefined') {
      setStatus('This browser does not support speech synthesis.');
      showStatusPanel(true);
      return;
    }

    // Unlock speech from the in-page button's user gesture where required.
    try {
      const unlock = new SpeechSynthesisUtterance('हिंदी सहायक');
      unlock.volume = 0;
      speech.speak(unlock);
      speech.cancel();
    } catch (_) {
      // Some browsers do not need an explicit unlock.
    }

    state.enabled = true;
    state.translationErrors = 0;
    state.noVoiceWarned = false;
    state.waiting = null;
    state.pausedForTranslation = false;
    state.lastTime = null;
    updateToggle();
    showStatusPanel(true);

    const video = getVideo();
    if (video) {
      bindVideoEvents(video);
      if (state.settings.autoMute && !video.muted) {
        state.mutedByExtension = true;
        controlYouTube('mute');
      }
    }
    setStatus('Starting Hindi narration…');
    if (state.pageState) await loadCaptions(state.pageState);
    else setStatus('Looking for English subtitles… Turn on English subtitles (CC).');
  }

  async function disableAssistant(reason = '') {
    if (!state.enabled && !reason) return;
    state.enabled = false;
    state.captionGeneration++;
    state.cues = [];
    state.loadedFor = '';
    state.loadingFor = '';
    state.noTrackSince = 0;
    state.waiting = null;
    state.pausedForTranslation = false;
    state.nextCueIndex = 0;
    state.currentCue = -1;
    state.lastTime = null;
    translationQueue.length = 0;
    speech?.cancel();
    captionElement.textContent = '';
    captionElement.style.display = 'none';
    if (state.settings.autoMute && state.mutedByExtension) controlYouTube('unmute');
    state.mutedByExtension = false;
    updateToggle();
    setStatus(reason || 'Hindi narration off. YouTube audio restored.');
    showStatusPanel(Boolean(reason));
  }

  toggleElement.addEventListener('click', () => {
    if (state.enabled) disableAssistant();
    else enableAssistant();
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'GET_STATUS') {
      sendResponse({ ok: true, enabled: state.enabled, status: state.lastStatus });
      return false;
    }
    if (message?.type === 'TOGGLE_ASSISTANT') {
      const operation = state.enabled ? disableAssistant() : enableAssistant();
      operation.then(() => sendResponse({ ok: true, enabled: state.enabled, status: state.lastStatus }))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (message?.type === 'TEST_VOICE') {
      testVoice();
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === 'SETTINGS_CHANGED') {
      state.settings = { ...DEFAULT_SETTINGS, ...message.settings };
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  loadSettings();
  injectPageBridge();
  updateToggle();
  window.setInterval(tick, 100);
})();
