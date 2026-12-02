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

  'do.save_order': { en: 'Save the order', hi: 'ऑर्डर सेव करें' },
  'do.save_shelf': { en: 'Save and run the audit', hi: 'सेव करें और ऑडिट चलाएँ' },
  'do.save_collection': { en: 'Save the collection', hi: 'वसूली सेव करें' },
  'do.save_document': { en: 'Save the document', hi: 'कागज़ सेव करें' },
  'do.record_skip': {
    en: 'Record this shop as not called on',
    hi: 'दर्ज करें कि यहाँ नहीं गए',
  },
  'do.shelf_photo': { en: 'Take a shelf photo', hi: 'शेल्फ़ की फ़ोटो लें' },
  'do.kyc_photo': { en: 'Photograph the document', hi: 'कागज़ की फ़ोटो लें' },
  'do.photo_again': { en: 'Take it again', hi: 'दोबारा लें' },
  'do.tag_here': { en: 'Tag the shop here', hi: 'दुकान की जगह यहीं दर्ज करें' },
  'do.todays_beat': { en: "Today's beat", hi: 'आज की बीट' },
  'do.refresh_day': { en: "Get today's round again", hi: 'आज का राउंड फिर से लें' },
  'do.go_there': { en: 'Go there', hi: 'वहाँ जाएँ' },
  'do.sign_in': { en: 'Sign in', hi: 'साइन इन करें' },
  'do.ask_leave': { en: 'Ask for leave', hi: 'छुट्टी माँगें' },
  'do.ask_correction': { en: 'Ask for a correction', hi: 'सुधार माँगें' },
  'do.send_request': { en: 'Send the request', hi: 'अनुरोध भेजें' },

  // ---- While it is happening. A button that changes its own words is how this app says
  // "working" without a spinner, so these are read as often as the actions themselves. ----
  'busy.starting': { en: 'Starting…', hi: 'शुरू हो रहा है…' },
  'busy.ending': { en: 'Ending…', hi: 'बंद हो रहा है…' },
  'busy.checking_in': { en: 'Checking in…', hi: 'चेक-इन हो रहा है…' },
  'busy.checking_out': { en: 'Checking out…', hi: 'चेक-आउट हो रहा है…' },
  'busy.saving': { en: 'Saving…', hi: 'सेव हो रहा है…' },
  'busy.sending': { en: 'Sending…', hi: 'भेजा जा रहा है…' },
  'busy.signing_in': { en: 'Signing in…', hi: 'साइन इन हो रहा है…' },
  'busy.locating': { en: 'Reading your location…', hi: 'आपकी जगह पढ़ी जा रही है…' },

  // ---- What a rep is asked for. Short labels above a box, not prose: the same class of word
  // as a button, and leaving them English beside a Hindi button is how a screen reads as
  // half-finished. ----
  'field.what_happened': { en: 'What happened', hi: 'क्या हुआ' },
  'field.add_note': { en: 'Anything to add (optional)', hi: 'कुछ और बताना हो (वैकल्पिक)' },
  'field.work_type': { en: 'Work type', hi: 'काम का प्रकार' },
  'field.amount': { en: 'Amount', hi: 'रकम' },
  'field.how': { en: 'How', hi: 'कैसे' },
  'field.reference': { en: 'Reference', hi: 'संदर्भ' },
  'field.cheque_number': { en: 'Cheque number', hi: 'चेक नंबर' },
  'field.which_document': { en: 'Which document', hi: 'कौन सा कागज़' },
  'field.type': { en: 'Type', hi: 'प्रकार' },
  'field.from': { en: 'From', hi: 'से' },
  'field.to': { en: 'To', hi: 'तक' },
  'field.day': { en: 'Day', hi: 'दिन' },
  'field.why': { en: 'Why', hi: 'क्यों' },
  'field.why_optional': { en: 'Why (optional)', hi: 'क्यों (वैकल्पिक)' },
  'field.reason': { en: 'Reason', hi: 'कारण' },
  'field.started_at': { en: 'Started at', hi: 'शुरू किया' },
  'field.ended_at': { en: 'Ended at', hi: 'खत्म किया' },
  'field.asking_for': { en: 'What you are asking for', hi: 'आप क्या माँग रहे हैं' },
  'field.email': { en: 'Email', hi: 'ईमेल' },
  'field.password': { en: 'Password', hi: 'पासवर्ड' },
  'field.otp': { en: 'Six-digit code', hi: 'छह अंकों का कोड' },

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
  'screen.shop': { en: 'Shop', hi: 'दुकान' },
  'screen.collect': { en: 'Collect', hi: 'वसूली' },
  'screen.tag': { en: 'Where the shop is', hi: 'दुकान कहाँ है' },
  'screen.skip': { en: 'Not called on', hi: 'यहाँ नहीं गए' },
  'screen.history': { en: 'This shop before', hi: 'इस दुकान का पिछला रिकॉर्ड' },
  'screen.change': { en: 'Ask for a change', hi: 'बदलाव माँगें' },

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
