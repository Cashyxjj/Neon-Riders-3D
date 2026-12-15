/* Accounts, sessions and ranked records, saved to one JSON file (no extra dependencies). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { promisify } = require('util');
const scrypt = promisify(crypto.scrypt);

const DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DIR, 'accounts.json');
const BOARDS = ['players', 'bots-easy', 'bots-normal', 'bots-hard', 'bots-impossible'];
const SESSION_MS = 30 * 24 * 3600 * 1000;

let db = { users: {}, sessions: {} };
// A damaged file stops the server rather than being silently overwritten with an empty one.
if (fs.existsSync(FILE)) db = JSON.parse(fs.readFileSync(FILE, 'utf8'));

function save() {
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE + '.tmp', JSON.stringify(db));
  fs.renameSync(FILE + '.tmp', FILE);
}
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const getUser = key => (typeof key === 'string' && own(db.users, key) ? db.users[key] : null);
const sha = t => crypto.createHash('sha256').update(t).digest('hex');

function startSession(key) {
  const now = Date.now();
  for (const [h, s] of Object.entries(db.sessions)) if (s.expires < now) delete db.sessions[h];
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[sha(token)] = { user: key, expires: now + SESSION_MS };
  save();
  return { ok: true, key, username: db.users[key].name, token };
}

async function signup(username, password) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9_-]{3,16}$/.test(username))
    return { error: 'Usernames are 3–16 letters, numbers, _ or -.' };
  if (typeof password !== 'string' || password.length < 8 || password.length > 128)
    return { error: 'Passwords need at least 8 characters.' };
  const key = username.toLowerCase();
  const taken = () => getUser(key) || /^neon-/.test(key) || key in Object.prototype;
  if (taken()) return { error: 'That username is taken.' };
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = (await scrypt(password, salt, 64)).toString('hex');
  if (taken()) return { error: 'That username is taken.' };
  db.users[key] = { name: username, salt, hash, records: {} };
  return startSession(key);
}

async function login(username, password) {
  const bad = { error: 'Wrong username or password.' };
  if (typeof username !== 'string' || typeof password !== 'string' || password.length > 128) return bad;
  const user = getUser(username.toLowerCase());
  if (!user) return bad;
  const hash = await scrypt(password, user.salt, 64);
  return crypto.timingSafeEqual(hash, Buffer.from(user.hash, 'hex')) ? startSession(username.toLowerCase()) : bad;
}

function resume(token) {
  const s = typeof token === 'string' && db.sessions[sha(token)];
  if (!s || s.expires < Date.now() || !getUser(s.user)) return { error: 'Please log in again.' };
  return { ok: true, key: s.user, username: db.users[s.user].name, token };
}
function logout(token) {
  if (typeof token === 'string') { delete db.sessions[sha(token)]; save(); }
}

function record(key, board, won) {
  const user = getUser(key);
  if (!user || !BOARDS.includes(board)) return;
  const r = user.records[board] || (user.records[board] = { wins: 0, games: 0, streak: 0, best: 0 });
  r.games++;
  if (won) { r.wins++; r.streak++; r.best = Math.max(r.best, r.streak); } else r.streak = 0;
  save();
}
const streakOf = (key, board) => getUser(key)?.records[board]?.streak || 0;

function leaderboard(board, meKey) {
  if (!BOARDS.includes(board)) board = 'players';
  const rows = Object.entries(db.users)
    .filter(([, u]) => u.records[board])
    .map(([key, u]) => ({ key, name: u.name, ...u.records[board] }))
    .sort((a, b) => b.wins - a.wins || b.best - a.best || a.games - b.games || a.name.localeCompare(b.name))
    .map((r, i) => ({ ...r, rank: i + 1 }));
  const strip = ({ key, ...r }) => r;
  const me = rows.find(r => r.key === meKey);
  return { board, top: rows.slice(0, 10).map(strip), me: me ? strip(me) : null };
}

module.exports = { signup, login, resume, logout, record, streakOf, leaderboard, isRegistered: n => !!getUser(String(n).toLowerCase()) };
