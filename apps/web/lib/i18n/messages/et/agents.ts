import type { Shape } from '../../core';
import type { agents as en } from '../en/agents';

export const agents: Shape<typeof en> = {
  title: 'Ülesanded',
  intro:
    'Ülesanne liigub eesmärgi poole sammhaaval: loeb faile, pakub muudatusi ja käivitab kontrolle sinu kinnitatud kaustas ning küsib enne, kui muudab faile või käivitab programmi. Iga samm ja selle tegelik tulemus salvestatakse.',
  setupLink: 'Tööalad, load ja tööriistad',
  backToList: 'Kõik ülesanded',
  loading: 'Laadin…',
  loadFailed: 'Ülesandeid ei õnnestunud laadida.',
  taskLoadFailed: 'Seda ülesannet ei õnnestunud laadida. Võimalik, et see on kustutatud.',
  actionFailed: 'See ei õnnestunud.',

  kind: {
    agent: 'Agendi ülesanne',
    research: 'Uurimus',
    deep_research: 'Põhjalik uurimus',
  },

  state: {
    CREATED: 'Järjekorras',
    CLASSIFYING: 'Hindan päringut',
    PLANNING: 'Planeerin',
    WAITING_FOR_PERMISSION: 'Ootab sinu luba',
    RUNNING: 'Töötab',
    VERIFYING: 'Kontrollin tulemust',
    PAUSED: 'Peatatud',
    COMPLETED: 'Valmis',
    FAILED: 'Ebaõnnestus',
    CANCELLED: 'Tühistatud',
    INTERRUPTED: 'Katkestatud',
  },
  stateHint: {
    INTERRUPTED:
      'CortexChat seiskus selle ülesande töö ajal. Midagi ei jätkata iseenesest: vaata ajajoont, seejärel jätka või tühista.',
    INTERRUPTED_unknown: {
      one: 'CortexChat seiskus selle ülesande töö ajal. {count} toiming oli pooleli; pole teada, kas see lõpetati, ja seda ei korrata. Vaata ajajoont, seejärel jätka või tühista.',
      other:
        'CortexChat seiskus selle ülesande töö ajal. {count} toimingut oli pooleli; pole teada, kas need lõpetati, ja neid ei korrata. Vaata ajajoont, seejärel jätka või tühista.',
    },
    WAITING_FOR_PERMISSION: 'Ülesanne ei tee midagi enne, kui vastad allolevale küsimusele.',
    PAUSED: 'Peatatud turvalises kohas. Jätka, et minna edasi sealt, kus see pooleli jäi.',
    CANCELLED:
      'Sa peatasid selle ülesande. Juba tehtud sammud jäävad alles; rohkem midagi ei käivitata.',
    FAILED:
      'Ülesanne peatus enne eesmärgini jõudmist. Põhjus on allpool; ajajoon näitab iga sammu.',
  },

  recovery: {
    title: 'CortexChat käivitati uuesti ajal, mil ülesanded töötasid',
    body: {
      one: '{count} ülesanne on märgitud katkestatuks. Midagi ei jätkatud iseenesest.',
      other: '{count} ülesannet on märgitud katkestatuks. Midagi ei jätkatud iseenesest.',
    },
    unknown: {
      one: 'Sel hetkel oli pooleli {count} toiming; pole teada, kas see lõpetati.',
      other: 'Sel hetkel oli pooleli {count} toimingut; pole teada, kas need lõpetati.',
    },
  },

  env: {
    title: 'Praegu selles arvutis',
    inference: 'Mudelid',
    localOnly: 'Ainult kohalik',
    localOnlyHint:
      'Ainult kohalik või privaatne võrguühenduseta režiim on sees. Teenusepakkuja mudelid ja internetiuuringud on välja lülitatud.',
    hostedPossible: 'Eelkõige kohalik',
    noHosted: 'Kohalik',
    noHostedHint:
      'Ühtegi teenusepakkuja mudelit pole seadistatud. Ülesanded töötavad ainult selle arvuti mudelil.',
    hostedPossibleHint:
      'Ülesanded töötavad selle arvuti mudelil. Teenusepakkuja mudelit kasutatakse ainult ülesandes, kus sa selle lubad ja ükski kohalik mudel seda teha ei suuda.',
    internet: 'Internetiuuring',
    internetOn: 'Saadaval',
    internetOnHint:
      'Teenuse {service} kaudu. Iga uurimuse jaoks tuleb internet käivitamisel eraldi sisse lülitada. Päringud lähevad aadressile {destination}.',
    internetOff: 'Väljas',
    internetOffNoProvider: 'Ühtegi otsinguteenust pole seadistatud.',
    internetOffOffline:
      'Ainult kohalik või privaatne võrguühenduseta režiim on sees. See on rakenduse reegel, mitte tulemüür.',
    isolation: 'Programmid',
    isolationActive: 'Vajadusel isoleeritud: {backend}',
    isolationActiveHint:
      'Programmid, mis tuleb isoleerida, töötavad keskkonnas {backend}. Teised kinnitatud programmid töötavad tavaliste protsessidena sinu kasutajakonto all.',
    isolationNone: 'Isoleerimata',
    isolationNoneHint:
      'Siin pole ühtegi isoleerimisvõimalust. Programmi, mis tuleb isoleerida, ei käivitata üldse; teised kinnitatud programmid töötavad tavaliste protsessidena sinu kasutajakonto all. See ei ole liivakast.',
    unknown: 'Olek pole teada',
  },

  create: {
    title: 'Uus ülesanne',
    objective: 'Eesmärk',
    objectivePlaceholder:
      'Mida tuleb teha? Näiteks: leia, miks selle projekti kuupäevatest ebaõnnestub, paranda viga ja käivita testid.',
    profile: 'Profiil',
    profileAuto: 'Automaatne',
    workspace: 'Tööala',
    workspaceNone: 'Puudub (failidele ligipääs puudub)',
    readOnly: '{name} (ainult lugemiseks)',
    noMemory: 'Ilma mäluta',
    noMemoryHint: 'Ülesanne ei loe ega kirjuta pikaajalist mälu.',
    allowHosted: 'Luba teenusepakkuja mudel',
    allowHostedHint:
      'Ainult siis, kui ükski selle arvuti mudel ei suuda ülesannet teha. Failide sisu ja käskude väljund saadetakse siis teenusepakkuja mudelile ning ülesanne märgitakse sellisena.',
    hostedOff:
      'Teenusepakkuja mudelid on välja lülitatud (ainult kohalik režiim), seega töötab see ülesanne ainult selles arvutis.',
    start: 'Alusta ülesannet',
    limits: 'Piirangud: {modelCalls} mudelipöördumist, {toolCalls} tööriistakutset, {minutes} min.',
    noWorkspace:
      'Ühtegi kausta pole veel kinnitatud, seega saab ülesanne arvutada ja arutleda, kuid ei saa faile lugeda ega muuta.',
    approveFolder: 'Kinnita tööala kaust',
    researchNote:
      'Internetiuuringu saad alustada vestlusest nupuga Uuri, et näeksid enne, mis saadetakse, kui midagi sellest arvutist lahkub.',
    failed: 'Ülesannet ei õnnestunud luua.',
  },

  list: {
    heading: 'Sinu ülesanded',
    filter: 'Näita ülesandeid',
    all: 'Kõik',
    active: 'Pooleli',
    attention: 'Vajavad sind',
    finished: 'Lõpetatud',
    empty: 'Ülesandeid veel pole.',
    emptyFilter: 'Sellele filtrile ei vasta ükski ülesanne.',
    waiting: {
      one: '{count} küsimus ootab sinu vastust',
      other: '{count} küsimust ootab sinu vastust',
    },
    noMemory: 'ilma mäluta',
    hosted: 'teenusepakkuja mudel lubatud',
    internet: 'internet sees',
  },

  view: {
    profile: 'Profiil',
    model: 'Mudel',
    modelNone: 'pole veel valitud',
    workspace: 'Tööala',
    workspaceNone: 'puudub',
    workspaceReadOnly: 'ainult lugemiseks',
    memory: 'Mälu',
    memoryOff: 'ei kasutata',
    memoryOn: 'kasutatakse',
    conversation: 'Vestlus',
    openConversation: 'Ava',
    started: 'Alustatud',
    finished: 'Lõpetatud',
    error: 'Miks see peatus',
    errorDetail: 'CortexChati teade',
  },

  inference: {
    title: 'Kus see töötab',
    local: 'Kohalik mudel',
    localHint:
      'Mudel töötab selles arvutis. Sellest ülesandest ei saadeta midagi teenusepakkuja mudelile.',
    hosted: 'Teenusepakkuja mudel',
    hostedHint:
      'See ülesanne kasutab teenusepakkuja mudelit: failide sisu, tööriistade väljund ja eesmärk saadetakse sellest arvutist välja.',
    unknown: 'Mudel tuvastamata',
    unknownHint:
      'Seda mudelit pole praeguses mudelite loendis, seega ei saa näidata, kus see töötab.',
    hostedAllowed: 'Teenusepakkuja mudel on selles ülesandes lubatud',
    hostedNotAllowed: 'Teenusepakkuja mudel pole selles ülesandes lubatud',
    internetOn: 'Internet selles ülesandes sees',
    internetOff: 'Internet selles ülesandes väljas',
    offline:
      'Ainult kohalik režiim on praegu sees: teenusepakkuja mudelid ja internetiuuringud keelatakse.',
  },

  actions: {
    label: 'Ülesande toimingud',
    pause: 'Peata',
    resume: 'Jätka',
    retry: 'Proovi algusest uuesti',
    cancel: 'Peata ja tühista',
    delete: 'Kustuta ülesanne',
    deleteTitle: 'Kas kustutada see ülesanne?',
    deleteBody:
      'Ülesanne, selle sammud ja kirje kustutatakse. Faile, mida see muutis, ega tehtud kommiteid ei puudutata.',
    cancelTitle: 'Kas peatada ja tühistada see ülesanne?',
    cancelBody:
      'Ülesanne peatub järgmises turvalises kohas ja seda ei saa jätkata. Ootel loataotlused tühistatakse. Juba tehtud samme tagasi ei pöörata.',
    cancelConfirm: 'Peata ja tühista',
  },

  outcome: {
    title: 'Tulemus',
    blocker: 'Peatus, sest: {reason}',
    facts: 'CortexChat tuvastas tööriistade tulemustest',
    nothing: 'Ühtegi faili ei muudetud ja ühtegi käsku ei käivitatud.',
    fileActions: {
      created: 'Loodud',
      modified: 'Muudetud',
      deleted: 'Kustutatud',
    },
    command: 'käivitas {command}',
    exit0: 'väljumiskood 0',
    exitN: 'väljumiskood {code}',
    exitNone: 'ei lõppenud',
    commit: 'kohalik kommit {hash} harus {branch} (pole üles laaditud)',
    summary: 'Mudeli enda kokkuvõte (kontrollimata):',
    researchSummary:
      'Aruande kirjutas mudel leitud allikate põhjal. Viited, mis ei vastanud ühelegi leitud allikale, eemaldati; kas iga väide on õige, pole kontrollitud.',
  },

  verification: {
    title: 'Kontroll',
    deterministic: 'CortexChat kontrollis tööriistade tegelike tulemuste põhjal:',
    model:
      'Sama mudeli teine läbivaatus. See on arvamus, mitte sõltumatu kontroll, ega otsusta, kas ülesanne on tehtud:',
    passed: 'Läbitud',
    failed: 'Ebaõnnestus',
    undetermined: 'Pole kindlaks tehtud',
  },

  plan: {
    title: 'Plaan',
    hint: 'Mudel kirjutas selle enne alustamist. Ajajoon näitab, mis tegelikult juhtus.',
    status: {
      pending: 'Alustamata',
      active: 'Pooleli',
      done: 'Tehtud',
      skipped: 'Vahele jäetud',
      untracked: 'Ei jälgitud',
    },
    counts: '{done} / {total} tehtud',
    untrackedHint: 'Samme ei jälgita ükshaaval. Allolev ajajoon näitab iga tööriista kutset ja selle tulemust.',
  },

  usage: {
    title: 'Piirangud',
    hint: 'Kasutus võrreldes selle ülesande piirangutega. Ülesanne peatub, kui mõni neist täitub.',
    modelCalls: 'Mudelipöördumised',
    toolCalls: 'Tööriistakutsed',
    rounds: 'Ringid',
    time: 'Tööaeg',
    of: '{used} / {max}',
    refused: {
      one: '{count} taotlus keelati',
      other: '{count} taotlust keelati',
    },
    malformed: {
      one: '{count} vigane taotlus lükati tagasi',
      other: '{count} vigast taotlust lükati tagasi',
    },
  },

  timeline: {
    text: {
      created: 'Ülesanne loodud',
      noPlan: 'Jätkab ilma plaanita',
      badPlan: 'Plaan ei olnud korrektne JSON',
      modelFailed: 'Mudeli kutse ebaõnnestus',
      badReply: 'Vastus ei olnud kehtiv toiming',
      closing: 'Andis lõppvastuse',
      nothingToVerify: 'Deterministlikult pole midagi kontrollida',
      sentBack: 'Kontroll ei läbinud; saadeti üks kord tööle tagasi',
      memoryFailed: 'Edenemist ei õnnestunud mällu salvestada',
      reviewFailed: 'Täiendavat ülevaatust ei saanud teha',
      plan: { one: 'Plaan, {count} samm', other: 'Plaan, {count} sammu' },
      plannedSearches: { one: 'Planeeritud {count} otsing', other: 'Planeeritud {count} otsingut' },
      needsApproval: 'Vajab kinnitust: {detail}',
      denied: 'Sina keelasid: {detail}',
      search: 'Otsing: {detail}',
      read: 'Loetud: {detail}',
    },
    title: 'Ajajoon',
    hint: 'Iga samm koos tegeliku tulemusega. Ava samm, et näha taotlust ja vastust.',
    empty: 'Midagi pole veel juhtunud.',
    showAll: 'Näita olekumuutusi',
    hidden: {
      one: '{count} olekumuutus peidetud',
      other: '{count} olekumuutust peidetud',
    },
    status: {
      pending: 'ootel',
      running: 'pooleli',
      ok: 'tehtud',
      failed: 'käivitus, kuid andis vea',
      error: 'ei õnnestunud teha',
      denied: 'pole lubatud',
      cancelled: 'peatatud',
      unknown: 'tulemus teadmata',
    },
    unknownNote: 'Katkestatud: pole teada, kas see lõpetati. Seda ei korratud.',
    role: {
      planner: 'planeerija',
      executor: 'täitja',
      verifier: 'kontrollija',
      reviewer: 'läbivaataja',
      writer: 'kirjutaja',
      researcher: 'uurija',
    },
    rolesNote:
      'Planeerija, täitja ja läbivaataja on sama mudel, mille poole pöördutakse kordamööda, mitte sõltumatud eksperdid.',
    arguments: 'Taotlus (argumendid)',
    result: 'Tulemus',
    truncated: '… kokku {count} märki; ülejäänut siin ei näidata.',
    stdout: 'Väljund',
    stderr: 'Vead',
    noOutput: 'väljund puudub',
    exitCode: 'Väljumiskood {code}',
    timedOut: 'Peatati ajapiirangu tõttu',
    ranAs: 'Kuidas see töötas',
    ranLocal: 'Tavaline protsess sinu kasutajakonto all, isoleerimata. See ei ole liivakast.',
    ranIsolated: 'Isoleeritud ({backend}): võrgule ligipääs puudub.',
    ranOther: 'Taustsüsteem: {backend}',
    change: 'Pakutud muudatus',
    showDetail: 'Näita üksikasju',
    hideDetail: 'Peida üksikasjad',
  },

  setup: {
    title: 'Tööalad, load ja tööriistad',
    workspaces: 'Tööalad',
    workspacesIntro:
      'Tööala on üks kaust, mille sa kinnitad. Agendi ülesanne pääseb ligi ainult selle sees olevatele failidele — mitte kõrgemale, mitte sealt välja viivate linkide kaudu ja mitte kunagi parooli-, võtme- ega .env-failidele. Kausta lisamine siia on sinu kinnitus.',
    name: 'Nimi',
    folder: 'Kausta täielik asukoht',
    folderPlaceholder: 'nt C:\\Users\\sina\\projektid\\pood',
    readOnly: 'Ainult lugemiseks',
    readOnlyHint: 'Ülesanded võivad siin lugeda, kuid ei muuda kunagi faile ega käivita programme.',
    approve: 'Kinnita kaust',
    noWorkspaces: 'Ühtegi kausta pole kinnitatud.',
    allowChanges: 'Luba muudatused',
    makeReadOnly: 'Muuda ainult lugemiseks',
    withdraw: 'Võta kinnitus tagasi',
    withdrawTitle: 'Kas võtta kausta „{name}” kinnitus tagasi?',
    withdrawBody:
      'Ülesanded ei saa seda kausta enam kasutada ja selle alalised load eemaldatakse. Kausta ega selles olevaid faile ei puudutata.',
    grants: 'Alalised load',
    grantsIntro:
      'Mida sa lubasid „selles tööalas”, kui ülesanne küsis. Suure mõjuga toiminguid ei saa kunagi ette lubada. Tagasivõtmine kehtib alates järgmisest toimingust.',
    noGrants: 'Puuduvad.',
    mcp: 'MCP-serverid',
    mcpIntro:
      'Model Context Protocoli server on selles arvutis olev programm, mis pakub lisatööriistu. Toetatud on ainult kohalikud serverid, mis käivitatakse programmina (stdio); kaugservereid ei toetata. CortexChat ei laadi ega paigalda serverit kunagi ise: paigalda see ise ja registreeri programm siin. Server töötab sinu kasutajakonto all ega ole liivakastis. Seda, mida see oma tööriistade kohta ütleb, käsitletakse ebausaldusväärse tekstina ning iga selle tööriista kasutamine küsib sinu luba.',
    mcpName: 'Nimi',
    mcpProgram: 'Programm',
    mcpProgramPlaceholder: 'nt node',
    mcpArgs: 'Argumendid',
    mcpArgsPlaceholder: 'nt "C:\\tools\\server.js"',
    register: 'Registreeri',
    noServers: 'Ühtegi serverit pole registreeritud.',
    mcpNotApproved: 'Kinnitamata — ei käivitatud',
    mcpDisabled: 'Välja lülitatud',
    mcpRunning: 'Töötab',
    mcpNotRunning: 'Ei tööta',
    mcpApprove: 'Kinnita ja käivita',
    mcpApproveTitle: 'Kas käivitada see programm selles arvutis?',
    mcpApproveBody: 'See töötab sinu kasutajakonto all tavalise protsessina, mitte liivakastis:',
    mcpEnable: 'Lülita sisse',
    mcpDisable: 'Lülita välja',
    mcpRemove: 'Eemalda',
    mcpError: 'Ei õnnestunud käivitada: {error}',
    mcpTools: {
      one: 'Pakub {count} tööriista: {list}',
      other: 'Pakub {count} tööriista: {list}',
    },
    tools: 'Tööriistad',
    toolsIntro:
      'Kõik, mida agendi ülesanne saab küsida. Taotlus millegi muu kohta või sobimatute argumentidega lükatakse tagasi enne käivitamist. Programmid käivitatakse otse argumentide loendiga, mitte käsukesta kaudu, tavaliste protsessidena sinu kasutajakonto all — see ei ole turvaline liivakast; neid piiravad loakontrollid.',
    tool: 'Tööriist',
    permission: 'Luba',
    description: 'Mida see teeb',
    perCall: 'Otsustatakse iga kutse puhul',
    perCallHint:
      'Otsustatakse iga kutse puhul selle argumentide põhjal: ohutut ja riskantset käsku ei käsitleta ühtmoodi.',
    mcpUntrusted: '(kirjelduse andis server, ebausaldusväärne)',
  },
};
