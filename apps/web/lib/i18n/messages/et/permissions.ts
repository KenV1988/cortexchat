import type { Shape } from '../../core';
import type { permissions as en } from '../en/permissions';

export const permissions: Shape<typeof en> = {
  category: {
    read: 'Ainult lugemine',
    app_write: 'Loob rakendusse faili',
    workspace_write: 'Muudab tööala faile',
    restricted_exec: 'Käivitab programmi',
    high_impact: 'Suure mõjuga',
  },
  categoryHint: {
    read: 'Vaatab tööala sees olevaid faile. Ei muuda midagi.',
    app_write:
      'Lisab uue faili CortexChati enda failide loendisse. Sinu kaustades ei muudeta midagi ja midagi ei kirjutata üle.',
    workspace_write: 'Loob või muudab faile kinnitatud tööala kaustas.',
    restricted_exec:
      'Käivitab selles arvutis programmi sinu kasutajakonto all. See ei ole liivakastis: programm saab teha kõike, mida sina.',
    high_impact:
      'Võib ulatuda tööalast välja, kasutada võrku, kustutada andmeid või midagi avaldada. Seda saab lubada ainult üks kord ja täpselt sellisena, nagu näidatud.',
  },
  scope: {
    once: 'Luba üks kord',
    task: 'Luba selle ülesande jaoks',
    workspace: 'Luba selles tööalas',
  },
  scopeHint: {
    once: 'Ainult see täpne toiming, üks kord.',
    task: 'See tööriist (käsu puhul see programm) kuni ülesande lõpuni.',
    workspace: 'See tööriist (käsu puhul see programm) selles tööalas, kuni sa loa tagasi võtad.',
  },
  deny: 'Keela',
  request: {
    title: 'Vaja on luba: {action}',
    heading: {
      one: '{count} taotlus ootab sinu vastust',
      other: '{count} taotlust ootab sinu vastust',
    },
    tool: 'Tööriist',
    affects: 'Mõjutab',
    effects: 'Mida see teeb',
    command: 'Täpne käsk (programm ja argumendid, käivitatakse ilma käsukestata)',
    change: 'Pakutud muudatus',
    arguments: 'Argumendid',
    bound:
      'Luba kehtib täpselt siin näidatu kohta — see on seotud selle toimingu räsiga ({hash}). Teistsugune toiming küsib uuesti.',
    highImpact: 'Suure mõjuga: seda saab lubada ainult üks kord.',
    afterOutside:
      'See ülesanne on lugenud välist sisu (veebilehte, dokumenti või MCP tulemust), seega varasemad alalised load ei kata enam kirjutamist ega programme.',
    privateText:
      'Kui see saadab teksti, mille ülesanne luges sinu mälust, dokumentidest või failidest, on see ülal näidatud täpselt nii, nagu see saadetaks.',
    answerFailed: 'Vastust ei õnnestunud salvestada.',
  },
  history: {
    title: 'Vastatud taotlused',
    status: {
      pending: 'Ootel',
      approved: 'Lubatud',
      denied: 'Keelatud',
      expired: 'Tühistatud',
      used: 'Lubatud ja kasutatud',
    },
    scope: {
      once: 'üks kord',
      task: 'selle ülesande jaoks',
      workspace: 'selles tööalas',
    },
    hash: 'Toimingu räsi {hash}',
  },
  grants: {
    title: 'Selle ülesande alalised load',
    hint: 'Tagasivõtmine kehtib alates järgmisest toimingust, mis küsib siis uuesti.',
    program: 'programm {command}',
    inWorkspace: 'tööalas {workspace}',
    removedWorkspace: 'eemaldatud tööala',
    revoke: 'Võta tagasi',
    revoked: 'Luba võeti tagasi.',
    scopeTask: 'Selle ülesande jaoks',
    scopeWorkspace: 'Selles tööalas',
  },
};
