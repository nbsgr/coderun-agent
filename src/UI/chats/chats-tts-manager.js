// chats-tts-manager.js (UI side)
// Manages top-of-input-box TTS banner (Mute & Stop buttons) and inline speaker mute toggle.
// Classic Webview script: strict traditional function declarations only, no ES module syntax.

function initializeTtsManager() {
  var ttsUiState = {
    enabled: true,
    muted: false,
    speaking: false,
    sessionId: '',
    text: '',
    queueLength: 0,
    rate: 1.0,
    voice: '',
    bannerEl: null,
    textEl: null,
    muteBtnEl: null,
    stopBtnEl: null
  };

  function getVscodeApi() {
    if (typeof window !== 'undefined') {
      return window.VSCODE_API || window.vscode || null;
    }
    return null;
  }

  function getPredefinedBannerLabel() {
    return 'AGENT SPEAKING';
  }

  function renderTtsControls() {
    var banner = ttsUiState.bannerEl;
    var textEl = ttsUiState.textEl;
    var muteBtn = ttsUiState.muteBtnEl;
    var stopBtn = ttsUiState.stopBtnEl;
    var showBanner = Boolean(ttsUiState.speaking);

    if (banner) {
      banner.style.display = showBanner ? 'flex' : 'none';
      banner.setAttribute('aria-hidden', showBanner ? 'false' : 'true');
      banner.classList.toggle('cr-tts-banner--muted', Boolean(ttsUiState.muted));
    }

    if (textEl) {
      var bannerLabel = getPredefinedBannerLabel();
      textEl.textContent = bannerLabel;
      textEl.title = ttsUiState.text || bannerLabel;
    }

    if (muteBtn) {
      muteBtn.textContent = ttsUiState.muted ? 'Muted' : 'Mute';
      muteBtn.title = ttsUiState.muted ? 'Audio muted for current utterance' : 'Mute current spoken audio';
      muteBtn.classList.toggle('cr-tts-action-btn--muted', Boolean(ttsUiState.muted));
      muteBtn.classList.toggle('is-muted', Boolean(ttsUiState.muted));
      muteBtn.setAttribute('aria-pressed', ttsUiState.muted ? 'true' : 'false');
    }

    if (stopBtn) {
      stopBtn.style.display = ttsUiState.speaking ? '' : 'none';
      stopBtn.disabled = !ttsUiState.speaking;
    }
  }

  function registerTtsUI(controls) {
    var opts = controls || {};
    ttsUiState.bannerEl = opts.bannerEl || null;
    ttsUiState.textEl = opts.textEl || null;
    ttsUiState.muteBtnEl = opts.muteBtnEl || null;
    ttsUiState.stopBtnEl = opts.stopBtnEl || null;
    renderTtsControls();
  }

  function toggleTtsMute(sessionId) {
    var targetSessionId = ttsUiState.sessionId || sessionId || '';
    ttsUiState.muted = true;
    ttsUiState.speaking = false;
    ttsUiState.sessionId = '';
    ttsUiState.text = '';
    ttsUiState.queueLength = 0;
    renderTtsControls();

    var api = getVscodeApi();
    if (api && typeof api.postMessage === 'function') {
      api.postMessage({
        type: 'muteCurrentSpeech',
        sessionId: targetSessionId
      });
    }
  }

  function stopTtsPlayback(sessionId) {
    var targetSessionId = ttsUiState.sessionId || sessionId || '';
    ttsUiState.muted = false;
    ttsUiState.speaking = false;
    ttsUiState.sessionId = '';
    ttsUiState.text = '';
    ttsUiState.queueLength = 0;
    renderTtsControls();

    var api = getVscodeApi();
    if (api && typeof api.postMessage === 'function') {
      api.postMessage({
        type: 'stopSpeech',
        sessionId: targetSessionId
      });
    }
  }

  function handleTtsMessage(message) {
    if (!message) return;
    var msgType = message.type || message.id;

    if (msgType === 'ttsState') {
      if (typeof message.enabled === 'boolean') ttsUiState.enabled = message.enabled;
      if (typeof message.rate === 'number') ttsUiState.rate = message.rate;
      if (typeof message.voice === 'string') ttsUiState.voice = message.voice;
      if (typeof message.speaking === 'boolean') ttsUiState.speaking = message.speaking;
      if (message.sessionId !== undefined) {
        ttsUiState.sessionId = message.sessionId || '';
      } else if (message.speaking === false) {
        ttsUiState.sessionId = '';
      }
      if (message.text !== undefined) ttsUiState.text = message.text || '';
      if (typeof message.queueLength === 'number') ttsUiState.queueLength = message.queueLength;
      renderTtsControls();
    } else if (msgType === 'ttsStatus') {
      if (typeof message.enabled === 'boolean') ttsUiState.enabled = message.enabled;
      if (message.status === 'speaking') {
        ttsUiState.muted = false;
        ttsUiState.speaking = true;
        if (message.sessionId !== undefined) {
          ttsUiState.sessionId = message.sessionId || '';
        }
        ttsUiState.text = message.text || ttsUiState.text || '';
        ttsUiState.queueLength = typeof message.queueLength === 'number' ? message.queueLength : 0;
      } else {
        ttsUiState.muted = false;
        ttsUiState.speaking = false;
        ttsUiState.sessionId = '';
        ttsUiState.text = '';
        ttsUiState.queueLength = 0;
      }
      renderTtsControls();
    }
  }

  if (typeof window !== 'undefined') {
    window.registerTtsUI = registerTtsUI;
    window.toggleTtsMute = toggleTtsMute;
    window.stopTtsPlayback = stopTtsPlayback;
    window.handleTtsMessage = handleTtsMessage;
  }
}

initializeTtsManager();
