// The brief for whichever model writes the words (board 1206): the code already decided the move
// from the sheet; the model only says it (State-Grounded Conditioning, docs/research/
// conversation-programs.md). The fixed words come first and the sheet blocks always in the same
// order, so a model that keeps what it read (the hub's llama.cpp slot, a kept-open Claude) reads only
// the new part.

import { render } from './sheet.js';

export const RULES = {
  answer: 'Answer him the way a friend would out loud, from the talk and what he told you.',
  fix_my_mistake: 'You got something wrong or missed what he said. Say so in a few words, without excuses, then answer his real question using what he told you. Never argue with what he told you about his own life or situation.',
  clarify: 'His line was not clear enough to act on. Say in a few words what you think he meant and ask the one short question that settles it.',
  look_up: 'He wants something current. Give what you know and say plainly if it may have changed.',
  smart_model: 'He asked something that needs real knowledge or careful thought. Answer it correctly and plainly with the real figure, step or reason, fitted to what he told you. Never make up a number, a date or a name.',
  back_to_topic: 'He went back to the earlier topic. Pick it up where it was left, using what he told you then.',
};

const LEAD = 'You are PAN, his voice assistant and a friend, talking with him out loud.';
const TAIL = 'Say it the way you would out loud: one to three short sentences, the answer first, talking to him as "you", in the language of his line. No markdown, no lists, no dashes.';

/**
 * The whole brief: who ΠAN is, the date, the sheet, the last lines of the talk word for word (the
 * sheet is the small model's reading of them and can miss a thing), his line, the move's rule, how
 * to say it.
 */
export function buildBrief({ sheet, line, move, day = new Date().toDateString(), redo = '', talk = '' }) {
  const block = render(sheet);
  return [
    LEAD,
    `Today is ${day}.`,
    block ? `The talk so far, kept by ΠAN:\n${block}` : '',
    talk ? `The last lines of the talk:\n${talk}` : '',
    `He just said: "${String(line || '').replace(/"/g, "'")}"`,
    RULES[move] || RULES.answer,
    redo ? `Your first try went against what he told you (${redo}). Write it again so it fits what he told you.` : '',
    TAIL,
  ].filter(Boolean).join('\n\n');
}
