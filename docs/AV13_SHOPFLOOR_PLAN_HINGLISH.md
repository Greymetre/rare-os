# AV-13 — Shop floor reporting (operator views) · plan

**Source:** `Nilkamal_v16_14_Operator_Views_Vaibhav_09Dec2026` (v16.14, 17-Nov-2026), frozen v16.13 ke upar.
**Plan likha:** 9 December 2026. Yeh plan hai, build nahi — approve karne ke baad hi kaam shuru hoga.

## 1. v16.14 kya hai, ek line mein

v16.13 ka planning/materials behaviour **bilkul waisa hi** hai. Uske upar ek poori nayi
**shop-floor reporting layer** chadhi hai: operator/supervisor/plant-head ke apne views, machine-wise
work list, lot slip print + QR scan, per-operation start/end with good/reject, breakdown se re-plan
proposal → planner Accept, Live floor, shift report aur ek **simulated** SAP confirmation upload.

Demo ki form: ek offline HTML, local browser state, simulated sign-in, simulated SAP. Yani **client ne
behaviour tay kiya hai, architecture nahi.** Humein yeh sab apne real stack (Postgres + RLS, Keycloak,
NestJS, React) mein banana hai.

v16.14 ke source files jo matter karte hain: `source/shopfloor.js` (rules), `source/shopfloor_ui.js`
(screens), `source/qr_encoder.js` (QR), `source/shopfloor_fixture.json` (reason masters + Shift A).

## 2. Jo cheez AV-0..AV-12 mein **hai hi nahi** (naya banana padega)

| v16.14 ki demand                                                                                                                                                                  | Aaj RARE OS mein                                                                                   | Faisla                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Saat **sections** jo operation codes ko group karti hain, aur operator sirf apni section dekhta hai                                                                               | section ka koi concept nahi; `resources` mein `code`/`op` hai                                      | nayi table `plant_sections` + `resources.section_id`                                               |
| **Local roles** planner / supervisor / operator / plant head, landing bhi role se                                                                                                 | permission codes hain, par koi operator role nahi, na user-wise section                            | naye permission codes + per-user plant/section posting                                             |
| **Approved machine list** — ek frozen revision jisme lane identity, sequence, times, material release ho                                                                          | `schedule_runs` publish hota hai, par shift-wise approved snapshot nahi                            | nayi tables `shift_approvals` + `shift_jobs`                                                       |
| **Lot slip** A4 par 4 A6 slips, dashed cuts, route, target, print timestamp, QR mein sirf lot ID                                                                                  | kuch nahi                                                                                          | naya print screen + server-side QR (ya client-side encoder port)                                   |
| **Scan gate** — selected next lot match ho tabhi Start khulega; out-of-sequence par reason; galat lane/section/unreleased/completed block                                         | kuch nahi                                                                                          | naya engine `shopfloor.mjs`                                                                        |
| **Per-operation start/end** with incremental good/reject, sessions, ek lane par ek active run                                                                                     | order-level ek hi completion (`completed_quantity`, `elapsed_work_minutes`)                        | nayi table `operation_reports` + `report_sessions`                                                 |
| **Whole-batch handover** — poora good quantity tabhi aage jaata hai jab operation complete ho; reject exclude                                                                     | kuch nahi                                                                                          | engine rule                                                                                        |
| **Breakdown → proposal → planner Accept** with baseline revision + event count ka lock                                                                                            | `downtime_events` sirf minutes/din; at-risk recompute hota hai, proposal/accept nahi               | nayi table `replan_requests`, nayi engine rules                                                    |
| **Split + reprint** — remaining work ko `~R1` milta hai doosri lane par; dono parts complete hone tak parent batch aage nahi                                                      | kuch nahi                                                                                          | `shift_jobs` mein segment lot_id; nayi table `slip_reprints`                                       |
| **Live floor** — Running / Idle / Down / Not reported 30+ min; Down sabse upar; on-plan KPI poore lot ginta hai                                                                   | kuch nahi (Delivery dashboard order-level hai)                                                     | naya screen + engine                                                                               |
| **Shift report** — planned = completed + partly done + not started; machine time closed sessions se; stopped time entered intervals se; reason aur bina-reason stops dono dikhein | kuch nahi                                                                                          | naya screen + engine                                                                               |
| **Confirmation preview** → "ready for SAP upload", sirf planner mark kare, baad ki koi entry review invalid kar de                                                                | AV-12 mein import hai, confirmation upload nahi                                                    | nayi table `shift_confirmations`                                                                   |
| **Shift** ka concept — carry open work, open next shift                                                                                                                           | scheduler `day_minutes` mein chalta hai; `calendar_shifts` master hai par schedule shift-wise nahi | shift clock chahiye (section 3 dekhein)                                                            |
| **Tablet 1280×800**, touch ≥44 px, offline-tolerant, camera + manual + simulated scan                                                                                             | web desktop-first hai; Reach ka Expo app alag hai                                                  | web par naya tablet layout (Expo app **nahi** — yeh plant ka shared tablet hai, rep ka phone nahi) |

