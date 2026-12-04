import type { Shape } from '../../core';
import type { errors as en } from '../en/errors';

export const errors: Shape<typeof en> = {
  dataSafe: 'Sinu salvestatud andmed on alles.',
  retrySafe: 'Võid julgelt uuesti proovida.',
  generic: {
    title: 'See ei õnnestunud',
    body: 'CortexChatis läks midagi valesti. Üksikasjad on rakenduse logis.',
  },
  network: {
    title: 'CortexChat ei vasta',
    body: 'See aken ei saa ühendust rakenduse taustateenusega. Teenus võib alles käivituda või on see seiskunud. Oota hetk ja proovi uuesti; kui probleem püsib, taaskäivita CortexChat.',
  },
  notFound: {
    title: 'Ei leitud',
    body: 'Seda üksust enam ei ole. Võimalik, et see on kustutatud.',
  },
  invalid: {
    title: 'Päringut ei võetud vastu',
    body: 'Osa andmeid puudus või oli vales vormingus.',
  },
  conflict: {
    title: 'Seda ei saa praegu teha',
    body: 'Midagi muutus vahepeal või on mõni teine toiming veel pooleli.',
  },
  tooLarge: {
    title: 'Liiga suur',
    body: 'Fail või tekst on suurem, kui CortexChat vastu võtab.',
  },
  signedOut: {
    title: 'Palun logi uuesti sisse',
    body: 'Sinu seanss on lõppenud.',
  },
  forbidden: {
    title: 'Pole lubatud',
    body: 'See on privaatsus- või õiguste seadega välja lülitatud.',
  },
  busy: {
    title: 'Hõivatud',
    body: 'CortexChat teeb praegu nii palju, kui see arvuti võimaldab. Proovi mõne hetke pärast uuesti.',
  },
  unavailable: {
    title: 'Praegu pole saadaval',
    body: 'Selleks vajalik CortexChati osa ei tööta.',
  },
  storage: {
    title: 'Kettal pole piisavalt ruumi',
    body: 'Toimingu lõpetamiseks ei ole kettal piisavalt vaba ruumi.',
  },
  runtimeDown: {
    title: 'Kohalik tehisaru ei tööta',
    body: 'CortexChat ei saanud selles arvutis Ollamaga ühendust. Käivita Ollama või ava seadistusjuhend.',
    action: 'Ava seadistus',
  },
  modelMissing: {
    title: 'Ükski mudel ei saa vastata',
    body: 'Ükski paigaldatud mudel ei sobi selle päringu jaoks. Paigalda mudel või vali mõni teine.',
    action: 'Ava mudelid',
  },
  resources: {
    title: 'Selle mudeli jaoks ei jätku mälu',
    body: 'Mudeli laadimine jätaks arvuti mälunappusesse. Sulge teisi programme, vali väiksem mudel või vähenda konteksti suurust.',
  },
  internetOff: {
    title: 'Internetiotsing on välja lülitatud',
    body: 'Võrguühenduseta või ainult kohalik režiim on sees, seega ei saadetud midagi.',
  },
  searchProvider: {
    title: 'Otsinguteenus ei vastanud',
    body: 'Seadistatud otsinguteenusega ei saadud ühendust või see keeldus päringust.',
  },
};
