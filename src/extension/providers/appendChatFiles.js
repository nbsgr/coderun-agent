// Chat Completions uses file and input_audio parts, distinct from Responses.
export function appendChatFiles(parts, files) {
  for (var file of files) {
    if (file.file_id) {
      parts.push({ type: 'file', file: { file_id: file.file_id } });
    } else if (file.file_data?.startsWith('data:application/pdf;base64,')) {
      parts.push({ type: 'file', file: { filename: file.filename, file_data: file.file_data } });
    } else if (/^data:audio\/(mpeg|wav);base64,/.test(file.file_data)) {
      var format = file.file_data.startsWith('data:audio/wav') ? 'wav' : 'mp3';
      parts.push({ type: 'input_audio', input_audio: { format, data: file.file_data.split(',')[1] } });
    } else throw new Error('This attachment needs conversion before Chat Completions can accept it.');
  }
}
