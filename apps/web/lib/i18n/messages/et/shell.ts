import type { Shape } from '../../core';
import type { shell as en } from '../en/shell';

export const shell: Shape<typeof en> = {
  status: {
    label: 'Olek',
    runtimeReady: 'Kohalik tehisaru on valmis',
    runtimeDown: 'Kohalik tehisaru ei tööta',
    runtimeNoModel: 'Ühtegi mudelit pole paigaldatud',
    runtimeChecking: 'Kohaliku tehisaru kontrollimine…',
    model: 'Mudel: {model}',
    noModel: 'Mudel puudub',
    offline: 'Võrguühenduseta režiim',
    offlineHint: 'Rakendus ei saada midagi sellest arvutist välja',
    localOnly: 'Ainult kohalik',
    localOnlyHint: 'Pilvemudelid on välja lülitatud',
    online: 'Võrgufunktsioonid lubatud',
    onlineHint: 'Pilvemudeleid ja internetiotsingut saab kasutada siis, kui need ise valid',
    activeTasks: { zero: 'Aktiivseid ülesandeid pole', one: '{count} aktiivne ülesanne', other: '{count} aktiivset ülesannet' },
    backgroundPaused: 'Taustatöö on peatatud',
    openDetails: 'Ava süsteemi üksikasjad',
    fixRuntime: 'Seadista kohalik tehisaru',
  },
  theme: {
    label: 'Teema',
    light: 'Hele',
    dark: 'Tume',
    system: 'Süsteemi järgi',
    contrast: 'Tugevam kontrast',
  },
  language: {
    label: 'Keel',
  },
  panel: {
    label: 'Kontekstipaneel',
    open: 'Näita kontekstipaneeli',
    close: 'Peida kontekstipaneel',
  },
  toast: {
    dismiss: 'Sulge teade',
    region: 'Teated',
  },
  dialog: {
    close: 'Sulge aken',
  },
  error: {
    title: 'Sellel lehel läks midagi valesti',
    body: 'Sinu vestlused ja andmed on alles. Võid uuesti proovida.',
    reload: 'Laadi leht uuesti',
  },
  notFound: {
    title: 'Lehte ei leitud',
    body: 'Sellele aadressile ei vasta CortexChatis midagi.',
    home: 'Mine vestlusesse',
  },
};
