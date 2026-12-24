const API = 'https://lichess.org/api';
const CLIENT_ID = `${location.host}${new URL('./', location.href).pathname}`;
const TOKEN_KEY = 'chesslounge-access-token';
const OAUTH_KEY_PREFIX = 'chesslounge-oauth-transaction:';
const OAUTH_TRANSACTION_TTL = 10 * 60 * 1000;
const FILES = 'abcdefgh';
const PIECE_NAMES = {
  K: 'king',
  Q: 'queen',
  R: 'rook',
  B: 'bishop',
  N: 'knight',
  P: 'pawn',
};

const $ = id => document.getElementById(id);
const els = {
  login: $('login'),
  logout: $('logout'),
  accountName: $('account-name'),
  seekForm: $('seek-form'),
  seek: $('seek'),
  cancelSeek: $('cancel-seek'),
  status: $('status'),
  error: $('error'),
  board: $('board'),
  opponent: $('opponent-name'),
  player: $('player-name'),
  whiteClock: $('white-clock'),
  blackClock: $('black-clock'),
  moveList: $('move-list'),
  moveListEmpty: $('move-list-empty'),
  panelTitle: $('panel-title'),
  gameActions: $('game-actions'),
  resign: $('resign'),
  playPage: $('play-page'),
  featurePage: $('feature-page'),
  featureTitle: $('feature-title'),
  featureDescription: $('feature-description'),
};

const featurePages = {
  puzzles: ['Puzzles', 'Puzzle training is being brought into ChessLounge.'],
  learn: ['Learn', 'Chess lessons are being brought into ChessLounge.'],
  watch: ['Watch', 'Broadcasts are being brought into ChessLounge.'],
  community: ['Community', 'Teams and community features are being brought into ChessLounge.'],
  tools: ['Tools', 'Analysis and opening tools are being brought into ChessLounge.'],
  tournaments: ['Tournaments', 'Tournament pages are being brought into ChessLounge.'],
  studies: ['Studies', 'Study pages are being brought into ChessLounge.'],
  lobby: ['Lobby', 'The ChessLounge lobby is being built around the Lichess player pool.'],
};

let accessToken;
let eventController;
let seekController;
let gameController;
let eventReady;
let activeGame;
let playerColor;
let initialFen = 'startpos';
let gameState;
let selectedSquare;
let whiteToMove = true;
let clockReceivedAt = 0;
let clockTimer;
let movePending = false;

function showError(message) {
  els.error.textContent = message;
  els.error.hidden = false;
}

function clearError() {
  els.error.textContent = '';
  els.error.hidden = true;
}

function setStatus(message) {
  els.status.textContent = message;
}

