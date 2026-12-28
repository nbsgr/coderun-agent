// dashboardMediaActions.js
// Handles HTML5 video player controls and delegated chat media save/copy/open actions.
// Pure functions, traditional function declarations only.

// ==========================================
// MEDIA VIDEO PLAYER & WORKSPACE MEDIA ACTIONS
// ==========================================

export function formatMediaTime(seconds) {
  if (!seconds || isNaN(seconds) || seconds < 0) return "0:00";
  var m = Math.floor(seconds / 60);
  var s = Math.floor(seconds % 60);
  return m + ":" + (s < 10 ? "0" : "") + s;
}

export function bindVideoCardEvents(card) {
  if (!card || card.dataset.eventsBound === "1") return;
  card.dataset.eventsBound = "1";
  var video = card.querySelector("video.cr-media-video");
  if (!video) return;

  var playBtn = card.querySelector(".cr-vid-play");
  var overlayPlay = card.querySelector(".cr-video-overlay-play");
  var rewindBtn = card.querySelector(".cr-vid-rewind");
  var forwardBtn = card.querySelector(".cr-vid-forward");
  var progressInput = card.querySelector("input.cr-vid-progress");
  var progressFill = card.querySelector(".cr-vid-progress-fill");
  var timeCurrent = card.querySelector(".cr-vid-time-current");
  var timeDuration = card.querySelector(".cr-vid-time-duration");
  var muteBtn = card.querySelector(".cr-vid-mute");
  var fullscreenBtn = card.querySelector(".cr-vid-fullscreen");

  function updatePlayState() {
    if (video.paused) {
      if (playBtn) playBtn.textContent = "▶";
      if (overlayPlay) overlayPlay.style.display = "flex";
    } else {
      if (playBtn) playBtn.textContent = "⏸";
      if (overlayPlay) overlayPlay.style.display = "none";
    }
  }

  function togglePlayPause() {
    if (video.paused) {
      video.play();
    } else {
      video.pause();
    }
    updatePlayState();
  }

  function onVideoLoadedMetadata() {
    if (timeDuration && video.duration) {
      timeDuration.textContent = formatMediaTime(video.duration);
    }
  }

  function onVideoTimeUpdate() {
    if (video.duration && !progressInput.dataset.dragging) {
      var pct = (video.currentTime / video.duration) * 100;
      if (progressInput) progressInput.value = pct;
      if (progressFill) progressFill.style.width = pct + "%";
      if (timeCurrent) timeCurrent.textContent = formatMediaTime(video.currentTime);
    }
  }

  function onVideoEnded() {
    if (playBtn) playBtn.textContent = "▶";
    if (overlayPlay) overlayPlay.style.display = "flex";
    if (progressInput) progressInput.value = 0;
    if (progressFill) progressFill.style.width = "0%";
  }

  video.addEventListener("loadedmetadata", onVideoLoadedMetadata);
  video.addEventListener("timeupdate", onVideoTimeUpdate);
  video.addEventListener("play", updatePlayState);
  video.addEventListener("pause", updatePlayState);
  video.addEventListener("ended", onVideoEnded);

  if (video.readyState >= 1) {
    onVideoLoadedMetadata();
  }

  if (playBtn) {
    playBtn.addEventListener("click", togglePlayPause);
  }
  if (overlayPlay) {
    overlayPlay.addEventListener("click", togglePlayPause);
  }
  var videoPreview = card.querySelector(".cr-video-preview");
  if (videoPreview) {
    function onPreviewClick(e) {
      if (e.target === videoPreview || e.target === video) {
        togglePlayPause();
      }
    }
    videoPreview.addEventListener("click", onPreviewClick);
  }

  if (rewindBtn) {
    function onRewindClick() {
      video.currentTime = Math.max(0, video.currentTime - 10);
      onVideoTimeUpdate();
    }
    rewindBtn.addEventListener("click", onRewindClick);
  }

  if (forwardBtn) {
    function onForwardClick() {
      var maxDur = video.duration || 0;
      video.currentTime = maxDur ? Math.min(maxDur, video.currentTime + 10) : (video.currentTime + 10);
      onVideoTimeUpdate();
    }
    forwardBtn.addEventListener("click", onForwardClick);
  }

  if (progressInput) {
    function onProgressInput() {
      progressInput.dataset.dragging = "1";
      var val = parseFloat(progressInput.value) || 0;
      if (progressFill) progressFill.style.width = val + "%";
      if (video.duration && timeCurrent) {
        var previewSec = (val / 100) * video.duration;
        timeCurrent.textContent = formatMediaTime(previewSec);
      }
    }

    function onProgressChange() {
      progressInput.dataset.dragging = "";
      var val = parseFloat(progressInput.value) || 0;
      if (video.duration) {
        video.currentTime = (val / 100) * video.duration;
      }
      if (progressFill) progressFill.style.width = val + "%";
    }

    progressInput.addEventListener("input", onProgressInput);
    progressInput.addEventListener("change", onProgressChange);
  }

  if (muteBtn) {
    function onMuteClick() {
      video.muted = !video.muted;
      muteBtn.textContent = video.muted ? "🔇" : "🔊";
    }
    muteBtn.addEventListener("click", onMuteClick);
  }

  if (fullscreenBtn) {
    function onFullscreenClick() {
      if (document.fullscreenElement) {
        if (document.exitFullscreen) document.exitFullscreen();
      } else {
        if (video.requestFullscreen) {
          video.requestFullscreen();
        } else if (card.requestFullscreen) {
          card.requestFullscreen();
        }
      }
    }
    fullscreenBtn.addEventListener("click", onFullscreenClick);
  }
}

