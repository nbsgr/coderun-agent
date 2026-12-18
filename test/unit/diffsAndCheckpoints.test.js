// ==========================================
// DIFFS AND CHECKPOINTS TESTS
// ==========================================

import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as diffManager from '../../src/extension/tools/diffManager.js';
import * as checkpointManager from '../../src/extension/tools/checkpointManager.js';
import { noopResolve } from '../helpers/testEnv.js';

export async function runDiffsAndCheckpointsTests(ctx) {
  var testDir = ctx.testDir;
  // 6. Rejected Diff Lifecycle & Cross-Session Safety
  console.log('--- TEST 6: Rejected Diff Lifecycle & Cross-Session Safety ---');
  var patchEvent1 = { id: 'diff_sec_1', tool: 'write_file', file_path: 'a.js', original_content: '', new_content: 'hello', sessionId: 'session_A', deferred: { resolve: noopResolve } };
  var patchEvent2 = { id: 'diff_sec_2', tool: 'write_file', file_path: 'b.js', original_content: '', new_content: 'world', sessionId: 'session_B', deferred: { resolve: noopResolve } };

  diffManager.storePatch(patchEvent1);
  diffManager.storePatch(patchEvent2);

  var pendingA = diffManager.getPendingPatches('session_A');
  var pendingB = diffManager.getPendingPatches('session_B');
  assert.strictEqual(pendingA.length, 1);
  assert.strictEqual(pendingB.length, 1);

  diffManager.rejectPatch('diff_sec_1');
  assert.strictEqual(diffManager.getPatch('diff_sec_1'), null, 'Rejected patch removed from pending registry');
  console.log('✓ Vector 6 Passed: Rejected diffs are destroyed and cannot be accepted by other sessions.');


  // 7. Empty Existing File Undo Data-Loss Protection
  console.log('--- TEST 7: Empty Existing File Data-Loss Protection ---');
  var emptyFile = path.join(testDir, 'existing_empty.txt');
  fs.writeFileSync(emptyFile, '', 'utf-8');

  var cpId = await checkpointManager.createCheckpoint(emptyFile, testDir, 'session_adv', 'create empty');
  assert.ok(cpId, 'Checkpoint created');

  fs.writeFileSync(emptyFile, 'modified contents', 'utf-8');
  var undoRes = await checkpointManager.undoFile(emptyFile, testDir, 'session_adv');
  assert.strictEqual(undoRes.success, true);
  assert.strictEqual(fs.existsSync(emptyFile), true, 'File must NOT be deleted upon undo');
  assert.strictEqual(fs.readFileSync(emptyFile, 'utf-8'), '', 'Empty content restored successfully');
  console.log('✓ Vector 7 Passed: Empty existing file is preserved upon undo without data loss.');


  // 16. Cross-Session Diff Authorization
  console.log('--- TEST 16: Cross-Session Diff Authorization ---');
  var crossTarget = path.join(testDir, 'cross_session_diff.txt');
  fs.writeFileSync(crossTarget, 'ORIGINAL CONTENT', 'utf-8');

  diffManager.storePatch({
    id: 'diff_sess_A_only',
    tool: 'edit_file',
    file_path: crossTarget,
    original_content: 'ORIGINAL CONTENT',
    new_content: 'SESSION A CONTENT',
    sessionId: 'session_Alpha',
    deferred: { resolve: noopResolve }
  });

  var stolenApply = await diffManager.applyPatch('diff_sess_A_only', testDir, 'session_Beta');
  assert.strictEqual(stolenApply.success, false, 'Session Beta must not be authorized to apply Session Alpha diff');
  assert.ok(stolenApply.message.includes('Unauthorized'), 'Unauthorized message must be returned');

  var legitApply = await diffManager.applyPatch('diff_sess_A_only', testDir, 'session_Alpha');
  assert.strictEqual(legitApply.success, true, 'Session Alpha must be able to apply its own diff');
  console.log('✓ Vector 16 Passed: Session ownership strictly enforced for individual diff operations.');


  // 19. Session-Scoped Checkpoint Context & Trimming Isolation
  console.log('--- TEST 19: Session-Scoped Checkpoint Context & Trimming Isolation ---');
  var cpTargetA = path.join(testDir, 'cp_file_A.txt');
  var cpTargetB = path.join(testDir, 'cp_file_B.txt');
  fs.writeFileSync(cpTargetA, 'CONTENT A', 'utf-8');
  fs.writeFileSync(cpTargetB, 'CONTENT B', 'utf-8');

  await checkpointManager.createCheckpoint(cpTargetA, testDir, 'session_Scope_A', 'Edit A');
  await checkpointManager.createCheckpoint(cpTargetB, testDir, 'session_Scope_B', 'Edit B');

  var ctxA = checkpointManager.getCheckpointContext(5, 'session_Scope_A');
  var ctxB = checkpointManager.getCheckpointContext(5, 'session_Scope_B');

  assert.ok(ctxA.includes('Edit A'), 'Session A context includes Session A checkpoint');
  assert.ok(!ctxA.includes('Edit B'), 'Session A context MUST NOT include Session B checkpoint');
  assert.ok(ctxB.includes('Edit B'), 'Session B context includes Session B checkpoint');
  assert.ok(!ctxB.includes('Edit A'), 'Session B context MUST NOT include Session A checkpoint');
  console.log('✓ Vector 19 Passed: Checkpoint context is strictly isolated per session.');


  // 23. Single Checkpoint Ownership (No Duplicate Checkpoints)
  console.log('--- TEST 23: Single Checkpoint Ownership ---');
  var singleCpTarget = path.join(testDir, 'single_cp_test.txt');
  fs.writeFileSync(singleCpTarget, 'FIRST VERSION', 'utf-8');

  var initialCount = checkpointManager.getCheckpointCount(singleCpTarget, 'session_single_cp');
  assert.strictEqual(initialCount, 0);

  await checkpointManager.createCheckpoint(singleCpTarget, testDir, 'session_single_cp', 'First Edit');
  var countAfterOne = checkpointManager.getCheckpointCount(singleCpTarget, 'session_single_cp');
  assert.strictEqual(countAfterOne, 1, 'Exactly one checkpoint created per mutation');
  console.log('✓ Vector 23 Passed: Single checkpoint ownership verified.');


  // 31. Exact Canonical Path Checkpoint Resolution (Collision Immunity)
  console.log('--- TEST 31: Exact Canonical Path Checkpoint Resolution (Collision Immunity) ---');
  var srcAppDir = path.join(testDir, 'src', 'foo');
  var testAppDir = path.join(testDir, 'tests', 'foo');
  fs.mkdirSync(srcAppDir, { recursive: true });
  fs.mkdirSync(testAppDir, { recursive: true });

  var srcAppPath = path.join(srcAppDir, 'App.java');
  var testAppPath = path.join(testAppDir, 'App.java');

  fs.writeFileSync(srcAppPath, 'class App { /* SRC APP ORIGINAL */ }', 'utf-8');
  fs.writeFileSync(testAppPath, 'class AppTest { /* TEST APP ORIGINAL */ }', 'utf-8');

  var srcCpId = await checkpointManager.createCheckpoint(srcAppPath, testDir, 'session_exact_paths', 'Src App Checkpoint');
  var testCpId = await checkpointManager.createCheckpoint(testAppPath, testDir, 'session_exact_paths', 'Test App Checkpoint');

  assert.ok(srcCpId && testCpId, 'Both checkpoints created successfully');

  // Mutate both files
  fs.writeFileSync(srcAppPath, 'class App { /* SRC MUTATED */ }', 'utf-8');
  fs.writeFileSync(testAppPath, 'class AppTest { /* TEST MUTATED */ }', 'utf-8');

  // Undo ONLY tests/foo/App.java
  var undoTestRes = await checkpointManager.undoFile('tests/foo/App.java', testDir, 'session_exact_paths');
  assert.strictEqual(undoTestRes.success, true, 'tests/foo/App.java undone successfully');

  // Verify tests/foo/App.java was reverted to ORIGINAL
  var testContentAfterUndo = fs.readFileSync(testAppPath, 'utf-8');
  assert.strictEqual(testContentAfterUndo, 'class AppTest { /* TEST APP ORIGINAL */ }', 'tests/foo/App.java was restored');

  // Verify src/foo/App.java remained MUTATED (no collision occurred)
  var srcContentAfterUndo = fs.readFileSync(srcAppPath, 'utf-8');
  assert.strictEqual(srcContentAfterUndo, 'class App { /* SRC MUTATED */ }', 'src/foo/App.java was completely untouched by tests/foo undo');
  console.log('✓ Vector 31 Passed: Exact canonical relative path checkpoint resolution eliminates all cross-directory basename collisions.');


  // 32. Diff Approval Lifecycle & Single Source of Truth
  console.log('--- TEST 32: Diff Approval Lifecycle & Single Source of Truth ---');
  var diffEvent = {
    id: 'diff_test_32',
    file_path: 'src/foo/App.java',
    original_content: 'class App { /* SRC MUTATED */ }',
    new_content: 'class App { /* SRC PATCHED */ }',
    sessionId: 'session_diff_test'
  };
  var diffResolved = false;
  function assignDiffDeferred(resolve) {
    function resolveDiffApproval(res) {
      diffResolved = true;
      resolve(res);
    }
    diffEvent.deferred = { resolve: resolveDiffApproval };
  }

  new Promise(assignDiffDeferred);
  var patch = diffManager.storePatch(diffEvent);
  assert.strictEqual(patch.status, 'pending', 'Patch starts in pending state');

  var applyRes = await diffManager.applyPatch('diff_test_32', testDir, 'session_diff_test');
  assert.strictEqual(applyRes.success, true, 'Patch applied successfully');
  assert.strictEqual(applyRes.status, 'approved', 'Status transitions to approved');
  assert.strictEqual(diffResolved, true, 'Deferred approval promise was resolved');
  console.log('✓ Vector 32 Passed: Centralized diffManager transitions patches cleanly through pending -> approved lifecycle.');


  // 34. Checkpoint Direct ID Lookup & Direct Restoration
  console.log('--- TEST 34: Checkpoint Direct ID Lookup & Direct Restoration ---');
  var directCpFile = path.join(testDir, 'direct_id_test.txt');
  fs.writeFileSync(directCpFile, 'DIRECT ORIGINAL', 'utf-8');
  var directCpId = await checkpointManager.createCheckpoint(directCpFile, testDir, 'session_direct_id', 'Direct ID Checkpoint');
  assert.ok(directCpId, 'Direct checkpoint created');

  fs.writeFileSync(directCpFile, 'DIRECT MUTATED', 'utf-8');

  var directUndoRes = await checkpointManager.undoCheckpointById(directCpId, testDir, 'session_direct_id');
  assert.strictEqual(directUndoRes.success, true, 'Direct ID checkpoint restored');
  assert.strictEqual(fs.readFileSync(directCpFile, 'utf-8'), 'DIRECT ORIGINAL', 'File restored via primary key checkpoint ID');
  console.log('✓ Vector 34 Passed: Direct primary key checkpoint lookup and restoration verified.');


  // 36. Directory Creation Checkpoint & Undo
  console.log('--- TEST 36: Directory Creation Checkpoint & Undo ---');
  var newFolderRel = 'new_test_folder';
  var newFolderFull = path.join(testDir, newFolderRel);
  var createdCpId = await checkpointManager.createFolderCheckpoint(newFolderRel, testDir, 'session_dir_undo', 'Created: ' + newFolderRel, false);
  assert.ok(createdCpId, 'Folder creation checkpoint created');
  fs.mkdirSync(newFolderFull, { recursive: true });
  assert.strictEqual(fs.existsSync(newFolderFull), true, 'Folder created on disk');

  var undoCreateFolderRes = await checkpointManager.undoFile(newFolderRel, testDir, 'session_dir_undo');
  assert.strictEqual(undoCreateFolderRes.success, true, 'Folder creation undone');
  assert.strictEqual(fs.existsSync(newFolderFull), false, 'Newly created folder was cleanly removed on undo');
  console.log('✓ Vector 36 Passed: Directory creation checkpoint and undo verified.');


  // Undo must leave manual changes and the pending checkpoint intact.
  var guardedPath = path.join(testDir, 'manual.txt');
  fs.writeFileSync(guardedPath, 'original');
  var guarded = await checkpointManager.createCheckpoint('manual.txt', testDir, 'manual', 'Edit', null, 'agent');
  fs.writeFileSync(guardedPath, 'human');
  var blocked = await checkpointManager.undoCheckpointById(guarded.id, testDir, 'manual');
  assert.strictEqual(blocked.success, false);
  assert.strictEqual(fs.readFileSync(guardedPath, 'utf8'), 'human');
  fs.writeFileSync(guardedPath, 'agent');
  assert.strictEqual((await checkpointManager.undoFile('manual.txt', testDir, 'manual')).success, true);
  assert.strictEqual(fs.readFileSync(guardedPath, 'utf8'), 'original');

  // 37. Directory Deletion Checkpoint & Subtree Restoration
  console.log('--- TEST 37: Directory Deletion Checkpoint & Subtree Restoration ---');
  var delFolderRel = 'deleted_test_folder';
  var delFolderFull = path.join(testDir, delFolderRel);
  fs.mkdirSync(delFolderFull, { recursive: true });
  fs.writeFileSync(path.join(delFolderFull, 'file1.txt'), 'FILE 1 CONTENT', 'utf-8');
  fs.writeFileSync(path.join(delFolderFull, 'file2.txt'), 'FILE 2 CONTENT', 'utf-8');

  var delCpId = await checkpointManager.createFolderDeleteCheckpoint(delFolderRel, testDir, 'session_dir_del_undo', 'Deleted: ' + delFolderRel);
  assert.ok(delCpId, 'Folder delete checkpoint created');

  // Delete folder from disk
  fs.rmSync(delFolderFull, { recursive: true, force: true });
  assert.strictEqual(fs.existsSync(delFolderFull), false, 'Folder removed from disk');

  // Undo folder deletion
  var undoDelFolderRes = await checkpointManager.undoFile(delFolderRel, testDir, 'session_dir_del_undo');
  assert.strictEqual(undoDelFolderRes.success, true, 'Folder deletion undone. ' + undoDelFolderRes.message);
  assert.strictEqual(fs.existsSync(delFolderFull), true, 'Folder recreated');
  assert.strictEqual(fs.readFileSync(path.join(delFolderFull, 'file1.txt'), 'utf-8'), 'FILE 1 CONTENT', 'file1.txt restored');
  assert.strictEqual(fs.readFileSync(path.join(delFolderFull, 'file2.txt'), 'utf-8'), 'FILE 2 CONTENT', 'file2.txt restored');
  console.log('✓ Vector 37 Passed: Directory deletion checkpoint and full subtree restoration verified.');

}