function renderRoute() {
  const requestedPage = location.hash.slice(1) || 'play';
  const page =
    requestedPage === 'play' || Object.prototype.hasOwnProperty.call(featurePages, requestedPage)
      ? requestedPage
      : 'play';
  const isFeaturePage = page !== 'play';

  els.playPage.hidden = isFeaturePage;
  els.featurePage.hidden = !isFeaturePage;
  if (isFeaturePage) {
    [els.featureTitle.textContent, els.featureDescription.textContent] = featurePages[page];
  }
  document.querySelectorAll('[data-page]').forEach(link => {
    const isCurrentPage = link.dataset.page === page;
    link.classList.toggle('active', isCurrentPage);
    if (isCurrentPage) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function getToken() {
  const storedValue = sessionStorage.getItem(TOKEN_KEY);
  if (!storedValue) return undefined;
  let stored;
  try {
    stored = JSON.parse(storedValue);
  } catch {
    sessionStorage.removeItem(TOKEN_KEY);
    showError('The saved Lichess session could not be read. Please sign in again.');
    return undefined;
  }
  if (!stored?.accessToken) return undefined;
  if (stored.expiresAt && stored.expiresAt <= Date.now()) {
    sessionStorage.removeItem(TOKEN_KEY);
    return undefined;
  }
  return stored;
}

function setLoggedIn(token) {
  accessToken = token?.accessToken;
  els.login.hidden = Boolean(accessToken);
  els.logout.hidden = !accessToken;
  els.accountName.textContent = token?.username || (accessToken ? 'Connected to Lichess' : '');
  els.seek.disabled = !accessToken;
  els.seek.textContent = accessToken ? 'Play' : 'Sign in to play';
  if (!accessToken) {
    els.resign.disabled = true;
    els.board.replaceChildren();
    els.gameActions.hidden = true;
  }
}

function base64Url(bytes) {
  let binary = '';
  bytes.forEach(byte => (binary += String.fromCharCode(byte)));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function randomSecret() {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

async function login() {
  clearError();
  if (!crypto.subtle) {
    showError('Secure browser cryptography is unavailable. Open ChessLounge over HTTPS.');
    return;
  }

  const verifier = randomSecret();
  const state = randomSecret();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64Url(new Uint8Array(digest));
  const redirectUri = new URL('./', location.href).href;
  localStorage.setItem(
    `${OAUTH_KEY_PREFIX}${state}`,
    JSON.stringify({ verifier, state, redirectUri, createdAt: Date.now() }),
  );

  const authorize = new URL('https://lichess.org/oauth');
  authorize.search = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    scope: 'board:play',
    state,
  });
  location.assign(authorize);
}

async function finishLogin() {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  const returnedState = params.get('state');
  const oauthError = params.get('error_description') || params.get('error');
  if (!code && !oauthError) return;

  const transactionKey = returnedState ? `${OAUTH_KEY_PREFIX}${returnedState}` : undefined;
  const transactionValue = transactionKey ? localStorage.getItem(transactionKey) : null;
  if (transactionKey) localStorage.removeItem(transactionKey);
  history.replaceState(null, '', location.pathname);

  if (oauthError) throw new Error(`Lichess authorization failed: ${oauthError}`);
  let transaction;
  try {
    transaction = transactionValue ? JSON.parse(transactionValue) : undefined;
  } catch {
    throw new Error('The saved Lichess sign-in request is unreadable. Please try signing in again.');
  }
  if (
    !transaction ||
    !returnedState ||
    returnedState !== transaction.state ||
    !transaction.verifier ||
    !transaction.redirectUri ||
    !transaction.createdAt ||
    Date.now() - transaction.createdAt > OAUTH_TRANSACTION_TTL
  ) {
    throw new Error('The Lichess sign-in response could not be verified. Please try again.');
  }

  const response = await fetch('https://lichess.org/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: transaction.verifier,
      redirect_uri: transaction.redirectUri,
      client_id: CLIENT_ID,
    }),
  });
  if (!response.ok)
    throw new Error(`Lichess token exchange failed (${response.status}): ${await response.text()}`);
  const token = await response.json();
  if (!token.access_token) throw new Error('Lichess did not return an access token.');

  const saved = {
    accessToken: token.access_token,
    expiresAt: token.expires_in ? Date.now() + token.expires_in * 1000 : 0,
  };
  sessionStorage.setItem(TOKEN_KEY, JSON.stringify(saved));
  setLoggedIn(saved);
}

function authHeaders(extra = {}) {
  return { Authorization: `Bearer ${accessToken}`, ...extra };
}

async function parseStream(response, onEvent) {
  if (!response.ok) {
    throw new Error(`Lichess API request failed (${response.status}): ${await response.text()}`);
  }
  if (!response.body) throw new Error('Lichess returned an empty game stream.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  while (true) {
    const { done, value } = await reader.read();
    pending += decoder.decode(value, { stream: !done });
    let newline = pending.indexOf('\n');
    while (newline >= 0) {
      const line = pending.slice(0, newline).trim();
      pending = pending.slice(newline + 1);
      if (line) onEvent(JSON.parse(line));
      newline = pending.indexOf('\n');
    }
    if (done) break;
  }
  if (pending.trim()) onEvent(JSON.parse(pending));
}

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const finish = () => {
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
  });
}

function connectEvents() {
  if (eventController || !accessToken) return;
  const controller = new AbortController();
  eventController = controller;
  let resolveReady;
  eventReady = new Promise(resolve => (resolveReady = resolve));
  void listenForEvents(controller, resolveReady);
}