## 3. Jo cheez **already hai par badlegi** — yahi asli risk hai

Client ka message "availability aur scheduling mein kuch changes hain" — yeh woh changes hain:

1. **Downtime ka shape badlega.** Aaj `downtime_events` = "ek resource par ek din ke kitne minute gaye",
   reason free text, state open/closed. v16.14 chahta hai: **ek open stop** jisme expected return ho,
   supervisor ki confirmation ho, aur **actual reported return** ho. Rule: _expected return time nikal
   jaane se Start nahi khulta — supervisor ka recorded return chahiye._ Aur stop report hote hi Start
   turant block. Yeh existing table par columns add karna hai (`machine`, `expected_return_at`,
   `confirmed_by/at`, `returned_at`), minutes derive honge — reason master bhi configured list se aayega,
   free text se nahi.

2. **Completion ka shape badlega.** Aaj ek production order = ek completion. v16.14 mein reporting
   **per operation per lane** hai, incremental. Iska matlab `production_orders.completed_quantity` /
   `elapsed_work_minutes` ab **derive** hone chahiye operation reports se, store nahi
   (humara purana rule: _verdicts aur amounts calculate hote hain, store nahi_). AV-9 ka cycle-time
   self-audit (`cycle_time_adoptions`) bhi tab closed sessions se padhega, order-level se nahi.

3. **Scheduler ka move behaviour badlega.** Aaj planner drag/move karta hai → preview → commit
   (`planning_decisions` kind `move`), stale preview reject hota hai. v16.14: **jab shift ki reporting
   shuru ho gayi**, tab manual adjustment seedha commit nahi hoga — woh ek **proposal** banega jo
   planner ke inbox mein Accept hone par hi lagega. Yani existing commit path par ek naya gate.

4. **Forward pass ko recorded work samajhna padega.** `forwardPass` mein `downtime` param pehle se hai,
   par "yeh operation 4 of 8 ho chuka hai, baaki 4 ki remaining-work segment doosri lane par" — yeh
   replay aaj nahi hota. v16.14 ka `sfConstrained` yahi karta hai: wahi routed units, predecessor
   structure, machine counts, cycle minutes, setup — plus lane outage, entered work aur segments.
   Humein `scheduler.mjs` mein ek naya constrained-replay entry point chahiye, **purana path chhuye
   bina** (demo ne bhi exactly yahi kiya: `sfNormalForward` alag rakha).
   _Ye **AV-13.4 ne** de diya — `packages/engines/replan.mjs`, scheduler ke bagal mein, purana path
   bilkul chhue bina. Bacha hua ek hi tha — setup — jo **AV-13.9 ne** band kiya; neeche._

5. **Material gate ab operator list tak pahunchega.** AV-8 ka conditional commit lots ko gated rakhta
   hai. Naya rule: _material-gated lot operator ki released machine list par aata hi nahi._ Yani gate
   ka result ab ek aur consumer ko dena hai.

6. **Shift clock.** Scheduler din ke minutes mein sochta hai. Shift report, carry-over aur "open next
   shift" ke liye shift boundaries chahiye. `calendar_shifts` master already hai — usse shift window
   derive karenge; schedule ko shift-wise todna **is milestone mein nahi** (warna AV-6 hil jaayega).
   _AV-13.5 ne shift window aur carry-over list de di; "open next shift" **AV-13.8 ne** band kiya —
   neeche._

7. **Released work silently re-sequence na ho** — yeh rule AV-9 mein already hai, par ab woh
   per-operation reported work tak extend hoga, aur accepted proposal ka evaluation clock + record
   snapshot freeze hona chahiye, taki baad mein koi render dubara schedule na kar de.
   _**AV-13.9 ne** band kiya; neeche._

## 4. Proposed milestones

Chhote tukde, har tukda apne aap testable. Ek baar mein ek — jaisa hum Reach mein karte aaye.

