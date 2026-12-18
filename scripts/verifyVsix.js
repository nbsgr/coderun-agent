// ==========================================
// VERIFY RELEASE CONTENT WITHOUT BUILDING OR EXTRACTING A VSIX
// ==========================================
import * as fs from 'node:fs';
import * as az from 'adm-zip';
import * as pa from 'node:path';

var manifest = JSON.parse(fs.readFileSync('package.json', 'utf8'));
var file = process.argv[2] || manifest.name + '-' + manifest.version + '.vsix';
var archive = new az.default(file);
var packaged = JSON.parse(archive.readAsText('extension/package.json'));
var failures = [];
for (var key of ['name', 'publisher', 'version', 'main']) {
  if (packaged[key] !== manifest[key]) failures.push('Manifest mismatch ' + key);
}
var expected = new Set();
for (var name of fs.readdirSync('src', { recursive: true })) {
  var path = pa.join('src', name);
  if (!fs.statSync(path).isFile()) continue;
  var entry = 'extension/' + path.split(pa.sep).join('/');
  expected.add(entry);
  var bytes = archive.readFile(entry);
  if (!bytes) failures.push('Missing ' + path);
  else if (!bytes.equals(fs.readFileSync(path))) failures.push('Changed ' + path);
}
for (var item of archive.getEntries()) {
  if (!item.isDirectory && item.entryName.startsWith('extension/src/') && !expected.has(item.entryName)) {
    failures.push('Unexpected ' + item.entryName);
  }
}
if (failures.length) {
  console.error('[RELEASE] ' + failures.length + ' mismatches in ' + file, failures);
  process.exitCode = 1;
} else {
  console.log('[RELEASE] Verified ' + expected.size + ' source files in ' + file);
}