async function listenForEvents(controller, resolveReady) {
  const { signal } = controller;
  while (!signal.aborted && accessToken) {
    try {
      const response = await fetch(`${API}/stream/event`, {
        headers: authHeaders({ Accept: 'application/x-ndjson' }),
        signal,
      });
      if (!response.ok) {
        throw new Error(`Lichess event stream failed (${response.status}): ${await response.text()}`);
      }
      resolveReady(true);
      resolveReady = undefined;
      clearError();
      await parseStream(response, event => {
        if (event.type === 'gameStart') void startGame(event.game);
      });
      if (!signal.aborted) setStatus('Lichess disconnected the event stream; reconnecting…');
    } catch (error) {
      if (signal.aborted) break;
      setStatus('Lichess connection interrupted; reconnecting…');
      showError(error.message);
    }
    try {
      await delay(1500, signal);
    } catch {
      break;
    }
  }
  if (resolveReady) resolveReady(false);
  if (eventController === controller) eventController = undefined;
}

async function ensureEvents() {
  connectEvents();
  if (!eventReady) throw new Error('Could not start the Lichess event stream.');
  const connected = await Promise.race([
    eventReady,
    new Promise(resolve => setTimeout(() => resolve(false), 10000)),
  ]);
  if (!connected)
    throw new Error('The Lichess event stream did not connect. Check your connection and try again.');
}

function startFen(fen) {
  if (fen === 'startpos') fen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
  const ranks = fen.split(' ')[0].split('/');
  if (ranks.length !== 8) throw new Error('This game uses a position ChessLounge cannot display.');
  const board = ranks.map(rank => {
    const row = [];
    for (const char of rank) {
      if (char >= '1' && char <= '8') {
        for (let count = Number(char); count > 0; count--) row.push('');
      } else if (PIECE_NAMES[char.toUpperCase()]) row.push(char);
      else throw new Error('This game contains an unsupported piece.');
    }
    if (row.length !== 8) throw new Error('Lichess sent an invalid board position.');
    return row;
  });
  return { board, turn: fen.split(' ')[1] !== 'b' };
}

function applyUci(board, uci) {
  const fromFile = FILES.indexOf(uci[0]);
  const fromRow = 8 - Number(uci[1]);
  const toFile = FILES.indexOf(uci[2]);
  const toRow = 8 - Number(uci[3]);
  const piece = board[fromRow]?.[fromFile];
  if (!piece || toFile < 0 || toRow < 0) return;

  board[fromRow][fromFile] = '';
  if ((piece === 'P' || piece === 'p') && fromFile !== toFile && !board[toRow][toFile]) {
    board[piece === 'P' ? toRow + 1 : toRow - 1][toFile] = '';
  }
  if ((piece === 'K' || piece === 'k') && Math.abs(toFile - fromFile) === 2) {
    const rookFrom = toFile > fromFile ? 7 : 0;
    const rookTo = toFile > fromFile ? toFile - 1 : toFile + 1;
    board[toRow][rookTo] = board[toRow][rookFrom];
    board[toRow][rookFrom] = '';
  }
  board[toRow][toFile] = uci[4] ? (piece === 'P' ? uci[4].toUpperCase() : uci[4]) : piece;
}

function currentPosition() {
  const position = startFen(initialFen);
  const moves = gameState?.moves?.trim().split(/\s+/).filter(Boolean) || [];
  for (const move of moves) applyUci(position.board, move);
  position.turn =
    initialFen === 'startpos' || initialFen.split(' ')[1] !== 'b'
      ? moves.length % 2 === 0
      : moves.length % 2 !== 0;
  return { ...position, moves };
}

function isWhitePiece(piece) {
  return piece && piece === piece.toUpperCase();
}

function squareName(row, file) {
  return `${FILES[file]}${8 - row}`;
}

