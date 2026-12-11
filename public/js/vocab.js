// Sign dictionary: categories (modelled on common sign-language reference charts),
// meanings in English and Hindi, output languages, and the offline fallback.

export const SIGN_LANGS = {
  asl: { short: 'ASL', name: 'American Sign Language' },
  isl: { short: 'ISL', name: 'Indian Sign Language' },
};

// BCP-47 codes are used for speech output.
export const TARGET_LANGS = [
  { name: 'English', code: 'en-US' },
  { name: 'Hindi', code: 'hi-IN' },
  { name: 'Marathi', code: 'mr-IN' },
  { name: 'Bengali', code: 'bn-IN' },
  { name: 'Gujarati', code: 'gu-IN' },
  { name: 'Punjabi', code: 'pa-IN' },
  { name: 'Tamil', code: 'ta-IN' },
  { name: 'Telugu', code: 'te-IN' },
  { name: 'Kannada', code: 'kn-IN' },
  { name: 'Malayalam', code: 'ml-IN' },
  { name: 'Urdu', code: 'ur-IN' },
  { name: 'Spanish', code: 'es-ES' },
  { name: 'French', code: 'fr-FR' },
  { name: 'German', code: 'de-DE' },
  { name: 'Arabic', code: 'ar-SA' },
  { name: 'Japanese', code: 'ja-JP' },
  { name: 'Chinese', code: 'zh-CN' },
];

// gloss -> [English, Hindi]
export const MEANINGS = {
  // colours
  RED: ['red', 'लाल'], ORANGE: ['orange', 'नारंगी'], YELLOW: ['yellow', 'पीला'], GREEN: ['green', 'हरा'],
  BLUE: ['blue', 'नीला'], PURPLE: ['purple', 'बैंगनी'], PINK: ['pink', 'गुलाबी'], BROWN: ['brown', 'भूरा'],
  WHITE: ['white', 'सफ़ेद'], GRAY: ['gray', 'स्लेटी'], BLACK: ['black', 'काला'], COLOR: ['colour', 'रंग'],
  // pronouns
  'I-ME': ['I/me', 'मैं'], YOU: ['you', 'आप'], 'YOU-PLURAL': ['you all', 'आप सब'],
  HE: ['he', 'वह'], SHE: ['she', 'वह'], IT: ['it', 'यह'], 'HE-SHE-IT': ['he/she/it', 'वह'],
  WE: ['we', 'हम'], 'WE-US': ['we/us', 'हम'], THEY: ['they', 'वे'], YOURSELF: ['yourself', 'खुद'],
  // possessives
  'MY-MINE': ['my/mine', 'मेरा'], YOUR: ['your', 'आपका'], 'HIS-HER': ['his/her', 'उसका'], OUR: ['our', 'हमारा'], THEIR: ['their', 'उनका'],
  // question words
  WHO: ['who', 'कौन'], WHAT: ['what', 'क्या'], WHERE: ['where', 'कहाँ'], WHEN: ['when', 'कब'],
  WHY: ['why', 'क्यों'], HOW: ['how', 'कैसे'], MANY: ['many', 'कितने'],
  // days & time
  SUNDAY: ['Sunday', 'रविवार'], MONDAY: ['Monday', 'सोमवार'], TUESDAY: ['Tuesday', 'मंगलवार'],
  WEDNESDAY: ['Wednesday', 'बुधवार'], THURSDAY: ['Thursday', 'गुरुवार'], FRIDAY: ['Friday', 'शुक्रवार'],
  SATURDAY: ['Saturday', 'शनिवार'], TODAY: ['today', 'आज'], TOMORROW: ['tomorrow', 'कल'], YESTERDAY: ['yesterday', 'कल (बीता)'],
  // greetings & meetings
  HELLO: ['hello', 'नमस्ते'], 'HOW-ARE-YOU': ['how are you', 'आप कैसे हैं'], ALRIGHT: ['alright', 'ठीक है'],
  'GOOD-MORNING': ['good morning', 'सुप्रभात'], 'GOOD-AFTERNOON': ['good afternoon', 'नमस्कार'],
  'GOOD-EVENING': ['good evening', 'शुभ संध्या'], 'GOOD-NIGHT': ['good night', 'शुभ रात्रि'],
  'THANK-YOU': ['thank you', 'धन्यवाद'], PLEASED: ['pleased to meet you', 'मिलकर खुशी हुई'],
  PLEASE: ['please', 'कृपया'], YES: ['yes', 'हाँ'], NO: ['no', 'नहीं'], SORRY: ['sorry', 'माफ़ कीजिए'],
  NAME: ['name', 'नाम'], HELP: ['help', 'मदद'], WAIT: ['wait', 'रुकिए'], UNDERSTAND: ['understand', 'समझ'],
  GOOD: ['good', 'अच्छा'], BAD: ['bad', 'बुरा'], PEACE: ['peace', 'शांति'], 'I-LOVE-YOU': ['I love you', 'मुझे तुमसे प्यार है'],
  WORK: ['work', 'काम'], JOB: ['job', 'नौकरी'], DEAF: ['deaf', 'बधिर'], BYE: ['bye', 'अलविदा'],
  NAMASTE: ['namaste', 'नमस्ते'], MORNING: ['morning', 'सुबह'], AFTERNOON: ['afternoon', 'दोपहर'],
  EVENING: ['evening', 'शाम'], NIGHT: ['night', 'रात'], WEEK: ['week', 'सप्ताह'], MONTH: ['month', 'महीना'],
  YEAR: ['year', 'साल'], HOUR: ['hour', 'घंटा'], MINUTE: ['minute', 'मिनट'], TIME: ['time', 'समय'],
  TEACHER: ['teacher', 'शिक्षक'], MAN: ['man', 'आदमी'], WOMAN: ['woman', 'औरत'], FOOD: ['food', 'खाना'],
  WATER: ['water', 'पानी'], HOUSE: ['house', 'घर'], CAR: ['car', 'गाड़ी'], CORRECT: ['correct', 'सही'],
  STRONG: ['strong', 'मज़बूत'], SWEET: ['sweet', 'मीठा'], LUNCH: ['lunch', 'दोपहर का खाना'], PLACE: ['place', 'जगह'],
  PEN: ['pen', 'पेन'], CAMERA: ['camera', 'कैमरा'], MARRY: ['marry', 'शादी'], PRACTICE: ['practice', 'अभ्यास'],
  PRISONER: ['prisoner', 'कैदी'], ABOARD: ['aboard', 'सवार'], BESIDE: ['beside', 'बगल में'], MIDDLE: ['middle', 'बीच'],
  // ASL words from PopSign v2.1
  WHICH: ['which', 'कौन सा'], DAY: ['day', 'दिन'], NOW: ['now', 'अभी'], LATER: ['later', 'बाद में'],
  HI: ['hi', 'नमस्ते'], FINE: ['fine', 'ठीक'], NICE: ['nice', 'अच्छा'], FRIEND: ['friend', 'दोस्त'],
  FINISH: ['finish', 'ख़त्म'], MORE: ['more', 'और'], STOP: ['stop', 'रुको'], LIKE: ['like', 'पसंद'],
  WANT: ['want', 'चाहिए'], NEED: ['need', 'ज़रूरत'], THINK: ['think', 'सोचना'], EAT: ['eat', 'खाना'],
  DRINK: ['drink', 'पीना'], HOME: ['home', 'घर'], DOCTOR: ['doctor', 'डॉक्टर'], HAPPY: ['happy', 'खुश'],
  SAD: ['sad', 'उदास'], PHONE: ['phone', 'फ़ोन'], 'EAT-FOOD': ['eat/food', 'खाना'],
};

