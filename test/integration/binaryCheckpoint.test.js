// testBinaryCheckpoint.js - Undo must restore files byte-for-byte.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import * as checkpointManager from '../../src/extension/tools/checkpointManager.js';
import * as projectKnowledge from '../../src/extension/context/knowledge/projectKnowledge.js';

var workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'coderun-binary-cp-'));
var session = 'session_binary_cp';

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function fakePng(size) {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
    crypto.randomBytes(size)
  ]);
}

var cases = [
  { name: 'binary PNG-like', data: fakePng(64 * 1024) },
  { name: 'plain ASCII text', data: Buffer.from('hello world\n', 'utf-8') },
  { name: 'UTF-8 BOM CRLF emoji', data: Buffer.from('\uFEFFline1\r\nline2 \u{1F680}\r\n', 'utf-8') },
  { name: 'Latin-1 text', data: Buffer.from([0x63, 0x61, 0x66, 0xe9]) },
  { name: 'empty file', data: Buffer.alloc(0) }
];

try {
  for (var i = 0; i < cases.length; i++) {
    var c = cases[i];
    var rel = 'case_' + i + '.dat';
    var full = path.join(workspace, rel);
    fs.writeFileSync(full, c.data);
    var before = sha256(full);

    var cpId = await checkpointManager.createCheckpoint(rel, workspace, session, 'Deleted: ' + rel);
    assert.ok(cpId, c.name + ': checkpoint must be created');
    fs.unlinkSync(full);

    var res = await checkpointManager.undoFile(rel, workspace, session);
    assert.strictEqual(res.success, true, c.name + ': undo must succeed');
    assert.strictEqual(sha256(full), before, c.name + ': restored file must be byte-identical');
  }

  var editRel = 'edit_me.bin';
  var editFull = path.join(workspace, editRel);
  fs.writeFileSync(editFull, fakePng(2048));
  var editBefore = sha256(editFull);
  assert.ok(await checkpointManager.createCheckpoint(editRel, workspace, session, 'Edited: ' + editRel));
  fs.writeFileSync(editFull, 'overwritten');
  assert.strictEqual((await checkpointManager.undoFile(editRel, workspace, session)).success, true);
  assert.strictEqual(sha256(editFull), editBefore);

  var folderRel = 'folder_to_delete';
  var folderFull = path.join(workspace, folderRel);
  fs.mkdirSync(path.join(folderFull, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(folderFull, 'a.txt'), 'text file\r\n');
  fs.writeFileSync(path.join(folderFull, 'sub', 'b.png'), fakePng(4096));
  var textHash = sha256(path.join(folderFull, 'a.txt'));
  var pngHash = sha256(path.join(folderFull, 'sub', 'b.png'));
  assert.ok(await checkpointManager.createFolderDeleteCheckpoint(folderRel, workspace, session, 'Deleted: ' + folderRel));
  fs.rmSync(folderFull, { recursive: true, force: true });
  assert.strictEqual((await checkpointManager.undoFile(folderRel, workspace, session)).success, true);
  assert.strictEqual(sha256(path.join(folderFull, 'a.txt')), textHash);
  assert.strictEqual(sha256(path.join(folderFull, 'sub', 'b.png')), pngHash);

  var bigRel = 'too_big.bin';
  fs.writeFileSync(path.join(workspace, bigRel), fakePng(10 * 1024 * 1024 + 1));
  assert.strictEqual(await checkpointManager.createCheckpoint(bigRel, workspace, session, 'Deleted: ' + bigRel), null);

  var bigFolder = 'too_big_folder';
  fs.mkdirSync(path.join(workspace, bigFolder), { recursive: true });
  fs.writeFileSync(path.join(workspace, bigFolder, 'large.bin'), fakePng(10 * 1024 * 1024 + 1));
  assert.strictEqual(await checkpointManager.createFolderDeleteCheckpoint(bigFolder, workspace, session, 'Deleted: ' + bigFolder), null);

  var legacyRel = 'legacy.txt';
  var legacyFull = path.join(workspace, legacyRel);
  projectKnowledge.addCheckpoint({
    id: 'cp_legacy_binary_test',
    file_path: legacyRel,
    content: 'legacy content',
    created_at: Date.now(),
    session_id: session,
    label: 'Deleted: ' + legacyRel,
    existed: 1
  });
  assert.strictEqual((await checkpointManager.undoCheckpointById('cp_legacy_binary_test', workspace, session)).success, true);
  assert.strictEqual(fs.readFileSync(legacyFull, 'utf-8'), 'legacy content');

  console.log('ALL BINARY CHECKPOINT TESTS PASSED');
} finally {
  fs.rmSync(workspace, { recursive: true, force: true });
}
