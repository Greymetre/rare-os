// RCH-11: the words a rep reads, in the languages they read them in.
//
// The client's `Me.html` offers "English · हिन्दी", and a field app in India that cannot be read
// in Hindi is an app that gets used by the rep's nephew. This module is the mechanism for that,
// and its shape follows a rule this codebase already keeps: **the words that are data live in
// the engines.** `STATE_LABELS` and `SKIP_LABELS` were already here for exactly that reason;
// this is the same idea with a second column.
//
// What is deliberately **not** here: the explanatory prose on the screens. There are some two
// hundred sentences of it, and turning them into keys before anybody has written the Hindi would
// be churn that has to be re-read when the Hindi arrives anyway. The screens keep their English
// prose for now and the catalogue below holds what a rep taps and decides by — the answers, the
// reasons, the alerts and the actions.
//
// Two things keep this honest rather than decorative:
//
//   * **A missing translation falls back to English, never to a key.** A screen that shows
//     `skip.CLOSED` to a rep is worse than one that shows "Shop closed".
//   * **`missingIn` lists what is still untranslated**, and a test prints it. A half-translated
//     app is a fact to be reported, not a thing to be discovered by a rep in a market.
//
// Company terminology is marked. "Plan adherence" and "outlet strike" are phrases a company says
// its own way, and guessing them in Hindi reads worse to a client than leaving them in English.

export const LANGUAGES = ['en', 'hi'];
export const LANGUAGE_NAMES = { en: 'English', hi: 'हिन्दी' };

