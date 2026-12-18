/* Runs in YouTube's main world so it can read the player and its caption requests. */
(() => {
  if (window.__youtubeHindiPageBridgeLoaded) return;
  window.__youtubeHindiPageBridgeLoaded = true;

  const PAGE_SOURCE = 'youtube-hindi-voice-assistant-page';
  const CONTENT_SOURCE = 'youtube-hindi-voice-assistant-content';
  const capturedCaptionUrls = [];
  const capturedCaptionResponses = [];
  let lastSignature = '';

  function getPlayer() {
    return document.getElementById('movie_player') || null;
  }

  function getPlayerResponse() {
    const player = getPlayer();
    if (player && typeof player.getPlayerResponse === 'function') {
      try {
        const response = player.getPlayerResponse();
        if (response) return response;
      } catch (_) {
        // Fall back to the initial page response.
      }
    }
    return window.ytInitialPlayerResponse || null;
  }

  function getVideoId() {
    const params = new URLSearchParams(location.search);
    const fromUrl = params.get('v');
    const fromPlayer = getPlayerResponse()?.videoDetails?.videoId;
    return fromUrl || fromPlayer || '';
  }

  function getCaptionUrl(input) {
    try {
      const raw = typeof input === 'string' ? input : input?.url || String(input || '');
      if (!raw) return null;
      const parsed = new URL(raw, location.origin);
      if (parsed.origin !== location.origin || parsed.pathname !== '/api/timedtext') return null;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function recordCaptionUrl(input) {
    const parsed = getCaptionUrl(input);
    if (!parsed) return '';
    capturedCaptionUrls.push({ url: parsed.toString(), time: Date.now() });
    if (capturedCaptionUrls.length > 40) capturedCaptionUrls.shift();
    return parsed.toString();
  }

  function isCaptionPayload(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('{')) {
      try {
        const data = JSON.parse(trimmed);
        return (data.events || []).some((event) =>
          Number(event.durMs) > 0 &&
          (event.segs || []).some((segment) => String(segment.utf8 || '').trim())
        );
      } catch (_) {
        return false;
      }
    }
    if (trimmed.startsWith('<')) {
      try {
        const documentXml = new DOMParser().parseFromString(trimmed, 'application/xml');
        return Array.from(documentXml.getElementsByTagName('p')).some((paragraph) => {
          const start = Number(paragraph.getAttribute('t'));
          const duration = Number(paragraph.getAttribute('d'));
          return Number.isFinite(start) && Number.isFinite(duration) && duration > 0 && paragraph.textContent.trim();
        });
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  function recordCaptionResponse(input, text) {
    const parsed = getCaptionUrl(input);
    if (!parsed || !isCaptionPayload(text)) return;
    capturedCaptionResponses.push({ url: parsed.toString(), text, time: Date.now() });
    if (capturedCaptionResponses.length > 12) capturedCaptionResponses.shift();
  }

  function installCaptionRequestCapture() {
    // YouTube currently adds a short-lived pot token to its own caption request.
    // Observing the request lets the extension reuse that token without changing playback.
    try {
      if (typeof window.fetch === 'function' && !window.fetch.__youtubeHindiCapture) {
        const originalFetch = window.fetch;
        const wrappedFetch = function (...args) {
          const isCaptionRequest = Boolean(getCaptionUrl(args[0]));
          recordCaptionUrl(args[0]);
          let request;
          try {
            request = originalFetch.apply(this, args);
          } catch (error) {
            throw error;
          }
          if (isCaptionRequest) {
            Promise.resolve(request)
              .then((response) => {
                if (!response?.ok || typeof response.clone !== 'function') return null;
                return response.clone().text()
                  .then((text) => recordCaptionResponse(args[0], text))
                  .catch(() => {});
              })
              .catch(() => {});
          }
          return request;
        };
        wrappedFetch.__youtubeHindiCapture = true;
        window.fetch = wrappedFetch;
      }
    } catch (_) {
      // Fetch capture is optional.
    }

    try {
      if (window.XMLHttpRequest) {
        if (!XMLHttpRequest.prototype.open.__youtubeHindiCapture) {
          const originalOpen = XMLHttpRequest.prototype.open;
          const wrappedOpen = function (method, url, ...rest) {
            this.__youtubeHindiCaptionUrl = recordCaptionUrl(url);
            return originalOpen.call(this, method, url, ...rest);
          };
          wrappedOpen.__youtubeHindiCapture = true;
          XMLHttpRequest.prototype.open = wrappedOpen;
        }
        if (!XMLHttpRequest.prototype.send.__youtubeHindiCapture) {
          const originalSend = XMLHttpRequest.prototype.send;
          const wrappedSend = function (...args) {
            const captionUrl = this.__youtubeHindiCaptionUrl;
            if (captionUrl) {
              this.addEventListener('load', () => {
                let text = '';
                try {
                  if (!this.responseType || this.responseType === 'text') text = this.responseText;
                  else if (this.responseType === 'json') text = JSON.stringify(this.response);
                  else text = String(this.response || '');
                } catch (_) {
                  // Some response types do not expose responseText.
                }
                recordCaptionResponse(captionUrl, text);
              }, { once: true });
            }
            return originalSend.apply(this, args);
          };
          wrappedSend.__youtubeHindiCapture = true;
          XMLHttpRequest.prototype.send = wrappedSend;
        }
      }
    } catch (_) {
      // XHR capture is optional.
    }
  }

  function responseTracks(response) {
    return response?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  }

  function getTracks() {
    const playerResponse = getPlayerResponse();
    let tracks = responseTracks(playerResponse);
    const player = getPlayer();

    if ((!tracks || tracks.length === 0) && player && typeof player.getOption === 'function') {
      try {
        tracks = player.getOption('captions', 'tracklist') || [];
      } catch (_) {
        // The player option is not available yet.
      }
    }

    if (typeof tracks === 'string') {
      try {
        tracks = JSON.parse(tracks);
      } catch (_) {
        tracks = [];
      }
    }
    if (!Array.isArray(tracks)) tracks = tracks?.captionTracks || [];

    let currentTrack = null;
    if (player && typeof player.getCaptionTrack === 'function') {
      try {
        currentTrack = player.getCaptionTrack();
      } catch (_) {
        currentTrack = null;
      }
    }

    return {
      tracks: tracks.map((track) => ({
        baseUrl: (track.baseUrl || '').replace(/&amp;/g, '&'),
        languageCode: track.languageCode || '',
        kind: track.kind || '',
        name: track.name?.simpleText || track.name?.runs?.map((run) => run.text).join('') || ''
      })),
      currentTrack: currentTrack?.baseUrl ? {
        baseUrl: currentTrack.baseUrl.replace(/&amp;/g, '&'),
        languageCode: currentTrack.languageCode || '',
        kind: currentTrack.kind || ''
      } : null
    };
  }

  function sendState(force = false) {
    const videoId = getVideoId();
    const captionState = getTracks();
    const signature = JSON.stringify({ videoId, captionState });
    if (!force && signature === lastSignature) return;
    lastSignature = signature;

    window.postMessage({
      source: PAGE_SOURCE,
      type: 'PAGE_STATE',
      videoId,
      ...captionState
    }, '*');
  }

  function captionUrlScore(parsed) {
    let score = 0;
    if (parsed.searchParams.has('pot')) score += 4;
    if (parsed.searchParams.get('fmt') === 'json3') score += 2;
    if (parsed.searchParams.has('xorb')) score += 1;
    if (parsed.searchParams.has('cbr')) score += 1;
    return score;
  }

  function captionMatchesPreferred(parsed, preferred) {
    const videoId = preferred.searchParams.get('v') || getVideoId();
    const language = preferred.searchParams.get('lang') || 'en';
    const requestVideo = parsed.searchParams.get('v');
    const requestLanguage = parsed.searchParams.get('lang') || 'en';
    return parsed.pathname === '/api/timedtext' &&
      (!requestVideo || !videoId || requestVideo === videoId) &&
      requestLanguage.toLowerCase().startsWith(language.toLowerCase());
  }

  function findCapturedCaptionUrl(preferredUrl) {
    try {
      const preferred = new URL(preferredUrl, location.origin);
      const videoId = preferred.searchParams.get('v') || getVideoId();
      const language = preferred.searchParams.get('lang') || 'en';
      const resourceUrls = performance.getEntriesByType('resource')
        .filter((entry) => entry.name.includes('/api/timedtext'))
        .map((entry) => ({ url: entry.name, time: entry.startTime || 0 }));
      const candidates = [...capturedCaptionUrls, ...resourceUrls]
        .map((entry) => {
          const parsed = new URL(entry.url, location.origin);
          return { parsed, score: captionUrlScore(parsed), time: entry.time || 0 };
        })
        .filter(({ parsed }) => captionMatchesPreferred(parsed, preferred))
        .sort((a, b) => b.score - a.score || b.time - a.time);
      return candidates[0]?.score > 0 ? candidates[0].parsed.toString() : '';
    } catch (_) {
      return '';
    }
  }

  function findCapturedCaptionResponse(preferredUrl) {
    try {
      const preferred = new URL(preferredUrl, location.origin);
      const match = [...capturedCaptionResponses].reverse().find((entry) => {
        const parsed = new URL(entry.url, location.origin);
        return captionMatchesPreferred(parsed, preferred);
      });
      return match?.text || '';
    } catch (_) {
      return '';
    }
  }

  async function waitForCapturedCaptionResponse(preferredUrl, timeoutMs = 5000) {
    const existing = findCapturedCaptionResponse(preferredUrl);
    if (existing) return existing;
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const captured = findCapturedCaptionResponse(preferredUrl);
      if (captured) return captured;
    }
    return '';
  }

  function refreshCaptionTrack(preferredUrl) {
    const player = getPlayer();
    if (!player || typeof player.setOption !== 'function') return;
    try {
      const preferred = new URL(preferredUrl, location.origin);
      const language = preferred.searchParams.get('lang') || 'en';
      const tracks = responseTracks(getPlayerResponse());
      const english = tracks.filter((track) => String(track.languageCode || '').toLowerCase().startsWith(language.toLowerCase()));
      const track = english.find((item) => item.kind !== 'asr') || english[0];
      if (track) player.setOption('captions', 'track', track);
    } catch (_) {
      // The normal caption URL will be tried if refresh is unavailable.
    }
  }

  function varintBytes(value) {
    const bytes = [];
    let remaining = value;
    while (remaining > 0x7f) {
      bytes.push((remaining & 0x7f) | 0x80);
      remaining = Math.floor(remaining / 128);
    }
    bytes.push(remaining);
    return bytes;
  }

  function transcriptParams(videoId) {
    const id = [...new TextEncoder().encode(videoId)];
    const inner = [0x0a, ...varintBytes(id.length), ...id, 0x18, 0x02];
    const key = (149 << 3) | 2;
    const bytes = [...varintBytes(key), ...varintBytes(inner.length), ...inner];
    return btoa(String.fromCharCode(...bytes));
  }

  function collectTranscriptSegments(node, found = []) {
    if (Array.isArray(node)) {
      node.forEach((item) => collectTranscriptSegments(item, found));
      return found;
    }
    if (!node || typeof node !== 'object') return found;
    if (node.transcriptSegmentViewModel) found.push(node.transcriptSegmentViewModel);
    Object.values(node).forEach((value) => collectTranscriptSegments(value, found));
    return found;
  }

  function parsePanelTimestamp(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    const text = String(value || '').trim();
    if (!text) return null;
    if (/^\d+(?::\d+){1,2}$/.test(text)) {
      return text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
    }
    const match = text.match(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)?/i);
    if (!match) return null;
    const amount = Number(match[1]);
    const unit = String(match[2] || 'seconds').toLowerCase();
    if (unit.startsWith('hour') || unit.startsWith('hr')) return amount * 3600;
    if (unit.startsWith('min')) return amount * 60;
    return amount;
  }

  function readInnertubeConfigFromHtml(html) {
    const blocks = [...String(html || '').matchAll(/ytcfg\.set\((\{.+?\})\);/gs)];
    for (const block of blocks) {
      try {
        const config = JSON.parse(block[1]);
        if (config.INNERTUBE_CLIENT_VERSION && config.INNERTUBE_CONTEXT) {
          return { version: config.INNERTUBE_CLIENT_VERSION, context: config.INNERTUBE_CONTEXT };
        }
      } catch (_) {
        // Try the next ytcfg block.
      }
    }
    return null;
  }

  async function getInnertubeConfig() {
    if (window.ytcfg && typeof window.ytcfg.get === 'function') {
      const context = window.ytcfg.get('INNERTUBE_CONTEXT');
      const version = window.ytcfg.get('INNERTUBE_CLIENT_VERSION');
      if (context && version) return { context, version };
    }

    const fromDom = readInnertubeConfigFromHtml(document.documentElement?.innerHTML || '');
    if (fromDom) return fromDom;

    const response = await fetch(location.href, { credentials: 'include' });
    if (!response.ok) throw new Error(`YouTube page request failed (${response.status}).`);
    const fromPage = readInnertubeConfigFromHtml(await response.text());
    if (!fromPage) throw new Error('YouTube transcript configuration is unavailable.');
    return fromPage;
  }

  function panelToCaptionJson(segments) {
    const prepared = segments.map((segment) => {
      const text = String(
        segment.simpleText || (segment.runs || []).map((run) => run.text || '').join('') || ''
      ).replace(/\s+/g, ' ').trim();
      return { text, start: parsePanelTimestamp(segment.timestamp || segment.timestampA11yLabel) };
    }).filter((item) => item.text).sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity));

    const events = [];
    const seen = new Set();
    let cursor = 0;
    for (let index = 0; index < prepared.length; index++) {
      const item = prepared[index];
      let start = item.start == null || item.start < cursor ? cursor : item.start;
      const words = item.text.split(/\s+/).length;
      const estimatedDuration = Math.max(1.5, words / 2.5);
      let nextStart = null;
      for (let next = index + 1; next < prepared.length; next++) {
        if (prepared[next].start != null && prepared[next].start > start) {
          nextStart = prepared[next].start;
          break;
        }
      }
      const end = nextStart != null ? nextStart : start + estimatedDuration;
      const key = `${start.toFixed(3)}|${item.text}`;
      if (end > start && !seen.has(key)) {
        seen.add(key);
        events.push({
          tOffsetMs: Math.round(start * 1000),
          durMs: Math.round((end - start) * 1000),
          segs: [{ utf8: item.text }]
        });
      }
      cursor = end;
    }
    return JSON.stringify({ events });
  }

  async function fetchTranscriptPanel() {
    const videoId = getVideoId();
    if (!videoId) throw new Error('No YouTube video ID found.');
    const config = await getInnertubeConfig();
    const response = await fetch('https://www.youtube.com/youtubei/v1/get_panel?prettyPrint=false', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/json',
        'x-youtube-client-name': '1',
        'x-youtube-client-version': config.version
      },
      body: JSON.stringify({
        panelId: 'PAmodern_transcript_view',
        params: transcriptParams(videoId),
        context: config.context
      })
    });
    if (!response.ok) throw new Error(`YouTube transcript request failed (${response.status}).`);
    const data = await response.json();
    const captionJson = panelToCaptionJson(collectTranscriptSegments(data));
    if (!JSON.parse(captionJson).events.length) throw new Error('No transcript segments found.');
    return captionJson;
  }

  async function resolveCaptionUrl(url) {
    let parsed;
    try {
      parsed = new URL(url, location.origin);
    } catch (_) {
      return url;
    }
    if (parsed.searchParams.has('pot')) return parsed.toString();

    const existing = findCapturedCaptionUrl(parsed.toString());
    if (existing) return existing;

    // Refreshing the player's own track makes YouTube issue a tokenized request.
    refreshCaptionTrack(parsed.toString());
    const started = Date.now();
    while (Date.now() - started < 6000) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const captured = findCapturedCaptionUrl(parsed.toString());
      if (captured) return captured;
    }
    return parsed.toString();
  }

  function postCaptionResult(requestId, result) {
    window.postMessage({
      source: PAGE_SOURCE,
      type: 'CAPTION_FETCH_RESULT',
      requestId,
      ...result
    }, '*');
  }

  async function fetchCaptionTextFromUrl(url) {
    const parsed = new URL(url, location.origin);
    if (parsed.origin !== location.origin || parsed.pathname !== '/api/timedtext') {
      throw new Error('Invalid caption URL.');
    }
    const originalFormat = parsed.searchParams.get('fmt') || 'srv3';
    const formats = originalFormat === 'json3' ? ['json3', 'srv3'] : ['srv3', 'json3'];
    let lastError = new Error('YouTube returned an empty caption track.');

    for (const format of formats) {
      const attempt = new URL(parsed.toString());
      attempt.searchParams.set('fmt', format);
      try {
        const response = await fetch(attempt.toString(), { credentials: 'include' });
        if (!response.ok) throw new Error(`Caption request failed (${response.status}).`);
        const text = await response.text();
        if (isCaptionPayload(text)) return text;
        lastError = new Error('YouTube returned an empty caption track.');
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }

  async function fetchCaptionTrack(url, requestId) {
    try {
      const cachedResponse = findCapturedCaptionResponse(url);
      if (cachedResponse) {
        postCaptionResult(requestId, { ok: true, text: cachedResponse });
        return;
      }

      const usableUrl = await resolveCaptionUrl(url);
      const capturedDuringResolve = findCapturedCaptionResponse(url);
      if (capturedDuringResolve) {
        postCaptionResult(requestId, { ok: true, text: capturedDuringResolve });
        return;
      }

      // A tokenized URL can be single-use. Try it, but prefer a response captured
      // directly from YouTube's own request if that request is still in flight.
      if (usableUrl !== url) {
        try {
          const text = await fetchCaptionTextFromUrl(usableUrl);
          postCaptionResult(requestId, { ok: true, text });
          return;
        } catch (_) {
          // Fall through to the captured-response wait and original URL.
        }
      }

      const capturedResponse = await waitForCapturedCaptionResponse(url, 5000);
      if (capturedResponse) {
        postCaptionResult(requestId, { ok: true, text: capturedResponse });
        return;
      }

      const text = await fetchCaptionTextFromUrl(usableUrl);
      postCaptionResult(requestId, { ok: true, text });
    } catch (error) {
      try {
        const panelText = await fetchTranscriptPanel();
        postCaptionResult(requestId, { ok: true, text: panelText });
        return;
      } catch (panelError) {
        postCaptionResult(requestId, {
          ok: false,
          error: `${error.message} Transcript fallback: ${panelError.message}`
        });
      }
    }
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const message = event.data;
    if (!message || message.source !== CONTENT_SOURCE) return;

    if (message.type === 'FETCH_CAPTIONS' && message.requestId && message.url) {
      fetchCaptionTrack(message.url, message.requestId);
      return;
    }

    const player = getPlayer();
    const video = document.querySelector('video');

    if (message.type === 'CONTROL') {
      if (message.action === 'mute') {
        if (player && typeof player.mute === 'function') player.mute();
        if (video) video.muted = true;
      } else if (message.action === 'unmute') {
        if (player && typeof player.unMute === 'function') player.unMute();
        if (video) video.muted = false;
      } else if (message.action === 'pause' && video) {
        video.pause();
      } else if (message.action === 'play' && video) {
        video.play().catch(() => {});
      }
    }

    if (message.type === 'REQUEST_STATE') sendState(true);
  });

  installCaptionRequestCapture();
  // YouTube is a single-page app, so poll for video and caption-track changes.
  window.setInterval(() => sendState(), 1000);
  window.addEventListener('load', () => sendState(true));
  sendState(true);
})();
