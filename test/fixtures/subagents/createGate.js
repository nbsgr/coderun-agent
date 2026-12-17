// ==========================================
// CONTROL ASYNCHRONOUS CHILD TESTS
// ==========================================
// Release the waiting runner from the test.
export function createGate() {
  var gate = {};
  function register(resolve) {
    gate.resolve = resolve;
  }
  gate.promise = new Promise(register);
  return gate;
}