| #                                                                      | Milestone                                | Kya banega                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Exit condition                                                                                                                                                                                           |
| ---------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **AV-13.0** · **ban gaya 9 Dec (local, unpushed)**                     | Sections, roles, posting                 | `plant_sections` + `resources.section_id` + `user_sections`; paanch permission codes `shopfloor.sections`, `.read`, `.report`, `.supervise`, `.confirm`; role se landing; plant readiness mein ek `sections` row. Slips ke liye alag code nahi bana — slip planner ya supervisor nikalta hai, aur plant head ko print nahi milta                                                                                                                                                                     | Operator sirf apni section ki lanes dekhe; posting ke bina koi lane nahi mile aur wajah bhi dikhe; direct API call bhi deny ho; cross-plant blocked; jis section par lane ya log lage hain wo band na ho |
| **AV-13.1** · **ban gaya 10 Dec, regression PASSED (local, unpushed)** | Shift approval snapshot                  | `shift_approvals` (revision, approved_by/at, evaluation clock) + `shift_jobs` (lot_id, parent, operation, resource+machine, sequence, planned start/finish, qty, material_released). **Evaluation clock ke liye alag counter nahi banaya**: demo stale-check reporting events ginta hai, aur reporting AV-13.3 mein aati hai — abhi counter daalne se us milestone ka shape pin ho jaata. `revision` + `approved_at` kaafi hain. Section ka column bhi nahi: job apni section resource se padhti hai | Approve ke baad draft badalne par list na hile; done entries dikhti rahein; material-gated lot list mein na aaye                                                                                         |
| **AV-13.2** · **ban gaya 10 Dec (local, unpushed)**                    | Lot slips + QR                           | A4 grid, 4 A6 slips, dashed cut, SKU/description/size, lot qty, target, route, revision, print time, QR = sirf lot ID                                                                                                                                                                                                                                                                                                                                                                                | A4 bounds par print; ek independent QR decoder slip ka lot ID padh le                                                                                                                                    |
| **AV-13.3** · **ban gaya 10 Dec (local, unpushed)**                    | Scan gate + start/end                    | `operation_reports`, `report_sessions`; scan match, out-of-sequence reason, wrong lane/section/unreleased/completed block, upstream whole batch gate, ek lane ek active run, incremental good/reject, reject → remake request (auto release **nahi**)                                                                                                                                                                                                                                                | Engine unit tests + API permission tests; partial report batch open chhode                                                                                                                               |
| **AV-13.4** · **ban gaya 14 Dec (local, unpushed)**                    | Breakdown → proposal → Accept            | `downtime_events` ka naya shape; supervisor confirm → `replan_requests` (baseline revision + event count); constrained replay; segment `~R1`; `slip_reprints` preview→confirm                                                                                                                                                                                                                                                                                                                        | Accept stale proposal par fail ho; dono parts complete hone tak parent aage na badhe; koi lane overlap na ho                                                                                             |
| **AV-13.5** · **ban gaya 14 Dec (local, unpushed)**                    | Live floor + shift report + confirmation | Live floor counts (Down sabse upar, 30-min Not reported), on-plan whole lots; shift report reconcile; `shift_confirmations` planner-only "ready for SAP upload"; carry → open next shift                                                                                                                                                                                                                                                                                                             | Planned = completed + partly done + not started; baad ki entry review invalid kar de                                                                                                                     |
| **AV-13.6**                                                            | Tablet layout + offline tolerance        | 1280×800 view, touch ≥44 px, camera + manual + simulated scan fallback, network girne par saaf message                                                                                                                                                                                                                                                                                                                                                                                               | Browser suite mein tablet journey; koi JS error na ho                                                                                                                                                    |

### AV-13.3 ne jo do cheezein jaan-boojh kar **nahi** banayi

1. **Stale-check counter.** AV-13.1 ne ye faisla 13.3 par chhoda tha (demo ka stale check
   reporting events ginta hai). 13.3 ne bhi counter nahi banaya — kyunki ab ginne layak **asli
   rows** maujood hain: `report_sessions` aur `operation_reports`. AV-13.4 apni proposal ki
   baseline inhi se gin lega. Counter rakhne ka matlab hota ek hi baat ke do record.
2. **Remake aur out-of-sequence ki tables.** Dono derived hain — reject quantity apni wajah ke
   saath pehle se record hai, aur session apna sequence reason leke chalta hai. Remake **accept**
   karna ek naya faisla hai, aur faisla naya fact hota hai; wo AV-13.4 ka kaam hai. Isliye yahan
   kahin `status` field nahi hai.

Execution model (AV-6…AV-9 ka order-level `production_order_operations`) ko chhua nahi gaya.
Shift report ka reconcile — planned = completed + partly done + not started — AV-13.5 ka hai, aur
wahi tay karega ki order-level aur shift-level reporting ek doosre se kaise milte hain. Isliye
`report-log` abhi sirf do list deta hai (remake, out-of-sequence), entries nahi.

### AV-13.4 teen step mein, aur step 1 kya tay kar chuka hai

AV-13.4 ek milestone mein teen alag cheezein hain, isliye teen step mein ban raha hai:

1. **Machine stop ka naya shape** (ban chuka, local) — neeche.
2. **Proposal → Accept** (ban chuka, local) — `replan_requests` (baseline revision + event
   count), constrained replay, segment `~R1`. Stale proposal par Accept fail hota hai.
3. **`slip_reprints`** (ban chuka, local) — preview → confirm.

Step 1 ne jo tay kiya:

- **Row apni jagah, ghadi nayi.** `downtime_events` hi stop rakhti hai; usme `started_at`,
  `expected_return_at`, `returned_at`, `confirmed_by`/`confirmed_at` aur `reason_id` jude.
  `minutes` ab nullable hai. Jo row AV-9 ke tareeke se likhi gayi (typed minutes, koi ghadi nahi)
  wo aaj bhi valid hai — isliye AV-6 se AV-9 tak kuch hilta nahi.
