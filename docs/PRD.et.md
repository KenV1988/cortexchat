# cortexchat — Tootenõuete dokument (PRD)

| | |
|---|---|
| **Versioon** | 1.0 |
| **Kuupäev** | 19.07.2026 |
| **Staatus** | 1. verstapost valmis; teekaart kinnitatud |
| **Repositoorium** | https://github.com/KenV1988/cortexchat |
| **Litsents** | MIT (täielikult avatud lähtekoodiga) |

---

## 1. Kokkuvõte

cortexchat on avatud lähtekoodiga, ise majutatav tehisintellekti
vestlusrakendus, mis tundub igapäevakasutuses võrreldav ChatGPT või
Claude'iga, kuid mille kasutamine maksab **0 €**. Selle tuumaks on tark
mudelivalija (ruuter): iga sõnum liigitatakse mikrosekunditega (ilma ühegi
mudelipäringuta) ja saadetakse väikseimale tasuta mudelile, mis suudab
sellele hästi vastata — tervituse jaoks pisike kohalik mudel, koodi ja
kirjutamise jaoks keskmine kohalik mudel ning ainult tõeliselt raskete
ülesannete jaoks võimsaimad tasuta avatud lähtekoodiga pilvemudelid.
Kasutaja ei pea kunagi mudelit valima; süsteemi valik ja selle põhjendus
on alati nähtavad.

## 2. Probleem ja võimalus

Levinud tehisintellekti vestlustooted suunavad iga sõnumi — ka "tere" —
läbi tipptasemel mudelite, mis on kallid, energianäljased ja pilve külge
lukustatud. Kasutajad maksavad kuutasu, loovutavad oma vestlusandmed ja
kaotavad ligipääsu täielikult, kui internetti pole. Samal ajal vastavad
tavalisel sülearvutil töötavad avatud lähtekoodiga mudelid suurele osale
igapäevastest küsimustest sama hästi.

Võimalus: vestlustoode, mille *vaikimisi* režiim on tasuta, privaatne ja
kohalik ning mis kasutab suuremaid (endiselt tasuta, endiselt avatud
lähtekoodiga) mudeleid ainult siis, kui päring seda tõesti nõuab —
maksimaalne intelligentsus vati ja euro kohta.

## 3. Eesmärgid ja edukriteeriumid

1. **Igapäevakasutuses võrreldav ChatGPT/Claude'iga**: voogedastusega
   vastused, markdown ja koodi esiletõstmine, vestluste ajalugu, kasutaja
   mäletamine sessioonide üleselt.
2. **Vaikimisi 0 € maksumus.** Iga mudel komplektis olevas registris on
   tasuta — seda tagab automaattest, mis kukub läbi, kui registrisse
   lisatakse tasuline mudel.
3. **Tark marsruutimine.** ≥90% tervitustest/väikevestlusest/lihtsatest
   küsimustest käsitleb kohalik mudel, kui Ollama on saadaval;
   eskaleerimine ainult liigitatud vajaduse või madala kindluse korral;
   marsruutimisotsus on kasutajaliideses alati selgitatav.
4. **Töötab võrguühenduseta.** Kohalike mudelitega töötab põhivestlus
   täiesti ilma internetita, halvenedes läbipaistvalt (mitte kunagi
   vaikselt).
5. **Töötab kõikjal ühest koodibaasist.** Veebis natiivselt; töölaual,
   Androidis ja iOS-is PWA paigaldusena.
6. **Ei mingit teenusepakkuja lukustust.** Iga alamsüsteem (LLM-pakkuja,
   vektoresitused, andmebaas, mälu) asub liidese taga; teostuse vahetus
   nõuab seadistust, mitte koodimuudatusi.

## 4. Mitte-eesmärgid (praegune verstapost)

- Natiivsed binaarfailid (.exe/.dmg/.apk/.ipa) — plaanis Tauri/Expo kaudu
  (§12).
- Mitme kasutaja kontod ja autentimine — ühe kasutaja jaoks, ise
  majutatav.
