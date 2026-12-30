// ==========================================
// PLANNING CHECKLIST PARSING HELPERS
// ==========================================

// Parse markdown checkbox or numbered checklist items from a plan string
export function extractChecklistItems(text) {
  var rawLines = String(text || '').split('\n');
  var items = [];
  var currentItem = null;

  for (var i = 0; i < rawLines.length; i++) {
    var rawLine = rawLines[i];
    var trimmed = rawLine.trim();
    if (!trimmed) continue;

    var match = trimmed.match(/^[-*]\s*\[([ /xX!→>✓])\]\s*(?:#([\w.-]+?)[.):]?(?=\s|$)|(\d+|[\w.-]+?(?=[:.)](?:\s|$)))[.):]?(?=\s|$))?\s*(.*)$/);
    if (match) {
      if (currentItem) {
        items.push(currentItem);
      }
      var mark = match[1];
      var rawId = match[2] || match[3] || null;
      var desc = match[4] || '';
      var status = (mark === 'x' || mark === 'X' || mark === '✓')
        ? 'completed'
        : (mark === '!' ? 'failed' : ((mark === '→' || mark === '>' || mark === '/') ? 'active' : 'pending'));
      currentItem = {
        mark: mark,
        explicitId: rawId,
        description: desc,
        status: status
      };
    } else if (currentItem && (rawLine.startsWith('  ') || rawLine.startsWith('\t'))) {
      currentItem.description += ' ' + trimmed;
    }
  }

  if (currentItem) {
    items.push(currentItem);
  }

  if (items.length === 0) {
    var numAutoId = 0;
    var numCurrent = null;

    for (var j = 0; j < rawLines.length; j++) {
      var nLine = rawLines[j];
      var nTrimmed = nLine.trim();
      if (!nTrimmed) continue;

      var numMatch = nTrimmed.match(/^(?:#?(\d+)[.):]\s+|\b(\d+)[.)]\s+)(.*)$/);
      if (numMatch) {
        if (numCurrent) {
          items.push(numCurrent);
        }
        numAutoId++;
        var numRawId = numMatch[1] || numMatch[2] || String(numAutoId);
        var cleanNumId = String(numRawId).replace(/[.:)]+$/, '');
        var numDesc = numMatch[3] || nTrimmed;
        numCurrent = {
          mark: ' ',
          explicitId: cleanNumId,
          description: numDesc,
          status: 'pending'
        };
      } else if (numCurrent && (nLine.startsWith('  ') || nLine.startsWith('\t'))) {
        numCurrent.description += ' ' + nTrimmed;
      }
    }

    if (numCurrent) {
      items.push(numCurrent);
    }
  }

  return items;
}

// Collect flattened task entries from an active plan object
export function getExistingPlanTasks(activePlan) {
  var list = [];
  if (!activePlan) return list;
  if (activePlan.phases && Array.isArray(activePlan.phases)) {
    for (var p = 0; p < activePlan.phases.length; p++) {
      var phase = activePlan.phases[p];
      if (phase.tasks && Array.isArray(phase.tasks)) {
        for (var t = 0; t < phase.tasks.length; t++) {
          list.push(phase.tasks[t]);
        }
      }
    }
  } else if (activePlan.steps && Array.isArray(activePlan.steps)) {
    for (var s = 0; s < activePlan.steps.length; s++) {
      list.push(activePlan.steps[s]);
    }
  }
  return list;
}

// Match an extracted checklist item to an existing plan task ID
export function resolveMatchingTaskId(explicitId, desc, existingTasks, usedTaskIds, fallbackOrder) {
  if (explicitId) {
    var expStr = String(explicitId).trim();
    usedTaskIds[expStr] = true;
    return expStr;
  }

  var lowerDesc = String(desc || '').toLowerCase().trim();
  if (lowerDesc && existingTasks && existingTasks.length) {
    for (var i = 0; i < existingTasks.length; i++) {
      var exId = String(existingTasks[i].id).trim();
      if (usedTaskIds[exId]) continue;
      var exDesc = String(existingTasks[i].description || '').toLowerCase().trim();
      if (exDesc === lowerDesc) {
        usedTaskIds[exId] = true;
        return exId;
      }
    }

    for (var j = 0; j < existingTasks.length; j++) {
      var exIdSub = String(existingTasks[j].id).trim();
      if (usedTaskIds[exIdSub]) continue;
      var exDescSub = String(existingTasks[j].description || '').toLowerCase().trim();
      if (exDescSub && (exDescSub.includes(lowerDesc) || lowerDesc.includes(exDescSub))) {
        usedTaskIds[exIdSub] = true;
        return exIdSub;
      }
    }
  }

  var fallbackId = String(fallbackOrder);
  usedTaskIds[fallbackId] = true;
  return fallbackId;
}
