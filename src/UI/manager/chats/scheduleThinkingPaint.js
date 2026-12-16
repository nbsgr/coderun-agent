// ==========================================
// COALESCE REASONING UPDATES WITH THE DISPLAY REFRESH
// ==========================================

// Keep the text snapshot separate from the live state so a new block cannot overwrite it.
export function scheduleThinkingPaint(element, text) {
  if (!element) return;
  element._pendingThinking = text;
  if (element._thinkingQueued) return;
  element._thinkingQueued = true;
  function paint() {
    element._thinkingQueued = false;
    var next = element._pendingThinking;
    delete element._pendingThinking;
    var follow = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
    element.textContent = next;
    if (follow) element.scrollTop = element.scrollHeight;
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(paint);
  else paint();
}
