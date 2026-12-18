// ==========================================
// USER SANDBOX DIRECTORY TOOL
// ==========================================

import * as fs from 'fs/promises';
import { existsSync } from 'fs';
import * as path from 'path';
import * as vt from '../shared/verifyCanonicalTarget.js';
import * as rt from '../shared/removeVerifiedTarget.js';
import * as ps from '../pathSecurity.js';

// Inspect, list, or clean ~/.coderun/sandbox scratch files safely
export async function* sandboxTool(args) {
  var action = (args && args.action) || 'status';
  var subpath = (args && args.subpath) || '';
  var canonicalSandbox = ps.getCanonicalSandboxRoot();

  yield { type: 'action', action: 'sandbox', message: 'Sandbox action: ' + action };

  try {
    if (action === 'status') {
      var exists = existsSync(canonicalSandbox);
      var count = 0;
      var totalBytes = 0;
      var fileNames = [];
      if (exists) {
        var entries = await fs.readdir(canonicalSandbox, { withFileTypes: true });
        for (var i = 0; i < entries.length; i++) {
          count++;
          var full = path.join(canonicalSandbox, entries[i].name);
          try {
            var st = await fs.stat(full);
            totalBytes += st.size;
            fileNames.push((entries[i].isDirectory() ? '[DIR] ' : '') + entries[i].name);
          } catch (statErr) {
            console.debug('[TOOLS:SANDBOX] Stat fallback:', statErr ? statErr.message : statErr);
          }
        }
      }
      yield {
        type: 'tool_result',
        tool: 'sandbox',
        success: true,
        action: 'status',
        sandbox_path: canonicalSandbox,
        exists: exists,
        item_count: count,
        total_bytes: totalBytes,
        items: fileNames,
        message: 'Sandbox directory is ready at ' + canonicalSandbox + ' (' + count + ' items, ' + totalBytes + ' bytes)'
      };
      return;
    }

    if (action === 'list') {
      var targetDir = subpath ? path.resolve(canonicalSandbox, subpath) : canonicalSandbox;
      var secCheck = ps.resolveSafePath(targetDir, canonicalSandbox);
      if (!secCheck.safe || secCheck.canonicalPath !== targetDir) {
        yield { type: 'tool_result', tool: 'sandbox', success: false, message: 'Invalid sandbox subpath: ' + subpath };
        return;
      }
      if (!existsSync(targetDir)) {
        yield { type: 'tool_result', tool: 'sandbox', success: true, items: [], message: 'Sandbox path does not exist yet.' };
        return;
      }
      var listEntries = await fs.readdir(targetDir, { withFileTypes: true });
      var itemList = [];
      for (var j = 0; j < listEntries.length; j++) {
        var ent = listEntries[j];
        itemList.push({
          name: ent.name,
          type: ent.isDirectory() ? 'directory' : 'file',
          path: path.join(subpath || '', ent.name).replace(/\\/g, '/')
        });
      }
      yield {
        type: 'tool_result',
        tool: 'sandbox',
        success: true,
        action: 'list',
        sandbox_path: targetDir,
        items: itemList,
        message: 'Listed ' + itemList.length + ' item(s) in sandbox' + (subpath ? ('/' + subpath) : '')
      };
      return;
    }

    if (action === 'clean') {
      var cleanTarget = subpath ? path.resolve(canonicalSandbox, subpath) : canonicalSandbox;
      var secCheckClean = ps.resolveSafePath(cleanTarget, canonicalSandbox);
      if (!secCheckClean.safe || secCheckClean.canonicalPath !== cleanTarget) {
        yield { type: 'tool_result', tool: 'sandbox', success: false, message: 'Invalid sandbox clean path: ' + subpath };
        return;
      }
      var cleanCount = 0;
      if (existsSync(cleanTarget)) {
        var cleanStat = vt.verifyCanonicalTarget(cleanTarget);
        if (cleanStat.isFile() || cleanStat.isSymbolicLink()) {
          await rt.removeVerifiedTarget(cleanTarget, cleanStat, false);
          cleanCount = 1;
        } else if (cleanStat.isDirectory()) {
          var toClean = await fs.readdir(cleanTarget);
          for (var c = 0; c < toClean.length; c++) {
            var itemPath = path.join(cleanTarget, toClean[c]);
            await rt.removeVerifiedTarget(itemPath, vt.verifyCanonicalTarget(itemPath), true);
            cleanCount++;
          }
        }
      }
      yield {
        type: 'tool_result',
        tool: 'sandbox',
        success: true,
        action: 'clean',
        deleted_count: cleanCount,
        message: 'Cleaned ' + cleanCount + ' item(s) from sandbox.'
      };
      return;
    }

    yield {
      type: 'tool_result',
      tool: 'sandbox',
      success: false,
      message: 'Unknown sandbox action: ' + action + '. Valid actions are status, list, clean.'
    };
  } catch (err) {
    yield {
      type: 'tool_result',
      tool: 'sandbox',
      success: false,
      message: 'Sandbox error: ' + err.message
    };
  }
}
