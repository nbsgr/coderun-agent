// Fallback only. Dimensions, duration and document pages can change provider costs.
export function mediaTokens(message, embeddedImages) {
  var images = message.images?.length || (message.image ? 1 : 0);
  var total = 1500 * Math.max(embeddedImages || 0, images);
  for (var file of message.attachments || []) {
    var data = file.file_data || '';
    var bytes = Math.max(0, data.length - data.indexOf(',') - 1) * 0.75;
    if (data.startsWith('data:audio/')) total += Math.max(256, Math.ceil(bytes / 640));
    else if (data.startsWith('data:video/')) total += Math.max(1500, Math.ceil(bytes / 300));
    else total += Math.max(1500, Math.ceil(bytes / 24));
  }
  return total;
}
