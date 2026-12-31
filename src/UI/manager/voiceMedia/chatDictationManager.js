// chatDictationManager.js
// Manages Webview microphone button state and live streaming ASR transcript into chat input.
// Pure functions, traditional function declarations only.

var activeDictationUi = {
  micBtn: null,
  languagePicker: null,
  language: 'en',
  engine: 'tinyasr',
  input: null,
  statusEl: null,
  onTextChanged: null,
  enabled: false,
  status: 'stopped',
  prefixText: '',
  suppressFinalCommit: false
};

// ==========================================
// DICTATION MIC UI & STREAMING TRANSCRIPT
// ==========================================

function getVscodeApi() {
  if (typeof window !== 'undefined') {
    return window.VSCODE_API || window.vscode || null;
  }
  return null;
}

var languages = { en: 'English', te: 'Telugu', hi: 'Hindi' };
var languageKey = 'coderun.dictationLanguage';

function savedLanguage() {
  try {
    var value = globalThis.localStorage?.getItem?.(languageKey);
    if (value != null) return Object.hasOwn(languages, value) ? value : 'en';
  } catch (error) {
    console.debug('[DICTATION] Language preference unavailable:', error.message);
  }
  return activeDictationUi.language;
}

function changeLanguage() {
  var picker = activeDictationUi.languagePicker;
  if (!picker || picker.disabled || !Object.hasOwn(languages, picker.value)) return;
  activeDictationUi.language = picker.value;
  try {
    globalThis.localStorage?.setItem?.(languageKey, picker.value);
  } catch (error) {
    console.debug('[DICTATION] Language preference not saved:', error.message);
  }
  updateMicButtonState(activeDictationUi.status);
  activeDictationUi.input?.focus?.();
}

function updateMicButtonState(status) {
  var btn = activeDictationUi.micBtn;
  var statusEl = activeDictationUi.statusEl;
  var statusText = '';
  var isEnabled = Boolean(activeDictationUi.enabled);
  var tiny = activeDictationUi.engine === 'tinyasr';
  var language = tiny ? languages[activeDictationUi.language] : 'English';
  var picker = activeDictationUi.languagePicker;
  if (picker) {
    picker.hidden = !isEnabled || !tiny;
    picker.disabled = picker.hidden || (status !== 'stopped' && status !== 'error');
    picker.value = activeDictationUi.language;
    picker.title = picker.disabled ? 'Stop dictation to change language' : 'Dictation language';
  }

  if (btn) {
    btn.classList.remove(
      'cr-mic-btn--loading',
      'cr-mic-btn--listening',
      'cr-mic-btn--recognizing',
      'cr-mic-btn--stopping'
    );
    if (!isEnabled) {
      btn.style.display = 'none';
      btn.disabled = true;
      btn.setAttribute('aria-hidden', 'true');
      btn.title = 'Voice dictation disabled in Settings';
    } else {
      btn.style.display = '';
      btn.disabled = false;
      btn.setAttribute('aria-hidden', 'false');
      if (status === 'loading') {
        btn.classList.add('cr-mic-btn--loading');
        btn.title = 'Loading on-device speech model... (click to cancel)';
        btn.setAttribute('aria-label', 'Cancel voice dictation startup');
      } else if (status === 'listening') {
        btn.classList.add('cr-mic-btn--listening');
        btn.title = 'Listening · ' + language + ' (click to stop)';
        btn.setAttribute('aria-label', 'Stop dictation · ' + language);
      } else if (status === 'recognizing') {
        btn.classList.add('cr-mic-btn--recognizing');
        btn.title = 'Recognizing speech (on-device)... (click to stop)';
        btn.setAttribute('aria-label', 'Stop dictation · ' + language);
      } else if (status === 'stopping') {
        btn.classList.add('cr-mic-btn--stopping');
        btn.title = 'Stopping dictation...';
        btn.setAttribute('aria-label', 'Dictation is stopping');
      } else {
        btn.title = 'Start on-device voice dictation (uses RAM and CPU/GPU)';
        btn.setAttribute('aria-label', 'Start dictation · ' + language);
      }
    }
  }

  if (isEnabled) {
    if (status === 'loading') statusText = 'Preparing voice input...';
    else if (status === 'listening') statusText = 'Listening · ' + language;
    else if (status === 'recognizing') statusText = 'Recognizing · ' + language;
    else if (status === 'stopping') statusText = 'Stopping dictation...';
    else if (status === 'error') statusText = 'Dictation error';
  }

  if (statusEl) {
    statusEl.textContent = statusText;
    statusEl.classList.toggle('cr-dictation-status--active', Boolean(statusText));
    statusEl.classList.toggle('cr-dictation-status--recognizing', status === 'recognizing');
    statusEl.classList.toggle('cr-dictation-status--stopping', status === 'stopping');
    statusEl.classList.toggle('cr-dictation-status--error', status === 'error');
    statusEl.setAttribute('aria-hidden', statusText ? 'false' : 'true');
  }
}

function applyTranscriptText(text) {
  var input = activeDictationUi.input;
  if (!input) return;
  input.value = activeDictationUi.prefixText + (text || '');
  if (typeof activeDictationUi.onTextChanged === 'function') {
    activeDictationUi.onTextChanged();
  }
}