- **Minutes store nahi hote.** Khule stop ke liye ummeed tak, band stop ke liye wapsi tak — aur
  ye ek hi query derive karti hai, wahi jo scheduler pehle se padhta tha. `(minutes IS NOT NULL
OR (started_at IS NOT NULL AND expected_return_at IS NOT NULL))` CHECK kehta hai ki koi stop
  apni lambai ke baare mein chup nahi reh sakta.
- **Ummeed ka waqt nikalna wapsi nahi hai.** Lane sirf recorded return par khulti hai. Overdue
  flag supervisor ke liye sawaal hai, lane ka darwaza nahi.
- **Report aur confirm do alag log.** Operator report karta hai, supervisor confirm; jisne report
  ki wo confirm nahi kar sakta. Confirm karne se machine theek nahi hoti — wo planner se schedule
  dekhne ki guzarish hai, aur step 2 ka proposal usi guzarish par bana hai.
- **Ek lane par ek khula stop**, database ke partial unique index se; poore resource ka stop
  `machine` null hai aur index mein apni lane (0).

Step 2 ne jo tay kiya:

- **Sawaal store hota hai, jawab nahi.** `replan_requests` mein baseline revision aur us waqt ka
  entry count hai; proposal har baar replay hoti hai. Accept ko wahi dono numbers wapas chahiye,
  warna refuse — screen par rakha plan ab badle hue plant ka plan hai.
- **Replay scheduler nahi hai.** Frozen rows par chalti hai, purana path chhua nahi. Jo lane chal
  rahi hai uska kaam nahi hilta, kaam sirf aage jaata hai (peeche nahi), aur ek minute se chhota
  khisakna change nahi ginaa jaata.
- **Aadha bana lot segment banta hai** (`~R1`): jo ban chuka wo apni machine par apni window ke
  saath, baaki doosri machine par — aur dono mila kar wahi quantity jo plan ne maangi thi. AV-13.3
  ka `upstreamReady` pehle se **har** lane ko dekhta hai, isliye "dono parts complete hone tak
  parent aage na badhe" apne aap nibhta hai. `~` scanner ke accepted characters mein hai — AV-13.5
  ki spec ne yahi pakda: slip par jo chhapta hai agar scanner usko padh na sake, to split lot ka
  doosra hissa floor ko dikhta to hai par kabhi report nahi ho sakta.
- **Reports shift ke hain, revision ke nahi.** `report-db.mjs` ab ek shift ki sab revisions se
  entries padhta hai; warna accept hote hi bana hua kaam dobara maanga jaata.

Step 3 ne jo tay kiya:

- **Kaagaz ka record, printer ka nahi.** `slip_reprints` sirf ye rakhti hai ki kis lot ka slip kis
  revision par dobara diya gaya aur kyun (`new` / `quantity` / `route` / `withdrawn`). Slip khud
  waise hi derive hoti rehti hai — AV-13.2 ka rule chhua nahi.
- **Lane badalna paper nahi badalta.** Slip par machine kabhi thi hi nahi; isliye sirf naya
  segment, badli hui quantity, aur wo lot jo ab hai hi nahi (uska kaagaz uthana hai) — teen hi
  cheezein list mein aati hain.
- **Ek lot, ek revision, ek row.** Dobara wahi paper dena wahi paper hai.

Ek jaan-boojh ki hui kami: lane-wise lambai ek hi `event_date` par ginni jaati hai, to teen din ka
stop us ek din ki capacity poori kha jaata hai (`downtimeIntervals` din par clamp karta hai) aur
agle dinon par nahi phailta. Multi-day stop ka plan step 2 ke replay ke saath dekha jayega, jahan
baseline aur segment waise bhi naye sire se bante hain.

### AV-13.5 ne jo tay kiya

- **Do padhai, ek shift.** Live floor chalte hue padha jaata hai (kahan jaana hai), shift report
  khatam hone par (kya upar bheja jaa sakta hai). Dono ek hi query se bante hain, warna ek hi
  sawaal ke do jawab ho jaate.
- **Screen zaroorat se sort hoti hai, machine number se nahi.** Down, phir chup (30 min),
  phir chalti hui, phir khaali. Jo lane down report ho chuki hai usko chup nahi kaha jaata.
  Chuppi aakhri entry se napi jaati hai, aur jisne shift shuru hone ke baad kuch kaha hi nahi
  uski shift start se — 06:05 par wo abhi problem nahi hai.
- **Teen states exhaustive hain.** Planned = completed + partly done + not started. Engine ise
  rule ki tarah rakhta hai, screen na jude to figures ke bajaye yahi kehti hai, aur
  `shift_confirmations` ka CHECK database mein wahi arithmetic dohrata hai.
- **Confirmation signature hai, report nahi.** Figures derive hote rehte hain; row sirf ye kehti
  hai ki kisi ne padha aur haan kaha, aur us waqt shift ke kitne entries the. Baad ki entry
  signature ko stale karti hai — badalti nahi. GRANT sirf SELECT aur INSERT.
