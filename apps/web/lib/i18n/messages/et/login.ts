import type { Shape } from '../../core';
import type { login as en } from '../en/login';

export const login: Shape<typeof en> = {
  title: "Logi CortexChati sisse",
  intro: "See CortexChat on avatud sinu võrgu teistele seadmetele, seepärast küsib ta juurdepääsuparooli.",
  password: "Juurdepääsuparool",
  submit: "Logi sisse",
  busy: "Sisselogimine…",
  wrong: "See parool ei ole õige.",
  tooMany: "Liiga palju katseid. Oota hetk ja proovi uuesti.",
  failed: "Sisselogimine ei õnnestunud. Proovi uuesti.",
  unreachable: "CortexChatiga ei saa ühendust. Kontrolli ühendust ja proovi uuesti.",
  note: "Parooli määrab selle CortexChati haldaja seadistusfailis.",
};