function renderBoard() {
  let position;
  try {
    position = currentPosition();
  } catch (error) {
    showError(error.message);
    return;
  }
  whiteToMove = position.turn;
  const orientation = playerColor === 'black' ? -1 : 1;
  const lastMove = position.moves.at(-1) || '';
  const canMove = Boolean(
    activeGame &&
    gameState?.status === 'started' &&
    whiteToMove === (playerColor === 'white') &&
    !movePending,
  );
  const fragment = document.createDocumentFragment();

  for (let viewRow = 0; viewRow < 8; viewRow++) {
    for (let viewFile = 0; viewFile < 8; viewFile++) {
      const row = orientation === 1 ? viewRow : 7 - viewRow;
      const file = orientation === 1 ? viewFile : 7 - viewFile;
      const name = squareName(row, file);
      const piece = position.board[row][file];
      const square = document.createElement('button');
      square.type = 'button';
      square.className = `square ${(row + file) % 2 ? 'square-dark' : 'square-light'}`;
      square.setAttribute('role', 'gridcell');
      square.setAttribute(
        'aria-label',
        `${name}${piece ? ` ${piece === piece.toUpperCase() ? 'white' : 'black'} ${PIECE_NAMES[piece.toUpperCase()]}` : ''}`,
      );
      square.dataset.square = name;
      if (selectedSquare === name) square.classList.add('selected');
      if (lastMove.slice(0, 2) === name || lastMove.slice(2, 4) === name) square.classList.add('last-move');
      if (piece) {
        const image = document.createElement('img');
        image.className = 'piece';
        image.src = `./pieces/cburnett/${piece === piece.toUpperCase() ? 'w' : 'b'}${piece.toUpperCase()}.svg`;
        image.alt = '';
        image.draggable = false;
        square.append(image);
      }
      if (viewFile === 0) {
        const rank = document.createElement('span');
        rank.className = 'coordinate coordinate-rank';
        rank.setAttribute('aria-hidden', 'true');
        rank.textContent = name[1];
        square.append(rank);
      }
      if (viewRow === 7) {
        const fileCoordinate = document.createElement('span');
        fileCoordinate.className = 'coordinate coordinate-file';
        fileCoordinate.setAttribute('aria-hidden', 'true');
        fileCoordinate.textContent = name[0];
        square.append(fileCoordinate);
      }
      square.disabled = !canMove;
      square.addEventListener('click', () => void onSquare(name, piece));
      fragment.append(square);
    }
  }
  els.board.replaceChildren(fragment);
  els.resign.disabled = !activeGame || gameState?.status !== 'started';
  els.gameActions.hidden = !activeGame || gameState?.status !== 'started';
  els.panelTitle.textContent = activeGame ? 'Game in progress' : 'Play chess';
  renderMoveList(position.moves);
  renderClocks(position.turn);
}

function renderMoveList(moves) {
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < moves.length; index += 2) {
    const item = document.createElement('li');
    const number = document.createElement('span');
    number.className = 'move-number';
    number.textContent = `${Math.floor(index / 2) + 1}.`;
    const whiteMove = document.createElement('span');
    whiteMove.textContent = moves[index];
    const blackMove = document.createElement('span');
    blackMove.textContent = moves[index + 1] || '';
    item.append(number, whiteMove, blackMove);
    fragment.append(item);
  }
  els.moveList.replaceChildren(fragment);
  els.moveList.hidden = moves.length === 0;
  els.moveListEmpty.hidden = moves.length > 0;
}

