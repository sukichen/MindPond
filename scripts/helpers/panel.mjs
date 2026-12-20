import { readFile } from 'node:fs/promises';

const source = name => readFile(new URL('../../web/' + name + '.js', import.meta.url), 'utf8');
const controls = await source('ui');

// Execute the same controls and panel in the same VM realm as the test DOM.
export async function loadPanel(name) {
  return controls + '\n' + await source(name);
}