- Heli transkribeerimine ja video — ei ole saadaval.
- Piltide loomine — teostamata; olemas on ainult pakkuja liides. Kohalik
  pakkuja on kavas (`docs/adr/0004-image-generation.md`). Videote
  loomine — kavas ei ole.
- Brauser uuringu jaoks (JavaScript, sisselogimine, vormid) ja kaustade
  automaatne sünkroonimine. (Dokumendid, pildid, internetiuuring ja loodud
  failid valmisid 5. faasis, §7.5; tööriistade kasutus ja
  agendiülesanded 4. faasis, §7.4.)
- Turvaline liivakast programmidele, mida agent käivitab — 6. faas.
- Igasugune monetiseerimine. Projekt on MIT-litsentsiga ja tasuta.

## 5. Sihtkasutajad

- **Privaatsusteadlikud inimesed**, kes tahavad AI-vestlust ilma iga
  klahvivajutust USA pilveteenusele saatmata.
- **Kulutundlikud kasutajad** (tudengid, hobikasutajad), kes tahavad
  ChatGPT-taset ilma kuutasuta.
- **Isemajutajad ja nokitsejad**, kellel on koduserver ja kes tahavad
  moodulaarset, kohandatavat AI-lahendust.
- **Arendajad**, kes vajavad puhast näidisarhitektuuri
  pakkujasõltumatuks LLM-marsruutimiseks.

## 6. Tootepõhimõtted

1. **Tasuta ennekõike.** Vaikimisi kogemus ei tohi kunagi raha maksta.
2. **Kohalik ennekõike.** Eelista kasutaja enda riistvara; pilv on
   eskalatsioon, mitte sõltuvus.
3. **Läbipaistev, mitte maagiline.** Iga marsruutimisotsus näitab, milline
   mudel vastas ja miks. Halvendatud režiimid on nähtavad, mitte kunagi
   vaikivad.
4. **Päris või puudu.** Funktsioonid ilmuvad töötavana ja testituna või
   on dokumenteeritud kui veel-ehitamata. Ei mingeid tühje
   näidislahendusi, mis töötamist ainult teesklevad.
5. **Kõik on asendatav.** Liidesed teostuste asemel; YAML koodimuudatuste
   asemel.

## 7. Funktsionaalsed nõuded

### 7.1 Teostatud (1. verstapost)

| ID | Nõue | Staatus |
|----|------|---------|
| F1 | Voogedastusega vestlus markdowni ja koodi esiletõstmisega | ✅ |
| F2 | Reeglipõhine päringu liigitus 16 kategooriasse, null mudelipäringut | ✅ |
| F3 | Astmeline marsruutimine (pisike kohalik → keskmine kohalik → avatud pilv → lipulaev → MoE), võidab odavaim võimekas mudel, kindlusepõhine eskaleerimine | ✅ |
| F4 | Pakkujaadapterid: Ollama, OpenRouter, OpenAI, Anthropic ühe liidese taga | ✅ |
| F5 | Seadistuspõhine mudeliregister (YAML) — mudeleid saab lisada/eemaldada/ümber järjestada ilma koodita | ✅ |
| F6 | Vestluste püsisalvestus: ajalugu, ümbernimetamine, kinnitamine, kaustad, kustutamine | ✅ |
| F7 | Pikaajaline mälu: semantiline (vektoresitusega) otsing märksõna-varuvariandiga, olulisuse hindamine, ajapõhine unustamine | ✅ |
| F8 | Kontekstiaken, mis mahub alati mudeli aknasse, koos vanemate sõnumite hierarhilise kokkuvõtmisega taustal | ✅ |
| F9 | Mälu haldusliides: vaata, lisa, kustuta, ekspordi kõik meelde jäetu | ✅ |
| F10 | Marsruutimise läbipaistvusmärgis iga vastuse juures (mudel, aste, kategooria, põhjendus) | ✅ |
| F11 | Tume/hele teema, mobiilisõbralik paigutus, PWA paigaldus 4 platvormil | ✅ |
| F12 | Pakkujate/mudelite olekuleht | ✅ |

