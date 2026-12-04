import type { Shape } from '../../core';
import type { search as en } from '../en/search';

export const search: Shape<typeof en> = {
  title: 'Otsing',
  placeholder: 'Otsi vestlustest, mälust, dokumentidest, failidest…',
  hint: 'Sisesta vähemalt kaks tähemärki. Täpse fraasi leidmiseks pane sõnad „jutumärkidesse“ ("…").',
  none: 'Midagi ei leitud.',
};
