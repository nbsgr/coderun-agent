// chatMediaManager.js
// Manages HTML5 video player controls, media URI hydration, and workspace exports.
// Pure functions, traditional function declarations only.

import { vscode } from '../../controller/vscode-api.js';

var pendingMediaElements = [];

// ==========================================
// MEDIA PLAYER CONTROLS & HYDRATION
// ==========================================

export function formatMediaTime(seconds) {
  var totalSec = Math.floor(seconds || 0);
  var m = Math.floor(totalSec / 60);
  var s = totalSec % 60;
  return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
}

export function saveMediaToWorkspaceFromUi(sourcePath, targetRelPath, reqId) {
  if (vscode && typeof vscode.postMessage === 'function') {
    vscode.postMessage({
      type: 'saveMediaToWorkspace',
      sourcePath: sourcePath,
      targetRelPath: targetRelPath,
      reqId: reqId
    });
  }
}

export function bindVideoCardEvents(card) {
  if (!card) return;
  var video = card.querySelector('video');
  var playBtn = card.querySelector('.cr-video-play-btn');
  var timeDisplay = card.querySelector('.cr-video-time');
  var progressBar = card.querySelector('.cr-video-progress');
  var track = card.querySelector('.cr-video-progress-track');
  var muteBtn = card.querySelector('.cr-video-mute-btn');
  var fullscreenBtn = card.querySelector('.cr-video-fullscreen-btn');
  var wrapper = card.querySelector('.cr-video-player-wrap') || card;

  if (video && playBtn) {
    function syncPlayState() {
      playBtn.textContent = video.paused ? '▶' : '⏸';
    }
    playBtn.addEventListener('click', function onPlayToggle() {
      if (video.paused) {
        var playProm = video.play();
        if (playProm && typeof playProm.catch === 'function') {
          playProm.catch(function onPlayErr(err) {
            console.debug('[MEDIA UI] Play fallback:', err ? err.message : err);
          });
        }
      } else {
        video.pause();
      }
      syncPlayState();
    });
    video.addEventListener('play', syncPlayState);
    video.addEventListener('pause', syncPlayState);
    video.addEventListener('ended', syncPlayState);
  }

  if (video && timeDisplay && progressBar) {
    function updateProgress() {
      var cur = video.currentTime || 0;
      var dur = (video.duration && isFinite(video.duration)) ? video.duration : 0;
      var pct = dur > 0 ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
      progressBar.style.width = pct + '%';
      timeDisplay.textContent = formatMediaTime(cur) + ' / ' + formatMediaTime(dur);
    }
    video.addEventListener('timeupdate', updateProgress);
    video.addEventListener('loadedmetadata', updateProgress);
  }

  if (video && track) {
    track.addEventListener('click', function onTrackSeek(ev) {
      if (!video.duration || !isFinite(video.duration)) return;
      var rect = track.getBoundingClientRect();
      if (!rect || !rect.width) return;
      var ratio = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
      video.currentTime = ratio * video.duration;
    });
  }

  if (video && muteBtn) {
    muteBtn.addEventListener('click', function onMuteToggle() {
      video.muted = !video.muted;
      muteBtn.textContent = video.muted ? '🔇' : '🔊';
    });
  }

  if (fullscreenBtn && wrapper && typeof wrapper.requestFullscreen === 'function') {
    fullscreenBtn.addEventListener('click', function onFullscreenClick() {
      wrapper.requestFullscreen().catch(function onFsErr(err) {
        console.debug('[MEDIA UI] Fullscreen notice:', err ? err.message : err);
      });
    });
  }
}

export function initAllVideoPlayers(rootEl) {
  if (typeof document === 'undefined') return;
  var scope = rootEl || document;
  var cards = scope.querySelectorAll('.cr-media-card--video');
  for (var i = 0; i < cards.length; i++) {
    if (!cards[i].dataset.videoBound) {
      cards[i].dataset.videoBound = '1';
      bindVideoCardEvents(cards[i]);
    }
  }
}

export function requestMediaData(element, rawSrc) {
  if (!element || !rawSrc) return;
  pendingMediaElements.push({ element: element, src: rawSrc });
  if (vscode && typeof vscode.postMessage === 'function') {
    vscode.postMessage({
      type: 'getMediaData',
      path: rawSrc
    });
  }
}

export function handleMediaDataResult(message) {
  if (!message || !message.success || !message.dataUri) return;
  var cleanTarget = String(message.path || '').split('?')[0].split('#')[0];
  var targetBase = cleanTarget.split('/').pop().split('\\').pop();
  var remaining = [];

  for (var i = 0; i < pendingMediaElements.length; i++) {
    var item = pendingMediaElements[i];
    if (item && item.element) {
      var itemClean = String(item.src || '').split('?')[0].split('#')[0];
      var itemBase = itemClean.split('/').pop().split('\\').pop();
      if (itemClean === cleanTarget || itemBase === targetBase || (message.resolvedPath && itemClean.indexOf(targetBase) !== -1)) {
        if (item.element.tagName === 'IMG') {
          item.element.src = message.dataUri;
        } else if (item.element.tagName === 'VIDEO') {
          item.element.src = message.dataUri;
          item.element.load();
        }
      } else {
        remaining.push(item);
      }
    }
  }
  pendingMediaElements = remaining;

  if (typeof document !== 'undefined') {
    var allImgs = document.querySelectorAll('img[data-media-raw-src], img[data-media-src], video[data-media-raw-src], video[data-media-src]');
    for (var ai = 0; ai < allImgs.length; ai++) {
      var el = allImgs[ai];
      var elSrc = el.dataset.mediaRawSrc || el.dataset.mediaSrc || el.getAttribute('src') || '';
      var elClean = elSrc.split('?')[0].split('#')[0];
      var elBase = elClean.split('/').pop().split('\\').pop();
      if (elBase && (elBase === targetBase || elClean === cleanTarget)) {
        if (el.tagName === 'IMG') {
          el.src = message.dataUri;
        } else if (el.tagName === 'VIDEO') {
          el.src = message.dataUri;
          el.load();
        }
      }
    }
  }
}

if (typeof window !== 'undefined') {
  window.requestMediaData = requestMediaData;
}
