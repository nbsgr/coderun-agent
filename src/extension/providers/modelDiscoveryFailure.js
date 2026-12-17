// ==========================================
// FORMAT MODEL DISCOVERY FAILURES FOR THE CONSOLE
// ==========================================

// SDK messages may echo credentials, complete requests and private endpoint paths.
export function modelDiscoveryFailure(error) {
  var status = Number(error?.status || error?.statusCode);
  if (Number.isInteger(status) && status >= 400 && status < 600) return 'HTTP ' + status;
  if (['ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET'].includes(error?.code)) return error.code;
  return 'Connection failed';
}
