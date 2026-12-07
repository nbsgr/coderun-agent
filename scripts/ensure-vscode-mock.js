import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';

var CURRENT_FILE = fileURLToPath(import.meta.url);
var ROOT_DIR = path.resolve(path.dirname(CURRENT_FILE), '..');

function removeBrokenReparseTarget(dirPath) {
  try {
    var stat = fs.lstatSync(dirPath);
    if (stat && (stat.isSymbolicLink() || !fs.existsSync(dirPath))) {
      try {
        fs.rmSync(dirPath, { recursive: true, force: true });
      } catch (rmErr) {
        console.debug('[VSCODE MOCK] rmSync fallback to unlinkSync:', rmErr ? rmErr.message : rmErr);
        fs.unlinkSync(dirPath);
      }
    }
  } catch (lstatErr) {
    if (!lstatErr || lstatErr.code !== 'ENOENT') {
      console.debug('[VSCODE MOCK] lstatSync check:', lstatErr ? lstatErr.message : lstatErr);
    }
  }
}

function ensureDirectoryExists(dirPath) {
  removeBrokenReparseTarget(dirPath);
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function copyFileIfDifferent(sourcePath, targetPath) {
  var shouldCopy = true;
  if (fs.existsSync(targetPath)) {
    var sourceData = fs.readFileSync(sourcePath);
    var targetData = fs.readFileSync(targetPath);
    if (sourceData.equals(targetData)) {
      shouldCopy = false;
    }
  }
  if (shouldCopy) {
    fs.copyFileSync(sourcePath, targetPath);
  }
}

function ensureVsCodeMock() {
  var rootDir = ROOT_DIR;
  var mockDir = path.join(rootDir, 'test', 'mocks', 'vscode');
  var targetDir = path.join(rootDir, 'node_modules', 'vscode');

  if (!fs.existsSync(mockDir)) {
    return;
  }

  ensureDirectoryExists(targetDir);

  var mockFiles = ['package.json', 'index.js'];
  for (var i = 0; i < mockFiles.length; i++) {
    var fileName = mockFiles[i];
    var sourceFile = path.join(mockDir, fileName);
    var targetFile = path.join(targetDir, fileName);
    if (fs.existsSync(sourceFile)) {
      copyFileIfDifferent(sourceFile, targetFile);
    }
  }
}

ensureVsCodeMock();
