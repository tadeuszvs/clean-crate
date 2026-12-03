const label = { apple_add: 'Added to Apple Music', sc_like: 'Liked on SoundCloud', sc_unlike: 'Removed SoundCloud like', cart_add: 'Added to Beatport cart', playlist_add: 'Added to playlist' };
async function draw() {
  const { last, history = [] } = await chrome.storage.local.get(['last', 'history']);
  const s = document.getElementById('state');
  if (!last) s.textContent = 'Waiting for the first sync…';
  else if (last.error) { s.textContent = last.error; s.className = 'bad'; }
  else s.textContent = 'Last sync ' + new Date(last.at).toLocaleTimeString() + ' · ' + (last.left ? last.left + ' still to do' : 'all in step');
  const ul = document.getElementById('log'); ul.textContent = '';
  history.slice(0, 15).forEach((h) => {
    const li = document.createElement('li');
    li.textContent = (h.ok ? (label[h.type] || h.type) : 'Couldn’t do: ' + (h.reason || h.type)) + ' — ' + h.track;
    if (!h.ok) li.className = 'bad';
    ul.appendChild(li);
  });
}
document.getElementById('now').addEventListener('click', () => { document.getElementById('state').textContent = 'Syncing…'; chrome.runtime.sendMessage('run', () => draw()); });
draw();
