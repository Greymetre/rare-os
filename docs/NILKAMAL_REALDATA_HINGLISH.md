# Nilkamal real data — chaaron plant, load aur milaan

Reference: `Nilkamal_RealData_Test_Pack_AllPlants_16Dec2026` (client pack, 16-Dec-2026).
**Yeh NDA (23-Jul-2026) ke andar ka client data hai. Sirf Greymetre machines par. Git mein kabhi
nahi, kisi public service ya third-party AI tool par kabhi nahi. Test copies kaam khatam hote hi
hata dein.**

Pack repo ke **bahar** rehna chahiye (`RARE_OS_Handover_03Sep2026/` mein, `rare-os/` ke andar nahi).
Agar repo ke andar laana pade to sirf `.local/` mein.

## Ye loader kyun, purana wala kyun nahi

`scripts/load-nilkamal.mjs` **frozen demo** ke liye hai: Barjora (1116), 57 FG, model day 27-Jul-2026,
aur wo **har company delete** karta hai (`--replace-all-companies`). Laptop par theek. Jis server par
Reach ka asli data hai wahan wo kabhi nahi chalega.

`scripts/load-nilkamal-realdata.mjs` uske ulat hai:

- **Additive aur single-tenant.** Har statement ek hi `tenant_id=$1` naam leta hai. Company
  **banata nahi** — pehle se honi chahiye (Platform → Companies). Isse identity ka kaam script se
  bahar rehta hai aur galti se kuch mitne ka rasta hi nahi bachta.
- **Dates shift nahi hoti.** Pack ka answer key 06-Aug-2026 ke against likha hai, to dates jaisi hain
  waisi load hoti hain aur `planning_state.as_of_date` 06-Aug-2026 par set hota hai.
- Dobara load karne ke liye `--replace-company-data` chahiye, jo **sirf usi company** ka data saaf
  karta hai.

### Kya saaf hota hai, aur kyun list haath se nahi likhi

Clear hone wali tables **schema se khud poochhi** jaati hain: jis bhi table mein `tenant_id` hai wo
saaf hoti hai, siwaye in ke —

`tenants`, `app_users`, `roles`, `role_permissions`, `platform_admins`, `audit_log`,
`platform_audit`.

Yani **company, uske users (admin samet), roles aur history bachte hain; baaki sab jaata hai.**
(`mfa_exemptions` mein `tenant_id` hai hi nahi — wo user se bandhi hai, isliye wo bhi bachti hai.)

Haath se likhi delete-list hi wo cheez hai jo purani ho jaati hai: koi migration nayi table jodta
hai, kisi ko ye file yaad nahi rehti, aur load aisi rows chhod jaata hai jo abhi-abhi badle gaye
items aur sites par tiki hain. **`trade_order_lines` pehle se wahi case tha** — wo `items` par tiki
hai, to masters saaf karke usse chhod dena toota hua foreign key chhod jaata.

Clearing `user_sites` bhi le jaati hai (site ids har load par naye bante hain), isliye load ke
**ant mein har active user ko saare sites ka access wapas** mil jaata hai. Usse narrow karna admin
ka rozmarra ka kaam hai.

Guard comment mein nahi, test mein hai: `tests/security-baseline.test.mjs`. Pack Git mein nahi hai
isliye loader CI mein chal hi nahi sakta — grep test hi ikloti pakad hai.

## Kahan load hua (17-Dec-2026 ka faisla)

Client ne kaha: **yeh poora data Nilkamal ka hi hai**, isliye LIVE ki maujooda `NILKAMAL` company
mein hi jaayega — admin chhod kar purana sab hata kar. LIVE par us waqt sirf wahi ek company thi,
jisme frozen demo (280 items, 20,392 demand rows) aur thoda Reach ka data (1 rep, 3 visits,
1 trade order, 3 users) dono the. Dono jaan-boojh kar hataye gaye; users, roles aur audit log bache.

Ye ek disposable Postgres par pehle rehearse kiya gaya tha: wahi soorat banakar load chalaya,
aur uske baad teeno users active mile, Reach ki rows gayin, aur **poore database mein 0 orphan
foreign key** nikla.

## Chalana

