import type { Shape } from '../../core';
import type { research as en } from '../en/research';

export const research: Shape<typeof en> = {
  title: 'Internetiuuring',
  counts:
    'Saadetud otsinguid {searches}, lubatud kuni {maxSearches} · loetud lehti {sources}, lubatud kuni {maxSources}',
  limitsHint: 'Uuring peatub nende piirangute juures. Piiramatut režiimi pole.',
  privacy: {
    title: 'Mis sellest arvutist lahkus',
    body: 'Ainult otsingupäringud ja loetavate lehtede aadressid. Uuring ei peatu küsimiseks: päring või aadress, mis sisaldaks teksti, mille ülesanne luges sinu mälust, dokumentidest või failidest, jäetakse välja ja on siin märgitud saatmata jäänuks. See kontroll võrdleb sõnu; ümber sõnastatud privaatset fakti see ei tunne ära.',
    notSent: {
      zero: 'Midagi ei jäetud välja.',
      one: '{count} otsing või lehe aadress jäi saatmata kas selle või mõne muu reegli tõttu; põhjus on ajajoonel.',
      other:
        '{count} otsingut või lehe aadressi jäi saatmata kas selle või mõne muu reegli tõttu; põhjused on ajajoonel.',
    },
  },
  searches: {
    title: 'Tehtud otsingud',
    empty: 'Ühtegi otsingut pole veel saadetud.',
    sent: 'Saadetud',
    notSent: 'Saatmata',
    failed: 'Ebaõnnestus',
    running: 'Saadan…',
    stopped: 'Peatatud',
    results: {
      zero: 'tulemusi pole',
      one: '{count} tulemus',
      other: '{count} tulemust',
    },
  },
  sources: {
    title: 'Loetud allikad',
    empty: 'Ühtegi lehte pole veel loetud.',
    untrusted:
      'Lehed on ebausaldusväärne sisu: neid tsiteeritakse tõendina ja nende juhiseid ei täideta kunagi. Silt on aadressil põhinev rusikareegel, mitte hinnang õigsusele.',
    published: 'avaldatud {date}',
    noDate: 'avaldamise kuupäeva pole märgitud',
    retrieved: 'loetud {date}',
    by: 'autor {author}',
    stale: 'üle kahe aasta vana',
    cited: 'Aruandes viidatud kui {label}',
    supplied: 'Antud kui {label}, viitamata',
    notInReport: 'Aruandes pole',
    foundBy: 'Leitud otsinguga „{query}”',
    showExcerpt: 'Näita väljavõtet',
    hideExcerpt: 'Peida väljavõte',
    flagged: 'Märgitud',
    flagsHint: 'Mustrituvastusel põhinev hoiatussilt, mitte kaitse.',
    open: 'Ava leht uuel vahekaardil',
  },
  tier: {
    official: 'Ametlik allikas',
    primary: 'Esmane allikas',
    reference: 'Teatmeteos',
    news: 'Uudised',
    community: 'Kogukonna sisu',
    unknown: 'Liigitamata',
  },
  report: {
    title: 'Aruanne',
    citation: 'Allikas {label}',
  },
  notLoaded: 'Uuringu üksikasju ei õnnestunud laadida.',
};
