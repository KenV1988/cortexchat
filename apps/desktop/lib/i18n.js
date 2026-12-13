// Text of the desktop shell (menus, tray, dialogs, start-up errors) in
// English and Estonian. The web interface has its own translations.
const STRINGS = {
  en: {
    'app.name': 'CortexChat',
    'menu.file': 'File', 'menu.newChat': 'New chat', 'menu.settings': 'Settings', 'menu.exit': 'Exit',
    'menu.edit': 'Edit', 'menu.view': 'View', 'menu.reload': 'Reload', 'menu.fullScreen': 'Full screen',
    'menu.zoomIn': 'Zoom in', 'menu.zoomOut': 'Zoom out', 'menu.zoomReset': 'Actual size',
    'menu.help': 'Help', 'menu.shortcuts': 'Keyboard shortcuts', 'menu.logs': 'Open log folder',
    'menu.diagnostics': 'System diagnostics', 'menu.about': 'About CortexChat',
    'tray.open': 'Open CortexChat', 'tray.newChat': 'New conversation',
    'tray.tasks.none': 'No active tasks', 'tray.tasks.one': '1 active task', 'tray.tasks.many': '{n} active tasks',
    'tray.pause': 'Pause background processing', 'tray.exit': 'Exit',
    'closeToTray.title': 'CortexChat keeps running',
    'closeToTray.body': 'You chose to keep CortexChat in the notification area when its window is closed. It stays there so running tasks can finish; no model is kept busy by this alone. To stop it completely, choose Exit from the tray icon or the File menu. You can change this in Settings.',
    'ok': 'OK', 'quit': 'Quit', 'retry': 'Try again', 'openLogs': 'Open log folder', 'continue': 'Continue',
    'notify.finished': 'A task has finished', 'notify.failed': 'A task has failed',
    'notify.interrupted': 'A task was interrupted', 'notify.permission': 'A task is waiting for your permission',
    'notify.body': 'Open CortexChat to see the details.',
    'about.detail': 'Version {version}\nYour conversations, memories and documents are stored on this computer.',
    'migrate.title': 'Move saved keys to secure storage?',
    'migrate.body': 'CortexChat found keys or passwords in its settings file ({names}). It can move them into the secure storage of this operating system and remove them from the file. The values are not shown or sent anywhere.',
    'migrate.yes': 'Move them', 'migrate.no': 'Leave them in the file',
    'migrate.failed': 'The keys could not be moved. The settings file was left unchanged.',
    'starting.title': 'Starting CortexChat…',
    'starting.body': 'Getting your local assistant ready. Right after the computer starts this can take up to a minute.',
    'error.title': 'CortexChat could not start',
    'error.dataSafe': 'Your conversations, memories and documents were not changed.',
    'error.PORT_CONFLICT': 'No free local port was found for CortexChat. Another program is using all the ports it tried. Close programs you do not need and try again.',
    'error.BACKEND_EXITED': 'The CortexChat service stopped while it was starting. The log folder has the details.',
    'error.BACKEND_TIMEOUT': 'The CortexChat service did not answer in time. On a slow or busy computer it can help to try again.',
    'error.BACKEND_CRASHED': 'The CortexChat service stopped unexpectedly several times and was not restarted again. The log folder has the details.',
    'error.MIGRATION_FAILED': 'The database could not be updated to this version of CortexChat. Nothing was deleted. Do not remove the data folder; keep the log and restore a backup if needed.',
    'error.DATABASE_FAILED': 'The database could not be opened. Nothing was deleted. Another copy of CortexChat may be using it, or the disk may be full.',
    'error.APP_FILES_MISSING': 'Part of the application is missing. Installing CortexChat again repairs it; your data is kept.',
    'error.DATA_DIR_NOT_WRITABLE': 'CortexChat cannot write to its data folder. Check that the folder exists and that you have permission to change it.',
    'error.DISK_FULL': 'The disk is almost full ({freeMb} MB free). CortexChat did not start, to avoid damaging its database. Free some space and try again.',
    'error.NETWORK_WITHOUT_PASSWORD': 'Network access is switched on, but the access password is missing or shorter than 12 characters. Set a password or switch network access off.',
    'error.BAD_OLLAMA_URL': 'The address of the model runtime (OLLAMA_BASE_URL) is not a valid web address.',
    'warn.DISK_LOW': 'Disk space is low ({freeMb} MB free). Downloading a model or indexing documents may fail.',
    'warn.RAM_LOW': 'Very little memory is free ({freeMb} MB). Replies from a local model may be slow or fail; closing other programs helps.',
    'warn.PORT_MOVED': 'The usual local port was in use, so CortexChat is using port {port} this time.',
    'warn.title': 'Before you continue',
    'warn.SECRETS_UNREADABLE': 'Some saved keys could not be read from secure storage ({names}). Enter them again in Settings.',
  },
  et: {
    'app.name': 'CortexChat',
    'menu.file': 'Fail', 'menu.newChat': 'Uus vestlus', 'menu.settings': 'Seaded', 'menu.exit': 'Välju',
    'menu.edit': 'Muuda', 'menu.view': 'Vaade', 'menu.reload': 'Laadi uuesti', 'menu.fullScreen': 'Täisekraan',
    'menu.zoomIn': 'Suurenda', 'menu.zoomOut': 'Vähenda', 'menu.zoomReset': 'Tegelik suurus',
    'menu.help': 'Abi', 'menu.shortcuts': 'Kiirklahvid', 'menu.logs': 'Ava logikaust',
    'menu.diagnostics': 'Süsteemi diagnostika', 'menu.about': 'CortexChati teave',
    'tray.open': 'Ava CortexChat', 'tray.newChat': 'Uus vestlus',
    'tray.tasks.none': 'Aktiivseid ülesandeid pole', 'tray.tasks.one': '1 aktiivne ülesanne', 'tray.tasks.many': '{n} aktiivset ülesannet',
    'tray.pause': 'Peata taustatöötlus', 'tray.exit': 'Välju',
    'closeToTray.title': 'CortexChat jääb tööle',
    'closeToTray.body': 'Valisite, et akna sulgemisel jääb CortexChat teavitusalale. Nii saavad pooleliolevad ülesanded lõpuni joosta; ainuüksi see ei hoia ühtki mudelit töös. Täielikuks sulgemiseks valige teavitusala ikoonilt või menüüst Fail käsk „Välju“. Seda saab muuta seadetes.',
    'ok': 'OK', 'quit': 'Sulge', 'retry': 'Proovi uuesti', 'openLogs': 'Ava logikaust', 'continue': 'Jätka',
    'notify.finished': 'Ülesanne on lõpetatud', 'notify.failed': 'Ülesanne ebaõnnestus',
    'notify.interrupted': 'Ülesanne katkes', 'notify.permission': 'Ülesanne ootab teie luba',
    'notify.body': 'Üksikasjade nägemiseks avage CortexChat.',
    'about.detail': 'Versioon {version}\nTeie vestlused, mälestused ja dokumendid on salvestatud sellesse arvutisse.',
    'migrate.title': 'Kas viia salvestatud võtmed turvalisse hoidlasse?',
    'migrate.body': 'CortexChat leidis oma seadete failist võtmeid või paroole ({names}). Need saab viia operatsioonisüsteemi turvalisse hoidlasse ja failist eemaldada. Väärtusi ei kuvata ega saadeta kuhugi.',
    'migrate.yes': 'Vii üle', 'migrate.no': 'Jäta faili',
    'migrate.failed': 'Võtmeid ei õnnestunud üle viia. Seadete faili ei muudetud.',
    'starting.title': 'CortexChat käivitub…',
    'starting.body': 'Kohalikku assistenti valmistatakse ette. Kohe pärast arvuti käivitamist võib see võtta kuni minuti.',
    'error.title': 'CortexChati ei õnnestunud käivitada',
    'error.dataSafe': 'Teie vestlusi, mälestusi ega dokumente ei muudetud.',
    'error.PORT_CONFLICT': 'CortexChati jaoks ei leitud vaba kohalikku porti. Mõni teine programm kasutab kõiki proovitud porte. Sulgege mittevajalikud programmid ja proovige uuesti.',
    'error.BACKEND_EXITED': 'CortexChati teenus peatus käivitumise ajal. Üksikasjad on logikaustas.',
    'error.BACKEND_TIMEOUT': 'CortexChati teenus ei vastanud õigel ajal. Aeglases või hõivatud arvutis võib aidata uuesti proovimine.',
    'error.BACKEND_CRASHED': 'CortexChati teenus peatus mitu korda ootamatult ja seda enam ei taaskäivitatud. Üksikasjad on logikaustas.',
    'error.MIGRATION_FAILED': 'Andmebaasi ei õnnestunud selle CortexChati versiooni jaoks uuendada. Midagi ei kustutatud. Ärge eemaldage andmekausta; hoidke logi alles ja vajaduse korral taastage varukoopia.',
    'error.DATABASE_FAILED': 'Andmebaasi ei õnnestunud avada. Midagi ei kustutatud. Võimalik, et seda kasutab teine CortexChati eksemplar või on ketas täis.',
    'error.APP_FILES_MISSING': 'Osa rakendusest on puudu. CortexChati uuesti paigaldamine parandab selle; teie andmed jäävad alles.',
    'error.DATA_DIR_NOT_WRITABLE': 'CortexChat ei saa oma andmekausta kirjutada. Kontrollige, et kaust on olemas ja teil on õigus seda muuta.',
    'error.DISK_FULL': 'Ketas on peaaegu täis (vaba {freeMb} MB). Andmebaasi kahjustamise vältimiseks CortexChati ei käivitatud. Vabastage ruumi ja proovige uuesti.',
    'error.NETWORK_WITHOUT_PASSWORD': 'Võrgujuurdepääs on sisse lülitatud, kuid juurdepääsuparool puudub või on lühem kui 12 märki. Määrake parool või lülitage võrgujuurdepääs välja.',
    'error.BAD_OLLAMA_URL': 'Mudelite käituskeskkonna aadress (OLLAMA_BASE_URL) ei ole kehtiv veebiaadress.',
    'warn.DISK_LOW': 'Kettaruumi on vähe (vaba {freeMb} MB). Mudeli allalaadimine või dokumentide indekseerimine võib ebaõnnestuda.',
    'warn.RAM_LOW': 'Vaba mälu on väga vähe ({freeMb} MB). Kohaliku mudeli vastused võivad olla aeglased või ebaõnnestuda; abi on teiste programmide sulgemisest.',
    'warn.PORT_MOVED': 'Tavapärane kohalik port oli kasutusel, seekord kasutab CortexChat porti {port}.',
    'warn.title': 'Enne jätkamist',
    'warn.SECRETS_UNREADABLE': 'Osa salvestatud võtmeid ei õnnestunud turvalisest hoidlast lugeda ({names}). Sisestage need seadetes uuesti.',
  },
};

/** 'et' for an Estonian system locale, otherwise 'en'; an explicit choice wins. */
function resolveLanguage(setting, systemLocale) {
  if (setting === 'en' || setting === 'et') return setting;
  return /^et(\b|[-_])/i.test(String(systemLocale ?? '')) ? 'et' : 'en';
}

function translator(lang) {
  const table = STRINGS[lang] ?? STRINGS.en;
  return (key, vars = {}) => {
    const text = table[key] ?? STRINGS.en[key] ?? key;
    return text.replace(/\{(\w+)\}/g, (_m, name) => (name in vars ? String(vars[name]) : `{${name}}`));
  };
}

module.exports = { STRINGS, resolveLanguage, translator };