- **Confirmation shift ki hai, revision ki nahi.** Beech shift ka re-plan (AV-13.4) us sehmati ko
  nahi mitata; `approval_id` sirf record hai ki pen chalte waqt kaunsi revision chal rahi thi.
- **Carry-over kuch likhta nahi.** Jo poora nahi hua uski baaki quantity ek derived list hai;
  agli shift kholna matlab uska schedule approve karna hai (AV-13.1), aur ye list sirf ye kehti
  hai ki us schedule mein kya hona chahiye.
- **Sign karna supervise nahi hai.** Floor padhna supervise/confirm/read teeno ka; sign sirf
  `shopfloor.confirm` ka. Naya permission code ek bhi nahi bana.
- **"Good 118" ka matlab 118 gaddey nahi** (section 5 ka rule). Ye har operation ka jod hai, to
  teen machine se guzarne wala lot teen baar gina jaata hai. Tile ka naam "Good, all steps" hai
  aur neeche ek line yahi kehti hai — warna client isko plant ka output padh lega. Pieces lots
  wali table mein hain.
- **Chhoti baatein jo screen par pakdi gayin:** "0 min" ki jagah "just now"; chup lane ka waqt do
  columns mein do baar nahi; "1 operation(s) on 1 lot(s)" ki jagah poora vaaky. Aur ek purana
  bug: ↻ Refresh module ko ek pal ke liye page se hata deta hai (`main.tsx` ka content region),
  isliye chuna hua plant ab shell mein rakha hai — warna planner refresh karke chupchaap doosre
  plant ke figures padh raha hota.

### AV-13.7 ne jo tay kiya (section 3 ke point 2 aur 3)

- **Order ne kitna banaya, ye ab koi type nahi karta.** Bana hua = order ke **aakhri** operation
  ka good (har step ka jod nahi), minutes = sirf **band** runs ke. Khula run rehte hue order band
  hi nahi hota. Jo order floor ne dekha hi nahi, uske liye AV-9 ka typed jodda aaj bhi chalta hai,
  aur jo figure floor se **alag** type kiya gaya ho wo refuse hota hai — chupke se accept nahi.
- **Bina napa hua waqt tez nahi hota.** 0 minute wali completion ab cycle-time audit mein ginti hi
  nahi — warna ek bina timing wala run poore plant ka standard zero ki taraf kheench leta. (AV-9
  mein 0 type karna pehle se mumkin tha; floor se padhne ne use apne aap pahunchne wala bana diya,
  isliye guard ab zaroori hua.)
- **Shift chalu hone ke baad planner ka move ek sawaal hai.** Pehli reported entry se manual move
  seedha commit nahi hota — wo request ban kar planner ke apne inbox mein aata hai, padhne par
  batata hai kitne order hilenge aur kaunse waade late honge, aur Accept par hi lagta hai.
- **Gate ghadi se nahi, entry-ginti se hai.** "Current shift" matlab aakhri approved revision
  (AV-13.4 wali hi paribhasha); nayi shift approve hote hi ginti 0 se shuru hoti hai aur move
  phir se seedha lagta hai. Shift ke `ends_at` par koi faisla nahi — is project ka apna niyam hai
  ki wall clock par verdict nahi diya jaata.
- **Sawaal rakha jaata hai, jawab nahi.** `schedule_move_requests` mein sirf sawaal + baseline
  hai; proposal har baar zinda schedule se dobara banta hai. Accept ko teeno number (revision,
  entry count, calculation number) wapas dene padte hain — ek bhi hila to saaf mana.
- **`replan_requests` ko chhua nahi.** Uska `downtime_event_id` NOT NULL hai aur uski query
  `downtime_events` par inner JOIN karti hai; use nullable karke table udhaar lena ek asli
  guarantee ko ek CREATE TABLE bachane ke liye phenk dena hota.
- **Inbox wahin hai jahan teer hain.** Pehle maine use sirf decisions tab par rakha tha — par move
  ke teer Scheduler tab par hain, yani planner apna hi sawaal kabhi na dekhta. Aur jo read refuse
  ho jaye wo khali inbox nahi: screen ab yahi kehti hai.
- **Naya permission code ek bhi nahi bana.** Jo order hila sakta hai wahi move accept kar sakta
  hai (`schedule.plan`); inbox padhna `planning.read` hai.

### AV-13.6 ne jo tay kiya (tablet layout + offline tolerance)