```sh
# 1. Pehle hamesha dry run: database chhuta hi nahi, sirf batata hai kya load hoga.
node scripts/load-nilkamal-realdata.mjs <pack>/02_Normalised_Data --company NILKAMAL_RD --dry-run

# 2. Local par asli load.
docker compose run --rm --no-deps -v "$PWD/.local/nk-realdata:/data:ro" \
  -v "$PWD/scripts/load-nilkamal-realdata.mjs:/app/scripts/load-nilkamal-realdata.mjs:ro" seed \
  node scripts/load-nilkamal-realdata.mjs /data/02_Normalised_Data --company NILKAMAL_RD

# 3. Server par: ek aur flag, jaan-boojh kar.
#    ... --company NILKAMAL_RD --on-server
```

## Data ke rules jo loader maanta hai

Har rule pack ke section 4 se hai, aur har ek Assumption Register mein ek row banta hai (har plant
par 8, plus Barjora par 1 aur Hosur par 1):

1. **Routing material code se chaaron plant mein share hoti hai.** Yahi pack ka "key design
   decision" hai. Apne plant ki routing Hosur/Bhiwandi/Farooknagar par sirf 6-11% volume cover
   karti hai; borrow karne par 48-75%. Hamari `routings.site_id` NOT NULL hai, to migration ke
   bajaye **har banane wale plant ke liye routing copy** hoti hai. Source ki pasand: pehle apna
   plant, phir Barjora (sabse achha master data), phir koi bhi.
2. **Changeover machine master se, routing se nahi.** Saari 47,708 routing rows par setup zero hai.
3. **`Value 2` = 0.001 s placeholder hai, cycle time nahi** — 25,152 rows. Hamari
   `routing_operations.run_minutes_per_unit > 0` maangti hai, to aisi operation **store ho hi nahi
   sakti**: wo chhod di jaati hai aur ginti report mein aati hai. Zero likhna usse measurement bana
   deta, jo jhooth hai.
4. **Stale production orders live supply nahi.** 27,316 mein se 27,141 extract date se pehle due
   the; sirf **173** load hote hain (113 / 26 / 12 / 22 — pack ke README se exact match).
5. **Purchase lead time 10 din**, har bought item par. Nilkamal ne zubani diya tha, file A1 aayi hi
   nahi. Ye assumption hai, data nahi.
6. **Order OTIF nikal hi nahi sakti.** 76 open sales lines mein 74 par delivery date nahi hai.
   Promise date gadhi nahi jaati — wo lines bahar rehti hain aur report mein ginti aati hai.
7. **Sab units mein, rupees mein nahi** (costed BOM A3 kabhi nahi mila). Sirf MB52 stock value
   rupees mein hai.

### Work centre ka pul

Machine master station ko naam se bulata hai ("Quilting"), routing SAP work centre se ("BQU02").
Ye mapping **guess nahi ki gayi** — pack khud deta hai: uske seed builder
`06_Demo_Seed_Reference/build_seed_v7.py` line 29 par solah station codes operation numbers
10..160 ke against likhe hain, aur `06_Demo_Seed_Reference/machine_master.json` unhi solah stations
ko **usi order** mein, position-by-position, rakhta hai. Work centre ka plant letter badalta hai
(H Hosur, B Barjora, BH Bhiwandi, G Gurugram) par **aakhri chaar characters** har plant par unhi
solah mein se ek hote hain, kuch bacha nahi. Loader usi 4-character tail par match karta hai, aur
agar machine master mein solah se alag ginti aa jaaye to **chalne se mana kar deta hai**.

### Returns

Jis din ka return us din ki sale se bada hai, wo din minus mein chala jaata hai, aur quantity minus
nahi ho sakti. Us din ko zero par rokna history ko chupke se bada kar deta hai — is pack par 7,233
units, 1.03%, jabki answer key usi total ko "exact" kehta hai. Isliye bacha hua return **pichhle din
par** le jaaya jaata hai (usi depot aur material ka), kyunki return hai hi wahi: pehle ginni ja chuki
sale wapas. Jo koi purani sale absorb na kar sake wo history window se pehle bechi cheez ka return
hai — **358 units** — wo store nahi hota, report hota hai.

## Load ka naap (dry run, 16-Dec-2026)

