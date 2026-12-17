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

## Jo is data se test ho hi nahi sakta

Pack mein **shop-floor events hain hi nahi**. Factory Connect sirf **lanes** (machine master se) aur
**approved schedule** (asli orders se) par test ho sakta hai; live-floor walkthrough v16.14 ka
labelled illustrative fixture hi rahega. Yani AV-13 ko ye data poora exercise nahi karta.

Aur: **camera ka raasta kisi test se verify nahi hota** — asli tablet par haath se dekhna padega.
