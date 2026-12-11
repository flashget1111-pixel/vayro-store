'use strict';
const crypto = require('crypto');
const fs = require('node:fs');
const multer = require('multer');
const config = require('../config');

const ALLOWED = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/avif': '.avif',
};

const storageFor = (dir) => multer.diskStorage({
  destination: (req, file, cb) => fs.mkdir(dir, { recursive: true, mode: 0o700 }, (err) => cb(err, dir)),
  filename: (req, file, cb) => {
    const ext = ALLOWED[file.mimetype] || '.bin';
    cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
  },
});

const makeUpload = (dir, files) => multer({
  storage: storageFor(dir),
  limits: { fileSize: config.maxUploadBytes, files, fields: 40 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED[file.mimetype]) {
      return cb(new Error('نوع الصورة مش مدعوم. استخدم JPG أو PNG أو WebP أو AVIF.'));
    }
    cb(null, true);
  },
});

/** Real file type from the first bytes. The client-sent MIME type is never trusted on its own. */
function sniff(file) {
  const fd = fs.openSync(file, 'r');
  const b = Buffer.alloc(16);
  try { fs.readSync(fd, b, 0, 16, 0); } finally { fs.closeSync(fd); }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 4, 8) === 'ftyp' && ['avif', 'avis'].includes(b.toString('latin1', 8, 12))) return 'image/avif';
  return null;
}

const BAD_FILE = 'الملف مش صورة سليمة. ارفع JPG أو PNG أو WebP أو AVIF حقيقية.';

/** Wraps a multer middleware: after saving, deletes everything and errors if any file's content is not the image it claims. */
function checked(middleware) {
  return (req, res, cb) => middleware(req, res, (err) => {
    const files = req.files || (req.file ? [req.file] : []);
    const list = Array.isArray(files) ? files : Object.values(files).flat();
    if (!err) {
      try {
        for (const f of list) if (sniff(f.path) !== f.mimetype) { err = new Error(BAD_FILE); break; }
      } catch { err = new Error(BAD_FILE); }
    }
    if (err) for (const f of list) fs.unlink(f.path, () => {});
    if (err) { req.file = undefined; req.files = undefined; }
    cb(err);
  });
}

const upload = makeUpload(config.uploadsDir, 6);
const uploadProof = checked(makeUpload(config.privateProofsDir, 1).single('proof'));
upload.checkedArray = (field, max) => checked(upload.array(field, max));

module.exports = { upload, uploadProof, ALLOWED, sniff };