|                    |                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| sites              | 70 (4 plant + 66 depot/store)                                                                  |
| units              | 19 (`"2` reject — unit code shape)                                                             |
| items              | 35,504 (ek material code = ek item, plants mein shared; 27 codes reject: `%`, `+`, `"`, space) |
| resources          | 64 (16 station × 4 plant)                                                                      |
| BOMs               | 8,807 (1,55,690 lines)                                                                         |
| routings           | 11,059 (2,983 apne plant, 8,076 borrowed)                                                      |
| routing operations | 84,685                                                                                         |
| stock              | 206 locations, 7,585 opening rows                                                              |
| open POs           | 205 (596 lines), suppliers 90                                                                  |
| open sales orders  | 2 (2 lines)                                                                                    |
| production orders  | **173** (sirf live supply)                                                                     |
| demand history     | 1,99,082 rows, 2,87,653 invoice lines se                                                       |
| demand units       | 6,99,891                                                                                       |

Per plant (routings / own / borrowed / ops / stock / prod orders / demand rows):

| Plant            | routings |   own | borrowed |    ops | stock | prod | demand |
| ---------------- | -------: | ----: | -------: | -----: | ----: | ---: | -----: |
| 1111 Hosur       |    2,792 |   129 |    2,663 | 21,222 |   515 |  113 |  2,091 |
| 1116 Barjora     |    2,757 | 2,580 |      177 | 21,157 |   236 |   26 |    681 |
| 1131 Bhiwandi    |    2,759 |    76 |    2,683 | 21,161 |   333 |   12 |  3,159 |
| 1132 Farooknagar |    2,751 |   198 |    2,553 | 21,145 |   319 |   22 |  1,338 |

## Oracle se milaan (load se pehle, data par hi)

| Kya                         | Pack ka answer             | Hamara             |                                                                                                 |
| --------------------------- | -------------------------- | ------------------ | ----------------------------------------------------------------------------------------------- |
| Invoice lines               | 287,653                    | 287,653            | match                                                                                           |
| Selling SKUs                | 2,393                      | 2,393              | match                                                                                           |
| Net units                   | 699,533                    | 699,533            | match                                                                                           |
| History window              | 01-Apr-2024 .. 30-Jun-2026 | wahi               | match                                                                                           |
| Stock unrestricted          | 40,646 units               | 40,646             | match                                                                                           |
| Stock value                 | Rs 16.77 Cr                | Rs 16.77 Cr        | match                                                                                           |
| Locations                   | 60                         | 60                 | match                                                                                           |
| Forward-dated prod orders   | ~173 (113/26/12/22)        | 173 (113/26/12/22) | match                                                                                           |
| Routed materials, own plant | 129 / 2,580 / 76 / 198     | wahi               | match                                                                                           |
| **Loaded demand units**     | 699,533                    | 699,891            | **+358**, upar "Returns" dekhein                                                                |
| **Return lines**            | 3,944                      | 3,735              | **−209**, method ka farq lagta hai (hum `total_qty < 0` ginte hain; oracle shayad bill type se) |

Aakhri do ko oracle ke Screen_Test_Log mein "Differs - explained" likhna chahiye, "Fail" nahi.

## 70 sites, par plant sirf 4 (`sites.kind`, migration 055)

Load ke baad LIVE par 70 sites hain. Yeh **sahi hai**: demand saari India ki hai, aur demand ko
site chahiye, to invoice history mein jo bhi depot/store/warehouse aaya wah site ban gaya. Par
manufacture sirf chaar karte hain — 1111 Hosur, 1116 Barjora, 1131 Bhiwandi, 1132 Gurugram
(naam LIVE ke `sites` table se liye hain, 17-Dec-2026).

17-Dec ko screens dekhte waqt yahi pakda gaya. `sites` ke paas yeh batane ka koi tareeka hi nahi
tha ki site hai kya, isliye plant picker 70 "plant" gin raha tha — aur do baaton ne milkar usey
toota hua dikha diya:

- list `ORDER BY s.id` thi. `id` ek UUID hai, yani list ka koi order hi nahi tha.
- picker `active[0]` chun leta tha — yani sabse chhote UUID wali row, jo ek warehouse nikli.

Nateeja: Scheduler **"Jaipur Furn. Non Ex. Depot (1204)"** par khulta tha aur _"No schedule published
yet"_ kehta tha. Screen theek thi; us site par schedule ho hi nahi sakta.