### 7.2 Riistvarateadlik kohalik tehisintellekt (2. faas — teostatud; päris riistvaral veel kontrollimata)

| ID | Nõue | Olek |
|----|------|------|
| H1 | Protsessori, mälu, graafikakaardi ja videomälu tuvastamine ilma administraatoriõigusteta (eelkõige Windows 11) | Valmis; testitud salvestatud näidisväljunditega |
| H2 | Soovitab kohalikke mudeleid, mis arvutisse mahuvad; ei laadi midagi alla ilma kinnituseta | Valmis |
| H3 | Paigaldatud mudelid loetakse Ollamast jooksvalt; töötab ka kataloogist puuduv mudel | Valmis |
| H4 | Ressursikaitse: mäluvaru, mahtuvuse kontroll, mälu järgi valitud kontekstiaken, lõimede piirang, samaaegsus, jõudeoleku mahalaadimine, taastumine mälupuudusest; iga piirangu juures on kirjas, kas rakendus jõustab selle või annab edasi | Valmis |
| H5 | Režiimid: Auto, Kiire, Tasakaalus, Süvamõtlemine, Programmeerimine, Privaatne võrguühenduseta | Valmis |
| H6 | Kohaliku käituskeskkonna pakutavad pilvemudelid loetakse majutatuks: ainult kasutaja loal, võrguühenduseta režiimis mitte kunagi | Valmis |
| H7 | Mudelite haldus ja esmakäivituse seadistus rakenduse sees | Valmis |
| H8 | Eesti- ja ingliskeelsete, sh segakeelsete sõnumite liigitamine | Valmis |
| H9 | Hindamiskomplekt (eesti + inglise) sõltumatu hindaja reegliga | Valmis |
| H10 | Kontrolli- ja Windowsi diagnostikaskriptid masinloetavate aruannetega | Valmis; **päris arvutis veel käivitamata** |

„Valmis" tähendab: teostatud ja automaattestidega kaetud. Kontroll päris
Ollamaga Windows 11 arvutis on tegemata.

### 7.3 Nutikas püsimälu (3. faas — teostatud; päris mudeliga veel kontrollimata)

