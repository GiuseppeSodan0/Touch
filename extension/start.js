import { gestureIcon } from './hand.js';
document.getElementById('hand').append(gestureIcon('point'));
document.getElementById('go').addEventListener('submit', e => {
  e.preventDefault();
  chrome.runtime.sendMessage({ to: 'bg', type: 'go', text: document.getElementById('text').value });
});