**`active=false` jawab nahi tha.** Har plant list `s.active` par filter karti hai, to 66 depots
inactive karne se picker saaf ho jata — **par** har demand aur stock read `WHERE site_id=$1` hai,
jo sirf us site ko chun kar hi pahunchta hai. Yani loaded demand ka 97% UI se bahar ho jata, aur
wahi "saari India demand" wala faisla khatam ho jata. Stock rakhne wala aur demand dekhne wala
depot **inactive nahi** hai; wah ek chalta hua location hai jo banata kuch nahi.

**"Jis site par resource nahi, wah depot hai"** bhi reject kiya. Naya asli plant jiske resources
abhi import nahi hue, wah chupke se depot ban kar apni hi setup screens se gayab ho jata.

Isliye ek column: `sites.kind` — `'plant'` ya `'depot'`, default `'plant'`. Default maayne rakhta
hai: migration se koi row dobara classify nahi hoti, har purani company aur Plants screen se bana
har naya plant waisa hi chalta hai. Depot banane ke liye kisi ko jaan-boojh kar likhna padta hai.

Uske baad:

- Plants screen par ek **Type** field hai (Plant / Depot), aur table mein ek Type column.
- List `code` se sort hoti hai, `id` se nahi. Cursor last row ka `id` hi rehta hai (har list isi
  uuid check se guzarti hai), aur keyset `(code, id)` ko ek tuple ki tarah compare karta hai.
- Scheduling, shop floor, Readiness, Plant planning aur Production orders `?kind=plant` maangte hain
  — picker mein sirf chaar. Baaki sab (poora DDMRP, stock, customer/purchase orders, Demand History)
  saare 70 dikhate hain, **do group mein**: "Plants" phir "Depots and warehouses".
- Picker kabhi depot par nahi khulta. Aur agar demand screen par depot chuna hua ho aur aap
  scheduling screen par jayein, to selection **badal di jati hai** — warna picker khali dikhta aur
  neeche wali screen ek warehouse ko query karti rehti.
- Plant ko depot banane se **mana** kar diya jata hai agar us par machine, routing ya production
  order hai (409 `SITE_MAKES_THINGS`). Chhupane se wah kaam phans jata — rahega, par usse pahunchne
  wali koi screen nahi bachegi.
- Aur ulti disha bhi band hai (migration 056): jo site pehle se depot hai, us par resource, routing
  ya production order ban hi nahi sakta — 409 `SITE_IS_A_DEPOT`. Yeh niyam **database mein** hai, ek
  function aur teen trigger, kyunki aise insert aath jagah hain paanch schema files mein, upar se
  importers aur dono loaders. Aath guard haath se likhne ka matlab hota: nauvan likha jayega aur yeh
  niyam kisi ko yaad nahi rahega. Stock, demand, customer aur purchase orders par koi trigger nahi —
  wahi to depot ka kaam hai.

### Jo pehle se load ho chuka hai usey ek baar batana padta hai

Loader ab khud `kind` likhta hai. Par LIVE ke 70 sites column banne se **pehle** load hue the, to wo
sab default `'plant'` hain. Ek hi baar yeh chalana hai:

```bash
# Pehle dry run — yah DB kholta hai (kholna hi padta hai, kyunki batata hai kaunsi rows badlengi),
# par kuch likhta nahi.
docker compose run --rm --no-deps migrate \
  node scripts/set-site-kind.mjs --company NILKAMAL \
  --plants 1111,1116,1131,1132 --on-server --dry-run

# Phir asli.
docker compose run --rm --no-deps migrate \
  node scripts/set-site-kind.mjs --company NILKAMAL \
  --plants 1111,1116,1131,1132 --on-server
```

**`api` service par yah chalegi hi nahi**, aur uska error gumraah karta hai: `tenants` par row-level
security hai jo `app.tenant_id` par tiki hai, aur company ki lookup usse _pehle_ hoti hai — kyunki
wahi lookup to id dhoondhti hai. To `rare_app` connection par koi bhi company dikhti hi nahi, code
chahe sahi ho. `migrate` aur `seed` dono owner connection par chalte hain, isliye dono theek hain
(loader bhi `seed` par chalta hai). `--user root` ki zaroorat nahi: loader ko wo chahiye tha kyunki
wo `.local` se pack padhta hai, par yah script disk se kuch padhti hi nahi.

