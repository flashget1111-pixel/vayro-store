# Hosting on a free Hugging Face Docker Space

1. Create a Space (SDK: Docker, blank) and a private Storage Bucket; attach the bucket to the Space, mounted read-write at `/persist`.
2. Space secrets: `SESSION_SECRET`, `APP_ENCRYPTION_KEY` (keep it fixed: it protects 2FA secrets, changing it locks admins out), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `APP_URL` (the Space's https URL).
3. Push this project with `deploy/space-README.md` copied to the repo root as `README.md`.
4. The app restores the newest snapshot from `/persist` on start and writes a new one within seconds of any change and on shutdown.
Limit: this is a backup, not a live replica. A crash can lose the last few seconds of writes.
Test it: `node scripts/persist-test.js` (crash, wipe disk, restore, verify).
