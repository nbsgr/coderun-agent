// Serialize profile and secret changes so migration cannot replay an obsolete profile.
var tail = Promise.resolve();

export function queueProfileWrite(operation) {
  var result = tail.then(operation);
  tail = result.then(release, release);
  return result;
}

function release() {
  return undefined;
}
