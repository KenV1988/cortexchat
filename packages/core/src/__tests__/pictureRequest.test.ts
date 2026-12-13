import { describe, expect, it } from 'vitest';
import { detectPictureRequest } from '../pictureRequest.js';

describe('detectPictureRequest', () => {
  it.each([
    ['create me an image of pig flying in the sky above sydney opera house', 'pig flying in the sky above sydney opera house', 'en'],
    ['Can you generate a picture of a red boat on a lake?', 'a red boat on a lake', 'en'],
    ['please make a photo showing a cat on a sofa', 'a cat on a sofa', 'en'],
    ['Draw a lighthouse at sunset', 'a lighthouse at sunset', 'en'],
    ['generate an image: mountains in fog', 'mountains in fog', 'en'],
    ['I want a picture of a snowy forest', 'a snowy forest', 'en'],
    ['tee mulle pilt lendavast seast Sydney ooperimaja kohal', 'lendavast seast Sydney ooperimaja kohal', 'et'],
    ['Loo pilt, kus kass istub aknalaual', 'kass istub aknalaual', 'et'],
    ['joonista kass', 'kass', 'et'],
    ['Palun genereeri pilt punasest paadist järvel.', 'punasest paadist järvel', 'et'],
    ['kas sa saaksid teha pildi talvisest metsast', 'talvisest metsast', 'et'],
  ])('%s', (text, description, language) => {
    expect(detectPictureRequest(text)).toEqual({ description, language });
  });

  it.each([
    'How do I make a picture in Photoshop?',
    'kuidas teha pilti telefoniga?',
    'Describe this image',
    'What is in the picture I attached?',
    'make a table of the results',
    'create a Word document about boats',
    'tee kokkuvõte sellest tekstist',
    'pilt on ilus',
    'draw',
    '',
  ])('not a picture request: %s', (text) => {
    expect(detectPictureRequest(text)).toBeUndefined();
  });

  it('keeps the rest of a longer request', () => {
    expect(detectPictureRequest('create an image of a harbour\nwith small fishing boats, morning light')?.description).toBe('a harbour with small fishing boats, morning light');
  });
});
