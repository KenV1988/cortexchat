# CortexChati kasutusjuhend

CortexChat on tehisaru-abiline, mis töötab sinu enda arvutis. Vestlused,
mälu ja dokumendid jäävad sellesse arvutisse. Pilvemudelit kasutatakse ainult
siis, kui lisad selle võtme ise, ja iga selline vastus on märgitud
**pilv**.

## Esimene käivitus

Esmakäivituse ekraan küsib keelt, kontrollib arvutit ja aitab kohaliku
mudeli tööle saada:

1. **Ollama.** CortexChat käitab kohalikke mudeleid Ollama abil
   (https://ollama.com). Kui see puudub, paigalda see ja vajuta *Kontrolli uuesti*.
2. **Mudel.** Vali üks neist, mida ekraan sinu arvutile soovitab. Allalaadimise
   suurus on näha ja midagi ei laadita enne, kui oled kinnitanud.
3. **Proovivastus.** Näitab, et mudel vastab.

Kõike seda saab hiljem muuta jaotistes **Seaded** ja **Mudelid**.

## Vestlemine

- **Uus vestlus** (Ctrl+Shift+O). Kirjuta ja vajuta Enter; Shift+Enter alustab
  uut rida. **Peata** lõpetab vastuse; juba kirjutatu jääb alles.
- Vastuse all saad selle kopeerida, **uuesti koostada**, avada **allikad** või
  salvestada failina. **Muuda sõnumit** muudab su küsimust; varasemad
  versioonid jäävad versioonivahetaja kaudu kättesaadavaks. **Jätka siit uues
  vestluses** hargneb sellest kohast.
- Vastuse all olev märk näitab, milline mudel vastas ja kas see töötas
  **kohalikult** või **pilves**.
- **Ajutine vestlus** ei jäta midagi maha: ei ajalugu ega mälu.
- **Otsi** vestlusest: Ctrl+Shift+F. **Otsing** kõikjalt: Ctrl+K.
  Pikas vestluses (üle 40 sõnumi) joonistatakse ainult ekraani lähedal
  olevad sõnumid, nii et brauseri enda otsing (Ctrl+F) näeb ainult neid;
  Ctrl+Shift+F otsib kõigist.
- **Kopeerimine:** sõnum kopeeritakse nii, nagu see on salvestatud (vastus
  Markdownina, küsimus sõna-sõnalt). Pikkadel sõnumitel on nähtav nupp
  **Kopeeri**; koodiplokil on see üleval ja pika ploki korral ka lõpus.
- **Matemaatika**, mis on kirjutatud kujul `$...$`, `$$...$$`, `\(...\)`
  või `\[...\]`, näidatakse valemina. Üksik hind nagu „$5” jääb tekstiks.
- **Pealkirjad** tehakse sinu esimesest sõnumist, ilma mudelita. Esimese
  sõnumi muutmine uuendab pealkirja, kui sa pole vestlust ümber nimetanud.
- **Loodud faili muutmiseks** palu näiteks „lisa tabelisse käibemaksu
  arvutus” või kasuta faili all nuppu **Muuda...**. Faili kirjelduse põhjal
  tehakse uus versioon; algne jääb alles. Mudeli kirjutatud arvud märgitakse
  rakenduse poolt arvutamata arvudena.

## Vestlused

Külgribal on vestlused kuupäeva järgi ja sinu loodud kaustad. *Halda vestlusi* avab
lehe, kus saab arhiveerida, kinnitada, teisaldada, eksportida (Markdown või
JSON), importida ja kustutatud vestlusi taastada. Kustutatud vestlust saab
taastada 10 minuti jooksul.

## Mälu

CortexChat võib meelde jätta, mida talle ütled („pea meeles, et …“), ja
vestlustest õpitut. **Mälu** näitab kõike, mis tal on, kust iga kirje pärineb,
ning laseb seda parandada, kinnitada või kustutada. Mälu saab välja lülitada
kogu rakenduses või ühes vestluses või märkida vestluse *ära õpi*. Paroole ja
võtmeid ei salvestata kunagi.

## Teadmised ja failid

- **Teadmised:** loo kogu ja lisa faile (PDF, Word, Excel, PowerPoint,
  OpenDocument, tekst, kood, tekstiga pildid). Küsi vestluses, kui kogu on
  valitud; vastus viitab talle antud lõikudele (**S1**, **S2** …). Arvuti kausta
  saab jälgida, et muudatused jõuaksid kogusse.
- **Manusta** fail ühele sõnumile kirjaklambriga, lohistades või pilti
  kleepides.
- **Failid:** dokumendid, mille CortexChat sinu jaoks lõi (Word, Excel,
  PowerPoint, PDF, tekst). Iga uus loomine on uus versioon; midagi üle ei kirjutata.
- Tabelite summad, keskmised ja finantsarvutused arvutab rakendus täpselt,
  mitte mudel.

## Agendid ja uurimine

**Agendid** täidavad ülesandeid tööriistadega (failid sinu valitud kaustas,
Git, programmid) ja küsivad enne kõike, mis midagi muudab. Programmid töötavad
sinu Windowsi kontoga; need ei ole ülejäänud arvutist eraldatud. **Uurimine**
otsib internetist ainult siis, kui oled otsinguteenuse seadistanud ja selle
ülesande jaoks interneti sisse lülitanud.

## Seaded, mida tasub teada

- Keel, teema (hele, tume, süsteemi järgi) ja tugevam kontrast.
- Kohalik tehisaru: milline mudel, kui palju see korraga lugeda võib, kas
  CortexChat käivitab Ollama.
- Privaatsus: **võrguühenduseta režiim** peatab kõik CortexChati päringud
  internetti (arvutit see võrgust lahti ei ühenda).
- Pilvemudelite võtmed salvestab Windows krüpteeritult, mitte failis.
- Kõigi andmete **varundamine ja taastamine** (vt `BACKUP-RESTORE.md`).
- Töölauarakendus: salveikoon, töötamine pärast akna sulgemist, käivitus koos
  Windowsiga — kõik on välja lülitatud, kuni need ise sisse lülitad.

## Kiirklahvid

Ctrl+/ näitab kõiki. Enim kasutatud: Ctrl+K otsing, Ctrl+Shift+O uus vestlus,
Ctrl+B külgriba, Ctrl+, seaded, Shift+Esc tagasi sõnumikasti.

## Kui midagi läheb valesti

Veateated ütlevad, mis juhtus ja mida proovida. Paigaldusprobleemide puhul
vaata `WINDOWS-INSTALLATION.md` (Troubleshooting).
