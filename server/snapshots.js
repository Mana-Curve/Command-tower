// Sealed table snapshots. The server hands each player an encrypted copy of their table every few
// seconds; after a restart (a deploy, or the free host waking up) the first player back hands it in
// and the table is rebuilt exactly as it was. Players can't read or alter a snapshot: it's compressed,
// then sealed with AES-256-GCM under a key only the server knows.

const crypto = require('crypto');
const zlib = require('zlib');

// A key that survives restarts: TABLE_SECRET if set, otherwise Render's service id (stable for the
// life of the service and never shown to players). Without either, snapshots only work until the next restart.
const SECRET = process.env.TABLE_SECRET || process.env.RENDER_SERVICE_ID || '';
const KEY = crypto.createHash('sha256').update('command-tower/snapshot/v1:' + (SECRET || crypto.randomBytes(32).toString('hex'))).digest();

function seal(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([cipher.update(zlib.deflateRawSync(Buffer.from(JSON.stringify(obj)), { level: 6 })), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

function open(text) {
  const buf = Buffer.from(String(text || ''), 'base64');
  if (buf.length < 40) throw new Error('Snapshot is empty.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, buf.subarray(0, 12));
  decipher.setAuthTag(buf.subarray(12, 28));
  const packed = Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]);
  return JSON.parse(zlib.inflateRawSync(packed, { maxOutputLength: 30e6 }).toString('utf8'));
}

module.exports = { seal, open, stable: !!SECRET };
