# ZapChat

A dark, multi-user messaging app built with Node.js, Express, Socket.IO and Turso.

## 1. Create your Turso database

Create a new database in your Turso dashboard. You can also use the Turso CLI:

```bash
turso db create zapchat
turso db show zapchat --url
turso db tokens create zapchat
```

Copy the database URL and auth token. The app creates its tables automatically on first startup.

## 2. Configure environment variables

Copy `.env.example` to `.env` and fill in:

- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN`
- `JWT_SECRET`

Generate a strong JWT secret with:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Never share your `.env` file or commit it to GitHub.

## 3. Run locally

```bash
npm install
npm start
```

Open http://localhost:3000.

Create two accounts in separate browsers (or one normal and one private/incognito window) to test real multi-user messaging.

## 4. Deploy to Render

1. Push this project to a GitHub repository.
2. In Render, choose **New → Web Service** and connect the repository.
3. Use:
   - Runtime: Node
   - Build command: `npm install`
   - Start command: `npm start`
4. Add these Environment Variables in Render:
   - `TURSO_DATABASE_URL`
   - `TURSO_AUTH_TOKEN`
   - `JWT_SECRET`
   - `NODE_ENV` = `production`
5. Deploy.

Render provides `PORT` automatically. Do not hardcode it in Render settings.

## Notes

- User passwords are hashed with bcrypt.
- Authentication uses an HTTP-only cookie.
- Messages are stored in Turso and delivered live using Socket.IO.
- The app is designed to be served from one origin (the Render web service).
- This is a starter app, not an end-to-end encrypted messenger. Do not use it for sensitive conversations without a proper security review.
- Free hosting/database availability and usage limits can change. Check the current limits in Render and Turso.