export function registerDictationUI(micBtn, input, onTextChanged, statusEl, languagePicker) {
  if (activeDictationUi.languagePicker) activeDictationUi.languagePicker.onchange = null;
  activeDictationUi.languagePicker = languagePicker || null;
  if (languagePicker) {
    activeDictationUi.language = savedLanguage();
    languagePicker.onchange = changeLanguage;
  }
  if (activeDictationUi.input !== input) {
    activeDictationUi.prefixText = '';
  }
  activeDictationUi.micBtn = micBtn || null;
  activeDictationUi.input = input || null;
  activeDictationUi.statusEl = statusEl || null;
  activeDictationUi.onTextChanged = typeof onTextChanged === 'function' ? onTextChanged : null;
  updateMicButtonState(activeDictationUi.status);
}

export function setDictationEnabled(enabled, engine) {
  if (engine) activeDictationUi.engine = engine;
  activeDictationUi.enabled = Boolean(enabled);
  if (!activeDictationUi.enabled) {
    activeDictationUi.status = 'stopped';
    activeDictationUi.prefixText = '';
    activeDictationUi.suppressFinalCommit = false;
  }
  updateMicButtonState(activeDictationUi.status);
}

// Stop active voice dictation immediately when submitting a chat message without committing late transcript
export function stopDictationOnSend() {
  var st = activeDictationUi.status;
  if (st !== 'listening' && st !== 'recognizing' && st !== 'loading') {
    return false;
  }
  activeDictationUi.status = 'stopping';
  activeDictationUi.prefixText = '';
  activeDictationUi.suppressFinalCommit = true;
  updateMicButtonState('stopping');
  var api = getVscodeApi();
  if (api && typeof api.postMessage === 'function') {
    api.postMessage({ command: 'stopDictation' });
  }
  return true;
}

export function isDictationEnabled() {
  return Boolean(activeDictationUi.enabled);
}

export function toggleDictation() {
  if (!activeDictationUi.enabled) {
    return;
  }
  var api = getVscodeApi();
  if (!api || typeof api.postMessage !== 'function') {
    console.warn('[CODERUN UI] VS Code API unavailable for dictation');
    return;
  }
  if (activeDictationUi.status === 'listening' || activeDictationUi.status === 'recognizing' || activeDictationUi.status === 'loading') {
    activeDictationUi.status = 'stopping';
    updateMicButtonState('stopping');
    api.postMessage({ command: 'stopDictation' });
    return;
  }
  if (activeDictationUi.status === 'stopping') return;

  var existing = activeDictationUi.input ? String(activeDictationUi.input.value || '') : '';
  if (existing && !/\s$/.test(existing)) {
    activeDictationUi.prefixText = existing + ' ';
  } else {
    activeDictationUi.prefixText = existing;
  }

  activeDictationUi.suppressFinalCommit = false;
  activeDictationUi.status = 'loading';
  updateMicButtonState('loading');
  if (activeDictationUi.input && typeof activeDictationUi.input.focus === 'function') {
    activeDictationUi.input.focus();
  }
  api.postMessage({
    command: 'startDictation',
    langTag: activeDictationUi.engine === 'tinyasr' ? activeDictationUi.language : 'en-US'
  });
}

export function handleDictationMessage(message) {
  if (!message) return;
  var msgType = message.type || message.id;

  if (msgType === 'sttState') {
    setDictationEnabled(message.enabled === true, message.engine);
    return;
  }
  if (msgType === 'dictationStatus') {
    if (activeDictationUi.status === 'stopping' && message.status !== 'stopped' && message.status !== 'error') {
      return;
    }
    activeDictationUi.status = message.status || 'stopped';
    updateMicButtonState(activeDictationUi.status);
    if (activeDictationUi.status === 'stopped' && activeDictationUi.input) {
      activeDictationUi.input.focus();
    } else if ((activeDictationUi.status === 'listening' || activeDictationUi.status === 'recognizing') &&
        typeof document !== 'undefined' && activeDictationUi.micBtn && document.activeElement === activeDictationUi.micBtn &&
        activeDictationUi.input && typeof activeDictationUi.input.focus === 'function') {
      activeDictationUi.input.focus();
    }
  } else if (msgType === 'dictationPartial') {
    if (activeDictationUi.status === 'stopping' || activeDictationUi.suppressFinalCommit) return;
    applyTranscriptText(message.text || '');
  } else if (msgType === 'dictationFinal') {
    var shouldCommitFinal = !activeDictationUi.suppressFinalCommit && activeDictationUi.enabled;
    activeDictationUi.suppressFinalCommit = false;
    if (shouldCommitFinal && typeof message.text === 'string' && message.text.length > 0) {
      applyTranscriptText(message.text);
    }
    activeDictationUi.prefixText = '';
    activeDictationUi.status = 'stopped';
    updateMicButtonState('stopped');
    if (activeDictationUi.input) {
      activeDictationUi.input.focus();
    }
  } else if (msgType === 'dictationError') {
    activeDictationUi.suppressFinalCommit = false;
    activeDictationUi.prefixText = '';
    activeDictationUi.status = 'error';
    updateMicButtonState('error');
    if (activeDictationUi.micBtn && message.error) {
      activeDictationUi.micBtn.title = 'Dictation error: ' + message.error;
    }
    console.warn('[CODERUN UI] Dictation error:', message.error || 'Unknown error');
  }
}

export function registerDictationGlobals() {
  if (typeof window !== 'undefined') {
    window.registerDictationUI = registerDictationUI;
    window.toggleDictation = toggleDictation;
    window.stopDictationOnSend = stopDictationOnSend;
    window.handleDictationMessage = handleDictationMessage;
    window.setDictationEnabled = setDictationEnabled;
  }
}

registerDictationGlobals();
