# MMMM practice words worker

Holds the Anthropic key for the practice bots, so it does not have to live on the game's
host. It answers the same `POST { rounds }` → `{ pip, juno }` as the seed's
`/api/practice-words`.

## Deploy (once)

1. In the Claude Console create a workspace for this, set its monthly spend limit, and
   create an API key in it. That spend limit is the hard cost ceiling.
2. Here:

   ```bash
   cd workers/practice-words
   npm install
   npx wrangler login
   npx wrangler secret put ANTHROPIC_API_KEY   # paste the key when asked
   npm run deploy
   ```

3. Put the game's public origin into `ALLOWED_ORIGINS` in `wrangler.jsonc`
   (comma-separated, e.g. `https://example.com,http://localhost:5173`) and deploy again.
4. Copy the printed `https://mmmm-practice-words.<you>.workers.dev` URL into
   `PRACTICE_WORDS_URL` in `src/mmmm/practice-endpoint.ts`, commit, and push. The game
   then calls the worker, and the seed's content security policy allows it.

## Limits

- `PER_IP` (Cloudflare rate limit): 30 requests a minute per address.
- `PER_DAY`: model calls per UTC day per worker instance (a soft cap).
- The workspace spend limit in the Console: the hard cap.

When any of them is reached the worker answers an error and the bots fall back to their
built-in rule; the game keeps working.
