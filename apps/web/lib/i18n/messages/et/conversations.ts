import type { Shape } from '../../core';
import type { conversations as en } from '../en/conversations';

export const conversations: Shape<typeof en> = {
  actionsFor: 'Tegevused vestlusega „{title}“',
  renameLabel: 'Vestluse nimi',
  pin: 'Kinnita',
  unpin: 'Eemalda kinnitus',
  archive: 'Arhiveeri',
  unarchive: 'Too tagasi vestluste hulka',
  deleted: 'Vestlus „{title}“ kustutati.',
  deleteFailed: 'Vestlust ei õnnestunud kustutada. Midagi ei muudetud.',
};
