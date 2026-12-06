import type { Shape } from '../../core';
import type { projects as en } from '../en/projects';

export const projects: Shape<typeof en> = {
  title: 'Projektid',
  intro:
    'Projekt hoiab koos selle vestlused, juhised, mälu, dokumendid, ülesanded ja failid. Projekti sees vaatab CortexChat esmalt selle projekti mälu; isoleerimise korral ei vaata ta midagi muud.',
  new: 'Uus projekt',
  showArchived: 'Näita arhiveeritud projekte',
  empty: 'Projekte veel pole',
  emptyHint: 'Loo projekt, et hoida seotud vestlused, otsused ja dokumendid koos.',
  emptyArchived: 'Arhiveeritud projekte pole.',
  loading: 'Projektide laadimine…',
  suggested: 'Soovitatud',
  suggestedHint:
    'Soovitatud automaatselt vestluse põhjal. Ava see ja salvesta, et see vastu võtta.',
  updated: 'Uuendatud {when}',
  open: 'Ava {name}',
  status: {
    active: 'Aktiivne',
    paused: 'Peatatud',
    done: 'Valmis',
    archived: 'Arhiveeritud',
  },
  stats: {
    conversations: { one: '{count} vestlus', other: '{count} vestlust' },
    memories: { one: '{count} mälestus', other: '{count} mälestust' },
    openTasks: { one: '{count} avatud ülesanne', other: '{count} avatud ülesannet' },
  },
  create: {
    title: 'Uus projekt',
    name: 'Nimi',
    namePlaceholder: 'nt Veebipood',
    description: 'Mis see on',
    submit: 'Loo projekt',
  },
  workspace: {
    back: 'Kõik projektid',
    loading: 'Projekti laadimine…',
    continue: 'Jätka vestlust „{title}“',
    continueShort: 'Jätka viimast',
    newChat: 'Uus vestlus',
    newIsolated: 'Uus isoleeritud vestlus',
    isolatedHint:
      'Vestlus näeb ainult selle projekti mälu; üldised mälestused jäetakse välja, kui sa pole neid lubanud.',
    suggestedNotice:
      'See projekt soovitati automaatselt vestluse põhjal. Seadete salvestamisega võtad selle vastu.',
    accept: 'Võta projekt vastu',
    accepted: 'Projekt võeti vastu.',
    sectionsLabel: 'Projekti jaotised',
    untitled: 'Uus vestlus',
  },
  tabs: {
    overview: 'Ülevaade',
    conversations: 'Vestlused',
    memory: 'Mälu',
    knowledge: 'Teadmusbaas',
    tasks: 'Ülesanded',
    files: 'Failid',
    settings: 'Seaded',
  },
  overview: {
    sections: { decisions: 'Otsused', openTasks: 'Lahtised ülesanded', facts: 'Faktid' },
    summary: 'Kokkuvõte',
    summaryHint:
      'Koostatud selle projekti salvestatud mälestustest{date}; mudel seda ei kirjutanud.',
    summaryDate: ' ({date})',
    noSummary: 'Kokkuvõtet veel pole. See koostatakse projekti mälestustest korrastamise käigus.',
    instructions: 'Juhised assistendile',
    noInstructions:
      'Juhiseid pole. Lisa need seadetes, et neid selle projekti vestlustes järgitaks.',
    instructionsHint:
      'Neid järgitakse selle projekti vestlustes. Need ei saa tühistada CortexChati enda turva- ja privaatsusreegleid.',
    editInstructions: 'Muuda juhiseid',
    recent: 'Viimased vestlused',
    openTasks: 'Lõpetamata ülesanded',
    decisions: 'Otsused',
    seeAll: 'Vaata kõiki',
    links: 'Aadressid ja hoidla',
    repository: 'Hoidla',
    noLinks: 'Aadresse ega hoidlat pole salvestatud.',
  },
  conversations: {
    empty: 'Selles projektis pole veel vestlusi.',
    hint: 'Selle projekti 100 uusimat vestlust. Teise vestluse saad projekti lisada selle mäluribalt.',
  },
  memory: {
    intro:
      'Mida sellest projektist meeles peetakse. Sildid näitavad, kust iga mälestus pärineb; kinnitamiseks, parandamiseks või kustutamiseks ava mälukeskus.',
    openCenter: 'Ava mälukeskuses',
    openTasks: 'Lõpetamata ülesanded',
    doneTasks: 'Lõpetatud ülesanded',
    decisions: 'Otsused',
    facts: 'Faktid, eelistused ja märkmed',
    connections: 'Seosed',
    noOpenTasks: 'Avatud ülesandeid pole meeles.',
    noDecisions: 'Otsuseid pole meeles.',
    noFacts: 'Selle projekti kohta pole muud meeles.',
  },
  knowledge: {
    intro:
      'Selle projektiga seotud kogudest otsitakse projekti vestlustes. Pilvemudel saab ainult need kogud, mille sõnumi jaoks ise valid, mitte vaikimisi projekti omi.',
    empty: 'Selle projektiga pole ühtegi kogu seotud.',
    manage: 'Ava teadmusbaas',
    documents: { one: '{count} dokument', other: '{count} dokumenti' },
    folders: { one: '{count} heakskiidetud kaust', other: '{count} heakskiidetud kausta' },
    failed: 'Kogusid ei õnnestunud laadida.',
  },
  tasks: {
    intro:
      'Selles projektis alustatud agendi- ja uurimisülesanded. Olekud ja arvud on need, mis ülesanne on salvestanud; midagi ei hinnata.',
    empty: 'Selles projektis pole ülesandeid alustatud.',
    open: 'Ava agendid',
    waiting: { one: '{count} heakskiit ootab', other: '{count} heakskiitu ootab' },
    workspaces: 'Heakskiidetud kaustad',
    workspacesHint:
      'Selle projekti jaoks agendi tööaladena heaks kiidetud kaustad. Ülesande failitööriistad jäävad talle antud kausta piiresse.',
    noWorkspaces: 'Selle projekti jaoks pole ühtegi kausta heaks kiidetud.',
    readOnly: 'Ainult lugemiseks',
    readWrite: 'Lugemiseks ja kirjutamiseks',
    manageWorkspaces: 'Halda kaustu',
    kind: { agent: 'Agent', research: 'Uurimine', deep_research: 'Süvauurimine' },
    state: {
      CREATED: 'Järjekorras',
      CLASSIFYING: 'Alustamine',
      PLANNING: 'Planeerimine',
      WAITING_FOR_PERMISSION: 'Ootab heakskiitu',
      RUNNING: 'Töötab',
      VERIFYING: 'Tulemuste kontroll',
      PAUSED: 'Peatatud',
      COMPLETED: 'Lõpetatud',
      FAILED: 'Ebaõnnestus',
      CANCELLED: 'Tühistatud',
      INTERRUPTED: 'Katkestatud',
    },
    failed: 'Ülesandeid ei õnnestunud laadida.',
  },
  files: {
    intro:
      'Selle projekti jaoks loodud failid. Valmis fail avati enne pakkumist uuesti ja kontrolliti; uus loomine on uus versioon.',
    empty: 'Selle projekti jaoks pole faile loodud.',
    open: 'Ava failid',
    download: 'Laadi alla {name}',
    version: 'Versioon {n}',
    status: { ready: 'Valmis', generating: 'Luuakse', failed: 'Ei loodud' },
    failed: 'Faile ei õnnestunud laadida.',
  },
  settings: {
    name: 'Nimi',
    status: 'Olek',
    description: 'Kirjeldus',
    instructions: 'Juhised assistendile selles projektis',
    instructionsPlaceholder:
      'nt Vasta eesti keeles. Sait kasutab Astrot; ära soovita WordPressi pistikprogramme.',
    aliases: 'Muud nimed (üks rea kohta)',
    aliasesHint: 'Kuidas sa seda nimetad, nt „pood“. Nende järgi tuntakse projekt vestlustes ära.',
    urls: 'Aadressid (üks rea kohta)',
    repository: 'Hoidla',
    save: 'Salvesta projekt',
    saved: 'Projekt salvestati.',
    danger: 'Kustuta projekt',
    deleteHint:
      'Eemaldab ainult projekti. Selle vestlused, mälestused, kogud ja failid jäävad alles ega kuulu enam ühtegi projekti.',
    deleteTitle: 'Kas kustutada projekt „{name}“?',
    deleteBody:
      'Selle vestlused ja mälestused jäävad alles ega kuulu enam ühtegi projekti. Kui soovid need eemaldada, kustuta need eraldi.',
    deleted: 'Projekt kustutati.',
    confidential: 'Konfidentsiaalne projekt',
    confidentialHint:
      'Selle vestlusi, mälestusi, kokkuvõtteid, dokumente ja faile kasutatakse ainult selle projekti vestlustes ja ülesannetes — mitte kunagi üldvestlustes ega teistes projektides, ka siis mitte, kui projekti nimetatakse. Seda jõustab server.',
    deleteConfidentialHint:
      'Konfidentsiaalset projekti ei saa kustutada: selle vestlused ja mälestused muutuksid üldiseks. Kui see on soovitud, lülita konfidentsiaalsus enne välja ja salvesta.',
  },
};
