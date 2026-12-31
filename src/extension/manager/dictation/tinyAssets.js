import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

var source = 'https://raw.githubusercontent.com/dkaraush/tinyasr/c2e03f26442ab2e4b9e14c3919a85eede2f86d84/';
export var packs = { en: 'en-ru-uk.tzf.gz', hi: 'hi-mr-ur.tzf.gz', te: 'ta-te-kn-ml.tzf.gz' };
var manifest = {
  'tinyasr.wasm': [885977, 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7'],
  'tinylid.bin.gz': [3878012, '3c5a84e8ef21c8245f07a9fe1f3ea2c0bf1366b2a2db7ecc26668d491ecf8e79'],
  'silero_vad.onnx.gz': [1936861, '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13'],
  [packs.en]: [33400935, '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53'],
  [packs.hi]: [31845599, '5f537351717b1770462a9d5b5c073e02a8f861b7610afcf517f7b7127cff3840'],
  [packs.te]: [38749394, '650a602c38c3472f0edc7aed79419fa059dc1b8887dc2e49e2333503add04853']
};

function verify(name, data) {
  var [size, digest] = manifest[name];
  if (data.length !== size || createHash('sha256').update(data).digest('hex') !== digest) {
    throw new Error('TinyASR integrity check failed for ' + name);
  }
}

export function readVerifiedAsset(directory, name) {
  var data = fs.readFileSync(path.join(directory, name));
  verify(name, data);
  return data;
}

export function tinyCached(directory) {
  for (var name of Object.keys(manifest)) {
    var stat = fs.statSync(path.join(directory, name), { throwIfNoEntry: false });
    if (stat?.size !== manifest[name][0]) return false;
  }
  return true;
}

export async function missingAssets(directory) {
  var missing = [];
  for (var name of Object.keys(manifest)) {
    try {
      verify(name, await fs.promises.readFile(path.join(directory, name)));
    } catch (error) {
      if (error.code && error.code !== 'ENOENT') throw error;
      missing.push(name);
    }
  }
  return missing;
}

async function fetchAsset(directory, name, report, fetchAssetUrl) {
  var response = await fetchAssetUrl(source + (name === 'tinyasr.wasm' ? 'web/' : 'models/') + name, {
    signal: AbortSignal.timeout(600000)
  });
  if (!response.ok) throw new Error('TinyASR download failed for ' + name + ' (HTTP ' + response.status + ').');
  var bytes = Buffer.alloc(manifest[name][0]);
  var offset = 0;
  for await (var chunk of response.body) {
    bytes.set(chunk, offset);
    offset += chunk.length;
    report(name, chunk.length);
  }
  verify(name, bytes.subarray(0, offset));
  var destination = path.join(directory, name);
  var temp = destination + '.' + randomUUID() + '.part';
  try {
    await fs.promises.writeFile(temp, bytes, { flag: 'wx' });
    await fs.promises.rename(temp, destination);
  } finally {
    await fs.promises.rm(temp, { force: true });
  }
}

export async function downloadTinyAssets(directory, progress, fetchAssetUrl = fetch) {
  var missing = await missingAssets(directory);
  var total = 0;
  var received = 0;
  var previous = 0;
  for (var name of missing) total += manifest[name][0];
  function report(file, count) {
    received += count;
    var percent = Math.floor(100 * received / total);
    if (percent > previous) {
      progress?.report({ increment: percent - previous, message: percent + '% · ' + file });
      previous = percent;
    }
  }
  await fs.promises.mkdir(directory, { recursive: true });
  for (var file of missing) await fetchAsset(directory, file, report, fetchAssetUrl);
}