`--plants` mein jo naam nahi hai wah depot ban jata hai — isliye us list ka typo hi sabse bada khatra
hai. Script do jagah mana karti hai, aur dono **likhne se pehle**:

1. `--plants` ka koi code us company ka site hi nahi → poora run ruk jata hai, aur company ke saare
   codes chhaap deta hai.
2. Koi site depot ban raha hai par us par machine/routing/production order hai → run ruk jata hai aur
   har aisi site ka naam aur ginti deta hai.

Script `sites.kind` ke alawa kuch likhta hi nahi — na DELETE, na INSERT, aur har `UPDATE` par
`tenant_id=$1`. Yeh teeno baatein `tests/security-baseline.test.mjs` mein bandhi hain.

## Plant ka working time (calendar) — pack mein hai hi nahi

Pack saaf likhta hai ki **capacity master nahi mila**: "Work-centre/capacity master: shifts, hours,
efficiency — **MISSING**" (`05_Reference_Analysis/Data_Assessment_29Jul2026.md`, row B2). Phir bhi
oracle ke saare jawab **24 ghante × 3 shift × 85 %** ko maan kar nikaale gaye hain. Isliye loader
wahi likhta hai, aur Assumption Register mein `CAPACITY-BASIS` ke naam se ye **assumption** darj
karta hai — client data ke roop mein nahi.

| Cheez                | Value                                                | Kahan baithti hai                                      |
| -------------------- | ---------------------------------------------------- | ------------------------------------------------------ |
| Calendar code / naam | `NK24X3` / `24 hours, three shifts`                  | `calendars`, har plant par ek, `is_default`            |
| Working days         | saaton din (`1111111`)                               | `calendars.working_days`                               |
| Shifts               | A 06:00–14:00, B 14:00–22:00, C 22:00–06:00, break 0 | `calendar_shifts`                                      |
| Machine efficiency   | 85 %                                                 | `resources.efficiency_pct` (column ka default 100 hai) |

**Saaton din kyun** — oracle khud kehta hai, maine chuna nahi. `Reference_Conclusions` row 23 ka
capacity formula: `machines x 24 h x 365 x 85%`, uska apna example `Quilting 2 machines = 14,892
h/yr`, aur tolerance **"Exact"**. 2 × 24 × 365 × 0.85 = 14,892, ghante tak sahi. 365 din ka matlab hai har din
kaam ka din. Uska network number bhi yahi kehta hai: "Quilting 44% network, 33,659 h idle" — 8
quilting machine × 24 h × 85 % = 163.2 h/din, to 60,105 h capacity = 368 din. 6-din hafta ~315 din
aur ~51,400 h deta, dono se bahut door.

**Ye zaroori kyun hai** — jis plant ka default calendar nahi hota, wah scheduling engine tak
pahunchta hi nahi: `loadPlantModel` (`packages/schema/schedule-db.mjs`) usey pehle hi rok deta hai
aur poori order book ko _unscheduled_ likh deta hai. 17-Dec ko LIVE par yahi hua tha — chaaron plant
par Scheduler "Orders scheduled 0" aur "Not schedulable 113" dikha raha tha, aur tile uska ilzaam
routing par daal raha thi. Tile ab calendar na hone par "no working calendar" kehti hai.

Shift ke time apne-aap check hote hain: `tests/security-baseline.test.mjs` loader se teeno shift
nikaal kar product ka apna `validateShifts()` unhi par chalata hai, aur `calendarDayMinutes()` ko
1440 par bandhta hai. Gap, overlap ya chhota din yahin fail ho jayega, client ki screen par nahi.

> 17-Dec-2026 ko LIVE par calendar **haath se** banaya gaya tha (Availability → Masters & setup →
> Calendars), kyunki data pehle se load tha. Dubara load karne par loader khud bana dega. Dhyan
> rahe: reload `calendars` saaf karta hai, to haath se bana calendar reload mein chala jayega.

## Jo is data se test ho hi nahi sakta

Pack mein **shop-floor events hain hi nahi**. Factory Connect sirf **lanes** (machine master se) aur
**approved schedule** (asli orders se) par test ho sakta hai; live-floor walkthrough v16.14 ka
labelled illustrative fixture hi rahega. Yani AV-13 ko ye data poora exercise nahi karta.

Aur: **camera ka raasta kisi test se verify nahi hota** — asli tablet par haath se dekhna padega.