| ID | Nõue | Olek |
|----|------|------|
| M1 | Mälestuse juures on kirjas liik, lähtesõnum, päritolu, kinnitus ja ajalugu | Valmis |
| M2 | „Jäta meelde / uuenda / unusta" vestluses, eesti ja inglise keeles; käsu täidab rakendus, mitte mudel | Valmis |
| M3 | Automaatne väljavõte taustal kohaliku mudeliga, kontrollitud salvestatud sõnumite vastu; assistendi väiteid ei salvestata faktidena | Valmis; **väljavõtte kvaliteet päris mudeliga kontrollimata** |
| M4 | Saladusi ei salvestata kunagi; tundlikud üksikasjad ootavad kinnitust ega jõua pilvemudelini | Valmis |
| M5 | Uuem väide asendab vana ja jätab selle ajalukku; kinnitamata väide ei asenda kinnitatut | Valmis |
| M6 | Projektid oma mälu, juhiste, eraldatuse ja koondkokkuvõttega | Valmis (põhilised juhtnupud; ümberkujundus 6. faasis) |
| M7 | Otsing märksõna, täpse tunnuse, tähenduse, seoste, projekti ja aja järgi; töötab ilma vektoresituseta; lahendab kaudsed viited („jätkame sealt, kus pooleli jäi") | Valmis |
| M8 | Mälukeskus: vaata, paranda, kinnita, kinnita esile, arhiveeri, kustuta, „ära enam õpi", eksport / import, allikad, mida iga vastus kaasa sai | Valmis (liidesetekst inglise keeles) |
| M9 | Privaatsusrežiimid: ainult lugemine, väljas, ajutine vestlus, ära õpi, projekti eraldatus — jõustatud koodis | Valmis |
| M10 | Korrastus ilma mudelita: duplikaadid, vastuolud, seosed, indeks | Valmis |
| M11 | Otsingu võrdlustest 1000 / 10 000 / 100 000 mälestusega, läved enne paika pandud | Valmis; läbitud (arvud failis `docs/MEMORY.md`) |

„Valmis" tähendab: teostatud ning kaetud automaattestide ja ehitatud
rakenduse läbijooksuga Ollama asendaja vastu. Vt `docs/MEMORY.md`.

### 7.4 Agendiülesanded ja tööriistad (4. faas — teostatud; päris mudeliga ja Windowsis veel kontrollimata)

| ID | Nõue | Olek |
|----|------|------|
| A1 | Päringut hinnatakse reeglitega (kavatsus, keerukus, vajadused) enne ühtki mudelipäringut; lihtsad päringud jäävad tavaliseks vestluseks | Valmis |
| A2 | Ülesanded läbivad salvestatud olekud (loodud … lõpetatud / ebaõnnestunud / tühistatud / katkenud), elavad üle taaskäivituse ning neid saab peatada, jätkata, tühistada ja uuesti proovida | Valmis |
| A3 | Piirid mudelipäringutele, tööriistakutsetele, ringidele ja ajale; korduvad samasugused ebaõnnestumised peatavad ülesande | Valmis |
| A4 | Tööriistad failide, otsingu, arvutuste, programmide ja Giti jaoks; päringud kontrollitakse skeemi vastu; tundmatud tööriistad ja vigased argumendid lükatakse tagasi; väljund on piiratud | Valmis |
| A5 | Failidele pääseb ligi ainult kasutaja kinnitatud tööruumides; kataloogist väljumine, lingid, absoluutsed ja UNC-teed ning kaitstud failid keelatakse | Valmis (Windowsi teekujud on ühiktestitud ainult Linuxis) |
| A6 | Loa otsustab rakendus: lugemine / tööruumi kirjutamine / piiratud käivitamine / suure mõjuga; kinnitus on seotud täpse toiminguga; suure mõjuga toimingut ei saa ette kinnitada | Valmis |
| A7 | Pärast katkestust ei korrata automaatselt sammu, mis võis midagi muuta | Valmis |
| A8 | Lõpetatust kontrollitakse tööriistade tulemuste põhjal; mudeli kokkuvõte kuvatakse eraldi, kontrollimata märkega | Valmis |
| A9 | Profiilid (planeerija, programmeerija, testija, ülevaataja, …) ühel laaditud mudelil, eesti ja inglise keeles | Valmis |
| A10 | Kohalikud MCP-serverid (stdio), kasutaja kinnitatud, tööriistad sama loasüsteemi all; kaug-MCP-d ei toetata | Valmis (testitud ainult testserveriga) |
| A11 | Ülesande tulemustest saab mälestus ainult tööriistaga kontrollitud faktina läbi sisestusvärava; ajutised vestlused ei salvesta midagi | Valmis |
| A12 | Mälu kinnitamise reeglid: möödaminnes öeldu salvestatakse öelduna, mitte kinnitatuna; oletusi, tsitaate, nalju ja ühekordseid juhiseid ei salvestata püsimälestustena | Valmis |
| A13 | Agendi juhtimise võrdlustest ja laiendatud mälu võrdlustest, läved enne paika pandud | Valmis; mõlemad läbitud (`docs/AGENT-BENCHMARKS.md`, `docs/MEMORY.md`) |
| A14 | Programmid töötavad turvalises liivakastis | **Tegemata** — tavalised protsessid kasutaja konto all (6. faas) |

„Valmis" tähendab: teostatud ning kaetud automaattestide, skriptitud
mudeliga võrdlustesti ja ehitatud rakenduse läbijooksuga Ollama asendaja
vastu. **Ükski päris mudel ei ole agendiülesannet juhtinud.** Ei väideta
midagi selle kohta, kui võimekas on kohalik mudel agendina, ega seda, et
see oleks võrdne majutatud tippmudeliga. Vt `docs/AGENTS.md`.

### 7.5 Dokumendid, pilditaju, internetiuuring ja loodud failid (5. faas — teostatud; päris mudeliga, päris internetis ja Windowsis veel kontrollimata)

| ID | Nõue | Olek |
|----|------|------|
| K1 | Teadmuskogud, mida saab siduda projektiga; vestlus loeb ainult oma manuseid, oma projekti kogusid ja sõnumi jaoks valitud kogusid | Valmis |
| K2 | Faili tüüp määratakse sisu baitide, mitte nime järgi; programmid, arhiivid, vanad Office'i vormingud, krüptitud failid ja tundmatud binaarandmed lükatakse tagasi | Valmis |
| K3 | PDF-i, Wordi, Exceli, PowerPointi, OpenDocumenti, RTF-i, CSV/TSV, Markdowni, HTML-i, JSON-i, YAML-i, XML-i ja lähtekoodi kohalik lugemine koos lehekülje / slaidi / lehe / rea asukohaga | Valmis (PDF-i pealkirjad on oletus kirjasuuruse järgi; PDF-i tabeleid ei taastata) |
| K4 | Failide parsimine on rakendusest eraldatud aja- ja mälupiiriga; pahatahtlikud failid peetakse kinni | Valmis — töölõim, **mitte liivakast**; mälupiir ei kehti, kui Node käivitati üldise mälusuvandiga, ja rakendus teatab sellest |
| K5 | Kohalik tekstituvastus (OCR) eesti ja inglise keeles piltidele ja skannitud lehtedele, märgitud OCR-ina; töö ajal ei laadita midagi alla | Valmis (ainult trükitekst; **käekirja ei tuvastata**) |
| K6 | Hübriidotsing dokumentidest: märksõnaotsing eesti ja inglise tüvede ning ebareeglipäraste vormidega, lisaks vektorid ainult kohalikult manustusmudelilt | Valmis (vektoriosa mõõtmata: vajab päris manustusmudelit) |
| K7 | Tõendid antakse nummerdatud lõikudena kontekstikoostaja kaudu; viiteid kontrollib rakendus; iga vastuse juures salvestatakse ja näidatakse, mis anti kaasa ja millele viidati | Valmis |
| K8 | Dokumendid on mälust lahus; dokumendi kustutamine eemaldab faili, versioonid, teksti, indeksikirjed, vektorid ja salvestatud viited; ajutine vestlus ei jäta midagi maha | Valmis |
| K9 | Kinnitatud kaustad; süsteemi-, kodu- ja saladuste asukohti ei saa kinnitada | Valmis — sünkroonitakse **ainult kasutaja soovil**; taustal jälgimist ei ole |
| K10 | Pildiga sõnum suunatakse paigaldatud mudelile, mis pilte vastu võtab, ilma koodi kirjutatud mudelinimedeta; muul juhul öeldakse mudelile, et ta pilti ei näe, ja vastuse juures on kirjas, et kaasa anti ainult tuvastatud tekst | Valmis (pildid liiguvad ainult Ollama adapteri kaudu) |
| K11 | Internetiuuring ülesandepõhise, kasutaja kinnitatud võimalusena kasutaja seadistatud otsinguteenusega (oma SearXNG või Brave Search API); ainult-kohalikus režiimis keelatud; kindlad piirid otsingutele, allikatele ja ringidele | Valmis |
| K12 | Ohutu allalaadimine: ainult http/https; privaatsed, tagasisilmus-, metaandmete ja sisevõrgu aadressid keelatud nii aadressi, selle DNS-vastuste kui ka ümbersuunamiste puhul; mahu-, aja-, tüübi- ja sageduspiirid; robots.txt; ei JavaScripti, küpsiseid ega mandaate | Valmis (rakenduse reegel, **mitte tulemüür**) |
| K13 | Veebi- ja dokumenditekst on ebausaldusväärne andmestik, mis ei saa anda ühtki luba; pärast välise sisu lugemist vajavad kirjutamine ja programmi käivitamine uut kinnitust | Valmis |
| K14 | Väljuvaid päringuid kontrollitakse: saladused keelatakse; privaatset teksti ei saadeta ilma kinnituseta | Valmis (sõnapõhine; ümber sõnastatud privaatset fakti ära ei tunta) |
| K15 | Uuringuaruanded nummerdatud allikate, lehel märgitud avaldamiskuupäevade ja allalaadimise kuupäevadega; väljamõeldud viited eemaldatakse | Valmis (aruande tekst on mudeli oma ja märgitud kontrollimata) |
| K16 | Wordi, Exceli, PowerPointi, PDF-i ja tekstifailid koostab rakendus kontrollitud kirjelduse põhjal, avab need uuesti ja kontrollib; versioonid säilivad, midagi ei kirjutata üle, makrosid ega skripte ei ole | Valmis (ükski automaatkontroll ei avanud faile Microsoft Office'is) |
| K17 | Täpne andmeanalüüs arvutustabelite ja CSV-tabelite üle kümnendarvutusega, eesti ja inglise arvuvormingud, genereeritud koodi ei käivitata | Valmis |
| K18 | Enne paika pandud kriteeriumidega võrdlustestid dokumentidele, uuringule ja loodud failidele; ehitatud rakenduse täielik läbijooks | Tulemused: `docs/PHASE5-BENCHMARKS.md` |
| K19 | Piltide loomine | **Tegemata** — olemas on ainult pakkuja liides; kohalik pakkuja on kavas (ADR 0004) |
| K20 | Heli transkribeerimine, video | **Tegemata** |
| K21 | Kaustade automaatne sünkroonimine | **Tegemata** |

„Valmis" tähendab: teostatud ning kaetud automaattestide, mudelita
võrdlustesti ja ehitatud rakenduse läbijooksuga mudelikäituri ja
interneti asendajate vastu. **Ükski päris mudel ei ole dokumendi põhjal
vastanud, pilti vaadanud ega uuringuaruannet kirjutanud ning ühegi päris
veebisaidiga ei ole ühendust võetud.** Ei väideta midagi vastuste
kvaliteedi, piltide mõistmise ega päris otsingutulemuste kohta ega seda,
et kohalik mudel oleks võrdne majutatud tippmudeliga. Võrguühenduseta
režiim on rakenduse reegel; seda ei kirjeldata kogu arvuti võrgust
eraldamisena. Vt `docs/KNOWLEDGE.md`, `docs/DOCUMENTS.md`,
`docs/VISION.md`, `docs/RESEARCH.md`, `docs/ARTIFACTS.md`,
`docs/DATA-ANALYSIS.md` (inglise keeles).

### 7.6 Plaanis (teekaardi järjekorras)

| ID | Nõue | Faas |
|----|------|------|
| P3 | Professionaalne Windowsi töölauarakendus, kasutajaliidese ja -kogemuse täielik uuendamine ning lokaliseerimine: paigaldaja, uuendused, ümber kujundatud eesti- ja ingliskeelne liides, saladused Windowsi mandaadihalduris, varundus — **järgmine; alustamata** | 6 |
| P4 | Optimeerimine ja kohalik tootmisväljalase | 7 |
| P5 | Kaugligipääs ja pilvetaristu | 8 |
| P6 | Kommertslik SaaS-platvorm: kontod, arveldus, mitu kasutajat | 9 |

Järjekorra on kinnitanud tooteomanik (vt `DEVELOPMENT-ROADMAP.md`).

## 8. Mittefunktsionaalsed nõuded

- **Maksumus:** vaikimisi register 100% tasuta (testiga tagatud). Tasuta
  pilveaste nõuab OpenRouteri kontot, kuid mitte maksevahendit.
- **Privaatsus:** vestlused ja mälu ainult kohalikus SQLite-failis; miski
  ei lahku masinast, kui päring just pilvemudelile ei marsruudu.
  API-võtmed elavad `.env`-failis, mitte kunagi andmebaasis ega
  brauseris.
- **Jõudlus:** liigitus lisab <1 ms; esimene märk kohalikest pisimudelitest
  tavaliselt <1 s kaasaegsel sülearvutil.
- **Võrguühenduseta töö:** täisfunktsionaalsus kohalikult kaetud
  kategooriates ilma võrguta; muul juhul nähtav halvenemine.
- **Kvaliteet:** range TypeScript kõikjal; 70+ automaattesti igas
  paketis; CI käivitab tüübikontrolli, testid, veebi- ja Dockeri ehituse.
- **Kaasaskantavus:** Node 22+, mistahes OS; Dockeri tõmmis kaasas;
  SQLite tähendab nulli välist taristut.

## 9. Platvormid ja levitamine

Üks koodibaas. Server töötab kasutaja arvutis/koduserveris/pilvemasinas;
kliendid ühenduvad mistahes seadmest.

| Platvorm | Teostus | Paigaldustee |
|----------|---------|--------------|
| Veeb | Next.js rakendus | ava mistahes brauseris |
| Töölaud (Win/macOS/Linux) | PWA | Chrome/Edge aadressiriba paigaldusnupp |
| Android | PWA | Chrome → Lisa avakuvale |
| iOS/iPadOS | PWA | Safari → Jaga → Lisa avakuvale |

Tänane levitus on lähtekood (git clone / väljalaskearhiiv) + Docker.
Rakenduspoodides levitamine jääb faasi P5 (8. faas).

## 10. Arhitektuuri ülevaade

Monorepo viie tööruumiga: `packages/core` (tüübid, liigitaja, ruuter —
null sõltuvust), `packages/providers` (LLM-adapterid), `packages/db`
(SQLite/Drizzle), `packages/memory` (töö- ja semantiline mälu),
`apps/web` (Next.js kasutajaliides + API). Täpsem kirjeldus failis
[ARCHITECTURE.md](ARCHITECTURE.md) ja kolmes ADR-dokumendis.

## 11. Edumõõdikud

- Päringute osakaal astmete lõikes (siht: enamik kohalikult, kui Ollama
  on olemas) — marsruutimisandmed salvestatakse juba iga sõnumi juures.
- Null eurot arveid tavakasutuses (struktuurselt tagatud).
- Aeg esimese märgini astmete lõikes.
- Testikomplekt roheline iga commit'iga.

## 12. Riskid ja maandamised

| Risk | Maandamine |
|------|------------|
| OpenRouter eemaldab/piirab tasuta mudeleid | Register on YAML-is sekunditega muudetav; kohalikud astmed pole mõjutatud; testid püüavad võimekuslüngad kinni |
| Vale liigitus saadab raske küsimuse nõrgale mudelile | Kindlusepõhine eskaleerimine; nähtav marsruutimismärgis; faas P6 häälestab päris andmete pealt |
| PWA piirangud võrreldes natiivrakendustega (push-teated, iOS-i eripärad) | 1. verstaposti jaoks vastuvõetav; natiivkestad plaanis (8. faas) |
| Ollama pole paigaldatud → kohalik lugu halveneb | Rakendus töötab tasuta pilveastme kaudu edasi; selge olekuleht + dokumentatsioon |
| Ühe kasutaja eeldus kestab liiga kaua | Autentimine/mitu kasutajat on selgelt teekaardil (P6, 9. faas) enne igasugust avaliku majutuse lugu |

## 13. Verstapostid

- **V1 (valmis):** kõik §7.1 punktid — töötav, testitud, dokumenteeritud.
- **V2–V9:** üks teekaardi faas korraga (§7.2–7.6), kokku üheksa faasi,
  igaüks valmib täielikult töötava ja testituna enne järgmise alustamist.
  2.–5. faas on teostatud ja ootavad kontrolli Windowsi arvutis päris
  mudeliga. 6. faas — professionaalne Windowsi töölauarakendus,
  kasutajaliidese ja -kogemuse täielik uuendamine ning lokaliseerimine —
  on järgmine ja alustamata.
