const singer = document.querySelector('#singer');
const query = document.querySelector('#query');
const form = document.querySelector('#search');
const searchButton = form.querySelector('button');
const status = document.querySelector('#status');
const results = document.querySelector('#results');

const invite = location.hash.slice(1).match(/^([a-z0-9.-]+(?::[0-9]+)?)(\/join\/[\w-]{16}\/)(?:\?lang=(de))?$/i);
const direct = /^\/join\/[\w-]{16}\/$/.test(location.pathname);
const endpoint = invite ? 'https://' + invite[1] + invite[2] + 'api' : direct ? 'api' : null;
const german = invite?.[3] === 'de' || document.documentElement.lang === 'de' || /^de(?:-|$)/i.test(navigator.language);
const copy = german ? {
  heading: 'Song wünschen',
  name: 'Dein Name',
  find: 'Song finden',
  placeholder: 'Songtitel oder Interpret',
  search: 'Suchen',
  searching: 'Suche läuft …',
  choose: 'Wähle einen Song aus.',
  empty: 'Keine abspielbaren Songs gefunden.',
  add: 'Hinzufügen',
  addLabel: (title) => title + ' hinzufügen',
  adding: (title) => title + ' wird hinzugefügt …',
  added: 'Hinzugefügt',
  queued: (title) => title + ' steht jetzt in der Warteschlange.',
  offline: 'Karaoke ist gerade nicht erreichbar. Prüfe deine Verbindung.',
  errors: {
    hostFailed: 'Der Host konnte den Wunsch gerade nicht bearbeiten. Versuch es gleich noch einmal.',
    notFound: 'Diese Wunschseite ist nicht verfügbar.',
    openFromQr: 'Öffne die Wunschseite über den QR-Code auf der Bühne.',
    invalidRequest: 'Die Anfrage ist ungültig.',
    hostOffline: 'Der Host muss Karaoke öffnen und Spotify verbinden.',
    busy: 'Die Wunschseite ist gerade ausgelastet. Versuch es gleich noch einmal.',
    queryLength: 'Gib für die Suche 2 bis 100 Zeichen ein.',
    searchBusy: 'Die Suche ist gerade ausgelastet. Versuch es gleich noch einmal.',
    invalidSelection: 'Gib deinen Namen ein und wähle einen aktuellen Treffer aus.',
    otherSinger: 'Suche erneut, um den Song unter einem anderen Namen zu wünschen.',
    addingAlready: 'Dieser Songwunsch wird bereits hinzugefügt.',
    timeout: 'Der Host antwortet zu langsam. Frag vor einem erneuten Versuch beim Host nach.',
  },
} : {
  heading: 'Request a song',
  name: 'Your name',
  find: 'Find a song',
  placeholder: 'Song title or artist',
  search: 'Search',
  searching: 'Searching…',
  choose: 'Choose a song to add.',
  empty: 'No playable songs found.',
  add: 'Add',
  addLabel: (title) => 'Add ' + title,
  adding: (title) => 'Adding ' + title + '…',
  added: 'Added',
  queued: (title) => title + ' was added to the queue.',
  offline: 'Could not reach Karaoke. Check your connection and try again.',
  errors: {
    hostFailed: 'The host could not complete the request. Try again shortly.',
    notFound: 'Request page not found.',
    openFromQr: 'Open the request page from the stage QR code.',
    invalidRequest: 'Invalid request.',
    hostOffline: 'The host needs to open Karaoke and connect Spotify.',
    busy: 'The request page is busy. Try again shortly.',
    queryLength: 'Enter 2–100 characters to search.',
    searchBusy: 'Search is busy. Try again shortly.',
    invalidSelection: 'Enter your name and select a current search result.',
    otherSinger: 'Search again to request this song under another name.',
    addingAlready: 'This song request is already being added.',
    timeout: 'The host is taking too long. Check with the host before retrying.',
  },
};

document.documentElement.lang = german ? 'de' : 'en';
document.title = copy.heading + ' · Karaoke';
document.querySelector('#heading').textContent = copy.heading;
document.querySelector('#singer-label').textContent = copy.name;
document.querySelector('#query-label').textContent = copy.find;
query.placeholder = copy.placeholder;
searchButton.textContent = copy.search;
if (!endpoint) {
  singer.hidden = true;
  document.querySelector('#singer-label').hidden = true;
  form.hidden = true;
  status.textContent = copy.errors.openFromQr;
}

async function request(data) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const reply = await res.json();
  if (!res.ok) throw new Error(copy.errors[reply.error] || copy.errors.hostFailed);
  return reply;
}

function showError(error) {
  status.textContent = error instanceof TypeError || error instanceof SyntaxError
    ? copy.offline
    : error.message;
}

function showTrack(track) {
  const item = document.createElement('li');
  const title = document.createElement('strong');
  const artists = document.createElement('span');
  const button = document.createElement('button');
  title.textContent = track.title;
  artists.textContent = track.artists.join(', ');
  button.textContent = copy.add;
  button.setAttribute('aria-label', copy.addLabel(track.title));
  const cover = document.createElement('span');
  cover.className = 'cover';
  cover.setAttribute('aria-hidden', 'true');
  if (track.cover) {
    const image = document.createElement('img');
    image.src = track.cover;
    image.alt = '';
    image.loading = 'lazy';
    image.addEventListener('error', () => image.remove(), { once: true });
    cover.append(image);
  }
  item.append(cover, title, artists, button);
  results.append(item);

  button.addEventListener('click', async () => {
    singer.value = singer.value.trim();
    if (!singer.reportValidity()) return;
    button.disabled = true;
    searchButton.disabled = true;
    status.textContent = copy.adding(track.title);
    const availableButtons = [...results.querySelectorAll('button:not(:disabled)')];
    availableButtons.forEach((other) => { other.disabled = true; });
    try {
      await request({ ticket: track.ticket, singer: singer.value });
      button.textContent = copy.added;
      status.textContent = copy.queued(track.title);
    } catch (error) {
      showError(error);
      button.disabled = false;
    } finally {
      availableButtons.forEach((other) => { other.disabled = false; });
      searchButton.disabled = false;
    }
  });
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!endpoint || searchButton.disabled) return;
  searchButton.disabled = true;
  results.replaceChildren();
  status.textContent = copy.searching;
  try {
    const { tracks } = await request({ query: query.value });
    status.textContent = tracks.length ? copy.choose : copy.empty;
    tracks.forEach(showTrack);
  } catch (error) {
    showError(error);
  } finally {
    searchButton.disabled = false;
  }
});
