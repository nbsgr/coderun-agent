// Keep native grammar and inflected words intact. Only normalize whole
// transliterated coding terms, never arbitrary substrings or identifiers.
var terms = new Map([
  ['జావాస్క్రిప్ట్', 'JavaScript'], ['జావా', 'Java'], ['జావాస్క్రిప్టు', 'JavaScript'],
  ['టైప్‌స్క్రిప్ట్', 'TypeScript'], ['టైప్స్క్రిప్ట్', 'TypeScript'],
  ['స్క్రిప్ట్', 'script'], ['ఫైల్', 'file'], ['ఫైల్స్', 'files'],
  ['ఎర్రర్', 'error'], ['ఎరర్', 'error'], ['ఫిక్స్', 'fix'],
  ['క్రియేట్', 'create'], ['ప్రాజెక్ట్', 'project'], ['ఫంక్షన్', 'function'],
  ['డేటాబేస్', 'database'], ['కోడ్', 'code'], ['టెస్ట్', 'test'], ['టెస్ట్స్', 'tests'],
  ['పైథాన్', 'Python'], ['ఫోల్డర్', 'folder'], ['సర్వర్', 'server'],
  ['जावास्क्रिप्ट', 'JavaScript'], ['जावा', 'Java'], ['टाइपस्क्रिप्ट', 'TypeScript'],
  ['स्क्रिप्ट', 'script'], ['फ़ाइल', 'file'], ['फाइल', 'file'], ['प्रोजेक्ट', 'project'],
  ['एरर', 'error'], ['फिक्स', 'fix'], ['फ़िक्स', 'fix'], ['क्रिएट', 'create'],
  ['कोड', 'code'], ['फंक्शन', 'function'], ['टेस्ट', 'test'], ['टेस्ट्स', 'tests'],
  ['सर्वर', 'server'], ['फोल्डर', 'folder'], ['पायथन', 'Python']
]);

function token(word) {
  return word.text.replace(/[.,?!।'…]+$/u, '');
}

function spelling(word, value) {
  return { ...word, text: value + word.text.slice(token(word).length) };
}

// A number or another word beside "script" can be genuine. Require the
// English decoder to confirm ambiguous readings against the same audio.
export function normalizeCodingWords(words, recognizeEnglish) {
  var result = [];
  for (var i = 0; i < words.length; i++) {
    var word = words[i];
    var key = token(word);
    var term = terms.get(key);
    if (term === 'script' && i > 0) {
      var previous = words[i - 1];
      var next = words[i + 1];
      var following = words[i + 2];
      var end = following && terms.has(token(following)) ? following : next || word;
      var english = recognizeEnglish(previous.start, end.end);
      if (/\bjavascript\b/i.test(english)) {
        if (/^(జావా|జాబ్|జాన|జావ|जावा|जॉब)$/u.test(token(previous))) result.pop();
        term = 'JavaScript';
        if (next && token(next) === '5' && /\bjavascript file\b/i.test(english)) {
          result.push(spelling(word, term));
          result.push(spelling(next, 'file'));
          i++;
          continue;
        }
      } else if (/\btypescript\b/i.test(english) && /^(టైప్|टाइप)$/u.test(token(previous))) {
        result.pop();
        term = 'TypeScript';
      }
    }
    result.push(term ? spelling(word, term) : word);
  }
  // The Telugu pack sometimes appends an unmatched quote after a period.
  var last = result[result.length - 1];
  if (last && /[\u0c00-\u0c7f]\.'$/u.test(last.text)) {
    result[result.length - 1] = { ...last, text: last.text.slice(0, -1) };
  }
  return result;
}