function formatClock(ms) {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function renderClocks(turn) {
  if (!gameState) return;
  const elapsed = gameState.status === 'started' ? performance.now() - clockReceivedAt : 0;
  const white = Number(gameState.wtime || 0) - (turn ? elapsed : 0);
  const black = Number(gameState.btime || 0) - (turn ? 0 : elapsed);
  els.whiteClock.textContent = formatClock(white);
  els.blackClock.textContent = formatClock(black);
}

async function onSquare(name, piece) {
  if (!gameState || gameState.status !== 'started' || movePending) return;
  const ownPiece = piece && isWhitePiece(piece) === (playerColor === 'white');
  if (!selectedSquare) {
    if (ownPiece) {
      selectedSquare = name;
      renderBoard();
    }
    return;
  }
  if (ownPiece) {
    selectedSquare = name;
    renderBoard();
    return;
  }

  const from = selectedSquare;
  selectedSquare = undefined;
  const sourcePiece = currentPosition().board[8 - Number(from[1])][FILES.indexOf(from[0])];
  const promotes = (sourcePiece === 'P' && name[1] === '8') || (sourcePiece === 'p' && name[1] === '1');
  const promotion = promotes ? $('promotion').value : '';
  await sendMove(`${from}${name}${promotion}`);
}

async function sendMove(uci) {
  if (!activeGame) return;
  movePending = true;
  renderBoard();
  try {
    const response = await fetch(`${API}/board/game/${encodeURIComponent(activeGame.id)}/move/${uci}`, {
      method: 'POST',
      headers: authHeaders(),
    });
    if (!response.ok) throw new Error(`Move rejected: ${await response.text()}`);
    clearError();
  } catch (error) {
    showError(error.message);
  } finally {
    movePending = false;
    renderBoard();
  }
}

async function startGame(game) {
  if (!game?.id || game.compat?.board === false) return;
  if (game.variant?.key && game.variant.key !== 'standard') {
    setStatus(`A ${game.variant.name} game started. ChessLounge currently supports standard chess only.`);
    return;
  }
  if (activeGame?.id === game.id) return;
  seekController?.abort();
  seekController = undefined;
  els.cancelSeek.hidden = true;
  els.seek.hidden = false;
  gameController?.abort();
  activeGame = { id: game.id };
  playerColor = game.color;
  selectedSquare = undefined;
  initialFen = game.fen === 'startpos' ? 'startpos' : game.fen || 'startpos';
  gameState = undefined;
  els.player.textContent = `You (${playerColor})`;
  els.opponent.textContent = game.opponent?.username || 'Opponent';
  els.moveList.replaceChildren();
  els.moveList.hidden = true;
  els.moveListEmpty.hidden = false;
  els.gameActions.hidden = false;
  els.panelTitle.textContent = 'Game in progress';
  const topRow = els.opponent.parentElement;
  const bottomRow = els.player.parentElement;
  topRow.append(els.opponent, playerColor === 'white' ? els.blackClock : els.whiteClock);
  bottomRow.append(els.player, playerColor === 'white' ? els.whiteClock : els.blackClock);
  setStatus('Game found. Connecting to the Lichess board…');
  clearError();
  await streamGame(game.id);
}

async function streamGame(gameId) {
  const controller = new AbortController();
  gameController = controller;
  try {
    const response = await fetch(`${API}/board/game/stream/${encodeURIComponent(gameId)}`, {
      headers: authHeaders({ Accept: 'application/x-ndjson' }),
      signal: controller.signal,
    });
    await parseStream(response, event => {
      if (event.type === 'gameFull') {
        initialFen = event.initialFen || 'startpos';
        gameState = event.state;
        els.opponent.textContent =
          playerColor === 'white'
            ? event.black?.name || event.black?.id || 'Opponent'
            : event.white?.name || event.white?.id || 'Opponent';
        clockReceivedAt = performance.now();
        setStatus('Game in progress. Click one of your pieces, then a destination square.');
        renderBoard();
      } else if (event.type === 'gameState') {
        gameState = event;
        selectedSquare = undefined;
        clockReceivedAt = performance.now();
        if (event.status === 'started')
          setStatus('Game in progress. Click one of your pieces, then a destination square.');
        else setStatus(`Game finished: ${event.status}${event.winner ? ` — ${event.winner} won` : ''}.`);
        renderBoard();
      } else if (event.type === 'opponentGone') {
        setStatus('Your opponent disconnected. Lichess will resolve the game if they do not return.');
      }
    });
  } catch (error) {
    if (!controller.signal.aborted) showError(error.message);
  }
}

async function watchSeek(response, controller, gameIdBeforeSeek) {
  try {
    await parseStream(response, () => {});
    if (!controller.signal.aborted && activeGame?.id === gameIdBeforeSeek)
      setStatus('Search ended. Start another game when you are ready.');
  } catch (error) {
    if (!controller.signal.aborted) showError(error.message);
  } finally {
    if (seekController === controller) {
      seekController = undefined;
      els.seek.hidden = false;
      els.cancelSeek.hidden = true;
    }
  }
}

async function seek(event) {
  event.preventDefault();
  if (!accessToken || seekController) return;
  clearError();
  try {
    const minutes = Number($('minutes').value);
    const increment = Number($('increment').value);
    if (!Number.isFinite(minutes) || minutes < 10 || minutes > 180) {
      throw new Error('Lichess public Board API seeks require a Rapid time control of at least 10 minutes.');
    }
    await ensureEvents();
    if (activeGame && gameState?.status === 'started') {
      throw new Error('Finish your active game before searching for another.');
    }
    const controller = new AbortController();
    seekController = controller;
    els.seek.hidden = true;
    els.cancelSeek.hidden = false;
    setStatus('Joining Lichess’s public queue… Keep this tab open.');
    const body = new URLSearchParams({
      time: String(minutes),
      increment: String(increment),
      rated: 'false',
      variant: 'standard',
    });
    const gameIdBeforeSeek = activeGame?.id;
    const response = await fetch(`${API}/board/seek`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' }),
      body,
      signal: controller.signal,
    });
    if (!response.ok)
      throw new Error(`Could not start a seek (${response.status}): ${await response.text()}`);
    void watchSeek(response, controller, gameIdBeforeSeek);
  } catch (error) {
    if (error.name !== 'AbortError') showError(error.message);
    if (seekController) {
      seekController = undefined;
      els.seek.hidden = false;
      els.cancelSeek.hidden = true;
    }
  }
}