export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const NUMBERS = Array.from({ length: 21 }, (_, i) => String(i));
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

// Per category, the signs listed for each language. Where the two languages split a
// meaning differently (ASL "HE-SHE-IT" is one sign; ISL has HE, SHE, IT), the lists differ.
export const CATEGORIES = [
  { id: 'alphabet', name: 'Alphabet', note: 'Fingerspelling: spell names and words that have no sign.', asl: LETTERS, isl: LETTERS },
  { id: 'numbers', name: 'Numbers', asl: NUMBERS, isl: NUMBERS },
  {
    id: 'colors', name: 'Colours',
    asl: ['RED', 'ORANGE', 'YELLOW', 'GREEN', 'BLUE', 'PURPLE', 'BROWN', 'WHITE', 'GRAY', 'BLACK'],
    isl: ['RED', 'ORANGE', 'YELLOW', 'GREEN', 'BLUE', 'PINK', 'BROWN', 'WHITE', 'GRAY', 'BLACK', 'COLOR'],
  },
  {
    id: 'pronouns', name: 'Personal pronouns',
    asl: ['I-ME', 'YOU', 'HE-SHE-IT', 'WE-US', 'THEY', 'YOURSELF'],
    isl: ['I-ME', 'YOU', 'HE', 'SHE', 'IT', 'WE', 'YOU-PLURAL', 'THEY'],
  },
  { id: 'possessives', name: 'Possessives', asl: ['MY-MINE', 'YOUR', 'HIS-HER', 'OUR', 'THEIR'], isl: ['MY-MINE', 'YOUR', 'HIS-HER', 'OUR', 'THEIR'] },
  {
    id: 'questions', name: 'Question words',
    asl: ['WHO', 'WHAT', 'WHERE', 'WHEN', 'WHY', 'HOW', 'MANY', 'WHICH'],
    isl: ['WHO', 'WHAT', 'WHERE', 'WHEN', 'WHY', 'HOW'],
  },
  {
    id: 'days', name: 'Days & time',
    asl: [...DAYS, 'TODAY', 'TOMORROW', 'YESTERDAY', 'MORNING', 'NIGHT', 'DAY', 'TIME', 'NOW', 'LATER'],
    isl: [...DAYS, 'TODAY', 'TOMORROW', 'YESTERDAY', 'MORNING', 'AFTERNOON', 'EVENING', 'NIGHT', 'WEEK', 'MONTH', 'YEAR', 'HOUR', 'MINUTE', 'TIME'],
  },
  {
    id: 'greetings', name: 'Greetings & meetings',
    asl: ['HELLO', 'HI', 'BYE', 'THANK-YOU', 'PLEASE', 'YES', 'NO', 'GOOD', 'BAD', 'FINE', 'NICE', 'FRIEND', 'HELP', 'WAIT',
      'SORRY', 'NAME', 'UNDERSTAND', 'LIKE', 'WANT', 'NEED', 'THINK', 'WORK', 'MORE', 'STOP', 'FINISH'],
    isl: ['HELLO', 'NAMASTE', 'HOW-ARE-YOU', 'GOOD-MORNING', 'GOOD-AFTERNOON', 'GOOD-EVENING', 'GOOD-NIGHT', 'THANK-YOU',
      'PLEASE', 'SORRY', 'YES', 'NO', 'ALRIGHT', 'PLEASED', 'UNDERSTAND', 'GOOD', 'BAD', 'DEAF', 'BYE'],
  },
];