export function initAllVideoPlayers() {
  var cards = document.querySelectorAll(".cr-video-card[data-video-card='1']");
  for (var ci = 0; ci < cards.length; ci++) {
    bindVideoCardEvents(cards[ci]);
  }
}

// Trigger CSP-safe IPC data-URI fallback when a webview image or video fails to load
function handleMediaElementLoadError(ev) {
  var target = ev && ev.target;
  if (!target || !target.tagName) return;
  if (target.tagName !== "IMG" && target.tagName !== "VIDEO") return;
  if (!target.classList || (!target.classList.contains("md-img") && !target.classList.contains("cr-media-video"))) return;
  if (target.dataset && target.dataset.triedFallback) return;
  if (target.dataset) target.dataset.triedFallback = "1";
  var rawSrc = (target.dataset && (target.dataset.mediaRawSrc || target.dataset.mediaSrc)) || target.getAttribute("src") || "";
  if (rawSrc && typeof window !== "undefined" && typeof window.requestMediaData === "function") {
    window.requestMediaData(target, rawSrc);
  }
}

function openChatImage(event) {
  var image = event.target;
  if (image?.tagName !== "IMG" || !image.classList.contains("md-img") || !image.src) return;
  event.preventDefault();
  event.stopPropagation();
  var api = window.VSCODE_API || window.vscode;
  var source = image.dataset.mediaRawSrc || image.src;
  if (api?.postMessage && !source.startsWith("data:")) {
    var external = /^https?:\/\//i.test(source) && !/vscode-resource|vscode-cdn/i.test(source);
    if (external) api.postMessage({ type: "openExternal", url: source });
    else api.postMessage({ type: "openMediaImage", filePath: source });
    return;
  }

  // Inline images have no file on the extension host.
  var dialog = document.createElement("dialog");
  dialog.className = "cr-inline-image-dialog";
  dialog.setAttribute("aria-label", image.alt || "Image preview");
  var preview = document.createElement("img");
  preview.src = image.src;
  preview.alt = image.alt || "";
  dialog.appendChild(preview);
  function closePreview() { dialog.close(); }
  function discardPreview() { dialog.remove(); }
  dialog.addEventListener("click", closePreview);
  dialog.addEventListener("close", discardPreview);
  document.body.appendChild(dialog);
  dialog.showModal();
}

function handleImageKey(event) {
  if (!event.repeat && (event.key === "Enter" || event.key === " ")) openChatImage(event);
}

export function registerDashboardMediaListeners() {
  if (typeof document === "undefined") return;
  // Use capture phase because img/video load errors do not bubble
  document.addEventListener('keydown', handleImageKey);
  document.addEventListener("error", handleMediaElementLoadError, true);
  document.addEventListener("click", function handleMediaClick(e) {
    var card = e.target.closest(".cr-video-card");
    if (card && card.dataset.eventsBound !== "1") bindVideoCardEvents(card);
    var saveBtn = e.target.closest(".cr-btn-save-media");
    if (saveBtn) {
      if (saveBtn.dataset.saving === "true") return;
      var mediaPath = saveBtn.dataset.mediaPath || saveBtn.getAttribute("data-media-path");
      if (mediaPath) {
        var cleanPath = mediaPath.split("?")[0].split("#")[0];
        var baseName = cleanPath.split("/").pop().split("\\").pop() || ("media_" + Date.now() + ".png");
        try { baseName = decodeURIComponent(baseName); } catch (_) { console.debug("[DASHBOARD] Non-fatal error:", _); }
        saveBtn.dataset.saving = "true";
        saveBtn.dataset.origHtml = saveBtn.innerHTML;
        saveBtn.innerHTML = "⏳ Saving to project...";
        var api = window.VSCODE_API || window.vscode;
        if (api && api.postMessage) {
          api.postMessage({ type: "saveMediaToWorkspace", sourcePath: mediaPath, filePath: mediaPath, targetRelPath: "assets/" + baseName });
        }
      }
      return;
    }
    var copyBtn = e.target.closest(".cr-btn-copy-media");
    if (copyBtn) {
      var copyPath = copyBtn.dataset.mediaPath || copyBtn.getAttribute("data-media-path");
      if (copyPath && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(copyPath).then(function onCopied() {
          var oldText = copyBtn.textContent;
          copyBtn.textContent = "✓ Copied!";
          setTimeout(function resetCopied() { copyBtn.textContent = oldText; }, 2000);
        });
      }
      return;
    }
    openChatImage(e);
  });
}
