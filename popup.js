const DEFAULT_SETTINGS = {
  rateMultiplier: 1,
  volume: 1,
  autoMute: true,
  pauseForTranslation: true,
  syncTolerance: 0.8
};

const elements = {
  toggle: document.getElementById('toggle'),
  status: document.getElementById('status'),
  rate: document.getElementById('rate'),
  rateValue: document.getElementById('rateValue'),
  volume: document.getElementById('volume'),
  volumeValue: document.getElementById('volumeValue'),
  autoMute: document.getElementById('autoMute'),
  pauseForTranslation: document.getElementById('pauseForTranslation'),
  test: document.getElementById('test')
};

let activeTab = null;
let settings = { ...DEFAULT_SETTINGS };

function queryActiveTab() {
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => resolve(tabs[0] || null));
  });
}

function sendToTab(message) {
  return new Promise((resolve, reject) => {
    if (!activeTab?.id) {
      reject(new Error('Open a YouTube video first.'));
      return;
    }
    chrome.tabs.sendMessage(activeTab.id, message, (response) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else resolve(response);
    });
  });
}

function getStoredSettings() {
  return new Promise((resolve) => chrome.storage.local.get('settings', (result) => resolve(result.settings || {})));
}

function saveSettings() {
  return new Promise((resolve) => chrome.storage.local.set({ settings }, resolve));
}

function updateStatus(text, enabled = false) {
  elements.status.textContent = text;
  elements.toggle.textContent = enabled ? 'Stop Hindi narration' : 'Start Hindi narration';
  elements.toggle.classList.toggle('stop', enabled);
}

function updateSettingLabels() {
  elements.rateValue.textContent = `${Number(settings.rateMultiplier).toFixed(1)}×`;
  elements.volumeValue.textContent = `${Math.round(Number(settings.volume) * 100)}%`;
}

function applySettingsToForm() {
  elements.rate.value = settings.rateMultiplier;
  elements.volume.value = settings.volume;
  elements.autoMute.checked = settings.autoMute;
  elements.pauseForTranslation.checked = settings.pauseForTranslation;
  updateSettingLabels();
}

function readSettingsFromForm() {
  settings = {
    rateMultiplier: Number(elements.rate.value),
    volume: Number(elements.volume.value),
    autoMute: elements.autoMute.checked,
    pauseForTranslation: elements.pauseForTranslation.checked,
    syncTolerance: 0.8
  };
  updateSettingLabels();
}

async function refreshStatus() {
  try {
    const response = await sendToTab({ type: 'GET_STATUS' });
    if (response?.ok) updateStatus(response.status || 'Ready.', response.enabled);
  } catch (_) {
    updateStatus('Open a YouTube video and reload the page, then try again.');
  }
}

elements.toggle.addEventListener('click', async () => {
  elements.toggle.disabled = true;
  try {
    const response = await sendToTab({ type: 'TOGGLE_ASSISTANT' });
    if (!response?.ok) throw new Error(response?.error || 'Could not change the assistant state.');
    updateStatus(response.status || (response.enabled ? 'Hindi narration is on.' : 'Hindi narration is off.'), response.enabled);
  } catch (error) {
    updateStatus(error.message || 'Could not reach the YouTube tab.');
  } finally {
    elements.toggle.disabled = false;
  }
});

for (const element of [elements.rate, elements.volume, elements.autoMute, elements.pauseForTranslation]) {
  element.addEventListener('input', async () => {
    readSettingsFromForm();
    await saveSettings();
    try {
      await sendToTab({ type: 'SETTINGS_CHANGED', settings });
    } catch (_) {
      // Settings are still saved for the next YouTube visit.
    }
  });
}

elements.test.addEventListener('click', async () => {
  try {
    await sendToTab({ type: 'TEST_VOICE' });
    updateStatus('Testing your Hindi voice…');
  } catch (error) {
    updateStatus(error.message || 'Could not test the voice.');
  }
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== 'STATUS_UPDATE') return;
  if (activeTab?.id && sender.tab?.id !== activeTab.id) return;
  updateStatus(message.status || 'Ready.', message.enabled);
});

(async () => {
  activeTab = await queryActiveTab();
  settings = { ...DEFAULT_SETTINGS, ...(await getStoredSettings()) };
  applySettingsToForm();
  if (activeTab?.url && !activeTab.url.startsWith('https://www.youtube.com/')) {
    updateStatus('Open a YouTube video to use the assistant.');
    return;
  }
  await refreshStatus();
})();
