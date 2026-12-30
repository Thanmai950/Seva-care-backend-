/* What the hospital's rules expect from a browser, for the small JavaScript engine inside the Android app.
   The app supplies: phoneRandom(n), phoneSha256(hex), phonePbkdf2(password, salt, rounds). Bytes travel as hex. */
(() => {
  const g = globalThis, hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join(''), bytes = h => Uint8Array.from(h.match(/../g) ?? [], x => parseInt(x, 16));
  const utf8 = s => { const e = unescape(encodeURIComponent(s)), out = new Uint8Array(e.length); for (let i = 0; i < e.length; i++) out[i] = e.charCodeAt(i); return out; };
  const text = b => decodeURIComponent(escape(String.fromCharCode(...new Uint8Array(b))));
  g.TextEncoder ??= class { encode(s) { return utf8(String(s)); } };
  if (!g.crypto?.subtle) g.crypto = {
    getRandomValues(a) { new Uint8Array(a.buffer, a.byteOffset, a.byteLength).set(bytes(phoneRandom(a.byteLength))); return a; },
    randomUUID() { const b = bytes(phoneRandom(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128; return hex(b).replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5'); },
    subtle: { digest: async (_, b) => bytes(phoneSha256(hex(new Uint8Array(b)))).buffer, importKey: async (_, b) => b, deriveBits: async (o, key) => bytes(phonePbkdf2(text(key), text(o.salt), o.iterations)).buffer },
  };
  g.structuredClone ??= x => {
    if (x === null || typeof x !== 'object') return x;
    if (Array.isArray(x)) return x.map(g.structuredClone);
    if (x instanceof Date) return new Date(x);
    const out = {}; for (const k in x) out[k] = g.structuredClone(x[k]); return out;
  };
  if (g.Intl) return;

  // Dates and rupees, as a browser writes them for India in the app's four languages.
  const M = { en: ['Jan,Feb,Mar,Apr,May,Jun,Jul,Aug,Sept,Oct,Nov,Dec', 'January,February,March,April,May,June,July,August,September,October,November,December', 'Sun,Mon,Tue,Wed,Thu,Fri,Sat'] };
  Object.assign(M, {
    hi: ['जन॰,फ़र॰,मार्च,अप्रैल,मई,जून,जुल॰,अग॰,सित॰,अक्टू॰,नव॰,दिस॰', 'जनवरी,फ़रवरी,मार्च,अप्रैल,मई,जून,जुलाई,अगस्त,सितंबर,अक्टूबर,नवंबर,दिसंबर', 'रवि,सोम,मंगल,बुध,गुरु,शुक्र,शनि'],
    kn: ['ಜನ,ಫೆಬ್ರ,ಮಾರ್ಚ್,ಏಪ್ರಿ,ಮೇ,ಜೂನ್,ಜುಲೈ,ಆಗ,ಸೆಪ್ಟೆಂ,ಅಕ್ಟೋ,ನವೆಂ,ಡಿಸೆಂ', 'ಜನವರಿ,ಫೆಬ್ರವರಿ,ಮಾರ್ಚ್,ಏಪ್ರಿಲ್,ಮೇ,ಜೂನ್,ಜುಲೈ,ಆಗಸ್ಟ್,ಸೆಪ್ಟೆಂಬರ್,ಅಕ್ಟೋಬರ್,ನವೆಂಬರ್,ಡಿಸೆಂಬರ್', 'ಭಾನು,ಸೋಮ,ಮಂಗಳ,ಬುಧ,ಗುರು,ಶುಕ್ರ,ಶನಿ'],
    te: ['జన,ఫిబ్ర,మార్చి,ఏప్రి,మే,జూన్,జులై,ఆగ,సెప్టెం,అక్టో,నవం,డిసెం', 'జనవరి,ఫిబ్రవరి,మార్చి,ఏప్రిల్,మే,జూన్,జులై,ఆగస్టు,సెప్టెంబర్,అక్టోబర్,నవంబర్,డిసెంబర్', 'ఆది,సోమ,మంగళ,బుధ,గురు,శుక్ర,శని'],
  });
  for (const l in M) M[l] = M[l].map(x => x.split(','));
  const words = (d, locale, o) => {
    const t = new Date(d.getTime() + 5.5 * 3_600_000), l = String(locale ?? 'en').slice(0, 2), [short, long, week] = M[l] ?? M.en, m = t.getUTCMonth();
    const day = [o.day && t.getUTCDate(), o.month && (o.month === 'long' ? long : short)[m], o.year && t.getUTCFullYear()].filter(Boolean).join(' ');
    const h = t.getUTCHours(), time = o.hour && `${h % 12 || 12}:${String(t.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
    const all = [o.weekday && week[t.getUTCDay()], day, time].filter(Boolean); return (l === 'te' ? all.reverse() : all).join(', ');
  };
  Date.prototype.toLocaleDateString = Date.prototype.toLocaleTimeString = Date.prototype.toLocaleString = function (l, o = {}) { return words(this, l, o); };
  Number.prototype.toLocaleString = function (_, o = {}) {
    const [whole, part] = Math.abs(this).toFixed(o.maximumFractionDigits ?? 0).split('.');
    return (this < 0 ? '-' : '') + whole.replace(/(\d)(?=(\d\d)+\d$)/g, '$1,') + (part ? '.' + part : '');
  };
})();