export function categoryOf(gloss) {
  return CATEGORIES.find((c) => c.asl.includes(gloss) || c.isl.includes(gloss))?.id ?? 'custom';
}

export function meaning(gloss) {
  if (/^[A-Z]$/.test(gloss)) return [`letter ${gloss}`, null];
  if (/^\d+$/.test(gloss)) return [gloss, null];
  if (MEANINGS[gloss]) return MEANINGS[gloss];
  const w = gloss.replace(/-/g, ' ').toLowerCase();
  return [w, null];
}

// Labels starting with "_" are recorded but never added to a sentence.
export const REST_LABEL = '_REST';

// MediaPipe's built-in gesture classifier (Google model, works with no training).
// Generic gestures, not ASL/ISL vocabulary, except ILoveYou (the ASL handshape).
export const BUILTIN_GESTURES = {
  Thumb_Up: 'GOOD',
  Thumb_Down: 'BAD',
  Open_Palm: 'HELLO',
  Victory: 'PEACE',
  Pointing_Up: 'WAIT',
  ILoveYou: 'I-LOVE-YOU',
};

// Public-domain ASL alphabet drawings (wpclipart.com via Wikimedia Commons).
export function letterImage(signLang, gloss) {
  return signLang === 'asl' && gloss.length === 1 && /[A-Z]/.test(gloss) ? `/media/asl/${gloss}.svg` : null;
}

export function referenceVideoUrl(signLang, gloss) {
  const word = gloss.replace(/-/g, ' ').toLowerCase();
  const isLetter = gloss.length === 1 && /[A-Z]/.test(gloss);
  const q = signLang === 'isl'
    ? `Indian Sign Language ${isLetter ? 'alphabet letter' : 'sign for'} ${word} ISLRTC`
    : `ASL ${isLetter ? 'fingerspelling letter' : 'sign for'} ${word}`;
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
}

export const ISL_DICTIONARY_URL = 'https://divyangjan.depwd.gov.in/islrtc/';

// Word-by-word fallback when no LLM is configured. No grammar: maps each gloss and
// joins fingerspelled letters into a word.
export function offlineTranslate(glosses, targetName) {
  const col = targetName === 'Hindi' ? 1 : 0;
  const out = [];
  let spelled = '';
  const flush = () => {
    if (spelled) out.push(spelled.length > 1 ? spelled[0] + spelled.slice(1).toLowerCase() : spelled);
    spelled = '';
  };
  for (const g of glosses) {
    if (g.length === 1 && /[A-Z]/.test(g)) {
      spelled += g;
      continue;
    }
    flush();
    out.push(MEANINGS[g]?.[col] ?? g.replace(/-/g, ' ').toLowerCase());
  }
  flush();
  let text = out.join(' ');
  if (col === 0 && text) text = text[0].toUpperCase() + text.slice(1);
  return { text, exact: targetName === 'English' || targetName === 'Hindi' };
}