async function resign() {
  if (!activeGame || gameState?.status !== 'started' || !confirm('Resign this game?')) return;
  els.resign.disabled = true;
  try {
    const response = await fetch(`${API}/board/game/${encodeURIComponent(activeGame.id)}/resign`, {
      method: 'POST',
      headers: authHeaders(),
    });
    if (!response.ok) throw new Error(`Could not resign: ${await response.text()}`);
  } catch (error) {
    showError(error.message);
    els.resign.disabled = false;
  }
}

async function gameAction(action) {
  if (!activeGame || gameState?.status !== 'started') return;
  const labels = { draw: 'Offer a draw?', takeback: 'Offer a takeback?' };
  if (!confirm(labels[action])) return;
  try {
    const response = await fetch(`${API}/board/game/${encodeURIComponent(activeGame.id)}/${action}/yes`, {
      method: 'POST',
      headers: authHeaders(),
    });
    if (!response.ok)
      throw new Error(
        `Could not ${action === 'draw' ? 'offer a draw' : 'offer a takeback'}: ${await response.text()}`,
      );
    setStatus(action === 'draw' ? 'Draw offer sent.' : 'Takeback offer sent.');
  } catch (error) {
    showError(error.message);
  }
}

async function logout() {
  clearError();
  const token = accessToken;
  eventController?.abort();
  seekController?.abort();
  gameController?.abort();
  eventController = undefined;
  seekController = undefined;
  gameController = undefined;
  activeGame = undefined;
  gameState = undefined;
  playerColor = undefined;
  selectedSquare = undefined;
  sessionStorage.removeItem(TOKEN_KEY);
  setLoggedIn(undefined);
  els.seek.hidden = false;
  els.cancelSeek.hidden = true;
  els.player.textContent = 'You';
  els.opponent.textContent = 'Opponent';
  els.panelTitle.textContent = 'Play chess';
  els.moveList.replaceChildren();
  els.moveList.hidden = true;
  els.moveListEmpty.hidden = false;
  els.gameActions.hidden = true;
  renderBoard();
  els.whiteClock.textContent = '—:——';
  els.blackClock.textContent = '—:——';
  setStatus('Signed out of this ChessLounge session.');
  if (!token) return;
  try {
    const response = await fetch(`${API}/token`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`Lichess token revocation failed (${response.status}).`);
  } catch (error) {
    showError(
      `${error.message} The token was removed from this browser session, but may remain valid on Lichess.`,
    );
  }
}

async function init() {
  window.addEventListener('hashchange', renderRoute);
  renderRoute();
  els.login.addEventListener('click', () => void login().catch(error => showError(error.message)));
  els.logout.addEventListener('click', () => void logout());
  els.seekForm.addEventListener('submit', event => void seek(event));
  els.cancelSeek.addEventListener('click', () => {
    seekController?.abort();
    seekController = undefined;
    els.cancelSeek.hidden = true;
    els.seek.hidden = false;
    setStatus('Search canceled.');
  });
  els.resign.addEventListener('click', () => void resign());
  $('offer-draw').addEventListener('click', () => void gameAction('draw'));
  $('offer-takeback').addEventListener('click', () => void gameAction('takeback'));

  const saved = getToken();
  if (saved) {
    setLoggedIn(saved);
    connectEvents();
    setStatus('Connected. Waiting for Lichess…');
  } else {
    setLoggedIn(undefined);
  }
  renderBoard();
  els.whiteClock.textContent = '—:——';
  els.blackClock.textContent = '—:——';

  try {
    await finishLogin();
    if (accessToken) {
      connectEvents();
      setStatus('Signed in. Choose a time control to find a game.');
    }
  } catch (error) {
    showError(error.message);
  }

  clockTimer = setInterval(() => {
    if (gameState?.status === 'started') renderClocks(whiteToMove);
  }, 200);
}

void init();
