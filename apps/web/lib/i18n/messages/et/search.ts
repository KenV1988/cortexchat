import type { Shape } from '../../core';
import type { search as en } from '../en/search';

export const search: Shape<typeof en> = {
  title: 'Otsing',
  placeholder: 'Otsi vestlustest, mälust, dokumentidest, failidest…',
  hint: 'Sisesta vähemalt kaks tähemärki. Täpse fraasi leidmiseks pane sõnad „jutumärkidesse“ ("…").',
  none: 'Midagi ei leitud.',
  failed: 'Otsing ebaõnnestus. Proovi uuesti.',
  filters: 'Filtrid',
  filtersOn: { one: 'Filtrid ({count})', other: 'Filtrid ({count})' },
  kinds: 'Tulemuste liigid',
  project: 'Projekt',
  from: 'Alates',
  to: 'Kuni',
  archived: 'Kaasa arhiveeritud',
  semantic: 'Ka tähenduse järgi',
  semanticHint: 'Dokumente võrreldakse ka tähenduse järgi kohaliku vektormudeliga. Aeglasem.',
  semanticOff: 'Tähenduse järgi otsimine ei olnud saadaval; otsiti ainult sõnade järgi.',
  clear: 'Tühjenda filtrid',
  more: 'Näita rohkem',
  keys: '↑ ↓ liikumiseks · Enter avamiseks · Esc sulgemiseks',
  type: {
    conversation: 'Vestlused',
    message: 'Sõnumid',
    project: 'Projektid',
    memory: 'Mälestused',
    document: 'Dokumendid',
    collection: 'Kogud',
    task: 'Ülesanded',
    artifact: 'Failid',
  },
};