- **"Bheja gaya tha ya nahi" — screen ka pehla kaam yahi hai.** Network girne par ab browser ka
  apna "Failed to fetch" nahi dikhta. Do haalat ke do jawab hain, aur donon ek jaise nahi kahe ja
  sakte: tablet khud offline tha to request nikli hi nahi ("kuch nahi bheja gaya, signal aane par
  dobara"), aur tablet online tha par server tak baat nahi pahunchi to ho sakta hai pahunch gayi ho
  aur sirf jawab kho gaya ho ("screen refresh karke dekho — jo bheja wo pahunch chuka ho sakta
  hai"). Doosri haalat mein "kuch nahi bheja gaya" kehna kisi se wahi lot dobara report karwa dega.
- **Lot andar aane ke teen raaste, aur teeno floor ki haqeeqat se aaye hain.** Camera pehla hai, par
  QR padhna browser ki capability hai hamari nahi — kiosk browser, denied permission, toota camera
  roz milta hai. Jahan wo nahi chalta wahan screen ye nahi batati ki kya fail hua, balki ye ki ab
  bhi kya chalta hai: isi machine par khule lots ki list (slip gum ho to bhi lane nahi rukti), aur
  fold ke peechhe id type karna. Fold isliye ki teeno mein wahi sabse kam istemaal hota hai aur
  akela hai jisme keyboard kholna padta hai.
- **Khatam ho chuki lane kaam wali nahi dikhti.** Jis machine ka saara kaam poora ho chuka hai uski
  pick-list khaali rehti hai aur button bandh — warna screen aisi lagti hai jaise kuch baaki hai.
- **44 px napa jaata hai, maana nahi jaata.** Har tapne wali cheez (button, summary, input, select)
  kam se kam 44 px oonchi hai, aur spec 1280×800 par uske bounding box naap kar dekhta hai. Ye
  screen khade hokar, aksar dastaane ke saath chalai jaati hai.
- **Lens apna box pehle se ghere rehta hai.** Camera khulne par baaki controls angoothe ke neeche se
  khisak kar nahi jaate.
- **Spec mein do collector hain, ek nahi.** `pageerror` matlab script phenki — hamesha hamari galti.
  Console error wo bhi ho sakta hai jo browser khud likhta hai jab request machine se nikal hi nahi
  paayi — yani offline wala step khud. Isliye console errors offline se **pehle** check hote hain
  aur script errors aakhir mein.
- **Camera khud test nahi hota, uska na hona hota hai.** CI machine par camera hai hi nahi aur QR
  padhna browser ka kaam hai. Isliye spec capability hata kar wahi raasta chalvata hai jo zyadatar
  plants ko milega — runner jo support kare us par chhoda nahi jaata. Camera ka asli raasta is suite
  se **verify nahi hota**; wo haath se dekhna padega.
- **Tablet layout sirf floor screens par hai.** `.floor-touch` class My machine ke root par hai, to
  planner/finance screens ke control apne size par hain.

### AV-13.8 ne jo tay kiya (section 3 ka point 6, bacha hua aadha)

1. **Agli shift ko sirf bacha hua kaam milta hai.** AV-13.5 ne batana shuru kiya tha ki shift kya
   adhoora chhod gayi, aur list wahin ruk gayi thi. Approve karna published plan ki **copy** likhta
   tha, aur wo plan AV-6..AV-9 ne order **poora** maan kar banaya tha — ghante bhar pehle kya ban
   chuka, isse usko koi matlab nahi. Natija: ek screen par list padho, doosri par type karo. Ab
   approve karte waqt plan pichhli shift se mila kar likha jaata hai — poora ho chuka operation
   dobara offer nahi hota, aadha hua utna hi aata hai jitna bacha hai.

2. **Milan parent lot + step par, lot id par nahi — aur yahi re-schedule se bachata hai.** Beech
   shift mein re-plan lot ko `WO1` aur `WO1~R1` kar deta hai (AV-13.4), par segment sirf ek shift
   nikalne ka tareeka hai: peechhe wala production order abhi khula hai, to agla publication us
   order ko poora, apne naam se plan karta hai. Parent par milane se split ke dono hisse jud kar
   usi ek operation ko ghata dete hain. Lot id par milate to segment ka ghar hi na hota aur usko
   jagah dene ke liye plant ka calendar dobara chalana padta — yaani chalu shift mein kisi ke haath
   se shuru kiya hua operation hilana. **Section 3 ka point 4 (scheduler ko recorded work samajhna)
   isliye abhi bhi khula hai, par AV-13.8 ko uski zaroorat nahi padi.**

3. **Reject bhi bana hua kaam hai.** Jis operation ne 20 theek aur 5 kharab kiye, usne 25 piece
   machine se nikale. 5 ko dobara maangna 60 ke order se 65 maangna hai. Kharab kitne ka pada — ye
   remake list ka sawaal hai (AV-13.3), plan mein chhupa hua number nahi.

4. **"Kitna owe karta hai" aur "kitna chhoo sakta hai" do alag sawaal hain.** Packing ne 60 ke order
   mein se 20 kiye, to agli shift **40** maangti hai. Shift report usi waqt "38 carry karna hai"
   kehti hai — aur dono theek hain: 40 wo hai jo ye operation order ka abhi bhi owe karta hai, 38 wo
   jisko wo asal mein haath laga sakta hai, kyunki cutting ne 58 good pass kiye aur 2 kharab aage
   jaate hi nahi. Ye cap `inputQuantity` ka rule hai jo **har baar lane padhte waqt** lagta hai
   (AV-13.3); usko plan mein pakka kar dena wahi rule do jagah likhna hota, aur doosri copy pehli
   correction par hi galat ho jaati.

5. **Ek shift do baar nahi ghatati.** "Pichhli shift" ka matlab aakhri **doosri** shift hai. Beech
   shift mein dobara approve karna usi chalu shift ki agli revision likhta hai, jiske reports waise
   bhi har revision se pade jaate hain (AV-13.4) — wahan dobara ghatana floor se wahi kaam dobara
   karwana hai. Spec isi ko pakadti hai: ek hi shift do baar approve karo, dono revision ki
   quantities bilkul barabar.

6. **Chupke se kuch nahi badalta.** Jo gira, jo ghata, aur jo khula hai par naye plan mein hai hi
   nahi — teeno naam le kar usi screen par likhe jaate hain jahan Approve ka button hai, approve ke
   baad wali revision mein nahi. Jo plan mein hai hi nahi use approve carry **nahi** karta: wajah
   aksar band ho gaya order ya publication se nikla kaam hoti hai, aur wo planner ka theek karne ka
   kaam hai, chupchaap lane chalu rakhne ka nahi.

7. **Koi nayi table nahi, koi naya permission nahi.** Pichhli shift ne kya banaya — ye uske reports
   hain (AV-13.3). Ek "carried forward" column ek hi fact ka doosra record hota aur pehli correction
   par alag ho jaata; baseline test har migration mein aise column ko mana karta hai. Shift approve
   karna pehle se `shopfloor.confirm` ka tha.

### AV-13.9 ne jo tay kiya (section 3 ke point 4 ka bacha hua, aur point 7)

1. **"Under way" ke do matlab hain, aur wo ek jaise nahi hain.** AV-9 ne use `release_no` se padha
   tha. Operator us column ko chhoota hi nahi — wo approved shift ke saamne report karta hai
   (AV-13.3) — to ek order par ghanton ka kaam ho sakta tha aur release number ek bhi nahi, aur
   agli calculation use khiska deti: machine par khade bande ke haath se lane ki queue badal jaati.
   Ab head mein pehle **started** kaam hai (floor ne report kiya; jis order mein shuru hua usi order
   mein, kyunki ye _hua_ hai, socha hua nahi), uske baad **released** (iraada, release order mein).
   Grouping aur planner ka manual order sirf `rest` ko chhute hain, to AV-7 ka manual order bhi
   started kaam ko head se bahar nahi khinch sakta. Aur calculation ye **keh kar** deti hai, chupke
   se nahi: "N order(s) the floor has already started run first".

2. **Jo move kuch badalta hi nahi, usko mana karna chahiye.** Started kaam pin hai, to us order ka
   move accept karne se plan mein kuch nahi badalta — par Accept kehta "ho gaya". Aisa proposal
   refuse hone se bura hai: planner agla proposal padhna band kar deta hai. Ab wo request uthti hi
   nahi, aur target bhi agar pin hai to wahi jawab — "before WO7" ka matlab hi nahi agar WO7 wahan
   nahi jahan ye move pahunch sake. Ek hi rule do jagah se poocha jaata hai: uthte waqt, aur dobara
   Accept par, kyunki sawaal inbox mein pada rehta hai aur usi beech koi us order par kaam shuru kar
   sakta hai.

3. **Replay us lane ka setup bharta hai jise item badalna pade.** AV-13.4 kaam doosri lane par daal
   deta tha par changeover charge nahi karta tha — yaani aisa finish time ka waada jo floor nibha hi
   nahi sakta. Ab setup lagta hai, aur **sirf moved kaam par**: jo lot apni jagah par hai uski
   approved window mein scheduler ka changeover pehle se hai, dobara lagana us lane ko har baar
   proposal padhne par aage khiska dega. Lane kya bana rahi hai ye approved plan se padha jaata hai,
   is baat se nahi ki replay ne ab tak us lane par kya rakha — segment aksar us lane ke apne kaam se
   _pehle_ rakha jaata hai.

4. **Point 4 ka bada hissa AV-13.4 pehle hi de chuka tha.** `replan.mjs` wahi constrained replay hai
   jo plan maang raha tha — routed units, predecessor structure, lanes, cycle minutes, lane outage,
   entered work, segments — scheduler ke **bagal mein**, purana path chhue bina. Plan ne use
   `scheduler.mjs` ke andar maanga tha; jagah alag hai, shakal wahi. Bacha hua sirf setup tha.

5. **Koi nayi table nahi.** Kaunsa order floor ne shuru kiya — ye reports se har baar joda jaata
   hai. Ek `started_on_floor` column ek hi fact ka doosra record hota, aur pehli correction par alag
   ho jaata; baseline test har migration mein aise column ko mana karta hai.

## 5. Parity ka tareeka (Nilkamal rule)

Memory ka rule: _22 Sep se har Availability kaam Nilkamal demo ko mirror karta hai, parity checks ke
saath._ Isliye:

- v16.14 ke **25 VM checks** humare apne tests mein port honge — `tests/` mein `shopfloor_*_vm.cjs`
  ke equivalents, hamare engine par.
- **Shift A ka 16-event walkthrough** ek fixture banega (`.local/` mein, client data ki tarah) aur ek
  parity script uske numbers match karega: planned 12 = completed 1 + partly done 4 + not started 7,
  good entries 75, scrap 1.
- 75 ka matlab **75 gaddey nahi** — woh ek hi lot ke multiple routing operations ka jod hai. Report
  mein yeh line likhni hai, warna client isko output samjhega.

### Parity kahan tak ho chuki hai (16 December 2026)

**Shift A ka walk-through ho gaya.** `scripts/shopfloor-parity.mjs` demo ko usi `vm` + stub DOM
mein boot karta hai jisme demo ke apne checks chalte hain (na browser, na database),
`sfLoadFixture()` ke baad 16 events chalata hai, aur demo ke **approved jobs aur operator entries
hamare apne engines** ko deta hai — `tallies`, `lotProgress`, `shiftReport`. **Chhe ke chhe figure
match hote hain:** planned 12 = completed 1 + partly done 4 + not started 7, good 75, scrap 1. Aur
"good 75 = 75 gaddey nahi" wali line script khud chhapti hai, taki report banane wala use bhool na
sake. Script demo folder ko sirf **padhti** hai; repo mein kuch copy nahi hota aur CI mein ye nahi
chalti, kyunki wo folder client material hai (bilkul `scripts/nilkamal-parity.mjs` ki tarah).

Do cheezein isi se nikli hain, dono likh lene layak:

- Demo ka confirmation **har** entry ginta hai, chahe us operation ka planned start shift ke baad
  ho — walk-through do operation apne planned start se **pehle** report karta hai. Entry us
  operation par darj hoti hai jis par kaam hua, us ghante par nahi jiski plan ummeed kar raha tha.
  Hamare build mein yahi baat approval ke `shift_jobs` hone se aati hai, isliye parity ke liye
  jobs ki poori list deni padti hai, sirf window wali nahi.
- Operation level par hamara apna padhna `89 planned = 28 completed + 0 partly done + 61 not
started` hai — lot level ke `1 / 4 / 7` se alag cut, kyunki lot tab "partly done" hota hai jab
  uske kuchh operation ho chuke hon aur kuchh nahi; is walk-through mein jo bhi operation chhua
  gaya wo poora hua. Dono readings sahi hain aur dono screen par hain.

**25 VM checks ko port nahi kiya gaya, jaan-boojh kar.** Demo ke `tests/shopfloor_*_vm.cjs` apne
build ke andar ke naam check karte hain — `sfLogin`, `sfNav`, `sfPlant`, `SF.fixture` — jo rules
nahi, uski apni shakal hai. Wahi **rules** hamare yahan apne engines par pehle se test hote hain
(`shopfloor.test.mjs`, `report.test.mjs`, `shiftreport.test.mjs`, `handover.test.mjs`,
`slip.test.mjs`, `qr.test.mjs`, `replan.test.mjs`, `moverequest.test.mjs` aur `availability-shift.spec.ts`
ke AV-13.1 se AV-13.9 sections), aur parity ka kaam figures milana hai, uske test dobara likhna
nahi. Jo abhi bhi kisi test se sabit nahi hota wo ek hi cheez hai: **camera**.

## 6. Khule sawaal — client se poochne hain (build se pehle)

1. **Reason masters.** Fixture khud kehta hai "Nilkamal-approved reason master supplied nahi tha".
   Down / reject / sequence — teeno lists client se chahiye, warna hum illustrative list ship kar denge.
2. **SAP handoff.** Demo mein simulated hai. Real integration AV-12 ke import ke saath kaise jodenge —
   file, IDoc, ya API? Kaun post karega?
3. **Operator sign-in.** Demo mein local simulated. Plant ke shared tablet par Keycloak password
   feasible hai, ya badge/PIN chahiye? (RCH-10 jaisa direct-grant in-app login ek option hai.)
4. **Shift calendar.** Barjora ke asli shift windows aur week-off — `calendar_shifts` mein daalne hain.
5. **Non-Barjora plants.** v16.14 khud kehta hai doosre plants ki source coverage adhoori hai. Pilot
   Barjora par hi rahega?
6. **Camera.** Physical Android camera aur printer demo mein untested hain. Device aur printer model
   client batayein, warna hum manual lot ID entry ko primary rakhenge.

## 7. Jo is milestone mein **nahi** hoga

- Schedule ko shift-wise todna (AV-6 ka day-minutes model waisa hi rahega).
- Quilt-ready zero-capacity policy badalna — v16.14 bhi usse nahi chhedta; Shift A akela illustrative
  quilting workload use karta hai.
- Real SAP posting.
- Reach ka koi kaam — woh parked hai, dekhein `rare-os-reach-where-we-stopped`.
