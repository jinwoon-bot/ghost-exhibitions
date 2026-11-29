import {readMedia, snapshotKey, viewNames} from './core.mjs';
import {runProjection} from './projection.mjs';

const requested = new URLSearchParams(location.search).get('view');
const view = viewNames.includes(requested) ? requested : 'control';
const channel = new BroadcastChannel(snapshotKey);
let manifest;
try {
  const response = await fetch('media.json', {cache: 'no-cache'});
  if (response.ok) manifest = await response.json();
} catch { /* Controller lists unavailable files. */ }
const media = readMedia(manifest);
if (view === 'control') {
  const {runControl} = await import('./control.mjs');
  runControl(media, channel);
} else {
  document.title = `빈자리의 혼례 · ${view}`;
  runProjection(view, media, channel);
}
