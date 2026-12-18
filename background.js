const CAPTION_FETCH_TIMEOUT = 10000;
const TRANSLATION_TIMEOUT = 8000;
const translationCache = new Map();
const MAX_CACHE_ENTRIES = 800;

function withTimeout(url, options = {}, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

function isAllowedCaptionUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && (
      parsed.hostname === 'www.youtube.com' ||
      parsed.hostname === 'youtube.com' ||
      parsed.hostname === 'video.google.com'
    ) && parsed.pathname.includes('/api/timedtext');
  } catch (_) {
    return false;
  }
}

async function fetchCaptions(url) {
  if (!isAllowedCaptionUrl(url)) {
    throw new Error('The caption URL is not allowed.');
  }

  const parsed = new URL(url);
  const originalFormat = parsed.searchParams.get('fmt') || 'srv3';
  const formats = originalFormat === 'json3' ? ['json3', 'srv3'] : ['srv3', 'json3'];
  let lastError = new Error('YouTube returned an empty caption track.');

  for (const format of formats) {
    const attempt = new URL(parsed.toString());
    attempt.searchParams.set('fmt', format);
    try {
      const response = await withTimeout(attempt.toString(), { credentials: 'include' }, CAPTION_FETCH_TIMEOUT);
      if (!response.ok) throw new Error(`Caption request failed (${response.status}).`);
      const text = await response.text();
      // Reject empty timedtext bodies and HTML error pages before the page
      // fallback gets a chance to refresh YouTube's tokenized caption request.
      if (text.trim() && /<p\b|"events"\s*:/i.test(text)) return text;
      lastError = new Error('YouTube returned an empty caption track.');
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function cacheSet(key, value) {
  if (translationCache.size >= MAX_CACHE_ENTRIES) {
    translationCache.delete(translationCache.keys().next().value);
  }
  translationCache.set(key, value);
}

async function translateWithGoogle(text) {
  const url = 'https://translate.googleapis.com/translate_a/single?' + new URLSearchParams({
    client: 'gtx',
    sl: 'en',
    tl: 'hi',
    dt: 't',
    q: text
  }).toString();

  const response = await withTimeout(url, {}, TRANSLATION_TIMEOUT);
  if (!response.ok) throw new Error(`Translation request failed (${response.status}).`);
  const data = await response.json();
  const translated = Array.isArray(data?.[0])
    ? data[0].map((part) => part?.[0] || '').join('')
    : '';
  if (!translated.trim()) throw new Error('Empty translation.');
  return translated;
}

async function translateWithMyMemory(text) {
  const url = 'https://api.mymemory.translated.net/get?' + new URLSearchParams({
    q: text,
    langpair: 'en|hi'
  }).toString();

  const response = await withTimeout(url, {}, TRANSLATION_TIMEOUT);
  if (!response.ok) throw new Error(`Translation request failed (${response.status}).`);
  const data = await response.json();
  const translated = data?.responseData?.translatedText;
  if (!translated || /MYMEMORY WARNING|INVALID|QUERY LENGTH/i.test(translated)) {
    throw new Error('The fallback translation service rejected the request.');
  }
  return translated;
}

async function translate(text) {
  const cleanText = text.trim();
  if (!cleanText) return '';
  if (translationCache.has(cleanText)) return translationCache.get(cleanText);

  let firstError;
  try {
    const translated = await translateWithGoogle(cleanText);
    cacheSet(cleanText, translated);
    return translated;
  } catch (error) {
    firstError = error;
  }

  try {
    const translated = await translateWithMyMemory(cleanText);
    cacheSet(cleanText, translated);
    return translated;
  } catch (error) {
    throw new Error(firstError?.message || error.message || 'Translation failed.');
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'FETCH_CAPTIONS') {
    fetchCaptions(message.url)
      .then((text) => sendResponse({ ok: true, text }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === 'TRANSLATE') {
    translate(message.text || '')
      .then((translated) => sendResponse({ ok: true, translated }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  return false;
});
