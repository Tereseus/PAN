import { describe, it, expect } from 'vitest';
import { imageBlock, photoPrompt } from '../photo-smart.js';
import { userLine } from '../smart-ready.js';

describe('photo-smart', () => {
  it('a JPEG and a PNG get their media type; a data URL prefix is taken off', () => {
    expect(imageBlock('/9j/4AAQ').source.media_type).toBe('image/jpeg');
    expect(imageBlock('iVBORw0KGgo').source.media_type).toBe('image/png');
    expect(imageBlock('data:image/jpeg;base64,/9j/4AAQ').source.data).toBe('/9j/4AAQ');
  });
  it('the prompt carries his question, quotes made safe', () => {
    const p = photoPrompt('what is "this"');
    expect(p).toContain("He asked: \"what is 'this'\"");
  });
  it('a user line keeps content blocks as they are', () => {
    const j = JSON.parse(userLine([imageBlock('/9j/'), { type: 'text', text: 'hi' }]));
    expect(Array.isArray(j.message.content)).toBe(true);
    expect(j.message.content[0].type).toBe('image');
    expect(JSON.parse(userLine('plain')).message.content).toBe('plain');
  });
});
