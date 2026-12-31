// ==========================================
// NOTICE OUT-OF-BAND EDITS TO OBSERVED FILES
// ==========================================
import * as fs from 'node:fs/promises';
import * as ps from '../../tools/pathSecurity.js';
import * as vl from './verificationLedger.js';

async function stamp(workspace, path) {
  var resolved = ps.resolveSafePath(path, workspace);
  if (!resolved.safe) return 'unavailable';
  try {
    var stat = await fs.stat(resolved.canonicalPath, { bigint: true });
    if (!stat.isFile()) return 'directory';
    return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join('.');
  } catch (error) {
    return error.code === 'ENOENT' ? 'missing' : 'unavailable';
  }
}

// A successful folder removal also accounts for observed children that are now absent.
async function captureRemovedChildren(records, workspace, target) {
  var parent = ps.resolveSafePath(target, workspace);
  if (!parent.safe) return;
  for (var [path, previous] of records) {
    if (path === target || previous === 'missing') continue;
    var child = ps.resolveSafePath(path, workspace);
    if (!child.safe || !ps.compareCanonicalPaths(child.canonicalPath, parent.canonicalPath)) continue;
    if (await stamp(workspace, path) === 'missing' && records.get(path) === previous) records.set(path, 'missing');
  }
}

export async function capture(ctx, workspace, target, tool) {
  if (!workspace || !target || typeof target !== 'string') return;
  var records = ctx.executionBudget?.fileStamps;
  if (records) {
    records.set(target, await stamp(workspace, target));
    ctx.executionBudget.invalidated?.delete(target);
    if (tool === 'delete_folder' && records.get(target) === 'missing') {
      await captureRemovedChildren(records, workspace, target);
    }
  }
}

export async function restore(ctx, workspace) {
  var evidence = ctx.resumeEvidence;
  if (!evidence || !workspace || !Array.isArray(evidence.fileStamps)) return;
  var accepted = new Set();
  for (var row of evidence.fileStamps.slice(-80)) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || !/^\d+\./.test(row[1])) continue;
    if (await stamp(workspace, row[0]) !== row[1]) continue;
    ctx.executionBudget.fileStamps.set(row[0], row[1]);
    accepted.add(row[0]);
  }
  for (var operation of evidence.operations || []) {
    if (!operation?.mutation || !accepted.has(operation.path)) continue;
    ctx.taskOperations ||= [];
    ctx.taskOperations.push(operation);
    ctx.modifiedTargets ||= new Set();
    ctx.modifiedTargets.add(operation.path);
  }
}

export async function refresh(ctx, workspace) {
  var budget = ctx.executionBudget;
  if (!budget?.fileStamps?.size || !workspace) return;
  ctx.emptySandboxDirectories = new Set();
  for (var [target, previous] of budget.fileStamps) {
    var current = await stamp(workspace, target);
    // A scoped sandbox clean removes contents but retains the selected directory.
    if (current === 'directory' && previous === current) {
      var resolved = ps.resolveSafePath(target, workspace);
      var root = ps.getCanonicalSandboxRoot();
      if (resolved.safe && ps.compareCanonicalPaths(resolved.canonicalPath, root) && !ps.compareCanonicalPaths(root, resolved.canonicalPath)) {
        try {
          if (!(await fs.readdir(resolved.canonicalPath)).length) ctx.emptySandboxDirectories.add(target);
        } catch {
          // An unreadable directory cannot prove cleanup.
        }
      }
    }
    if (current === previous) continue;
    budget.fileStamps.delete(target);
    budget.invalidated ||= new Set();
    budget.invalidated.add(target);
    budget.workspaceRevision++;
    vl.invalidate(ctx);
  }
}