// `house: true` means the English is company terminology and the Hindi is the client's to give.
export const WORDS = {
  // ---- RCH-9: the four answers about a shelf ----
  'stock.IN_STOCK': { en: 'In stock', hi: 'स्टॉक में है' },
  'stock.LOW': { en: 'Low', hi: 'कम है' },
  'stock.OUT': { en: 'Out', hi: 'खत्म है' },
  'stock.NOT_KEPT': { en: 'Not kept', hi: 'रखते ही नहीं' },

  // ---- RCH-11: why a shop was not called on ----
  'skip.CLOSED': { en: 'Shop closed', hi: 'दुकान बंद थी' },
  'skip.OWNER_ABSENT': { en: 'Owner not available', hi: 'मालिक नहीं मिले' },
  'skip.NO_REQUIREMENT': { en: 'No requirement today', hi: 'आज ज़रूरत नहीं' },
  'skip.REFUSED': { en: 'Shop would not meet', hi: 'दुकान ने मिलने से मना किया' },
  'skip.UNREACHABLE': { en: 'Could not reach the shop', hi: 'दुकान तक पहुँच नहीं सके' },
  'skip.OTHER': { en: 'Something else', hi: 'कुछ और' },

  // ---- The things a rep does ----
  'do.start_day': { en: 'Start my day', hi: 'दिन शुरू करें' },
  'do.end_day': { en: 'End my day', hi: 'दिन खत्म करें' },
  'do.check_in': { en: 'Check in here', hi: 'यहाँ चेक-इन करें' },
  'do.check_out': { en: 'Check out', hi: 'चेक-आउट करें' },
  'do.skip': { en: 'Skip with a reason', hi: 'कारण लिखकर छोड़ें' },
  'do.order': { en: 'Take the order', hi: 'ऑर्डर लें' },
  'do.stock': { en: 'Stock and display', hi: 'स्टॉक और डिस्प्ले' },
  'do.collect': { en: 'Collect payment', hi: 'पैसा वसूल करें' },
  'do.kyc': { en: 'Collect a document', hi: 'कागज़ लें' },
  'do.tag': { en: 'Tag where this shop is', hi: 'दुकान की जगह दर्ज करें' },
  'do.retag': { en: 'Re-tag this shop', hi: 'दुकान की जगह बदलें' },
  'do.navigate': { en: 'Navigate', hi: 'रास्ता दिखाएँ' },
  'do.call': { en: 'Call', hi: 'फ़ोन करें' },
  'do.history': { en: 'History', hi: 'पिछला रिकॉर्ड' },
  'do.send_now': { en: 'Send now', hi: 'अभी भेजें' },
  'do.sign_out': { en: 'Sign out', hi: 'साइन आउट' },
  'do.try_again': { en: 'Try again', hi: 'फिर कोशिश करें' },

  // ---- Where a rep can be ----
  'screen.today': { en: 'Today', hi: 'आज' },
  'screen.beat': { en: 'Beat', hi: 'बीट' },
  'screen.plan': { en: 'Plan', hi: 'प्लान' },
  'screen.me': { en: 'Me', hi: 'मैं' },
  'screen.alerts': { en: 'Alerts', hi: 'सूचनाएँ' },
  'screen.queue': { en: 'The queue', hi: 'भेजने की कतार' },
  'screen.month': { en: 'My month', hi: 'मेरा महीना' },
  'screen.leave': { en: 'Leave', hi: 'छुट्टी' },
  'screen.regularise': { en: 'Fix a punch', hi: 'हाज़िरी सुधारें' },

  // ---- RCH-11: the inbox ----
  'alert.DAY_NOT_STARTED': { en: 'Your day has not been started', hi: 'आपका दिन शुरू नहीं हुआ है' },
  'alert.OPEN_VISIT': { en: 'A call is still open', hi: 'एक विज़िट अभी खुली है' },
  'alert.QUEUE_BLOCKED': { en: 'Work on this phone was refused', hi: 'इस फ़ोन का कुछ काम अटक गया' },
  'alert.PLAN_NOT_APPROVED': {
    en: "This month's plan is not approved",
    hi: 'इस महीने का प्लान मंज़ूर नहीं हुआ',
  },
  'alert.ROUND_UNTOUCHED': {
    en: 'Shops with nothing recorded',
    hi: 'जिन दुकानों का कुछ दर्ज नहीं हुआ',
  },
  'alert.OWING': { en: 'Shops on today’s round owe money', hi: 'आज की दुकानों पर पैसा बाकी है' },
  'alert.QUEUE_WAITING': { en: 'Work is waiting to be sent', hi: 'काम भेजा जाना बाकी है' },
  'alert.NOT_TAGGED': {
    en: 'Shops with no location on file',
    hi: 'जिन दुकानों की जगह दर्ज नहीं है',
  },
  'alert.DAY_NOT_ENDED': { en: 'Your day is still running', hi: 'आपका दिन अभी चल रहा है' },

  // ---- How bad a thing is ----
  'severity.DECIDE': { en: 'Do this now', hi: 'यह अभी करें' },
  'severity.WARN': { en: 'Worth sorting out', hi: 'निपटा लेना ठीक रहेगा' },
  'severity.WATCH': { en: 'Worth knowing', hi: 'जानकारी के लिए' },

  // ---- The month's figures. House terminology: the Hindi is the client's to give. ----
  'figure.adherence': { en: 'plan adherence', house: true },
  'figure.strike': { en: 'outlet strike', house: true },
  'figure.days_present': { en: 'days present', hi: 'दिन हाज़िर' },
};

// One phrase, in the language asked for. An unknown key returns the key itself rather than an
// empty string, because a blank button is a bug nobody can report and `skip.CLOSED` on a screen
// is a bug anybody can.
export function say(key, lang = 'en') {
  const entry = WORDS[key];
  if (!entry) return String(key);
  const wanted = entry[lang];
  return wanted && String(wanted).trim() ? wanted : entry.en;
}

// What is still English-only in this language, told apart from what is English on purpose.
// A test reports both, so a half-translated app is a number somebody has seen.
export function missingIn(lang) {
  const missing = [];
  const house = [];
  for (const [key, entry] of Object.entries(WORDS)) {
    if (lang === 'en') continue;
    const given = entry[lang];
    if (given && String(given).trim()) continue;
    (entry.house ? house : missing).push(key);
  }
  return { missing, house };
}

export const isLanguage = (lang) => LANGUAGES.includes(lang);
