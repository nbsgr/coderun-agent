// ==========================================
// SOURCE CONTRACT HELPERS
// ==========================================

import * as fs from 'fs';
import * as path from 'path';

// Read a single file or concatenate all .js/.css files under a directory for contract checks
export function readContractSource(relPath) {
  var targetPath = path.resolve(relPath);
  if (!fs.existsSync(targetPath)) {
    return '';
  }
  var stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    return fs.readFileSync(targetPath, 'utf8');
  }
  var parts = [];
  collectFilesRecursive(targetPath, parts);
  return parts.join('\n');
}

function collectFilesRecursive(dirPath, outParts) {
  var entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (var i = 0; i < entries.length; i++) {
    var entry = entries[i];
    var fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(fullPath, outParts);
    } else if (entry.isFile() && /\.(js|cjs|css|json)$/i.test(entry.name)) {
      outParts.push(fs.readFileSync(fullPath, 'utf8'));
    }
  }
}
